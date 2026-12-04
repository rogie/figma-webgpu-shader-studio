import { setFigmaConnected } from "../lib/figmaConnection.js";
import { beginStudioOAuth } from "./identity.js";
import { buildFigmaShaderPackage } from "../runtime/exportFigma.js";
import {
  createFigmaShader as createFigmaShaderRequest,
  FigmaShadersError,
  updateFigmaShader as updateFigmaShaderRequest,
} from "./figmaShadersWrite.js";

export {
  buildFigmaShaderPackage,
  FigmaShadersError,
};

const figmaShadersPath = "/api/figma-shaders";

/** @typedef {"effect" | "fill"} FigmaShaderKind */

/**
 * @typedef {{
 *   id: string,
 *   name: string,
 *   description?: string,
 *   type: FigmaShaderKind,
 *   kind: FigmaShaderKind,
 *   owner?: string,
 * }} FigmaShaderSummary
 */

/**
 * @typedef {{
 *   id: string,
 *   name: string,
 *   description?: string,
 *   owner?: string,
 *   type?: string,
 *   version?: string,
 *   kind: FigmaShaderKind,
 *   files: Array<{ filename: string, bytes?: number, uri?: string, text?: string }>,
 *   mainTs: string,
 *   featuresJson?: string,
 *   features?: { name?: string, version?: number, isAnimated?: boolean, usesMouse?: boolean },
 *   productBrief?: string,
 * }} FigmaShaderDetail
 */

async function callFigmaShaders(body, options = {}) {
  options.signal?.throwIfAborted();
  const response = await fetch(figmaShadersPath, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: options.signal,
  });
  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    const code = typeof payload?.code === "string" ? payload.code : undefined;
    if (code === "missing_token" || code === "figma_oauth_invalid_grant") setFigmaConnected(false);
    throw new FigmaShadersError(
      typeof payload?.error === "string" ? payload.error : `Figma shader request failed (${response.status})`,
      {
        code,
        status: response.status,
        details: payload?.details && typeof payload.details === "object" && !Array.isArray(payload.details) ? payload.details : undefined,
      },
    );
  }
  return payload || {};
}

export function beginFigmaOAuth(options = {}) {
  return beginStudioOAuth("figma", { ...options, intent: options.intent ?? "connect" });
}

export async function disconnectFigma() {
  const response = await fetch(figmaShadersPath, { method: "DELETE" });
  if (!response.ok) {
    const result = await response.json().catch(() => null);
    throw new FigmaShadersError(result?.error || "Could not disconnect Figma.", { status: response.status });
  }
  setFigmaConnected(false);
}

/**
 * @param {FigmaShaderKind | { cursor?: string, signal?: AbortSignal }} [kindOrOptions]
 * @param {{ cursor?: string, signal?: AbortSignal }} [maybeOptions]
 * @returns {Promise<{ items: FigmaShaderSummary[], nextCursor: string | null }>}
 */
export async function listFigmaShaders(kindOrOptions = {}, maybeOptions = {}) {
  const kind =
    kindOrOptions === "effect" || kindOrOptions === "fill"
      ? kindOrOptions
      : undefined;
  const options = kind ? maybeOptions : kindOrOptions || {};
  const payload = await callFigmaShaders(
    {
      op: "list",
      kind,
      cursor: options.cursor || undefined,
    },
    options
  );
  const items = (Array.isArray(payload.items) ? payload.items : [])
    .map((item) => {
      const type =
        item?.type === "fill" || item?.kind === "fill"
          ? "fill"
          : item?.type === "effect" || item?.kind === "effect"
            ? "effect"
            : undefined;
      if (!type || (kind && type !== kind)) return null;
      return {
        id: String(item?.id || ""),
        name: String(item?.name || "Untitled"),
        description:
          typeof item?.description === "string" ? item.description : "",
        type,
        kind: type,
        owner: typeof item?.owner === "string" ? item.owner : undefined,
      };
    })
    .filter((item) => item?.id);
  return {
    items,
    nextCursor:
      typeof payload.nextCursor === "string" ? payload.nextCursor : null,
  };
}

/**
 * Load every page in a shader library.
 * @param {FigmaShaderKind | { signal?: AbortSignal }} [kindOrOptions]
 * @param {{ signal?: AbortSignal }} [maybeOptions]
 * @returns {Promise<FigmaShaderSummary[]>}
 */
export async function listAllFigmaShaders(kindOrOptions = {}, maybeOptions = {}) {
  const kind =
    kindOrOptions === "effect" || kindOrOptions === "fill"
      ? kindOrOptions
      : undefined;
  const options = kind ? maybeOptions : kindOrOptions || {};
  const items = [];
  const seenIds = new Set();
  const seenCursors = new Set();
  let cursor;
  do {
    const page = kind
      ? await listFigmaShaders(kind, { ...options, cursor })
      : await listFigmaShaders({ ...options, cursor });
    for (const item of page.items) {
      if (!seenIds.has(item.id)) {
        seenIds.add(item.id);
        items.push(item);
      }
    }
    cursor = page.nextCursor || undefined;
    if (cursor && seenCursors.has(cursor)) break;
    if (cursor) seenCursors.add(cursor);
  } while (cursor);
  return items;
}

/**
 * @param {FigmaShaderKind | string} kindOrId
 * @param {string | { version?: string, signal?: AbortSignal }} [idOrOptions]
 * @param {{ version?: string, signal?: AbortSignal }} [maybeOptions]
 * @returns {Promise<FigmaShaderDetail>}
 */
export async function getFigmaShader(
  kindOrId,
  idOrOptions = {},
  maybeOptions = {}
) {
  const legacyCall =
    (kindOrId === "effect" || kindOrId === "fill") &&
    typeof idOrOptions === "string";
  const kind = legacyCall ? kindOrId : undefined;
  const id = legacyCall ? idOrOptions : kindOrId;
  const options = legacyCall ? maybeOptions : idOrOptions || {};
  if (!id?.trim()) {
    throw new FigmaShadersError("Shader id is required", { code: "invalid_id" });
  }
  const payload = await callFigmaShaders(
    {
      op: "get",
      kind,
      id: id.trim(),
      version: options.version || undefined,
    },
    options
  );

  const files = Array.isArray(payload.files) ? payload.files : [];
  const byName = new Map(
    files.map((file) => [String(file.filename || "").toLowerCase(), file])
  );
  const main = byName.get("main.ts");
  const featuresJson =
    typeof payload.featuresJson === "string"
      ? payload.featuresJson
      : typeof byName.get("features.json")?.text === "string"
        ? byName.get("features.json").text
        : undefined;
  let features;
  if (featuresJson) {
    try {
      const parsed = JSON.parse(featuresJson);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        features = parsed;
      }
    } catch {
      features = undefined;
    }
  }
  const mainTs =
    (typeof payload.mainTs === "string" && payload.mainTs) ||
    (typeof main?.text === "string" && main.text) ||
    "";
  if (!mainTs.trim()) {
    throw new FigmaShadersError("Figma shader is missing main.ts source.", {
      code: "missing_main",
    });
  }

  return {
    id: String(payload.id || id),
    name: String(payload.name || "Shader"),
    description:
      typeof payload.description === "string" ? payload.description : "",
    owner: typeof payload.owner === "string" ? payload.owner : undefined,
    type: typeof payload.type === "string" ? payload.type : kind,
    version: typeof payload.version === "string" ? payload.version : undefined,
    kind:
      payload.type === "fill" || payload.kind === "fill"
        ? "fill"
        : payload.type === "effect" || payload.kind === "effect"
          ? "effect"
          : kind || "effect",
    files,
    mainTs,
    featuresJson,
    features,
    productBrief:
      typeof payload.productBrief === "string"
        ? payload.productBrief
        : typeof byName.get("product-brief.md")?.text === "string"
          ? byName.get("product-brief.md").text
          : undefined,
  };
}

/**
 * @param {{ signal?: AbortSignal }} [options]
 * @returns {Promise<{ ok: true, email?: string, handle?: string }>}
 */
export async function testFigmaConnection(options = {}) {
  const payload = await callFigmaShaders({ op: "test" }, options);
  return {
    ok: true,
    email: typeof payload.email === "string" ? payload.email : undefined,
    handle: typeof payload.handle === "string" ? payload.handle : undefined,
  };
}

/**
 * @param {{ signal?: AbortSignal }} [options]
 * @returns {Promise<Array<{ key: string, name: string, tier: string, seat: string }>>}
 */
export async function listFigmaPlans(options = {}) {
  const payload = await callFigmaShaders({ op: "plans" }, options);
  const plans = Array.isArray(payload.plans) ? payload.plans : [];
  return plans
    .map((plan) => ({
      key: typeof plan?.key === "string" ? plan.key : "",
      name:
        typeof plan?.name === "string" && plan.name.trim()
          ? plan.name.trim()
          : "Figma plan",
      tier: typeof plan?.tier === "string" ? plan.tier : "",
      seat: typeof plan?.seat === "string" ? plan.seat : "",
    }))
    .filter(
      (plan) =>
        /^(team|organization)::\d+$/.test(plan.key) &&
        plan.seat.toLowerCase() !== "view"
    );
}

/**
 * @param {{ name: string, description: string, planKey: string, kind: FigmaShaderKind }} args
 * @param {{ signal?: AbortSignal }} [options]
 */
export function createFigmaShader(args, options = {}) {
  return createFigmaShaderRequest(callFigmaShaders, args, options);
}

/**
 * @param {{
 *   id: string,
 *   kind: FigmaShaderKind,
 *   mainTs: string,
 *   metadata?: { name?: string, description?: string, isAnimated?: boolean, usesMouse?: boolean },
 *   commitMessage: string,
 *   versionDescription?: string,
 *   versionDetail?: string,
 * }} args
 * @param {{ signal?: AbortSignal }} [options]
 */
export function updateFigmaShader(args, options = {}) {
  return updateFigmaShaderRequest(callFigmaShaders, args, options);
}
