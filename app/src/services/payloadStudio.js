import { checkedCloudResponse, cloudFetch } from "../lib/cloudFetch.js";

const endpoint = "/api/studio";

export function studioUrl(path = "", params = {}) {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    for (const item of Array.isArray(value) ? value : [value]) {
      if (item != null) query.append(key, item);
    }
  }
  return `${endpoint}${path}${query.size ? `?${query}` : ""}`;
}

export async function studioRead(action, id = null, params = {}) {
  const response = await cloudFetch(studioUrl("", { action, id, ...params }));
  return (await checkedCloudResponse(response)).json();
}

export async function studioWrite(action, data = {}) {
  const response = await cloudFetch(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action, ...data }),
  });
  return (await checkedCloudResponse(response)).json();
}

export function studioAssetUrl(path, options = {}) {
  return path ? studioUrl("/media", { path, ...options }) : null;
}

export async function studioUpload(blob, { ownerId, id, role, fileName, bucket, path, contentType, sha256 }) {
  const options = { ownerId, id, role, fileName, bucket, path };
  if (blob.size <= 512 * 1024) {
    const response = await cloudFetch(studioUrl("/media", options), {
      method: "POST", headers: { "Content-Type": contentType }, body: blob,
    });
    return (await (await checkedCloudResponse(response)).json()).path;
  }

  const mediaAction = async (action, body) => {
    const response = await cloudFetch(studioUrl("/media", { action }), {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
    return (await checkedCloudResponse(response)).json();
  };
  const { upload, receipt, done, path: existingPath } = await mediaAction("start", {
    ...options, contentType, byteLength: blob.size, sha256,
  });
  if (done) return existingPath;
  const stored = await cloudFetch(upload.url, {
    method: upload.method,
    headers: upload.headers,
    body: blob,
    credentials: "omit",
    referrerPolicy: "no-referrer",
  }, 180_000);
  await checkedCloudResponse(stored);
  return (await mediaAction("finish", { receipt })).path;
}

export async function studioPlan(ownerId, id, method = "GET", markdown) {
  const response = await cloudFetch(studioUrl("/plan", { ownerId, id }), {
    method,
    ...(markdown === undefined ? {} : { headers: { "Content-Type": "text/markdown; charset=utf-8" }, body: markdown }),
  });
  return checkedCloudResponse(response);
}

export function studioCommit(action, options) {
  const {
    shaderId, expectedStateRevision, expectedUpdatedAt, versionId, checkpointKind, summary,
    metadata, create, publishDependencies, planBuild, source, kind, parameterValues,
    composition, features, inputPath, inputName, inputMimeType, dependencySnapshots, checkpointDependencySnapshots,
  } = options;
  return studioWrite(action, {
    id: shaderId,
    expected: expectedStateRevision,
    expectedUpdatedAt,
    create,
    version: versionId,
    checkpoint: checkpointKind,
    summary,
    metadata: metadata || {},
    publishDependencies,
    planBuild,
    checkpointDependencySnapshots,
    document: action === "commit" ? {
      source, kind, composition, features, parameter_values: parameterValues,
      input_path: inputPath, input_name: inputName, input_mime_type: inputMimeType,
      dependency_snapshots: dependencySnapshots,
    } : undefined,
  });
}
