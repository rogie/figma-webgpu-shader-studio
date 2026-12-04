import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "../../app/node_modules/playwright/index.mjs";
import { startFakeContentApi } from "./fake-content-api.mjs";
import { fakeFigmaAccounts, startFakeFigmaOAuth } from "./fake-figma-oauth.mjs";

const [, , serverArgument, option] = process.argv;
assert.ok(option === undefined || option === "--with-migration", "Expected --with-migration or no option.");
const serverPath = resolve(serverArgument || ".next/standalone/server.js");
const serverDir = dirname(serverPath);
const buildRoot = resolve(serverDir, "../..");
assert.ok(existsSync(serverPath), "Pass the built Next.js standalone server.js.");
assert.ok(existsSync(resolve(serverDir, "public/studio/index.html")), "Copy the built Studio frontend into the standalone public directory.");
for (const directory of [serverDir, ...(option ? [buildRoot] : [])]) {
  for (const dotEnv of [".env", ".env.local", ".env.production", ".env.production.local"]) {
    assert.equal(existsSync(resolve(directory, dotEnv)), false, "Run the fixture on a build without deployment credentials.");
  }
}

async function loopbackPort() {
  const probe = createServer();
  await new Promise((ready, failed) => {
    probe.once("error", failed);
    probe.listen(0, "127.0.0.1", ready);
  });
  const { port } = probe.address();
  await new Promise((ready, failed) => probe.close((error) => error ? failed(error) : ready()));
  return port;
}

const port = await loopbackPort();
const origin = `http://127.0.0.1:${port}`;
const api = "/api/studio";
const assets = "shader-assets";
const secret = randomBytes(32).toString("base64url");
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAJUlEQVR4nGPYcfY3HCnohsMRLnGGQaiBGEXI4oNRwyAM1pEYDwB6GZIQHpeBbwAAAABJRU5ErkJggg==", "base64");
const document = (kind, fields = {}) => ({
  kind, source: kind === "composition" ? "" : "export function render() {}",
  composition: {}, parameter_values: {}, features: {}, dependency_snapshots: {},
  input_path: null, input_name: null, input_mime_type: null,
  ...fields,
});

async function json(response, status = 200) {
  const text = await response.text();
  assert.equal(response.status(), status, `${response.url()} ${text.slice(0, 250)}`);
  return JSON.parse(text);
}

function read(context, action, id, fields = {}) {
  const query = new URLSearchParams({ action, ...fields });
  if (id) query.set("id", id);
  return context.request.get(`${api}?${query}`);
}

function write(context, action, body) {
  return context.request.post(api, { data: { action, ...body } });
}

function create(context, id, row, name) {
  return write(context, "commit", {
    id, create: true, checkpoint: "initial", document: row, metadata: { name, is_public: false },
  });
}

function save(context, head, row, checkpoint = "manual", extra = {}) {
  return write(context, "commit", {
    id: head.id, expected: head.state_revision, checkpoint, document: row, metadata: {}, ...extra,
  });
}

const content = await startFakeContentApi();
let figma;
let server;
let browser;
let serverLog = "";
function runtimeEnvironment() {
  return {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    NODE_ENV: "production",
    HOSTNAME: "127.0.0.1",
    PORT: String(port),
    STUDIO_ORIGIN: origin,
    STUDIO_SECRET: secret,
    ...content.env,
    ...figma.env,
  };
}

function runImporter(directory, operation) {
  const runner = resolve(buildRoot, "node_modules/tsx/dist/cli.mjs");
  const importer = resolve(buildRoot, "scripts/migration/import-payload.ts");
  assert.ok(existsSync(runner) && existsSync(importer), "The migration fixture requires the source project and tsx used to build the standalone app.");
  return new Promise((done, failed) => {
    const child = spawn(process.execPath, [runner, importer, directory, ...(operation ? [operation] : [])], {
      cwd: buildRoot,
      env: { ...runtimeEnvironment(), FIGMA_INFRA_ENV: "staging", FIGMA_PROJECT_ID: randomUUID() },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk) => { stdout += chunk; });
    child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
    child.on("error", failed);
    child.on("close", (code) => code === 0 ? done(stdout) : failed(new Error(stderr.trim() || stdout.trim())));
  });
}

async function verifyMigration() {
  const directory = await mkdtemp(join(tmpdir(), "shader-studio-runtime-import-"));
  try {
    const ownerId = randomUUID();
    const id = randomUUID();
    const checkpointId = randomUUID();
    const digest = createHash("sha256").update(png).digest("hex");
    const path = `${ownerId}/${id}/assets/migrated-${digest}.png`;
    const row = document("composition", {
      id, owner_id: ownerId, name: "Imported runtime fixture", state_revision: 11, versioned_state_revision: 11,
      composition: {
        fills: [{ id: "import", type: "image", enabled: true, paint: { type: "image", image: { assetPath: path } } }],
        effects: [],
      },
      input_path: path, input_name: "migrated.png", input_mime_type: "image/png",
      is_public: false, created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-02T00:00:00Z",
    });
    const { id: subject, email } = fakeFigmaAccounts[0];
    const manifest = {
      version: 1, owners: [ownerId], identities: [{ id: ownerId, provider: "figma", subject, email }],
      profiles: [{ id: ownerId, handle: "legacy-fixture", display_name: "Migrated fixture profile", avatar_url: null }],
      shaders: [row],
      versions: [{
        ...row, id: checkpointId, shader_id: id, version_number: 7, checkpoint_kind: "manual", snapshot_schema_version: 2,
      }],
      assets: [{ bucket: assets, path, mime: "image/png", sha256: digest, size: png.length }],
      builtPlans: [],
    };
    await mkdir(join(directory, "files"));
    await Promise.all([
      writeFile(join(directory, "manifest.json"), JSON.stringify(manifest)),
      writeFile(join(directory, "files", digest), png),
    ]);
    const before = content.documentCount;
    assert.match(await runImporter(directory), /Validated 1 owners, 1 profiles, 1 items, 1 versions, and 1 assets/);
    assert.equal(content.documentCount, before);
    assert.match(await runImporter(directory, "--apply"), /Imported and verified/);
    assert.match(await runImporter(directory, "--verify"), /Verified 1 owners/);
    const afterFirst = content.documentCount;
    assert.ok(afterFirst > before);
    assert.match(await runImporter(directory, "--apply"), /Imported and verified/);
    assert.equal(content.documentCount, afterFirst);
    return { ownerId, id, checkpointId, path };
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

async function startStudio() {
  server = spawn(process.execPath, [serverPath], {
    cwd: serverDir,
    env: runtimeEnvironment(),
    stdio: ["ignore", "pipe", "pipe"],
  });
  for (const output of [server.stdout, server.stderr]) {
    output.setEncoding("utf8").on("data", (chunk) => { serverLog = (serverLog + chunk).slice(-16000); });
  }
  for (let attempt = 0; attempt < 60; attempt++) {
    if (server.exitCode !== null) throw new Error("The standalone Studio server stopped.");
    try {
      const response = await fetch(`${origin}/api/identity`);
      if (response.ok && (await response.json()).providers.figma) return;
    } catch {
      // Next.js is still starting.
    }
    await delay(100);
  }
  throw new Error("The standalone Studio server did not respond to the identity probe.");
}

async function stopStudio() {
  if (!server || server.exitCode !== null || server.signalCode !== null) return;
  await new Promise((done) => {
    server.once("exit", done);
    server.kill("SIGTERM");
  });
}

async function login(page, account, { fromMenu = false } = {}) {
  const returnPath = fromMenu ? "/studio/shader/dither" : "/studio/";
  if (fromMenu) {
    await page.goto(returnPath);
    await page.getByRole("button", { name: "Sign in", exact: true }).first().click();
    await page.getByRole("button", { name: "Sign in with Figma", exact: true }).click();
  } else {
    await page.goto("/api/identity/oauth?provider=figma&intent=signin&returnTo=%2Fstudio%2F");
  }
  await page.getByRole("link", { name: account.handle, exact: true }).click();
  await page.waitForURL((url) => url.origin === origin && url.pathname.replace(/\/$/, "") === returnPath.replace(/\/$/, ""));
  return json(await page.context().request.get("/api/identity"));
}

try {
  figma = await startFakeFigmaOAuth({ studioOrigin: origin });
  const imported = option ? await verifyMigration() : null;
  await startStudio();
  const args = ["--enable-unsafe-webgpu"];
  if (process.platform === "darwin") args.push("--use-angle=metal");
  browser = await chromium.launch({ args });
  const contextOptions = { baseURL: origin, viewport: { width: 1440, height: 950 } };
  const ownerContext = await browser.newContext(contextOptions);
  const viewerContext = await browser.newContext(contextOptions);
  const deniedContext = await browser.newContext(contextOptions);
  for (const context of [ownerContext, viewerContext, deniedContext]) {
    context.setDefaultTimeout(12_000);
    await context.route("**/*", (route) => {
      const url = new URL(route.request().url());
      return [origin, figma.origin].includes(url.origin) ? route.continue() : route.abort();
    });
  }

  const page = await ownerContext.newPage();
  const viewer = await viewerContext.newPage();
  const ownerSession = await login(page, fakeFigmaAccounts[0], { fromMenu: true });
  const viewerSession = await login(viewer, fakeFigmaAccounts[1]);
  const denied = await deniedContext.newPage();
  const deniedSession = await login(denied, fakeFigmaAccounts[2]);
  assert.equal(deniedSession.user, null);
  const owner = ownerSession.user;
  assert.equal(owner.email, fakeFigmaAccounts[0].email);
  assert.equal(viewerSession.user.email, fakeFigmaAccounts[1].email);
  assert.notEqual(owner.id, viewerSession.user.id);
  assert.ok((await ownerContext.cookies()).some(({ name, httpOnly, sameSite }) =>
    name === "shader-studio-session" && httpOnly && sameSite === "Lax"));
  if (imported) {
    assert.equal(owner.id, imported.ownerId);
    assert.equal((await json(await read(ownerContext, "document", imported.id))).input_path, imported.path);
    assert.equal((await json(await read(ownerContext, "version", imported.id, { version: imported.checkpointId }))).version_number, 7);
    assert.equal((await read(viewerContext, "document", imported.id)).status(), 404);
    const migrated = await ownerContext.request.get(`${api}/media?${new URLSearchParams({ path: imported.path, bucket: assets })}`);
    assert.equal(migrated.status(), 200);
    assert.ok((await migrated.body()).equals(png));
  }

  const figmaShaders = "/api/figma-shaders";
  function figmaOperation(context, data) { return context.request.post(figmaShaders, { data }); }
  assert.equal((await figmaOperation(deniedContext, { op: "list" })).status(), 401);
  assert.equal((await figmaOperation(ownerContext, { op: "list" })).status(), 401);
  await page.goto("/api/identity/oauth?provider=figma&intent=connect&returnTo=%2Fstudio%2Fshader%2Fdither");
  await page.getByRole("link", { name: fakeFigmaAccounts[0].handle, exact: true }).click();
  await page.waitForURL(`${origin}/studio/shader/dither`);
  assert.equal((await json(await ownerContext.request.get("/api/identity"))).figmaConnected, true);
  assert.equal((await json(await viewerContext.request.get("/api/identity"))).figmaConnected, false);
  assert.equal((await json(await figmaOperation(ownerContext, { op: "plans" }))).plans[0].key, "team::101");
  const listed = await json(await figmaOperation(ownerContext, { op: "list", kind: "effect" }));
  assert.ok(listed.items.some(({ id }) => id === "fixture-shader"));
  const detail = await json(await figmaOperation(ownerContext, { op: "get", id: "fixture-shader", kind: "effect" }));
  assert.match(detail.mainTs, /fixture = true/);
  const newFigmaShader = await json(await figmaOperation(ownerContext, {
    op: "create", kind: "effect", planKey: "team::101", name: "Test effect", description: "Fixture",
  }));
  assert.equal(newFigmaShader.id, "fixture-created");
  const updatedFigmaShader = await json(await figmaOperation(ownerContext, {
    op: "update", kind: "effect", id: "fixture-shader", mainTs: "export function render() {}",
    commitMessage: "Test update",
  }));
  assert.equal(updatedFigmaShader.version, "fixture-version");
  assert.ok(figma.calls.filter(({ name }) => name).every(({ account }) => account === fakeFigmaAccounts[0].id));

  // Exercise the full editor's existing create and save UI without mocking browser requests.
  await page.goto("/studio/shader/dither");
  const createRequest = page.waitForResponse((response) => response.url().endsWith(api) &&
    response.request().method() === "POST" && response.request().postDataJSON()?.create === true);
  await page.getByRole("button", { name: "Add", exact: true }).click();
  await page.locator('fig-menu-item[value="composition"]:visible').click();
  const first = await json(await createRequest);
  assert.equal(first.kind, "composition");
  assert.equal(first.owner_id, owner.id);
  await page.waitForURL(`**/studio/composer/${first.id}`);
  const title = "Runtime fixture composition";
  await page.locator("fig-input-text.shader-name:visible").click();
  await page.locator("fig-input-text.shader-name:visible input").fill(title);
  await page.locator("fig-input-text.shader-name:visible input").press("Enter");
  const manual = page.waitForResponse((response) => response.url().endsWith(api) &&
    response.request().method() === "POST" && response.request().postDataJSON()?.checkpoint === "manual");
  await page.locator('fig-button[aria-label="More shader actions"]:visible').click();
  await page.locator('fig-menu-item[value="save"]:visible').click();
  const initialSave = await json(await manual);
  assert.equal(initialSave.name, title);

  const fillId = randomUUID();
  const effectId = randomUUID();
  const viewerFillId = randomUUID();
  const fill = await json(await create(ownerContext, fillId, document("fill"), "Runtime fixture fill"));
  assert.equal(fill.kind, "fill");
  const grain = await readFile(new URL("../../grain.ts", import.meta.url), "utf8");
  assert.equal((await json(await create(ownerContext, effectId, document("effect", { source: grain }), "Runtime fixture effect"))).kind, "effect");
  const figmaEditor = await ownerContext.newPage();
  await figmaEditor.goto(`/studio/shader/${effectId}`);
  await figmaEditor.getByRole("button", { name: "More shader actions", exact: true }).click();
  await figmaEditor.getByRole("menuitem", { name: "Create shader effect", exact: true }).click();
  const scaffoldLink = figmaEditor.waitForResponse((response) => {
    const request = response.request();
    return response.url().endsWith(api) && request.method() === "POST" &&
      request.postDataJSON()?.metadata?.figma_shader_version === newFigmaShader.version;
  });
  await figmaEditor.locator('dialog[title="Create shader in Figma"]').getByRole("button", { name: "Create", exact: true }).click();
  assert.equal((await json(await scaffoldLink)).figma_shader_id, newFigmaShader.id);
  await figmaEditor.getByText("Shader effect created in Figma", { exact: true }).waitFor();
  const linked = await json(await read(ownerContext, "document", effectId));
  assert.equal(linked.figma_shader_id, newFigmaShader.id);
  assert.equal(linked.figma_shader_version, updatedFigmaShader.version);
  await figmaEditor.close();
  assert.equal((await json(await create(viewerContext, viewerFillId, document("fill"), "Viewer private fill"))).owner_id, viewerSession.user.id);
  const ownerLibrary = await json(await read(ownerContext, "library"));
  const viewerLibrary = await json(await read(viewerContext, "library"));
  assert.deepEqual(new Set(ownerLibrary.map(({ id }) => id)), new Set([first.id, fillId, effectId, ...(imported ? [imported.id] : [])]));
  assert.deepEqual(viewerLibrary.map(({ id }) => id), [viewerFillId]);
  assert.equal((await read(viewerContext, "document", first.id)).status(), 404);
  assert.equal((await read(viewerContext, "versions", first.id)).status(), 404);
  assert.equal((await read(viewerContext, "view", first.id)).status(), 404);
  assert.equal((await write(viewerContext, "commit", { id: first.id, create: false, expected: initialSave.state_revision })).status(), 404);

  const markdown = "# Runtime plan\n\n- Save the applied edit.";
  const revision = createHash("sha256").update(markdown).digest("hex");
  const plan = `${api}/plan?${new URLSearchParams({ ownerId: owner.id, id: fillId })}`;
  assert.equal((await ownerContext.request.put(plan, { data: markdown, headers: { "Content-Type": "text/markdown" } })).status(), 200);
  assert.equal(await (await ownerContext.request.get(plan)).text(), markdown);
  assert.equal((await viewerContext.request.get(plan)).status(), 404);
  const claim = await json(await write(ownerContext, "plan-claim", { id: fillId, revision }));
  assert.equal(claim.status, "claimed");
  assert.equal((await json(await write(ownerContext, "plan-claim", { id: fillId, revision }))).status, "building");
  assert.equal((await write(viewerContext, "plan-claim", { id: fillId, revision })).status(), 404);
  const built = await json(await save(ownerContext, fill, document("fill", {
    source: "export function render() { /* applied plan */ }",
  }), "agent", { planBuild: { revision, leaseId: claim.leaseId } }));
  assert.ok(built.state_revision > fill.state_revision);
  assert.equal(await json(await read(ownerContext, "plan-status", fillId, { revision })), "built");
  assert.ok((await json(await read(ownerContext, "versions", fillId))).some(({ checkpoint_kind }) => checkpoint_kind === "agent"));

  const profile = await json(await write(ownerContext, "profile-save", {
    id: owner.id, displayName: "Fixture Studio Author", handle: "runtime-fixture",
  }));
  assert.equal(profile.handle, "runtime-fixture");
  assert.equal((await json(await read(viewerContext, "profile-handle", undefined, { handle: profile.handle }))).id, owner.id);
  assert.deepEqual(await json(await read(viewerContext, "profile-counts", owner.id, { includePrivate: "true" })), {
    compositions: 0, effects: 0, fills: 0,
  });

  const upload = new URLSearchParams({ ownerId: owner.id, id: first.id, bucket: assets, fileName: "fixture.png", role: "input" });
  const uploadResponse = await ownerContext.request.post(`${api}/media?${upload}`, {
    headers: { "Content-Type": "image/png" }, data: png,
  });
  const { path } = await json(uploadResponse);
  assert.ok(path.endsWith(createHash("sha256").update(png).digest("hex") + ".png"));
  const media = `${api}/media?${new URLSearchParams({ path, bucket: assets })}`;
  const privateMedia = await ownerContext.request.get(media);
  assert.equal(privateMedia.status(), 200);
  assert.ok((await privateMedia.body()).equals(png));
  const prefix = await ownerContext.request.get(media, { headers: { Range: "bytes=0-7" } });
  assert.equal(prefix.status(), 206);
  assert.equal(prefix.headers()["content-range"], `bytes 0-7/${png.length}`);
  assert.ok((await prefix.body()).equals(png.subarray(0, 8)));
  assert.equal((await viewerContext.request.get(media)).status(), 404);

  const image = document("composition", {
    input_path: path, input_mime_type: "image/png", input_name: "fixture.png",
    composition: {
      fills: [{ id: "picture", type: "image", shaderId: null, enabled: true, paint: { type: "image", image: { assetPath: path } } }],
      effects: [{ id: "grain", shaderId: `cloud:${effectId}`, enabled: true, values: {} }],
    },
  });
  const saved = await json(await save(ownerContext, initialSave, image));
  const versions = await json(await read(ownerContext, "versions", first.id));
  const mediaVersion = versions.find((version) => version.state_revision === saved.state_revision);
  assert.ok(mediaVersion);
  assert.equal((await save(ownerContext, saved, image, "publish")).status(), 422);
  const publicCopy = await json(await save(ownerContext, saved, image, "publish", { publishDependencies: [effectId] }));
  assert.equal(publicCopy.is_public, true);
  const sharedMedia = await viewerContext.request.get(`${media}&id=${first.id}`);
  assert.equal(sharedMedia.status(), 200);
  assert.ok((await sharedMedia.body()).equals(png));
  assert.equal((await viewerContext.request.get(`${media}&id=${viewerFillId}`)).status(), 404);
  const drawn = await json(await read(viewerContext, "view", first.id));
  assert.equal(drawn.input_path, path);
  assert.equal(drawn.name, title);
  assert.equal(drawn.dependency_snapshots[`cloud:${effectId}`].source, grain);
  assert.equal((await json(await read(viewerContext, "profile-counts", owner.id))).compositions, 1);
  assert.equal((await json(await read(viewerContext, "profile-shaders", owner.id))).total, 2);

  await viewer.goto(`/studio/composer/${first.id}/view`);
  await viewer.getByText(title, { exact: true }).first().waitFor();
  assert.equal(await viewer.locator('fig-menu-item[value="save"]:visible').count(), 0);
  const iframe = viewer.locator('iframe[title="Shader preview"]');
  assert.equal(await iframe.getAttribute("sandbox"), "allow-scripts");
  const renderFrame = await (await iframe.elementHandle()).contentFrame();
  const frameAccess = await renderFrame.evaluate(() => {
    let hasStorage = false;
    try { hasStorage = Boolean(window.localStorage); } catch {}
    return { origin: window.origin, hasStorage };
  });
  assert.deepEqual(frameAccess, { origin: "null", hasStorage: false });
  await viewer.waitForFunction(() => {
    const status = document.querySelector(".shared-preview-page main [role=status]");
    return status && (status.hidden || status.textContent !== "Loading shader…");
  });
  const previewStatus = viewer.locator(".shared-preview-page main [role=status]");
  assert.equal(await previewStatus.isHidden(), true, await previewStatus.textContent());
  const next = await json(await save(ownerContext, publicCopy, document("composition", {
    composition: { fills: [], effects: [] },
  })));
  assert.equal((await json(await read(viewerContext, "view", first.id))).input_path, path);
  assert.equal((await save(ownerContext, saved, image)).status(), 409);
  const restored = await json(await write(ownerContext, "restore", {
    id: first.id, expected: next.state_revision, version: mediaVersion.id,
  }));
  assert.equal(restored.input_path, path);
  assert.ok((await json(await read(ownerContext, "versions", first.id))).some(({ restored_from_version_id }) =>
    restored_from_version_id === mediaVersion.id));

  // Starting a fresh Next.js process against the same fixture checks persisted sessions and documents.
  await stopStudio();
  await startStudio();
  assert.equal((await json(await ownerContext.request.get("/api/identity"))).user.id, owner.id);
  assert.equal((await json(await ownerContext.request.get("/api/identity"))).figmaConnected, true);
  assert.equal(await json(await read(ownerContext, "plan-status", fillId, { revision })), "built");
  assert.equal((await json(await ownerContext.request.delete(figmaShaders))).connected, false);
  assert.equal((await figmaOperation(ownerContext, { op: "list" })).status(), 401);
  assert.equal((await json(await read(ownerContext, "document", first.id))).input_path, path);
  assert.equal((await json(await read(viewerContext, "view", first.id))).input_path, path);
  assert.equal((await json(await ownerContext.request.delete("/api/identity"))).user, null);
  assert.equal((await read(ownerContext, "versions", first.id)).status(), 404);
  console.log("Verified Studio sign-in, Figma MCP publishing and link persistence, distinct libraries, profiles, plans, editor save, shared media and isolated shader rendering, version restore, and a server restart.");
} catch (error) {
  console.error(serverLog);
  throw error;
} finally {
  await browser?.close();
  await stopStudio();
  await figma?.close();
  await content.close();
}
