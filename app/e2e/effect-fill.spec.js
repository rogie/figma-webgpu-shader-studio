import { expect, test } from "@playwright/test";

test.use({
  launchOptions: {
    args: ["--enable-unsafe-webgpu", "--enable-unsafe-swiftshader", "--use-angle=swiftshader"],
  },
});

test("an effect fill can switch away from an edited gradient", async ({ page }) => {
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.stack));
  await page.goto("/shader/dither");

  const fill = page.locator("fig-input-fill").first();
  const picker = page.locator(".fig-fill-picker-dialog:visible");
  const fillType = picker.locator(".fig-fill-picker-type");
  await page.getByRole("button", { name: "Add fill", exact: true }).click();
  await page.getByRole("menuitem", { name: "Gradient", exact: true }).click();
  await expect(picker.locator("fig-gradient-editor")).toBeVisible();
  await picker.getByRole("button", { name: "Rotate gradient", exact: true }).click();
  await picker.getByRole("button", { name: "Close fill picker" }).click();
  await expect(fill).toHaveAttribute("aria-label", "Gradient");
  await page.reload();
  await expect(fill).toHaveAttribute("aria-label", "Gradient");

  await fill.locator("fig-swatch").click();
  const gradientEditor = picker.locator("fig-gradient-editor");
  await expect(gradientEditor).toBeVisible();
  expect(await gradientEditor.evaluate((editor) => editor.value.angle)).toBe(180);
  await fillType.click();
  await page.getByRole("option", { name: "Solid", exact: true }).click();
  await picker.getByRole("button", { name: "Close fill picker" }).click();
  await page.addInitScript(() => {
    const requestAdapter = GPU.prototype.requestAdapter;
    const startup = new Promise((resolve) => {
      window.releasePreviewStartup = resolve;
    });
    GPU.prototype.requestAdapter = async function (...args) {
      await startup;
      return requestAdapter.apply(this, args);
    };
  });
  await page.reload();
  await fill.locator("fig-swatch").click();
  await expect(picker.getByRole("button", { name: "Fill type" })).toHaveText("Solid");

  await fillType.click();
  await page.getByRole("option", { name: "Gradient", exact: true }).click();
  await picker.getByRole("button", { name: "Close fill picker" }).click();
  const image = await page.evaluateHandle(() => {
    const data = new DataTransfer();
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><rect width="32" height="32" fill="red"/></svg>';
    data.items.add(new File([svg], "replacement.svg", { type: "image/svg+xml" }));
    return data;
  });
  const stage = page.locator("fig-preview.canvas-stage");
  await expect(stage).toHaveAttribute("aria-busy", "true");
  await stage.dispatchEvent("drop", { dataTransfer: image });
  await page.evaluate(() => window.releasePreviewStartup());
  await expect(fill).toHaveAttribute("aria-label", "Image");
  await expect(page.getByText(/Cannot read properties of undefined.*stops/)).toHaveCount(0);
  expect(errors).toEqual([]);
});
