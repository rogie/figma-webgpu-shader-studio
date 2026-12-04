import { cloudFetch, checkedCloudResponse } from "../lib/cloudFetch.js";
import { getShaderMaybe, getShadersByIds, makeShareUrl, makeViewUrl } from "../services/shaders.js";
import { studioAssetUrl, studioRead } from "../services/payloadStudio.js";
import "./page.css";

const channel = "shader-studio-preview";

function addProperties(actions, layers, update) {
  if (!Array.isArray(layers) || !layers.length) return;
  const properties = document.createElement("details");
  const toggle = document.createElement("summary");
  const panel = document.createElement("div");
  toggle.textContent = "Properties";
  panel.className = "shared-preview-properties";
  properties.append(toggle, panel);
  for (const layer of layers.slice(0, 20)) {
    if (!Array.isArray(layer?.properties)) continue;
    const fieldset = document.createElement("fieldset");
    const heading = document.createElement("legend");
    heading.textContent = String(layer.name || "Layer").slice(0, 100);
    fieldset.append(heading);
    for (const property of layer.properties.slice(0, 60)) {
      const type = typeof property?.value;
      if (!["number", "boolean", "string"].includes(type)) continue;
      const field = document.createElement("label");
      const input = document.createElement("input");
      input.type = type === "boolean" ? "checkbox" : type === "number" ? "number" : "text";
      if (type === "boolean") input.checked = property.value;
      else input.value = String(property.value);
      if (type === "number") {
        if (Number.isFinite(property.min)) input.min = property.min;
        if (Number.isFinite(property.max)) input.max = property.max;
        input.step = property.step || "any";
      }
      input.addEventListener("change", () => {
        if (!input.validity.valid) return;
        const value = type === "boolean" ? input.checked : type === "number" ? input.valueAsNumber : input.value;
        update({ layer: layer.id, key: property.key, value });
      });
      field.append(String(property.label || property.key).slice(0, 100), input);
      fieldset.append(field);
    }
    panel.append(fieldset);
  }
  actions.append(properties);
}

function mediaPaths(...documents) {
  const paths = new Set();
  function visit(value) {
    if (!value || typeof value !== "object") return;
    for (const [key, item] of Object.entries(value)) {
      if (key === "input_path" || key === "assetPath") {
        if (typeof item === "string" && item) paths.add(item);
      } else {
        visit(item);
      }
    }
  }
  for (const row of documents) visit(row);
  return [...paths];
}

function dependencyIds(row) {
  const graph = row.composition || {};
  const pins = row.dependency_snapshots || {};
  return [...new Set([...(graph.fills || []), ...(graph.effects || [])]
    .map((layer) => layer.shaderId)
    .filter((ref) => typeof ref === "string" && ref.startsWith("cloud:") && !pins[ref]?.source && !pins[ref.slice(6)]?.source)
    .map((ref) => ref.slice(6)))];
}

function safeRendererDocument(row) {
  const clone = structuredClone(row);
  function stripRemoteMedia(object) {
    if (!object || typeof object !== "object") return;
    for (const key of Object.keys(object)) {
      const value = object[key];
      if ((key === "url" || key === "snapshot") && typeof value === "string") delete object[key];
      else stripRemoteMedia(value);
    }
  }
  stripRemoteMedia(clone.composition);
  stripRemoteMedia(clone.dependency_snapshots);
  return clone;
}

async function loadPreview(route) {
  const published = await getShaderMaybe(route.id, { published: true });
  const row = published || (route.embed ? await getShaderMaybe(route.id) : null);
  if (!row || (route.kind === "composition") !== (row.kind === "composition")) {
    throw new Error("This shader is private, missing, or unavailable.");
  }
  const ids = dependencyIds(row);
  const dependencies = !ids.length ? [] : published
    ? await studioRead("view-dependencies", route.id)
    : await getShadersByIds(ids);
  const paths = mediaPaths({ input_path: row.input_path, composition: row.composition, dependency_snapshots: row.dependency_snapshots }, ...dependencies);
  const assets = await Promise.all(paths.map(async (path) => {
    const response = await cloudFetch(studioAssetUrl(path, {
      bucket: "shader-assets", id: published ? row.id : null,
    }));
    if (response.status === 404) return null;
    return [path, await (await checkedCloudResponse(response)).blob()];
  }));
  return {
    row: safeRendererDocument(row),
    dependencies: dependencies.map(safeRendererDocument),
    assets: assets.filter(Boolean),
  };
}

export async function renderSharedPreview(route) {
  document.body.classList.add("shared-preview-page");
  const root = document.getElementById("root");
  const header = document.createElement("header");
  const name = document.createElement("h1");
  const status = document.createElement("p");
  const frame = document.createElement("iframe");
  const preview = document.createElement("main");
  const actions = document.createElement("nav");
  const nonce = crypto.randomUUID();
  status.setAttribute("role", "status");
  status.textContent = "Loading shader…";
  frame.title = "Shader preview";
  frame.setAttribute("sandbox", "allow-scripts");
  frame.setAttribute("referrerpolicy", "no-referrer");
  preview.append(status, frame);
  if (!route.embed) header.append(name);
  root.replaceChildren(...(route.embed ? [preview] : [header, preview]));

  function showError(message) {
    status.hidden = false;
    status.textContent = message;
    frame.hidden = true;
  }

  const frameReady = new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error("The shader preview did not load.")), 20000);
    function listen(event) {
      const data = event.data;
      if (event.source !== frame.contentWindow || event.origin !== "null" || data?.channel !== channel || data.nonce !== nonce) return;
      if (data.type === "ready") {
        clearTimeout(timeout);
        resolve();
      }
      if (data.type === "rendered") {
        status.hidden = true;
        if (!route.embed && !actions.querySelector("details")) {
          addProperties(actions, data.message, (change) => {
            frame.contentWindow.postMessage({ channel, nonce, type: "set-property", ...change }, "*");
          });
        }
      }
      if (data.type === "error") showError(String(data.message || "The shader could not render.").slice(0, 500));
    }
    window.addEventListener("message", listen);
    window.addEventListener("pagehide", () => {
      clearTimeout(timeout);
      window.removeEventListener("message", listen);
    }, { once: true });
  });
  frame.src = `${import.meta.env.BASE_URL}isolated-renderer.html#${nonce}`;

  try {
    const [data] = await Promise.all([loadPreview(route), frameReady]);
    const { row } = data;
    document.title = row.name || "Shader Studio preview";
    name.textContent = row.name || "Shader Studio preview";
    if (!route.embed) {
      const copy = document.createElement("button");
      copy.textContent = "Copy link";
      copy.addEventListener("click", async () => {
        await navigator.clipboard.writeText(makeViewUrl(row.id, row.kind));
        copy.textContent = "Copied";
      });
      actions.append(copy);
      if (row.source) {
        const download = document.createElement("a");
        download.textContent = "Download source";
        download.download = "shader.ts";
        const url = URL.createObjectURL(new Blob([row.source], { type: "text/plain" }));
        download.href = url;
        actions.append(download);
        window.addEventListener("pagehide", () => URL.revokeObjectURL(url), { once: true });
      }
      header.append(actions);
      cloudFetch("/api/identity").then((response) => response.json()).then(({ user }) => {
        if (!user || user.id !== row.owner_id) return;
        const edit = document.createElement("a");
        edit.textContent = "Open editor";
        edit.href = makeShareUrl(row.id, row.kind);
        actions.append(edit);
      }).catch(() => {});
    }
    frame.contentWindow.postMessage({ channel, nonce, type: "render", ...data }, "*");
  } catch (error) {
    showError(error?.message || "The shader could not load.");
  }
}
