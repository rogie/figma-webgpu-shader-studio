import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { chromium } from "playwright";

const [baseURL, codesPath] = process.argv.slice(2);
if (!baseURL || !codesPath) throw new Error("Usage: node scripts/smoke-payload-studio.mjs <local-url> <codes.json>");
const { owner, viewer } = JSON.parse(await readFile(codesPath, "utf8"));
const id = "683bc19e-ea4f-4e3a-8445-40fb52cbd082";
const path = `/studio/composer/${id}`;
const api = `/api/studio?id=${id}`;
const args = ["--enable-unsafe-webgpu"];
if (process.platform === "darwin") args.push("--use-angle=metal");
const browser = await chromium.launch({ args });
try {
  const context = await browser.newContext({ baseURL, viewport: { width: 1440, height: 1000 } });
  assert.equal((await context.request.get(`${api}&action=document`)).status(), 404);
  assert.equal((await context.request.get("/api/studio/media?path=archive-0")).status(), 404);
  const viewerUnlock = await context.request.post("/api/archive", { data: { action: "unlock", id, code: viewer } });
  assert.ok([200, 404].includes(viewerUnlock.status()));
  assert.equal((await context.request.get(`${api}&action=document`)).status(), 404);
  assert.equal((await context.request.post("/api/studio", { data: { action: "restore", id, version: "import-6" } })).status(), 404);
  const page = await context.newPage();
  const initialImage = page.waitForResponse((response) => response.ok() && response.url().includes("/api/studio/media?path=archive-"));
  await page.goto(path);
  await page.getByLabel("Splat owner code").fill(owner);
  await page.getByRole("button", { name: "Open editor" }).click();
  await initialImage;
  await page.waitForFunction(() => (document.querySelector("canvas")?.toDataURL().length || 0) > 100_000);
  const read = async (action) => {
    const response = await context.request.get(`${api}&action=${action}`);
    assert.ok(response.ok());
    return response.json();
  };
  const old = await read("document");
  const original = await read("version&version=import-6");
  const size = (row) => row.composition.effects[0].values.splatSize;
  const target = size(old) === 0.75 ? 0.85 : 0.75;
  const openSplat = () => page.locator('fig-button[title="Splat"]').click();
  const sizeInput = page.locator("fig-property").filter({ hasText: /^Splat size/ }).locator("fig-input-number input");
  await openSplat();
  await sizeInput.fill(String(target));
  await sizeInput.press("Enter");
  const manualSave = page.waitForResponse((response) => response.request().method() === "POST" &&
    response.url().endsWith("/api/studio") && response.request().postDataJSON()?.checkpoint === "manual");
  await page.locator('fig-button[aria-label="More shader actions"]:visible').click();
  await page.locator('fig-menu-item[value="save"]:visible').click();
  const saved = await manualSave;
  assert.equal(saved.status(), 200, await saved.text());
  const savedDocument = await saved.json();
  assert.equal(size(savedDocument), target);
  assert.match(savedDocument.thumbnail_path, /^studio-/);
  assert.ok((await context.request.get(`/api/studio/media?path=${encodeURIComponent(savedDocument.thumbnail_path)}`)).ok());
  await page.reload();
  await openSplat();
  await sizeInput.waitFor();
  assert.equal(Number(await sizeInput.inputValue()), target);
  assert.ok((await read("versions")).some((version) => version.checkpoint_kind === "manual" && version.state_revision > old.state_revision));
  const stale = await context.request.post("/api/studio", { data: { action: "restore", id, expected: old.state_revision, version: "import-6" } });
  assert.equal(stale.status(), 409);
  const history = page.locator("#shader-version-select");
  await history.click();
  const imported = page.locator('fig-menu-item.shader-version-menu-item[value="import-6"]');
  await imported.hover();
  await imported.locator('fig-button[aria-label="More actions for Version 6"]').click();
  const restore = page.waitForResponse((response) => response.request().method() === "POST" &&
    response.url().endsWith("/api/studio") && response.request().postDataJSON()?.action === "restore");
  await page.locator('fig-menu-item[value="restore"]:visible').click();
  const restored = await restore;
  assert.equal(restored.status(), 200, await restored.text());
  assert.equal(size(await restored.json()), size(original));
  assert.equal((await read("document")).input_path, original.input_path);
  console.log("Payload editor passed WebGPU rendering, owner access, archived image load, Save, thumbnail upload, reload, stale-write rejection, and Version 6 restore.");
} finally {
  await browser.close();
}
