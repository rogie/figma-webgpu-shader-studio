import { expect, test } from "@playwright/test";

const settingsDialog = ".settings-popup:not(.publish-popup)";

async function openSettings(page, accountName) {
  await page.getByRole("button", { name: accountName, exact: true }).click();
  await page.getByRole("menuitem", { name: "Settings", exact: true }).click();
  await expect(page.locator(settingsDialog)).toBeVisible();
}

test("a new Figma account can save an API key before creating a profile", async ({ page }) => {
  const name = "Settings Tester";
  const id = "ec1abdc6-dd2d-4709-9ff6-4793293250f0";
  const profileWrites = [];
  await page.route("**/api/identity", (route) => route.fulfill({ json: {
    user: { id, email: "settings-test@figma.com", user_metadata: { full_name: name } },
    providers: { figma: true },
  } }));
  await page.route(/\/api\/studio(?:\?|$)/, async (route) => {
    const request = route.request();
    if (request.method() === "POST") {
      const data = request.postDataJSON();
      profileWrites.push(data);
      return route.fulfill({ json: { id, handle: data.handle, display_name: data.displayName } });
    }
    const action = new URL(request.url()).searchParams.get("action");
    return action === "profile" || action === "profile-handle"
      ? route.fulfill({ status: 404, json: { error: "Profile not found" } })
      : route.fulfill({ json: [] });
  });

  await page.goto("/shader/dither");
  await openSettings(page, name);
  const settings = page.locator(settingsDialog);
  const key = settings.locator("fig-field").filter({ hasText: "OpenAI" }).locator("input[type=password]");
  const handle = settings.getByRole("textbox", { name: "Handle", exact: true });
  const save = settings.getByRole("button", { name: /^Save(d)?$/ });

  await expect(handle).toBeEmpty();
  await expect(save).toBeDisabled();
  await key.fill("test-openai-key");
  await expect(save).toBeEnabled();
  await save.click();
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem("shader-studio.providerKeys")).openai)).toBe("test-openai-key");
  expect(profileWrites).toEqual([]);

  await handle.fill("settings-tester");
  await save.click();
  await expect.poll(() => profileWrites).toEqual([
    { action: "profile-save", id, displayName: name, handle: "settings-tester" },
  ]);
});

test("Settings reopens after clicking outside and after pressing Escape", async ({ page }) => {
  await page.goto("/shader/dither");
  const settings = page.locator(settingsDialog);
  await openSettings(page, "Settings");
  await page.mouse.click(2, 2);
  await expect(settings).toBeHidden();
  await openSettings(page, "Settings");
  await page.keyboard.press("Escape");
  await expect(settings).toBeHidden();
  await openSettings(page, "Settings");
});
