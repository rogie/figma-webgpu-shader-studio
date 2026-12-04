import { mountEmbedPreview } from "../embedPage.js";

if (window.origin !== "null" || window.parent === window) {
  throw new Error("The renderer requires an opaque-origin sandbox.");
}

const channel = "shader-studio-preview";
const nonce = window.location.hash.slice(1);
const canvas = document.querySelector("canvas");
const assetUrls = new Map();

function send(type, message) {
  parent.postMessage({ channel, nonce, type, message }, "*");
}

function describeControls(controller) {
  return controller.getParameters().flatMap(({ id, name, props, params }) => {
    const properties = Object.entries(props).slice(0, 60).flatMap(([key, definition]) => {
      const value = params[key];
      if (!definition || !["number", "boolean", "string"].includes(typeof value)) return [];
      return [{
        key, label: String(definition.label || key).slice(0, 100), value,
        min: Number.isFinite(definition.min) ? definition.min : undefined,
        max: Number.isFinite(definition.max) ? definition.max : undefined,
        step: Number.isFinite(definition.step) && definition.step > 0 ? definition.step : undefined,
      }];
    });
    return properties.length ? [{ id, name: String(name || "Layer").slice(0, 100), properties }] : [];
  });
}

async function receive(event) {
  const data = event.data;
  if (event.source !== parent || data?.channel !== channel || data.nonce !== nonce || data.type !== "render") return;
  window.removeEventListener("message", receive);
  for (const [path, blob] of data.assets) assetUrls.set(path, URL.createObjectURL(blob));
  const row = { ...data.row, is_public: false };
  const dependencies = new Map(data.dependencies.map((dependency) => [dependency.id, dependency]));
  try {
    const controller = await mountEmbedPreview({ id: row.id, kind: row.kind }, canvas, (error) => {
      if (error) send("error", error.message || String(error));
    }, {
      getShader: async () => row,
      getShadersByIds: async (ids) => ids.map((id) => dependencies.get(id)).filter(Boolean),
      getAssetUrls: async (paths) => Object.fromEntries(paths.map((path) => [path, assetUrls.get(path)])),
    });
    const controls = describeControls(controller);
    function update(event) {
      const data = event.data;
      if (event.source !== parent || data?.channel !== channel || data.nonce !== nonce || data.type !== "set-property") return;
      const property = controls.find((layer) => layer.id === data.layer)?.properties.find(({ key }) => key === data.key);
      if (!property || typeof data.value !== typeof property.value) return;
      if (typeof data.value === "number" &&
          (!Number.isFinite(data.value) || data.value < (property.min ?? -Infinity) || data.value > (property.max ?? Infinity))) return;
      if (typeof data.value === "string" && data.value.length > 4096) return;
      controller.setParameter(data.layer, data.key, data.value);
    }
    window.addEventListener("message", update);
    window.addEventListener("pagehide", () => {
      window.removeEventListener("message", update);
      controller.destroy();
      for (const url of assetUrls.values()) URL.revokeObjectURL(url);
    }, { once: true });
    send("rendered", controls);
  } catch (error) {
    send("error", error.message || String(error));
  }
}

window.addEventListener("message", receive);
send("ready");
