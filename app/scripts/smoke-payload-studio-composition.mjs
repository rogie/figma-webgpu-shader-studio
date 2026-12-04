import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { chromium } from "playwright";
import sharp from "sharp";

const [baseURL, codesPath] = process.argv.slice(2);
if (!baseURL || !codesPath) throw new Error("Usage: node scripts/smoke-payload-studio-composition.mjs <local-url> <codes.json>");
const { owner } = JSON.parse(await readFile(codesPath, "utf8"));
const args = ["--enable-unsafe-webgpu"];
if (process.platform === "darwin") args.push("--use-angle=metal");
const browser = await chromium.launch({ args });
const viewport = { width: 1440, height: 960 };

async function fixture(background, foreground) {
  return sharp({
    create: { width: 480, height: 320, channels: 3, background },
  }).composite([{
    input: Buffer.from(`<svg width="480" height="320"><circle cx="240" cy="160" r="92" fill="${foreground}"/></svg>`),
  }]).png().toBuffer();
}

async function checked(response) {
  assert.equal(response.status(), 200, `${response.url()} ${await response.text()}`);
  return response.json();
}

async function checkMedia(response, expected) {
  assert.equal(response.status(), 200, response.url());
  assert.ok((await response.body()).equals(expected), "Published image bytes changed.");
}

try {
  const editor = await browser.newContext({ baseURL, viewport, permissions: ["clipboard-read", "clipboard-write"] });
  const viewer = await browser.newContext({ baseURL, viewport });
  const page = await editor.newPage();
  const view = await viewer.newPage();
  await page.goto("/studio/");
  assert.equal(new URL(page.url()).origin, new URL(baseURL).origin);
  await page.getByLabel("Splat owner code").fill(owner);
  await page.getByRole("button", { name: "Open editor" }).click();

  let id;
  function write(action, checkpoint) {
    return page.waitForResponse((response) => {
      if (!response.url().endsWith("/api/studio") || response.request().method() !== "POST") return false;
      const request = response.request().postDataJSON();
      return request?.action === action && (!id || request.id === id) && (!checkpoint || request.checkpoint === checkpoint);
    });
  }
  async function menuItem(name) {
    await page.locator('fig-button[aria-label="More shader actions"]:visible').click();
    await page.locator(`fig-menu-item[value="${name}"]:visible`).click();
  }
  async function publish() {
    const pending = write("commit", "publish");
    await menuItem("publish");
    await page.locator(".publish-popup").getByText(/^Publish(?: update)?$/).last().click();
    return checked(await pending);
  }
  async function save() {
    const pending = write("commit", "manual");
    await menuItem("save");
    return checked(await pending);
  }
  async function loadImage(name, buffer) {
    const canvas = page.locator("canvas:visible").first();
    const previous = await canvas.evaluate((element) => element.toDataURL());
    await page.locator('input[type="file"][accept^="image/"]').setInputFiles({ name, mimeType: "image/png", buffer });
    await page.waitForFunction((original) => {
      const canvas = document.querySelector("canvas");
      const current = canvas?.toDataURL() || "";
      return current.length > 3000 && current !== original;
    }, previous);
  }

  const create = write("commit", "initial");
  await page.locator('fig-button[aria-label="Add composition"]').click({ force: true });
  const created = await checked(await create);
  id = created.id;
  const api = `/api/studio?id=${id}`;
  const expectedView = new URL(`/studio/composer/${id}/view`, baseURL).href;
  await page.waitForURL(`**/studio/composer/${id}`);
  assert.equal((await viewer.request.get(`${api}&action=view`)).status(), 404);
  assert.equal((await viewer.request.get(`${api}&action=document`)).status(), 404);
  const title = "Payload Save, Share & Restore Test";
  await page.locator("fig-input-text.shader-name:visible").click();
  const nameInput = page.locator("fig-input-text.shader-name:visible input");
  await nameInput.fill(title);
  await nameInput.press("Enter");

  const first = await fixture("#07384B", "#FFC169");
  const second = await fixture("#3C155C", "#AAFFC7");
  await loadImage("blue-gold.png", first);
  const savedFirst = await save();
  assert.equal(savedFirst.name, title);
  assert.match(savedFirst.input_path, /^studio-/);
  const firstVersion = (await checked(await editor.request.get(`${api}&action=versions`)))
    .find((version) => version.checkpoint_kind === "manual" && version.state_revision === savedFirst.state_revision);
  assert.ok(firstVersion);
  const published = await publish();
  assert.equal(published.is_public, true);
  await menuItem("share");
  await page.waitForFunction(async (expected) => (await navigator.clipboard.readText()) === expected, expectedView);

  const firstMedia = `/api/studio/media?${new URLSearchParams({ path: savedFirst.input_path, id })}`;
  const privateMedia = `/api/studio/media?${new URLSearchParams({ path: savedFirst.input_path })}`;
  assert.equal((await viewer.request.get(privateMedia)).status(), 404);
  await checkMedia(await viewer.request.get(firstMedia), first);
  const viewerImage = view.waitForResponse((response) => response.ok() && response.url().endsWith(firstMedia));
  await view.goto(expectedView);
  await viewerImage;
  await view.waitForFunction(() => (document.querySelector("canvas")?.toDataURL().length || 0) > 3000);
  assert.equal(await view.getByLabel("Splat owner code").count(), 0);
  assert.equal((await viewer.request.get(`${api}&action=versions`)).status(), 404);
  assert.equal((await viewer.request.post("/api/studio", {
    data: { action: "restore", id, expected: published.state_revision, version: firstVersion.id },
  })).status(), 404);

  await loadImage("purple-mint.png", second);
  const savedSecond = await save();
  assert.notEqual(savedSecond.input_path, savedFirst.input_path);
  const secondMedia = `/api/studio/media?${new URLSearchParams({ path: savedSecond.input_path, id })}`;
  assert.equal((await viewer.request.get(secondMedia)).status(), 404);
  assert.equal((await checked(await viewer.request.get(`${api}&action=view`))).input_path, savedFirst.input_path);
  await page.reload();
  await page.waitForFunction((name) => document.querySelector("fig-input-text.shader-name input")?.value === name, title);
  const reopened = await checked(await editor.request.get(`${api}&action=document`));
  assert.equal(reopened.input_path, savedSecond.input_path);
  assert.equal((await publish()).input_path, savedSecond.input_path);
  await checkMedia(await viewer.request.get(secondMedia), second);
  assert.equal((await viewer.request.get(firstMedia)).status(), 404);

  await page.locator("#shader-version-select").click();
  const checkpoint = page.locator(`fig-menu-item.shader-version-menu-item[value="${firstVersion.id}"]`);
  await checkpoint.hover();
  await checkpoint.getByLabel(`More actions for Version ${firstVersion.version_number}`).click();
  const restore = write("restore");
  await page.locator('fig-menu-item[value="restore"]:visible').click();
  const restored = await checked(await restore);
  assert.equal(restored.input_path, savedFirst.input_path);
  assert.equal((await checked(await viewer.request.get(`${api}&action=view`))).input_path, savedSecond.input_path);
  const history = await checked(await editor.request.get(`${api}&action=versions`));
  assert.ok(history.some((version) => version.restored_from_version_id === firstVersion.id));
  assert.ok(history.some((version) => version.state_revision === savedSecond.state_revision));

  // The share can be republished without creating a different URL.
  await publish();
  assert.equal((await checked(await viewer.request.get(`${api}&action=view`))).input_path, savedFirst.input_path);
  await checkMedia(await viewer.request.get(firstMedia), first);
  const library = await checked(await editor.request.get("/api/studio?action=library"));
  assert.ok(library.some((item) => item.id === id && item.name === title));
  console.log(JSON.stringify({ id, name: title, restoredVersion: firstVersion.version_number }));
} finally {
  await browser.close();
}
