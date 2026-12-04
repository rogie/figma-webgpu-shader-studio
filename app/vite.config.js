import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";
import { installPayloadChatRoute } from "./scripts/payload-chat-dev.mjs";

const preserveFiguiRegistrations = {
  name: "preserve-figui-registrations",
  enforce: "pre",
  transform(code, id) {
    if (
      (id.includes("/@rogieking/figui3/") ||
        id.includes("/@rogieking/figui3-extended/")) &&
      id.endsWith(".js")
    ) {
      return { code, map: null, moduleSideEffects: "no-treeshake" };
    }
    return null;
  },
};

function guestIdentity(server) {
  server.middlewares.use((request, response, next) => {
    if (request.method !== "GET" || request.url !== "/api/identity") return next();
    response.setHeader("Content-Type", "application/json");
    response.end(JSON.stringify({ user: null, figmaConnected: false, configured: false }));
  });
}

// Presets are the shader modules that live one level up from app/.
// Allow Vite to read them as `?raw` text imports.
export default defineConfig(({ mode }) => {
  const target = loadEnv(mode, process.cwd(), "").STUDIO_API_DEV_ORIGIN;
  const proxy = target ? Object.fromEntries(
    ["/api", "/figma/oauth", "/github/oauth"].map((path) => [path, { target, changeOrigin: false }]),
  ) : undefined;
  const localChat = {
    name: "payload-chat",
    configureServer: installPayloadChatRoute,
    configurePreviewServer: installPayloadChatRoute,
  };
  const localIdentity = {
    name: "local-studio-guest",
    configureServer: guestIdentity,
    configurePreviewServer: guestIdentity,
  };
  return studioConfig(proxy, target ? [] : [localIdentity, localChat]);
});

function studioConfig(proxy, localPlugins) {
  return {
    base:
      process.env.GITHUB_PAGES === "true"
        ? "/figma-webgpu-shader-studio/"
        : "/",
    plugins: [
      preserveFiguiRegistrations,
      react(),
      ...localPlugins,
    ],
    // Keep custom element registrations out of the dependency optimizer.
    optimizeDeps: {
      exclude: [
        "@rogieking/figui3/fig.js",
        "@rogieking/figui3/extended-runtime.js",
        "@rogieking/figui3-extended/fig-lab.js",
        "@rogieking/figui3-extended/fig-editor.js",
        "@rogieking/figui3/fig-layer.js",
        "@rogieking/figui3/src/fig.js",
        "@rogieking/figui3/src/fig-layer.js",
      ],
    },
    build: {
      target: "esnext",
      cssTarget: "esnext",
      rollupOptions: {
        output: {
          manualChunks(id) {
            // Keep large, stable libraries cached independently of app edits.
            // FigUI modules register custom elements, so retain their imports and
            // let Rollup preserve the dependency order between core and extensions.
            if (id.includes("node_modules/@rogieking/figui3-extended/")) {
              return id.endsWith("/fig-lab.js") ? "figui-lab" : "figui-editor";
            }
            if (id.includes("node_modules/@rogieking/figui3/")) return "figui-core";
            if (/node_modules\/(?:react|react-dom|scheduler)\//.test(id)) return "react";
            if (id.includes("node_modules/@babel/parser/")) return "shader-parser";
            if (id.includes("node_modules/sucrase/")) return "sucrase";
            return undefined;
          },
        },
      },
    },
    server: {
      // Figma OAuth registers the localhost callback on this exact port.
      host: "localhost",
      port: 5173,
      strictPort: true,
      proxy,
      fs: {
        allow: [".."],
      },
    },
    preview: { proxy },
  };
}
