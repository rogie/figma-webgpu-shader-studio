import { createHash, randomUUID } from "node:crypto";
import { createServer } from "node:http";

export const fakeFigmaAccounts = [
  { id: "1234567890123456789", email: "payload-test-owner@figma.com", handle: "Payload Test Owner" },
  { id: "1234567890123456780", email: "payload-test-viewer@figma.com", handle: "Payload Test Viewer" },
  { id: "1234567890123456781", email: "payload-test-guest@example.com", handle: "Non-Figma Test Account" },
];

const loginClient = { id: "local-studio-login-client", secret: "local-studio-login-secret" };
const mcpClient = { id: "local-studio-mcp-client", secret: "local-studio-mcp-secret" };
const pkce = (verifier) => createHash("sha256").update(verifier).digest("base64url");
const isLoopback = (value) => /^http:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?$/.test(value);

function json(response, status, body) {
  response.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
  response.end(JSON.stringify(body));
}

async function bodyText(request) {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8");
}

/**
 * Start an OAuth provider dedicated to local integration tests.
 * @param {{studioOrigin?: string, port?: number}} [options]
 */
export async function startFakeFigmaOAuth({ studioOrigin, port = 0 } = {}) {
  if (studioOrigin && !isLoopback(studioOrigin)) throw new Error("The fake provider requires a loopback studio origin.");
  const pending = new Map();
  const codes = new Map();
  const access = new Map();
  const refresh = new Map();
  const calls = [];
  let origin;
  async function handle(request, response) {
    const url = new URL(request.url, origin);
    if (request.method === "GET" && ["/oauth", "/oauth/mcp"].includes(url.pathname)) {
      const mcp = url.pathname.endsWith("/mcp");
      const client = mcp ? mcpClient : loginClient;
      const state = url.searchParams.get("state");
      const challenge = url.searchParams.get("code_challenge");
      const callback = new URL(url.searchParams.get("redirect_uri") || "http://invalid.invalid/");
      const sameStudio = studioOrigin ? callback.origin === studioOrigin : isLoopback(callback.origin);
      if (!sameStudio || callback.pathname !== "/figma/oauth/callback" ||
          url.searchParams.get("client_id") !== client.id ||
          url.searchParams.get("scope") !== (mcp ? "mcp:connect" : "current_user:read") ||
          url.searchParams.get("code_challenge_method") !== "S256" ||
          (mcp && url.searchParams.get("resource") !== `${origin}/mcp`) ||
          !state || !challenge) return json(response, 400, { error: "invalid_request" });
      pending.set(state, { callback: callback.href, challenge, client });
      response.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
      const accounts = fakeFigmaAccounts.map((account) => {
        const params = new URLSearchParams({ state, account: account.id });
        return `<p><a href="/approve?${params}">${account.handle}</a></p>`;
      });
      return response.end(`<!doctype html><html><body><h1>Choose a test Figma account</h1>${accounts.join("")}</body></html>`);
    }
    if (request.method === "GET" && url.pathname === "/approve") {
      const state = url.searchParams.get("state");
      const entry = pending.get(state);
      const account = fakeFigmaAccounts.find((candidate) => candidate.id === url.searchParams.get("account"));
      if (!entry || !account) return json(response, 400, { error: "invalid_request" });
      pending.delete(state);
      const code = randomUUID();
      codes.set(code, { ...entry, account });
      const target = new URL(entry.callback);
      target.searchParams.set("state", state);
      target.searchParams.set("code", code);
      response.writeHead(303, { Location: target.href, "Cache-Control": "no-store" });
      return response.end();
    }
    if (request.method === "POST" && url.pathname === "/v1/oauth/token") {
      const raw = new URLSearchParams(await bodyText(request));
      const refreshGrant = raw.get("grant_type") === "refresh_token";
      const key = raw.get(refreshGrant ? "refresh_token" : "code");
      const entry = (refreshGrant ? refresh : codes).get(key);
      if (!entry || request.headers.authorization !== `Basic ${Buffer.from(`${entry.client.id}:${entry.client.secret}`).toString("base64")}` ||
          (!refreshGrant && (raw.get("redirect_uri") !== entry.callback || pkce(raw.get("code_verifier") || "") !== entry.challenge))) {
        return json(response, 400, { error: "invalid_grant" });
      }
      (refreshGrant ? refresh : codes).delete(key);
      const accessToken = randomUUID();
      const refreshToken = randomUUID();
      access.set(accessToken, entry);
      refresh.set(refreshToken, entry);
      return json(response, 200, {
        access_token: accessToken, refresh_token: refreshToken, user_id_string: entry.account.id, expires_in: 3600,
      });
    }
    const token = request.headers.authorization?.replace(/^Bearer /, "");
    const entry = access.get(token);
    if (request.method === "GET" && url.pathname === "/v1/me") {
      if (!entry || entry.client.id !== loginClient.id) return json(response, 401, { error: "unauthorized" });
      return json(response, 200, entry.account);
    }
    if (request.method === "POST" && url.pathname === "/mcp") {
      if (!entry || entry.client.id !== mcpClient.id) return json(response, 401, { error: "unauthorized" });
      const rpc = JSON.parse(await bodyText(request));
      calls.push({ method: rpc.method, name: rpc.params?.name, account: entry.account.id });
      if (rpc.method === "initialize") return json(response, 200, { jsonrpc: "2.0", id: rpc.id, result: { protocolVersion: "2025-03-26", capabilities: { tools: {} } } });
      if (rpc.method === "notifications/initialized") {
        response.writeHead(202);
        return response.end();
      }
      if (rpc.method === "tools/call") {
        const names = {
          list_shaders: { items: [{ id: "fixture-shader", type: "effect", name: "Fixture shader" }] },
          get_shader: { id: "fixture-shader", type: "effect", name: "Fixture shader", files: [{ filename: "main.ts", text: "export const fixture = true;" }] },
          whoami: { plans: [{ key: "team::101", name: "Fixture team", seat: "Full" }] },
          create_shader: { id: "fixture-created", version: "fixture-scaffold-version", name: "Created fixture", type: "effect" },
          update_shader: { id: "fixture-shader", version: "fixture-version", name: "Updated fixture", type: "effect" },
        };
        const result = names[rpc.params?.name];
        return result
          ? json(response, 200, { jsonrpc: "2.0", id: rpc.id, result: { structuredContent: result } })
          : json(response, 200, { jsonrpc: "2.0", id: rpc.id, error: { code: -32601, message: "Tool missing" } });
      }
    }
    return json(response, 404, { error: "not_found" });
  }

  const server = createServer((request, response) => {
    handle(request, response).catch(() => {
      if (!response.headersSent) json(response, 500, { error: "fixture_failure" });
      else response.end();
    });
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", resolve);
  });
  origin = `http://127.0.0.1:${server.address().port}`;
  return {
    origin,
    calls,
    env: {
      FIGMA_SIGNIN_OAUTH_AUTHORIZE_URL: `${origin}/oauth`,
      FIGMA_SIGNIN_OAUTH_TOKEN_URL: `${origin}/v1/oauth/token`,
      STUDIO_FIGMA_SIGNIN_OAUTH_CLIENT_ID: loginClient.id,
      STUDIO_FIGMA_SIGNIN_OAUTH_CLIENT_SECRET: loginClient.secret,
      FIGMA_REST_API_URL: `${origin}/v1`,
      FIGMA_MCP_URL: `${origin}/mcp`,
      FIGMA_OAUTH_AUTHORIZE_URL: `${origin}/oauth/mcp`,
      FIGMA_OAUTH_TOKEN_URL: `${origin}/v1/oauth/token`,
      STUDIO_FIGMA_OAUTH_CLIENT_ID: mcpClient.id,
      STUDIO_FIGMA_OAUTH_CLIENT_SECRET: mcpClient.secret,
    },
    close: () => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())),
  };
}
