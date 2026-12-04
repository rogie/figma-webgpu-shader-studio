import { expect, test } from "@playwright/test";

test.use({
  launchOptions: {
    args: process.platform === "darwin"
      ? ["--enable-unsafe-webgpu", "--use-angle=metal"]
      : ["--enable-unsafe-webgpu", "--enable-unsafe-swiftshader", "--use-angle=swiftshader"],
  },
});

test("preview settings sits to the right of zoom and keeps canvas controls interactive", async ({ page }) => {
  await page.setViewportSize({ width: 980, height: 989 });
  await page.addInitScript(() => {
    localStorage.setItem("figma-shader-studio:canvas-color", "#FFFFFF80");
  });
  await page.goto("/shader/dither");

  const toolbar = page.locator(".preview-tools-performance");
  await expect(toolbar).toHaveAttribute("auto-select", "false");
  const trigger = toolbar.getByRole("button", { name: "Preview settings", exact: true });
  const divider = toolbar.locator('fig-separator[direction="vertical"]');
  const zoom = toolbar.getByRole("button", { name: "Zoom 100%", exact: true });
  await expect(zoom).toBeVisible();
  await expect(divider).toBeVisible();
  await expect(trigger).toBeVisible();
  const [settingsBox, dividerBox, zoomBox] = await Promise.all(
    [trigger, divider, zoom].map((control) => control.boundingBox()),
  );
  expect(zoomBox.x + zoomBox.width).toBeLessThanOrEqual(dividerBox.x);
  expect(dividerBox.x + dividerBox.width).toBeLessThanOrEqual(settingsBox.x);
  const settingsCenter = settingsBox.y + settingsBox.height / 2;
  const zoomCenter = zoomBox.y + zoomBox.height / 2;
  expect(Math.abs(settingsCenter - zoomCenter)).toBeLessThan(1);

  await zoom.click();
  await expect(page.getByRole("option", { name: "100%", exact: true })).toBeVisible();
  await page.keyboard.press("Escape");

  const popup = page.getByRole("dialog", { name: "Preview settings", exact: true });
  await trigger.click();
  await expect(popup).toBeVisible();
  await expect(trigger).toHaveAttribute("aria-expanded", "true");
  await expect(toolbar).not.toHaveAttribute("value");
  await expect(popup).toHaveCSS("width", "240px");
  for (const row of await popup.locator("fig-property").all()) {
    await expect(row).toHaveAttribute("ratio", "1:2");
  }

  const handles = popup.getByRole("switch", { name: "Handles", exact: true });
  await expect(handles).toBeChecked();
  await handles.click();
  await expect(handles).not.toBeChecked();

  const color = popup.getByRole("textbox", { name: "Canvas color hex color" });
  const opacity = popup.getByRole("spinbutton", { name: "Canvas color opacity" });
  await expect(opacity).toHaveValue("50%");
  await color.fill("12AB34");
  await opacity.fill("25");
  await opacity.press("Tab");
  await expect.poll(() => page.evaluate(() =>
    localStorage.getItem("figma-shader-studio:canvas-color"),
  )).toBe("#12AB3440");

  await trigger.click();
  await expect(popup).toBeHidden();
  await trigger.click();
  await expect(handles).not.toBeChecked();
});
