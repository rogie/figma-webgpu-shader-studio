import { createHash, randomBytes } from "node:crypto";
import { expect, test } from "@playwright/test";
import { fakeFigmaAccounts, startFakeFigmaOAuth } from "../../payload-pilot/test/fake-figma-oauth.mjs";

test("disconnect keeps the browser disconnected when an in-flight Figma request fails after refresh", async ({ page }) => {
  let finishRequest;
  const pending = new Promise((resolve) => { finishRequest = resolve; });
  let calls = 0;
  let connected = true;
  await page.route("**/api/identity", (route) => route.fulfill({
    json: {
      user: {
        id: "245ed469-822c-4c89-91ce-013b686019bc",
        email: "payload-browser-test@figma.com",
        user_metadata: { full_name: "Payload browser fixture" },
      },
      figmaConnected: connected,
      providers: { figma: true, github: false },
      mcpConfigured: true,
      configured: true,
    },
  }));
  await page.route("**/api/studio?**", (route) => route.fulfill({ json: [] }));
  await page.route("**/api/figma-shaders", async (route) => {
    if (route.request().method() === "DELETE") {
      connected = false;
      return route.fulfill({ json: { connected } });
    }
    expect(route.request().postDataJSON()).toEqual({ op: "test" });
    expect(route.request().headers()["x-figma-token"]).toBeUndefined();
    calls += 1;
    await pending;
    return route.fulfill({
      status: 409,
      json: { error: "The Figma connection changed. Try again.", code: "figma_connection_changed" },
    });
  });
  await page.goto("/shader/dither");
  await expect.poll(() => page.evaluate(async () => {
    const state = await import("/src/lib/figmaConnection.js");
    return state.isFigmaConnected();
  })).toBe(true);
  const result = page.evaluate(async () => {
    const figma = await import("/src/services/figmaShaders.js");
    return figma.testFigmaConnection().then(() => "success", (error) => error.code);
  });
  await expect.poll(() => calls).toBe(1);
  await page.evaluate(async () => {
    const figma = await import("/src/services/figmaShaders.js");
    await figma.disconnectFigma();
  });
  finishRequest();
  await expect(result).resolves.toBe("figma_connection_changed");
  expect(await page.evaluate(async () => {
    const state = await import("/src/lib/figmaConnection.js");
    return state.isFigmaConnected();
  })).toBe(false);
});

test("account menu offers configured Figma sign-in and keeps the return path", async ({ page, baseURL }) => {
  const studioOrigin = new URL(baseURL).origin;
  const provider = await startFakeFigmaOAuth({ studioOrigin });
  const callback = new URL("/figma/oauth/callback", studioOrigin).href;
  const state = randomBytes(32).toString("base64url");
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const account = fakeFigmaAccounts[0];
  let requestedReturn;
  let user = null;
  try {
    await page.route("**/api/studio?**", (route) => route.fulfill({ json: [] }));
    await page.route("**/api/identity", (route) => route.fulfill({
      json: {
        user, figmaConnected: false, providers: { figma: true, github: false }, mcpConfigured: true, configured: true,
      },
    }));
    await page.route("**/api/identity/oauth?**", (route) => {
      const request = new URL(route.request().url());
      expect(request.searchParams.get("provider")).toBe("figma");
      expect(request.searchParams.get("intent")).toBe("signin");
      requestedReturn = request.searchParams.get("returnTo");
      expect(requestedReturn).toBe("/?source=auth-test");
      const authorization = new URL(provider.env.FIGMA_SIGNIN_OAUTH_AUTHORIZE_URL);
      authorization.search = new URLSearchParams({
        client_id: provider.env.STUDIO_FIGMA_SIGNIN_OAUTH_CLIENT_ID, redirect_uri: callback, scope: "current_user:read",
        response_type: "code", state, code_challenge: challenge, code_challenge_method: "S256",
      });
      return route.fulfill({ status: 303, headers: { Location: authorization.href }, body: "" });
    });
    await page.route(`${provider.origin}/approve?**`, async (route) => {
      const approval = await fetch(route.request().url(), { redirect: "manual" });
      expect(approval.status).toBe(303);
      const redirected = new URL(approval.headers.get("location"));
      expect(redirected.origin + redirected.pathname).toBe(callback);
      expect(redirected.searchParams.get("state")).toBe(state);
      const response = await fetch(provider.env.FIGMA_SIGNIN_OAUTH_TOKEN_URL, {
        method: "POST",
        headers: {
          Authorization: `Basic ${Buffer.from(`${provider.env.STUDIO_FIGMA_SIGNIN_OAUTH_CLIENT_ID}:${provider.env.STUDIO_FIGMA_SIGNIN_OAUTH_CLIENT_SECRET}`).toString("base64")}`,
        },
        body: new URLSearchParams({
          grant_type: "authorization_code", redirect_uri: callback,
          code: redirected.searchParams.get("code"), code_verifier: verifier,
        }),
      });
      expect(response.status).toBe(200);
      const { access_token } = await response.json();
      const profile = await fetch(`${provider.env.FIGMA_REST_API_URL}/me`, {
        headers: { Authorization: `Bearer ${access_token}` },
      }).then((result) => result.json());
      expect(profile.id).toBe(account.id);
      user = { id: "773b90fb-7864-4cba-acfd-a713b161bf97", email: profile.email, user_metadata: { full_name: profile.handle } };
      return route.fulfill({ status: 303, headers: { Location: new URL(requestedReturn, studioOrigin).href }, body: "" });
    });
    await page.goto("/?source=auth-test");
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    await page.locator('fig-menu-item[value="login"]:visible').click();
    await expect(page.getByRole("button", { name: "Sign in with GitHub" })).toHaveCount(0);
    await page.getByRole("button", { name: "Sign in with Figma" }).click();
    await page.getByRole("link", { name: account.handle }).click();
    await expect(page).toHaveURL(`${studioOrigin}/?source=auth-test`);
    await page.getByRole("button", { name: "Account", exact: true }).click();
    await expect(page.locator('fig-menu-item[value="sign-out"]:visible')).toBeVisible();
  } finally {
    await provider.close();
  }
});
