import { expect, test } from "@playwright/test";

const id = "a3123ec7-ce44-4d00-b0e8-623fa7920611";

test.use({
  launchOptions: {
    args: process.platform === "darwin"
      ? ["--enable-unsafe-webgpu", "--use-angle=metal"]
      : ["--enable-unsafe-webgpu", "--enable-unsafe-swiftshader", "--use-angle=swiftshader"],
  },
});

test("published composition loads WebGPU inside an opaque renderer frame", async ({ page }) => {
  await page.route("**/api/studio?*", async (route) => {
    const query = new URL(route.request().url()).searchParams;
    expect(query.get("action")).toBe("view");
    expect(query.get("id")).toBe(id);
    await route.fulfill({ json: {
      id, name: "Published sample", kind: "composition", is_public: true,
      composition: { fills: [{ id: "paint", type: "image", paint: { type: "solid", color: "#EA8036" } }], effects: [] },
      dependency_snapshots: {},
    } });
  });
  await page.goto(`/composer/${id}/view`);
  await expect(page.getByRole("heading", { name: "Published sample" })).toBeVisible();
  await expect(page.getByRole("status")).toBeHidden({ timeout: 15000 });
  const iframe = page.locator('iframe[title="Shader preview"]');
  await expect(iframe).toHaveAttribute("sandbox", "allow-scripts");
  const renderer = page.frames().find((frame) => frame !== page.mainFrame());
  expect(await renderer.evaluate(() => origin)).toBe("null");
  const noParentDomAccess = await page.evaluate(() => {
    try { return !document.querySelector("iframe").contentDocument; } catch { return true; }
  });
  expect(noParentDomAccess).toBe(true);
  await expect(iframe.contentFrame().locator("canvas")).toBeVisible();
});

test("an unframed renderer refuses to run", async ({ page }) => {
  const failure = page.waitForEvent("pageerror");
  await page.goto("/isolated-renderer.html");
  expect((await failure).message).toMatch(/opaque-origin sandbox/);
});

test("changing a published shader property redraws only its isolated preview", async ({ page }) => {
  await page.route("**/api/studio?*", (route) => route.fulfill({ json: {
    id, name: "Published fill", kind: "fill", is_public: true,
    source: `
      import { defineProperties } from "figma:shaders";
      export default function Fill() {}
      defineProperties(Fill, { amount: { label: "Amount", type: "number", defaultValue: 0.25, min: 0, max: 1 } });
      export function render(device, frame) {
        const encoder = device.createCommandEncoder();
        const pass = encoder.beginRenderPass({ colorAttachments: [{
          view: frame.output.createView(), clearValue: { r: frame.params.amount, g: 0, b: 0.25, a: 1 },
          loadOp: "clear", storeOp: "store",
        }] });
        pass.end();
        device.queue.submit([encoder.finish()]);
      }
    `,
  } }));
  await page.goto(`/shader/${id}/view`);
  await expect(page.getByRole("status")).toBeHidden({ timeout: 15000 });
  await page.getByText("Properties", { exact: true }).click();
  const amount = page.getByRole("spinbutton", { name: "Amount" });
  await expect(amount).toHaveValue("0.25");
  const frame = page.frames().find((candidate) => candidate !== page.mainFrame());
  const first = await frame.locator("canvas").evaluate((canvas) => canvas.toDataURL());
  await amount.fill("0.75");
  await amount.blur();
  await expect.poll(() => frame.locator("canvas").evaluate((canvas) => canvas.toDataURL())).not.toBe(first);
});
