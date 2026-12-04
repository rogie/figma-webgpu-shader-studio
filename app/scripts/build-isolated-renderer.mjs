import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { build } from "vite";

const root = fileURLToPath(new URL("../", import.meta.url));
const result = await build({
  root,
  configFile: false,
  envFile: false,
  publicDir: false,
  logLevel: "warn",
  build: {
    target: "esnext",
    write: false,
    lib: {
      entry: fileURLToPath(new URL("../src/shared-preview/sandbox.js", import.meta.url)),
      name: "ShaderStudioSandbox",
      formats: ["iife"],
    },
    rollupOptions: { output: { inlineDynamicImports: true } },
  },
});

const [bundle] = Array.isArray(result) ? result : [result];
const chunk = bundle.output.find((entry) => entry.type === "chunk");
if (!chunk) throw new Error("Missing renderer bundle.");
const script = chunk.code.replace(/<\/script/gi, "<\\/script");
const hash = createHash("sha256").update(script).digest("base64");
const policy = [
  "default-src 'none'",
  `script-src 'sha256-${hash}' 'unsafe-eval'`,
  "style-src 'unsafe-inline'",
  "img-src blob: data:",
  "media-src blob: data:",
  "connect-src blob: data:",
  "form-action 'none'",
  "base-uri 'none'",
].join("; ");

const publicDir = new URL("../public/", import.meta.url);
await mkdir(publicDir, { recursive: true });
await writeFile(new URL("isolated-renderer.html", publicDir), [
  "<!doctype html>",
  '<html lang="en"><meta charset="utf-8">',
  `<meta http-equiv="Content-Security-Policy" content="${policy}">`,
  '<meta name="viewport" content="width=device-width, initial-scale=1">',
  "<title>Shader preview</title>",
  "<style>html,body{margin:0;width:100%;height:100%;overflow:hidden}canvas{display:block;width:100%!important;height:100%!important}</style>",
  '<body><canvas aria-label="Shader preview"></canvas>',
  `<script>${script}</script>`,
].join("\n"));
