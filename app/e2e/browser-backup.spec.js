import { expect, test } from "@playwright/test";
import { readFile } from "node:fs/promises";

test("a browser backup moves draft media and chat across origins without overwriting local data", async ({ page }) => {
  const draftsKey = "figma-shader-studio:drafts";
  const chatKey = "shader-studio.chatThreads.v1";
  const draftId = "draft:test";
  const localMediaKey = "local-draft-media:v1:draft%3Atest/input";
  await page.route(/https:\/\/(old|new)\.studio\.example\/browser-backup\.(html|js)$/, async (route) => {
    const file = new URL(route.request().url()).pathname.slice(1);
    await route.fulfill({
      contentType: file.endsWith(".js") ? "text/javascript" : "text/html",
      body: await readFile(new URL(`../public/${file}`, import.meta.url)),
    });
  });
  await page.goto("https://old.studio.example/browser-backup.html");
  await page.evaluate(async ({ draftsKey, chatKey, draftId, localMediaKey }) => {
    localStorage.setItem(draftsKey, JSON.stringify([{ id: draftId, name: "A draft" }]));
    localStorage.setItem(chatKey, JSON.stringify({ [draftId]: [{ role: "user", content: "Keep this" }] }));
    localStorage.setItem("api-key-fixture", "never transfer this");
    await new Promise((resolve, reject) => {
      const open = indexedDB.open("figma-shader-studio:draft-media", 1);
      open.onupgradeneeded = () => open.result.createObjectStore("media", { keyPath: "key" }).createIndex("draftId", "draftId");
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const tx = open.result.transaction("media", "readwrite");
        const blob = new Blob(["media content"], { type: "image/png" });
        tx.objectStore("media").add({
          key: localMediaKey, draftId, roleId: "input", blob, name: "test.png", type: blob.type, size: blob.size,
        });
        tx.oncomplete = () => { open.result.close(); resolve(); };
        tx.onabort = () => reject(tx.error);
      };
    });
  }, { draftsKey, chatKey, draftId, localMediaKey });

  const downloaded = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download backup" }).click();
  const backup = await downloaded;
  expect(await readFile(await backup.path(), "utf8")).not.toContain("never transfer this");

  await page.goto("https://new.studio.example/browser-backup.html");
  await page.getByLabel("Restore a Shader Studio backup file").setInputFiles(await backup.path());
  await page.getByRole("button", { name: "Restore backup" }).click();
  await expect(page.getByRole("status")).toHaveText(/Backup restored/);
  const saved = await page.evaluate(async ({ draftsKey, chatKey, draftId, localMediaKey }) => {
    const media = await new Promise((resolve, reject) => {
      const open = indexedDB.open("figma-shader-studio:draft-media", 1);
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const tx = open.result.transaction("media", "readonly");
        const get = tx.objectStore("media").get(localMediaKey);
        get.onsuccess = () => resolve(get.result.blob.text());
        get.onerror = () => reject(get.error);
        tx.oncomplete = () => open.result.close();
      };
    });
    const drafts = JSON.parse(localStorage.getItem(draftsKey));
    const chat = JSON.parse(localStorage.getItem(chatKey));
    return { name: drafts[0].name, message: chat[draftId][0].content, media };
  }, { draftsKey, chatKey, draftId, localMediaKey });
  expect(saved).toEqual({ name: "A draft", message: "Keep this", media: "media content" });
  await page.getByRole("button", { name: "Restore backup" }).click();
  await expect(page.getByRole("status")).toHaveText(/Backup restored/);
  await page.evaluate((key) => localStorage.setItem(key, "New local draft"), draftsKey);
  await page.getByRole("button", { name: "Restore backup" }).click();
  await expect(page.getByRole("status")).toHaveText(/already has different Shader Studio data/);
  expect(await page.evaluate((key) => localStorage.getItem(key), draftsKey)).toBe("New local draft");
});
