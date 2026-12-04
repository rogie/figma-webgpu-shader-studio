import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium, webkit } from 'playwright';
import sharp from 'sharp';

const [base, codesPath] = process.argv.slice(2);
if (!base || !codesPath) throw new Error('Usage: node scripts/smoke-payload-pilot.mjs <local-url> <codes.json>');
const id = '683bc19e-ea4f-4e3a-8445-40fb52cbd082';
const { owner } = JSON.parse(await readFile(codesPath, 'utf8'));
const engine = process.env.PAYLOAD_PILOT_WEBKIT === '1' ? 'WebKit' : 'Chrome';
const browser = engine === 'WebKit'
  ? await webkit.launch()
  : await chromium.launch({ channel: 'chrome', args: ['--enable-unsafe-webgpu'] });
const context = await browser.newContext({ baseURL: base, viewport: { width: 850, height: 950 } });
const archiveUrl = `/api/archive?id=${id}`;
const page = await context.newPage();
let initial;
let cookie;
let failure;
try {
  assert.equal((await context.request.get(`/api/archive/render?id=${id}`)).status(), 404);
  const unlock = await context.request.post(archiveUrl, { data: { action: 'unlock', id, code: owner } });
  assert.equal(unlock.status(), 200);
  initial = await unlock.json();
  cookie = unlock.headers()['set-cookie']?.split(';')[0];
  assert.ok(cookie);
  await page.goto(`/imported/${id}`);
  const preview = page.getByRole('region', { name: 'Shader Studio WebGPU preview' });
  async function frame() {
    await preview.getByRole('status').waitFor();
    await page.waitForFunction(() => document.querySelector('[data-render-state]')?.dataset.renderState !== 'loading');
    assert.equal(await preview.getAttribute('data-render-state'), 'ready', await preview.getByRole('status').innerText());
    const image = preview.getByRole('img', { name: 'Splat WebGPU render' });
    await image.waitFor();
    const png = Buffer.from(await image.evaluate(async (el) => Array.from(new Uint8Array(await (await fetch(el.src)).arrayBuffer()))));
    const { channels } = await sharp(png).stats();
    assert.ok(channels.slice(0, 3).some((channel) => channel.stdev > 2), 'Shader canvas did not render varied pixels.');
    return png;
  }

  if (initial.version !== 'current') await page.getByRole('button', { name: 'Back to original saved composition' }).click();
  await page.getByRole('heading', { name: 'Original saved composition' }).waitFor();
  const original = await frame();
  assert.match(await preview.innerText(), /sample image in place/);

  const media = page.waitForResponse((res) => res.ok() && res.url().includes('/api/archive/media/') && res.url().includes('snapshot=6'));
  await page.getByRole('button', { name: 'Restore version 6' }).click();
  await page.getByRole('heading', { name: 'Version 6', exact: true }).waitFor();
  const historical = await frame();
  await media;
  assert.match(await preview.innerText(), /Version 6 did not pin its own shader/);
  assert.notDeepEqual(original, historical);
  console.log(`${engine} WebGPU rendered both snapshots. Version 6 fetched its Payload image.`);

  const before = await (await context.request.get(archiveUrl)).json();
  const size = before.graph.effects[0].values.splatSize;
  await page.getByLabel('Splat size').fill('0.65');
  await page.getByRole('button', { name: 'Save staging edit' }).click();
  await page.getByRole('heading', { name: /^Staging edit / }).waitFor();
  const edit = await (await context.request.get(archiveUrl)).json();
  assert.equal(edit.revision, before.revision + 1);
  assert.equal(edit.graph.effects[0].values.splatSize, 0.65);
  assert.notDeepEqual(await frame(), historical);
  await page.getByRole('button', { name: 'Restore version 6' }).click();
  await page.getByRole('heading', { name: 'Version 6', exact: true }).waitFor();
  const restored = await (await context.request.get(archiveUrl)).json();
  assert.equal(restored.graph.effects[0].values.splatSize, size);
  assert.deepEqual(restored.history, before.history);
  await frame();
  await page.getByRole('button', { name: `Restore staging edit ${edit.version.slice(5)}` }).click();
  await page.getByRole('heading', { name: /^Staging edit / }).waitFor();
  assert.equal((await (await context.request.get(archiveUrl)).json()).graph.effects[0].values.splatSize, 0.65);
  console.log('Editor save persisted, rendered different pixels, and restored both the source checkpoint and new staging revision.');
} catch (error) {
  failure = error;
  throw error;
} finally {
  try {
    if (initial && cookie) {
      const url = new URL(archiveUrl, base);
      const response = await fetch(url, { headers: { cookie } });
      assert.equal(response.status, 200, 'Could not check the active snapshot after the test.');
      const current = await response.json();
      if (current.version !== initial.version) {
        const reset = await fetch(url, { method: 'POST', headers: { cookie, 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'restore', id, revision: current.revision, version: initial.version }) });
        assert.equal(reset.status, 200, 'Could not restore the initial active snapshot.');
      }
    }
  } catch (error) {
    if (!failure) throw error;
    console.error(error);
  } finally {
    await browser.close();
  }
}
