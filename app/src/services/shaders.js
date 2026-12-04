import {
  appEmbedPathname, appItemPathname, appProfilePathname, appViewPathname, parseAppRoute,
} from "../lib/appRoutes.js";
import { shaderPlanPath } from "../lib/chatPlans.js";
import { checkedCloudResponse, cloudFetch } from "../lib/cloudFetch.js";
import { isUuid, normalizeProfileHandle, profileHandleError } from "../lib/profileHandles.js";
import { studioAssetUrl, studioCommit, studioPlan, studioRead, studioUpload, studioWrite } from "./payloadStudio.js";

export { shaderPlanPath };

export const ASSET_BUCKET = "shader-assets";
export const THUMBNAIL_BUCKET = "shader-thumbnails";
export const PLAN_BUCKET = "shader-plans";
export const MAX_MEDIA_BYTES = 25 * 1024 * 1024;

function missingAsNull(error) {
  if (error.status === 404) return null;
  throw error;
}

export function listShaders({ limit = 200 } = {}) {
  return studioRead("library", null, { limit });
}

export function listPublicShaderGraphs() {
  return studioRead("public-graphs");
}

export function getProfile(id) {
  return studioRead("profile", id).catch(missingAsNull);
}

export async function getProfileByHandleOrId(identifier) {
  const handle = normalizeProfileHandle(identifier);
  if (handle && !isUuid(identifier)) {
    return studioRead("profile-handle", null, { handle }).catch(missingAsNull);
  }
  return isUuid(identifier) ? getProfile(identifier) : null;
}

export function saveProfile(id, { displayName, handle }) {
  const normalizedHandle = normalizeProfileHandle(handle);
  const error = profileHandleError(normalizedHandle);
  if (error) throw new Error(error);
  return studioWrite("profile-save", { id, displayName, handle: normalizedHandle });
}

export async function isProfileHandleAvailable(handle, currentUserId = null) {
  const normalized = normalizeProfileHandle(handle);
  if (profileHandleError(normalized)) return false;
  const profile = await studioRead("profile-handle", null, { handle: normalized }).catch(missingAsNull);
  return !profile || profile.id === currentUserId;
}

export function listProfileShaders(ownerId, { includePrivate = false, offset = 0, limit = 48 } = {}) {
  return studioRead("profile-shaders", ownerId, { includePrivate, offset, limit });
}

export function getProfileShaderCounts(ownerId, { includePrivate = false } = {}) {
  return studioRead("profile-counts", ownerId, { includePrivate });
}

export async function getShader(id, options) {
  const row = await getShaderMaybe(id, options);
  if (!row) throw new Error("This shader is private, missing, or unavailable.");
  return row;
}

export function getShaderMaybe(id, { published = false } = {}) {
  if (!isUuid(id)) return Promise.resolve(null);
  const route = currentAppRoute();
  const publicView = published || (route.id === id && route.view);
  return studioRead(publicView ? "view" : "document", id).catch(missingAsNull);
}

export function createShader(row) {
  return commitShaderDocument({
    shaderId: row.id,
    create: true,
    kind: row.kind,
    source: row.source,
    composition: row.composition,
    features: row.features,
    parameterValues: row.parameter_values,
    inputPath: row.input_path,
    inputName: row.input_name,
    inputMimeType: row.input_mime_type,
    dependencySnapshots: row.dependency_snapshots,
    checkpointKind: row.is_public ? "publish" : "initial",
    metadata: {
      name: row.name, description: row.description, is_public: row.is_public,
      thumbnail_path: row.thumbnail_path, thumbnail_small_path: row.thumbnail_small_path, thumbnail_bucket: row.thumbnail_bucket,
      figma_shader_id: row.figma_shader_id, figma_shader_kind: row.figma_shader_kind, figma_shader_version: row.figma_shader_version,
    },
  });
}

export function updateShader(id, metadata, { expectedStateRevision, expectedUpdatedAt } = {}) {
  return studioWrite("update", { id, expected: expectedStateRevision, expectedUpdatedAt, metadata });
}

export function commitShaderDocument(options) {
  return studioCommit("commit", options);
}

export function getShaderPlanBuildStatus(id, revision) {
  return studioRead("plan-status", id, { revision });
}

export function claimShaderPlanBuild(id, revision) {
  return studioWrite("plan-claim", { id, revision });
}

export function releaseShaderPlanBuild(id, { revision, leaseId }) {
  return studioWrite("plan-release", { id, revision, leaseId });
}

export function getShadersByIds(ids) {
  const unique = [...new Set((ids || []).filter(isUuid))];
  return unique.length ? studioRead("dependencies", null, { id: unique }) : Promise.resolve([]);
}

export function listShaderVersions(id, { beforeVersion, limit = 50 } = {}) {
  return studioRead("versions", id, { before: beforeVersion, limit });
}

export async function listAllShaderVersions(id) {
  const versions = [];
  let beforeVersion;
  while (true) {
    const page = await listShaderVersions(id, { beforeVersion, limit: 100 });
    versions.push(...page);
    if (page.length < 100) return versions;
    beforeVersion = page[page.length - 1].version_number;
  }
}

export function getShaderVersion(id, versionId) {
  return studioRead("version", id, { version: versionId });
}

export function restoreShaderVersion(options) {
  return studioCommit("restore", options);
}

export function deleteShader(id) {
  return studioWrite("delete", { id });
}
function assetExtension(fileName, contentType) {
  const mimeExtensions = {
    "image/jpeg": "jpg",
    "image/png": "png",
    "image/svg+xml": "svg",
    "image/webp": "webp",
    "video/mp4": "mp4",
    "video/webm": "webm",
    "audio/mpeg": "mp3",
    "audio/mp3": "mp3",
    "audio/wav": "wav",
    "audio/wave": "wav",
    "audio/x-wav": "wav",
    "audio/ogg": "ogg",
    "audio/mp4": "m4a",
    "audio/aac": "aac",
    "audio/flac": "flac",
    "audio/x-m4a": "m4a",
    "audio/m4a": "m4a",
  };
  return (
    mimeExtensions[contentType] ||
    fileName?.split(".").pop()?.toLowerCase().replace(/[^a-z0-9]/g, "") ||
    "bin"
  );
}

async function sha256Hex(blob, cryptoApi = globalThis.crypto) {
  if (!cryptoApi?.subtle?.digest) {
    throw new Error("Secure asset hashing is unavailable in this browser.");
  }
  const digest = await cryptoApi.subtle.digest("SHA-256", await blob.arrayBuffer());
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

export async function contentAddressedAssetPath({
  ownerId,
  shaderId,
  role,
  blob,
  fileName,
  contentType,
  cryptoApi = globalThis.crypto,
}) {
  const safeRole =
    String(role || "asset")
      .replace(/[^a-zA-Z0-9_-]/g, "-")
      .replace(/^-+|-+$/g, "") || "asset";
  const extension = assetExtension(
    fileName,
    contentType || blob?.type || "application/octet-stream"
  );
  const digest = await sha256Hex(blob, cryptoApi);
  return `${ownerId}/${shaderId}/assets/${safeRole}-${digest}.${extension}`;
}

export async function uploadAsset({
  ownerId, shaderId, role, blob, fileName, contentType,
  bucket = ASSET_BUCKET, cryptoApi = globalThis.crypto,
}) {
  if (blob.size > MAX_MEDIA_BYTES) throw new Error("Input media must be 25 MB or smaller.");
  const mime = contentType || blob.type || "application/octet-stream";
  const path = await contentAddressedAssetPath({ ownerId, shaderId, role, blob, fileName, contentType: mime, cryptoApi });
  const sha256 = /-([a-f0-9]{64})\.[a-z0-9]+$/.exec(path)[1];
  return studioUpload(blob, { ownerId, id: shaderId, role, fileName, bucket, path, contentType: mime, sha256 });
}

export function uploadThumbnailAsset(options) {
  return uploadAsset({ ...options, bucket: options.public ? THUMBNAIL_BUCKET : ASSET_BUCKET });
}

function listAssetPaths(ownerId, id, bucket) {
  return ownerId && id ? studioRead("assets", id, { ownerId, bucket }) : Promise.resolve([]);
}

export function listShaderAssetPaths(ownerId, id) {
  return listAssetPaths(ownerId, id, ASSET_BUCKET);
}

export function listShaderThumbnailPaths(ownerId, id) {
  return listAssetPaths(ownerId, id, THUMBNAIL_BUCKET);
}

export function listRetainedShaderAssetPaths(id) {
  return id ? studioRead("retained-assets", id) : Promise.resolve([]);
}

export async function uploadShaderPlan({ ownerId, shaderId, markdown }) {
  await studioPlan(ownerId, shaderId, "PUT", markdown);
  return shaderPlanPath(ownerId, shaderId);
}

export async function downloadShaderPlan(ownerId, shaderId) {
  return (await studioPlan(ownerId, shaderId)).text();
}

export async function isShaderPlanBuilt(_ownerId, shaderId, revision) {
  return (await getShaderPlanBuildStatus(shaderId, revision)) === "built";
}

export function markShaderPlanBuilt(_ownerId, id, revision) {
  return studioWrite("plan-built", { id, revision });
}

export async function listShaderPlanBuildPaths(ownerId, id) {
  const plan = shaderPlanPath(ownerId, id);
  return (await listAssetPaths(ownerId, id, PLAN_BUCKET)).filter((path) => path !== plan);
}

export function removeShaderPlan(ownerId, id) {
  return studioPlan(ownerId, id, "DELETE");
}

async function removePaths(paths, bucket) {
  const filtered = [...new Set(paths.filter(Boolean))];
  for (let offset = 0; offset < filtered.length; offset += 100) {
    await studioWrite("remove-assets", { paths: filtered.slice(offset, offset + 100), bucket });
  }
}

export function removeAssets(paths) {
  return removePaths(paths, ASSET_BUCKET);
}

export function removeThumbnailAssets(paths) {
  return removePaths(paths, THUMBNAIL_BUCKET);
}

export async function downloadAsset(path) {
  const response = await cloudFetch(studioAssetUrl(path, { bucket: ASSET_BUCKET }));
  return (await checkedCloudResponse(response)).blob();
}

export async function getAssetUrl(path, _expiresIn, { viewerId } = {}) {
  const route = currentAppRoute();
  return studioAssetUrl(path, { bucket: ASSET_BUCKET, id: viewerId || (route.view ? route.id : null) });
}

export async function getAssetUrls(paths, expiresIn, options) {
  const keys = [...new Set(paths.filter(Boolean))];
  const urls = await Promise.all(keys.map((path) => getAssetUrl(path, expiresIn, options)));
  return Object.fromEntries(keys.map((path, index) => [path, urls[index]]));
}

export function getPublicThumbnailUrl(path) {
  return studioAssetUrl(path, { bucket: THUMBNAIL_BUCKET });
}

export async function getThumbnailUrls(shaders) {
  const full = {};
  const small = {};
  for (const row of shaders || []) {
    const bucket = row.thumbnail_bucket || ASSET_BUCKET;
    const resolve = (path) => studioAssetUrl(path, {
      bucket,
      id: row.is_public && path && !path.includes("/") ? row.id : null,
    });
    const fullUrl = resolve(row.thumbnail_path);
    const smallUrl = resolve(row.thumbnail_small_path) || fullUrl;
    if (fullUrl) full[row.id] = fullUrl;
    if (smallUrl) small[row.id] = smallUrl;
  }
  return { full, small };
}

function currentAppRoute() {
  return typeof window === "undefined" ? {} : getAppRoute();
}

function appBasePathname() {
  return new URL(import.meta.env.BASE_URL, window.location.origin).pathname;
}

export function makeHomeUrl() {
  return new URL(import.meta.env.BASE_URL, window.location.origin).toString();
}

export function getAppRoute() {
  return parseAppRoute(window.location.pathname, appBasePathname());
}

export function getShaderRouteId() {
  return getAppRoute().id;
}

export function makeShareUrl(id, kind) {
  const url = new URL(import.meta.env.BASE_URL, window.location.origin);
  if (id) url.pathname = appItemPathname(id, kind, appBasePathname());
  return url.toString();
}

export function makePublishedShareUrl(id, kind) {
  return makeViewUrl(id, kind);
}

export function makeEmbedUrl(id, kind) {
  const url = new URL(import.meta.env.BASE_URL, window.location.origin);
  if (id) url.pathname = appEmbedPathname(id, kind, appBasePathname());
  return url.toString();
}

export function makeViewUrl(id, kind) {
  const url = new URL(import.meta.env.BASE_URL, window.location.origin);
  if (id) url.pathname = appViewPathname(id, kind, appBasePathname());
  return url.toString();
}

export function makeProfileUrl(identifier) {
  const url = new URL(import.meta.env.BASE_URL, window.location.origin);
  if (identifier) {
    url.pathname = appProfilePathname(identifier, appBasePathname());
  }
  return url.toString();
}
