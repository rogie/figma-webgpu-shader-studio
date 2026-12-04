import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { isStudioMime, MAX_STUDIO_MEDIA_BYTES } from "../../src/pilot/studio-media-types.ts";
import { assetPathOwner, referenceId, studioReferenceKeys } from "../../src/pilot/studio-model.ts";

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const digest = /^[a-f0-9]{64}$/;
const buckets = new Set(["shader-assets", "shader-thumbnails", "shader-plans"]);

function key(bucket, path) {
  return `${bucket}/${path}`;
}

export function legacyPlanAsset(path) {
  const [, shaderId, file, marker, ...rest] = path.split("/");
  if (file === "plan.md" && marker == null) return { shaderId };
  if (file === "plan-builds" && !rest.length && /^[a-f0-9]{64}\.md$/.test(marker || "")) {
    return { shaderId, revision: marker.slice(0, -3) };
  }
  return null;
}

export async function readVerifiedAsset(directory, asset) {
  if (!digest.test(asset.sha256)) throw new Error("Invalid asset digest.");
  const data = await readFile(join(directory, "files", asset.sha256));
  if (data.byteLength !== asset.size || createHash("sha256").update(data).digest("hex") !== asset.sha256) {
    throw new Error("Asset bytes did not match the export.");
  }
  return data;
}

export function findAssetReferences(value, paths = new Set()) {
  if (!value || typeof value !== "object") return paths;
  for (const [property, child] of Object.entries(value)) {
    if ((property === "assetPath" || property === "input_path") && typeof child === "string" && child) paths.add(child);
    else findAssetReferences(child, paths);
  }
  return paths;
}

function countMissingDependencies(row, shaderIds, pins) {
  let missing = 0;
  for (const reference of studioReferenceKeys(row)) {
    const id = referenceId(reference);
    if (!shaderIds.has(id) && !pins[reference]?.source && !pins[`cloud:${id}`]?.source && !pins[id]?.source) missing++;
  }
  return missing;
}

export async function verifyBundle(directory) {
  const manifest = JSON.parse(await readFile(join(directory, "manifest.json"), "utf8"));
  for (const list of ["owners", "identities", "profiles", "shaders", "versions", "builtPlans", "assets"]) {
    if (!Array.isArray(manifest[list])) throw new Error(`Bundle is missing ${list}.`);
  }
  if (manifest.version !== 1 || !manifest.owners.length || !manifest.shaders.length) throw new Error("Unsupported or empty export.");
  const owners = new Set(manifest.owners);
  if ([...owners].some((id) => !uuid.test(id))) throw new Error("Invalid source owner.");
  const shaderIds = new Set();
  const shaderOwners = new Map();
  const shaderKinds = new Map();
  for (const row of manifest.shaders) {
    if (!uuid.test(row.id) || shaderIds.has(row.id) || !owners.has(row.owner_id) ||
        !["effect", "fill", "composition"].includes(row.kind)) throw new Error("Invalid or duplicate shader document.");
    shaderIds.add(row.id);
    shaderOwners.set(row.id, row.owner_id);
    shaderKinds.set(row.id, row.kind);
  }

  const identityOwners = new Map();
  const linked = new Set();
  function checkIdentityAlias(provider, subject, owner) {
    const alias = key(provider, subject);
    if (identityOwners.has(alias) && identityOwners.get(alias) !== owner) throw new Error("Conflicting identity mapping.");
    identityOwners.set(alias, owner);
  }
  for (const identity of manifest.identities) {
    const email = identity.email;
    if (!owners.has(identity.id) || !["figma", "github", "email"].includes(identity.provider) || typeof identity.subject !== "string" ||
        !identity.subject || identity.subject !== identity.subject.trim() || identity.subject.length > 256 ||
        /[\u0000-\u001f\u007f]/.test(identity.subject) ||
        (email != null && (typeof email !== "string" || email !== email.toLowerCase() ||
          email.length > 254 || !/^[^\s@]+@figma\.com$/.test(email))) ||
        (identity.provider === "email" && identity.subject !== email)) throw new Error("Invalid identity mapping.");
    checkIdentityAlias(identity.provider, identity.subject, identity.id);
    if (email && identity.provider !== "email") checkIdentityAlias("email", email, identity.id);
    if (identity.provider !== "email") linked.add(identity.id);
  }
  if ([...shaderOwners.values()].some((id) => !linked.has(id))) throw new Error("Every imported owner needs a verified Figma or GitHub identity.");
  const profiles = new Set();
  for (const profile of manifest.profiles) {
    if (!owners.has(profile.id) || profiles.has(profile.id)) throw new Error("Invalid or duplicate author profile.");
    profiles.add(profile.id);
  }

  const assets = new Map();
  for (const asset of manifest.assets) {
    const location = assetPathOwner(asset.path);
    if (!buckets.has(asset.bucket) || !location || !digest.test(asset.sha256) ||
        !Number.isSafeInteger(asset.size) || asset.size < 1) throw new Error("Invalid asset metadata.");
    if (asset.bucket !== "shader-plans" && (!isStudioMime(asset.mime) || asset.size > MAX_STUDIO_MEDIA_BYTES)) {
      throw new Error("Asset media type or size is unsupported by Payload.");
    }
    if (asset.bucket === "shader-plans" && !legacyPlanAsset(asset.path)) throw new Error("Unrecognized legacy plan object.");
    if (shaderOwners.get(location.shaderId) !== location.ownerId) throw new Error("Asset folder does not match an authorized document.");
    const id = key(asset.bucket, asset.path);
    if (assets.has(id)) throw new Error("Duplicate asset object.");
    await readVerifiedAsset(directory, asset);
    assets.set(id, asset);
  }

  const versions = new Map();
  const checkpointIds = new Set();
  for (const record of manifest.versions) {
    const id = key(record.shader_id, record.version_number);
    if (!shaderIds.has(record.shader_id) || !Number.isSafeInteger(record.version_number) || record.version_number < 1 ||
        !uuid.test(record.id) || versions.has(id) || checkpointIds.has(record.id)) throw new Error("Invalid or duplicate version checkpoint.");
    versions.set(id, record);
    checkpointIds.add(record.id);
  }
  for (const plan of manifest.builtPlans) {
    if (!shaderIds.has(plan.shaderId) || !digest.test(plan.revision)) throw new Error("Invalid plan build marker.");
  }

  let missingMedia = 0;
  let missingDependencies = 0;
  for (const row of [...manifest.shaders, ...manifest.versions]) {
    missingDependencies += countMissingDependencies({ ...row, kind: row.kind || shaderKinds.get(row.shader_id) }, shaderIds, row.dependency_snapshots || {});
    for (const path of findAssetReferences(row)) if (!assets.has(key("shader-assets", path))) missingMedia++;
    for (const path of [row.thumbnail_path, row.thumbnail_small_path]) {
      if (path && !assets.has(key(row.thumbnail_bucket || "shader-assets", path))) missingMedia++;
    }
  }
  if (missingMedia || missingDependencies) {
    throw new Error(`Export is incomplete (${missingMedia} media references, ${missingDependencies} shader dependencies). Include the missing sources or recover their files before importing.`);
  }
  return manifest;
}
