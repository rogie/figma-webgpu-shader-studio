import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

const [origin, output, mode, ...extras] = process.argv.slice(2);
if (!origin || !output || extras.length || (mode && mode !== "--permanent")) {
  throw new Error("Usage: node build-legacy-redirect.mjs <new-https-origin> <new-output-directory> [--permanent]");
}
const destination = new URL(origin);
if (destination.protocol !== "https:" || destination.origin !== origin) {
  throw new Error("Use the exact HTTPS production origin without a path.");
}
const source = await readFile(new URL("./legacy-redirect-worker.js", import.meta.url), "utf8");
const target = resolve(output);
await mkdir(target);
for (const file of ["browser-backup.html", "browser-backup.js"]) {
  await copyFile(new URL(`../../../app/public/${file}`, import.meta.url), resolve(target, file));
}
await writeFile(resolve(target, "_worker.js"), source
  .replace('"__STUDIO_ORIGIN__"', JSON.stringify(destination.origin))
  .replace('"__REDIRECT_STATUS__"', mode === "--permanent" ? "308" : "302"));
console.log(`Built the ${mode ? "permanent" : "temporary"} Cloudflare Pages redirect in ${target}.`);
