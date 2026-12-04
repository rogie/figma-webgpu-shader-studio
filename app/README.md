# Figma WebGPU Shader Studio

A browser shader editor/viewer for **Figma shader modules** — the `setup(device, frame)` / `render(device, frame)` / `defineProperties` format described in [`../skills/v3.md.tmpl`](../skills/v3.md.tmpl). The preview is a real WebGPU canvas that runs the module's pipeline (render *and* compute passes), and the Properties panel is generated automatically from each module's `defineProperties` schema.

## Run

Use Chrome, Edge, or Safari with WebGPU and Node 24.22.3 or later within the Node 24 line.

```sh
cd app
npm ci
npm run dev
```

Open [Shader Studio locally](http://localhost:5173). Presets, local drafts, and BYOK chat work in the local Vite build. To use accounts and cloud storage, start the linked Payload project and set `STUDIO_API_DEV_ORIGIN` in `.env.local` to its local origin. Set the Payload server's `STUDIO_ORIGIN` to the origin users will open in their browser. Browser drafts and chat history are stored per origin.

Shader Studio bundles the `dither`, `grain`, `pixelate`, and `sphere` modules from the repository root. Drop or upload an image or video to replace the sample input.

## Figma Cloud

The [Payload project README](../payload-pilot/README.md) covers staging credentials, build and deployment, and migration of existing library data. The deployed editor is served from `/studio/`. Standalone effects and fills use `/shader/<id>` and compositions use `/composer/<id>` relative to that base. Published links end in `/view`. Canvas-only embeds end in `/embed`. Private documents and version history use server-side account ownership. The shared canvas runs inside an opaque-origin sandbox.

## How it works

- **`src/runtime/loader.js`** — transpiles the module (TypeScript → JS via Sucrase), evaluates it as CommonJS with a `figma:shaders` shim that captures `defineProperties`, and **shadows the globals Figma forbids** (`console`, `fetch`, `Float64Array`, timers, DOM, `navigator`, …) so the preview catches code that would fail in Figma.
- **`src/runtime/host.js`** — owns the `GPUDevice` + canvas context and drives the `frame` contract (`input`, `output`, `state`, `params`, `time`, `deltaTime`, `frame`, `mousePosition`). Runs `setup` once (inside a validation error scope, surfacing WGSL/validation errors), then `render` each animation frame. Tracks and destroys GPU resources on re-run to avoid leaks.
- **`src/components/Controls.jsx`** — renders one FigUI3 control per `defineProperties` entry (dispatching on `control` then `type`) and writes values back into `frame.params` in the exact shape modules read (`{r,g,b,a}`, `{x,y,radius,angle}`, gradients, etc.).
- **FigUI3 bundles** — the app loads the core UI plus `fig-editor.js`/CSS and the experimental `fig-lab.js`/CSS bundle (FigUI3’s current replacement for the older “experimental” naming).
- **Export** — the Export button downloads the current source as `main.ts` plus a generated `features.json` (`version: 2`, with `isAnimated`/`usesMouse` inferred), matching the shader-coder deliverable.
- **Cloud library** — built-in presets stay local. Signed-in users can save,
  duplicate, delete, and reopen their own shaders from the same swatch rail.
- **Sharing** — owners can mark a saved shader public and copy a link. The Payload server enforces draft ownership and shares published snapshots.

## AI chat (BYOK)

The Code pane’s **Chat** mode uses your OpenAI, Anthropic, Gemini, or Grok API key. Pick an available model in the dropdown. Shader edits apply after the response completes and the module passes the compatibility check. Advice and incomplete responses stay in chat. The same-origin Payload chat route forwards the request using your key. Local Vite uses the same provider handler.

The shared chat handler refreshes the [official Figma MCP shader reference](https://github.com/figma/mcp-server-guide/blob/main/skills/figma-shaders/references/authoring.md)
from Figma's repository. During an outage it uses a previously verified copy
or the reviewed contract bundled with the app. The editor checks generated
code against that reviewed contract before applying it. Review new documented
runtime features against the preview and compatibility checks before enabling
them. Figma's native build is the final shader validation.

The preview uses layer-local physical mouse coordinates and supports the v4
held-button field `frame.mousePosition.down`. Chat uses that field for
requested click or held-drag interactions and flags its dependency on
mouse-down support in the Figma target.

Chat history is saved per shader in `localStorage`. Saved plans and old messages
are context for the current guidance.

**Plan mode** creates a Markdown implementation plan. Completed plans are stored in Payload for owned cloud shaders. Anonymous or unsaved drafts keep plans in browser storage. Use **+** next to Send to attach an image for any supported provider or a video for Gemini. Attachments can be up to 3 MB.

## Figma shader library OAuth

Figma sign-in and the Figma shader library use separate OAuth clients. The Payload service exchanges and refreshes tokens server-side. The app signs in verified `@figma.com` employees. Sign-in providers with the same verified address can link to the same Shader Studio account. The library client uses Figma’s staging MCP server to list, import, create, and update shaders. See the [Payload setup instructions](../payload-pilot/README.md) for client scopes and exact callback paths.

## Notes / limitations

- Close, not pixel-exact, match to Figma's compositor (canvas uses the preferred format, input is `rgba8unorm`).
- Validation is browser-side (not `naga` like `figma shader build`), so error wording differs.
- Point-type params use numeric fields; on-canvas draggable handles are a future enhancement.
- Cloud saving requires a connected Payload project.
- Chat requires a BYOK provider API key.
