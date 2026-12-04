import {
  figmaPlansFromWhoamiPayload,
  getShaderToolArguments,
  listShaderToolArguments,
  SHADER_GET_TOOL,
  SHADER_LIST_TOOL,
  updateShaderToolArguments,
} from "./shaderWriteContract.mjs";
import { studioMcpUrl } from './identity-providers.ts'

type ShaderKind = "effect" | "fill";
type ShaderMetadata = {
  name?: string;
  description?: string;
  isAnimated?: boolean;
  usesMouse?: boolean;
};
export type FigmaShaderRequest = {
  op?: string;
  kind?: ShaderKind;
  id?: string;
  version?: string;
  cursor?: string;
  name?: string;
  description?: string;
  planKey?: string;
  mainTs?: string;
  metadata?: ShaderMetadata;
  commitMessage?: string;
  versionDescription?: string;
  versionDetail?: string;
};
type JsonRpc = {
  jsonrpc: "2.0";
  id?: string | number;
  method?: string;
  params?: Record<string, unknown>;
  result?: unknown;
  error?: { code?: number; message?: string; data?: unknown };
};

function parseSseJsonRpc(text: string): JsonRpc | null {
  for (const event of text.split(/\r?\n\r?\n/)) {
    const data = event.split(/\r?\n/)
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trimStart())
      .join("\n");
    if (!data) continue;
    try {
      const message = JSON.parse(data) as JsonRpc;
      if (message && ("result" in message || "error" in message)) return message;
    } catch {
      continue;
    }
  }
  return null;
}

function stringField(value: unknown, ...keys: string[]) {
  if (!value || typeof value !== "object") return undefined;
  const record = value as Record<string, unknown>;
  for (const key of keys) {
    const candidate = record[key];
    if (typeof candidate === "string" && candidate.trim()) return candidate.trim();
  }
  return undefined;
}

async function parseMcpResponse(response: Response): Promise<{
  rpc: JsonRpc | null;
  sessionId: string | null;
  rawText: string;
}> {
  const sessionId = response.headers.get("mcp-session-id");
  const rawText = await response.text();
  const contentType = response.headers.get("content-type") || "";

  if (!response.ok) {
    return { rpc: null, sessionId, rawText };
  }

  if (contentType.includes("application/json")) {
    try {
      return { rpc: JSON.parse(rawText) as JsonRpc, sessionId, rawText };
    } catch {
      return { rpc: null, sessionId, rawText };
    }
  }

  return { rpc: parseSseJsonRpc(rawText), sessionId, rawText };
}

type ToolCallDiagnostics = Record<string, string | number>;

function toolCallDiagnostics(
  tool: string,
  args: Record<string, unknown>,
): ToolCallDiagnostics {
  const details: ToolCallDiagnostics = { tool };
  if (typeof args.kind === "string") details.kind = args.kind;
  if (typeof args.id === "string") details.id = args.id;
  if (typeof args.name === "string") details.nameChars = args.name.length;
  if (typeof args.description === "string") {
    details.descriptionChars = args.description.length;
  }
  if (typeof args.planKey === "string") {
    details.planType = args.planKey.split("::", 1)[0] || "unknown";
  }
  if (typeof args.mainTs === "string") details.mainTsChars = args.mainTs.length;
  if (Array.isArray(args.files)) {
    details.files = args.files.length;
    const mainFile = args.files.find((file) =>
      file && typeof file === "object" &&
      (file as Record<string, unknown>).path === "main.ts"
    ) as Record<string, unknown> | undefined;
    if (typeof mainFile?.content === "string") {
      details.mainTsChars = mainFile.content.length;
    }
  }
  if (typeof args.commitMessage === "string") {
    details.commitMessageChars = args.commitMessage.length;
  }
  return details;
}

function formatToolCallDiagnostics(details: ToolCallDiagnostics): string {
  return Object.entries(details)
    .map(([key, value]) => `${key}=${value}`)
    .join(", ");
}

class McpClient {
  #token: string;
  #sessionId: string | null = null;
  #initialized = false;
  #nextId = 1;

  constructor(token: string) {
    this.#token = token;
  }

  async #post(body: JsonRpc): Promise<JsonRpc> {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      Authorization: `Bearer ${this.#token}`,
    };
    if (this.#sessionId) headers["Mcp-Session-Id"] = this.#sessionId;

    const response = await fetch(studioMcpUrl(), {
      redirect: "error",
      signal: AbortSignal.timeout(20_000),
      method: "POST",
      headers,
      body: JSON.stringify(body),
    });

    const { rpc, sessionId, rawText } = await parseMcpResponse(response);
    if (sessionId) this.#sessionId = sessionId;

    if (response.status === 401 || response.status === 403) {
      throw Object.assign(
        new Error(
          "Figma MCP authorization failed. Reconnect Figma and confirm this OAuth client is approved for mcp:connect.",
        ),
        { code: "figma_mcp_unauthorized", status: response.status },
      );
    }

    if (!response.ok) {
      throw Object.assign(
        new Error(
          rawText?.slice(0, 280) ||
            `Figma MCP request failed (${response.status})`,
        ),
        { code: "figma_mcp_error", status: response.status },
      );
    }

    if (!rpc) {
      throw Object.assign(
        new Error("Figma MCP returned an unreadable response."),
        { code: "figma_mcp_parse", status: 502 },
      );
    }

    if (rpc.error) {
      throw Object.assign(
        new Error(rpc.error.message || "Figma MCP tool error"),
        { code: "figma_mcp_rpc", status: 502, data: rpc.error.data },
      );
    }

    return rpc;
  }

  async ensureSession(): Promise<void> {
    if (this.#initialized) return;

    await this.#post({
      jsonrpc: "2.0",
      id: this.#nextId++,
      method: "initialize",
      params: {
        protocolVersion: "2025-03-26",
        capabilities: {},
        clientInfo: { name: "figma-webgpu-shader-studio", version: "0.1.0" },
      },
    });

    // notifications/initialized has no response body requirements
    try {
      await fetch(studioMcpUrl(), {
      redirect: "error",
      signal: AbortSignal.timeout(20_000),
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
          Authorization: `Bearer ${this.#token}`,
          ...(this.#sessionId ? { "Mcp-Session-Id": this.#sessionId } : {}),
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          method: "notifications/initialized",
        }),
      });
    } catch {
      // Some transports ignore notification failures; tools may still work.
    }

    this.#initialized = true;
  }

  async callTool(
    name: string,
    args: Record<string, unknown> = {},
  ): Promise<unknown> {
    await this.ensureSession();
    const rpc = await this.#post({
      jsonrpc: "2.0",
      id: this.#nextId++,
      method: "tools/call",
      params: { name, arguments: args },
    });
    const result = rpc.result as {
      isError?: boolean;
      content?: Array<{ text?: string }>;
    } | null;
    if (result?.isError) {
      const message = result.content
        ?.map((part) => part?.text)
        .filter((text): text is string => Boolean(text))
        .join("\n")
        .trim();
      const details = toolCallDiagnostics(name, args);
      const toolMessage = message || `${name} failed`;
      throw Object.assign(
        new Error(
          `${toolMessage}\nRequest details: ${formatToolCallDiagnostics(details)}`,
        ),
        {
          code: "figma_mcp_tool_error",
          status: 502,
          details,
        },
      );
    }
    return result;
  }

  async readResource(uri: string): Promise<string> {
    await this.ensureSession();
    const rpc = await this.#post({
      jsonrpc: "2.0",
      id: this.#nextId++,
      method: "resources/read",
      params: { uri },
    });
    const result = rpc.result as {
      contents?: Array<{ text?: string; blob?: string; mimeType?: string }>;
    } | null;
    const content = result?.contents?.[0];
    if (typeof content?.text === "string") return content.text;
    if (typeof content?.blob === "string") {
      try {
        return atob(content.blob);
      } catch {
        return content.blob;
      }
    }
    throw Object.assign(new Error(`Empty MCP resource: ${uri}`), {
      code: "empty_resource",
      status: 502,
    });
  }
}

function extractToolPayload(result: unknown): Record<string, unknown> {
  if (!result || typeof result !== "object") return {};
  const record = result as Record<string, unknown>;

  if (record.structuredContent && typeof record.structuredContent === "object") {
    return record.structuredContent as Record<string, unknown>;
  }

  const content = Array.isArray(record.content) ? record.content : [];
  for (const part of content) {
    if (!part || typeof part !== "object") continue;
    const text = (part as { text?: string }).text;
    if (typeof text !== "string") continue;
    const trimmed = text.trim();
    if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) continue;
    try {
      const parsed = JSON.parse(trimmed);
      if (parsed && typeof parsed === "object") {
        return parsed as Record<string, unknown>;
      }
    } catch {
      // keep looking
    }
  }

  // Some servers return the payload at the top level.
  if (
    "items" in record || "id" in record || "files" in record ||
    "plans" in record || "version" in record
  ) {
    return record;
  }
  return {};
}

function requireShaderKind(kind: unknown): ShaderKind {
  if (kind !== "effect" && kind !== "fill") {
    throw Object.assign(new Error("kind must be effect or fill"), {
      code: "invalid_kind",
      status: 400,
    });
  }
  return kind;
}

function requireBodyString(
  value: unknown,
  field: string,
  maxLength = 100_000,
): string {
  const text = typeof value === "string" ? value.trim() : "";
  if (!text) {
    throw Object.assign(new Error(`${field} is required`), {
      code: `invalid_${field.replace(/[A-Z]/g, (match) => `_${match.toLowerCase()}`)}`,
      status: 400,
    });
  }
  if (text.length > maxLength) {
    throw Object.assign(new Error(`${field} is too long`), {
      code: `invalid_${field.replace(/[A-Z]/g, (match) => `_${match.toLowerCase()}`)}`,
      status: 400,
    });
  }
  return text;
}

function requireBodySource(value: unknown): string {
  const source = typeof value === "string" ? value : "";
  if (!source.trim()) {
    throw Object.assign(new Error("mainTs is required"), {
      code: "invalid_main_ts",
      status: 400,
    });
  }
  if (source.length > 500_000) {
    throw Object.assign(new Error("mainTs is too long"), {
      code: "invalid_main_ts",
      status: 400,
    });
  }
  return source;
}

async function listFigmaPlans(client: McpClient) {
  const payload = extractToolPayload(await client.callTool("whoami"));
  const plans: unknown[] = figmaPlansFromWhoamiPayload(payload);
  return {
    plans: plans.map((entry) => {
      const plan = (entry && typeof entry === "object" ? entry : {}) as Record<
        string,
        unknown
      >;
      const key = typeof plan.key === "string" ? plan.key.trim() : "";
      return {
        key,
        name: typeof plan.name === "string" && plan.name.trim()
          ? plan.name.trim()
          : "Figma plan",
        tier: typeof plan.tier === "string" ? plan.tier : "",
        seat: typeof plan.seat === "string" ? plan.seat : "",
      };
    }).filter((plan) => /^(team|organization)::\d+$/.test(plan.key)),
  };
}

async function createFigmaShader(
  client: McpClient,
  body: FigmaShaderRequest,
) {
  const kind = requireShaderKind(body.kind);
  const name = requireBodyString(body.name, "name", 256);
  const description = requireBodyString(body.description, "description", 1000);
  const planKey = requireBodyString(body.planKey, "planKey", 128);
  if (!/^(team|organization)::\d+$/.test(planKey)) {
    throw Object.assign(new Error("planKey must be a Figma team or organization key"), {
      code: "invalid_plan_key",
      status: 400,
    });
  }
  const payload = extractToolPayload(
    await client.callTool("create_shader", {
      name,
      description,
      planKey,
      kind,
    }),
  );
  const id = stringField(payload, "id", "shaderId", "shader_id");
  if (!id) {
    throw Object.assign(new Error("Figma did not return the created shader id"), {
      code: "missing_shader_id",
      status: 502,
    });
  }
  return {
    id,
    kind,
    version: stringField(payload, "version"),
  };
}

async function updateFigmaShader(
  client: McpClient,
  body: FigmaShaderRequest,
) {
  const kind = requireShaderKind(body.kind);
  const id = requireBodyString(body.id, "id", 256);
  const mainTs = requireBodySource(body.mainTs);
  const commitMessage = requireBodyString(
    body.commitMessage,
    "commitMessage",
    500,
  );
  const payload = extractToolPayload(
    await client.callTool("update_shader", updateShaderToolArguments({
      id,
      kind,
      mainTs,
      metadata: body.metadata,
      commitMessage,
      versionDescription: body.versionDescription,
      versionDetail: body.versionDetail,
    })),
  );
  return {
    id: stringField(payload, "id", "shaderId", "shader_id") || id,
    kind,
    version: stringField(payload, "version", "commit", "commitSha", "sha"),
  };
}

async function listShaders(
  client: McpClient,
  cursor?: string,
  kind?: ShaderKind,
) {
  const result = await client.callTool(
    SHADER_LIST_TOOL,
    listShaderToolArguments(cursor),
  );
  const payload = extractToolPayload(result);
  const items = Array.isArray(payload.items) ? payload.items : [];
  return {
    items: items.map((item) => {
      const row = (item && typeof item === "object" ? item : {}) as Record<
        string,
        unknown
      >;
      const type = row.type === "fill" ? "fill" : row.type === "effect"
        ? "effect"
        : undefined;
      return {
        id: String(row.id || ""),
        name: String(row.name || "Untitled"),
        description:
          typeof row.description === "string" ? row.description : "",
        type,
        kind: type,
        owner: typeof row.owner === "string" ? row.owner : undefined,
      };
    }).filter((item) => item.id && item.type && (!kind || item.type === kind)),
    nextCursor:
      typeof payload.nextCursor === "string" ? payload.nextCursor : null,
  };
}

async function getShader(
  client: McpClient,
  id: string,
  version?: string,
  kindHint?: ShaderKind,
) {
  const result = await client.callTool(
    SHADER_GET_TOOL,
    getShaderToolArguments(id, version),
  );
  const payload = extractToolPayload(result);
  const kind = payload.type === "fill" ? "fill" : payload.type === "effect"
    ? "effect"
    : kindHint;
  if (!kind) {
    throw Object.assign(new Error("Figma did not return the shader type"), {
      code: "missing_shader_type",
      status: 502,
    });
  }
  const filesIn = Array.isArray(payload.files) ? payload.files : [];
  const files: Array<{
    filename: string;
    bytes?: number;
    uri?: string;
    text?: string;
  }> = [];

  for (const entry of filesIn) {
    const file = (entry && typeof entry === "object" ? entry : {}) as Record<
      string,
      unknown
    >;
    const filename = String(file.filename || "");
    const uri = typeof file.uri === "string" ? file.uri : undefined;
    let text = typeof file.text === "string" ? file.text : undefined;
    if (!text && uri) {
      text = await client.readResource(uri);
    }
    files.push({
      filename,
      bytes: typeof file.bytes === "number" ? file.bytes : undefined,
      uri,
      text,
    });
  }

  const byName = new Map(
    files.map((file) => [file.filename.toLowerCase(), file]),
  );

  return {
    id: String(payload.id || id),
    name: String(payload.name || "Shader"),
    description:
      typeof payload.description === "string" ? payload.description : "",
    owner: typeof payload.owner === "string" ? payload.owner : undefined,
    type: typeof payload.type === "string" ? payload.type : kind,
    version: typeof payload.version === "string" ? payload.version : undefined,
    kind,
    files,
    mainTs: byName.get("main.ts")?.text || "",
    featuresJson: byName.get("features.json")?.text,
    productBrief: byName.get("product-brief.md")?.text,
  };
}

export function figmaResponse(status: number, body: Record<string, unknown>) {
  return Response.json(body, { status, headers: { 'Cache-Control': 'private, no-store' } })
}

export async function runFigmaShaderOperation(token: string, body: FigmaShaderRequest) {
  const op = body.op
  if (!op) return figmaResponse(400, { error: 'Missing op', code: 'missing_op' })
  try {
    if (op === "test") {
      const client = new McpClient(token);
      await listShaders(client);
      return figmaResponse(200, { ok: true });
    }

    if (op === "plans") {
      return figmaResponse(200, await listFigmaPlans(new McpClient(token)));
    }

    if (op === "create") {
      return figmaResponse(
        200,
        await createFigmaShader(new McpClient(token), body),
      );
    }

    if (op === "update") {
      return figmaResponse(
        200,
        await updateFigmaShader(new McpClient(token), body),
      );
    }

    if (op === "list") {
      const kind = body.kind;
      if (kind !== undefined && kind !== "effect" && kind !== "fill") {
        return figmaResponse(400, {
          error: "kind must be effect or fill",
          code: "invalid_kind",
        });
      }
      const client = new McpClient(token);
      const listed = await listShaders(client, body.cursor, kind);
      return figmaResponse(200, listed);
    }

    if (op === "get") {
      const kind = body.kind;
      const id = typeof body.id === "string" ? body.id.trim() : "";
      if (kind !== undefined && kind !== "effect" && kind !== "fill") {
        return figmaResponse(400, {
          error: "kind must be effect or fill",
          code: "invalid_kind",
        });
      }
      if (!id) {
        return figmaResponse(400, {
          error: "id is required",
          code: "invalid_id",
        });
      }
      const client = new McpClient(token);
      const detail = await getShader(client, id, body.version, kind);
      if (!detail.mainTs?.trim()) {
        return figmaResponse(502, {
          error: "Figma shader is missing main.ts source.",
          code: "missing_main",
        });
      }
      return figmaResponse(200, detail);
    }

    return figmaResponse(400, { error: `Unknown op: ${op}`, code: "bad_op" });
  } catch (error) {
    const err = error as {
      message?: string;
      code?: string;
      status?: number;
      details?: ToolCallDiagnostics;
    };
    const status =
      typeof err.status === "number" && err.status >= 400 && err.status < 600
        ? err.status
        : 502;
    return figmaResponse(status, {
      error: err.message || String(error),
      code: err.code || "figma_proxy_error",
      ...(err.details ? { details: err.details } : {}),
    });
  }
}
