import assert from "node:assert/strict";
import test from "node:test";
import {
  commitShaderDocument, contentAddressedAssetPath, getShaderMaybe, getShadersByIds, getThumbnailUrls,
  listShaderVersions, restoreShaderVersion, updateShader, uploadAsset,
} from "./shaders.js";

const id = "a3123ec7-ce44-4d00-b0e8-623fa7920611";
const owner = "946c997d-241a-47d2-840b-c55eafd32bc7";
const json = (body, status = 200) => Response.json(body, { status });

function mockFetch(context, respond) {
  const original = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(input, "https://studio.example");
    calls.push({ url, init });
    return respond(url, init);
  };
  context.after(() => { globalThis.fetch = original; });
  return calls;
}

test("content-addressed asset paths are immutable and role-scoped", async () => {
  const input = { ownerId: owner, shaderId: id, role: "fill/photo", blob: new Blob(["pixels"]), contentType: "image/png" };
  const path = await contentAddressedAssetPath(input);
  assert.match(path, new RegExp(`^${owner}/${id}/assets/fill-photo-[a-f0-9]{64}\\.png$`));
  assert.equal(path, await contentAddressedAssetPath(input));
  assert.notEqual(path, await contentAddressedAssetPath({ ...input, blob: new Blob(["different"]) }));
});

test("small uploads send the bytes and immutable path to Payload", async (context) => {
  const calls = mockFetch(context, (url) => json({ path: url.searchParams.get("path") }));
  const blob = new Blob(["image"], { type: "image/png" });
  const path = await uploadAsset({ ownerId: owner, shaderId: id, role: "input", blob, fileName: "demo.png" });
  assert.equal(calls[0].url.pathname, "/api/studio/media");
  assert.equal(calls[0].url.searchParams.get("id"), id);
  assert.equal(calls[0].url.searchParams.get("ownerId"), owner);
  assert.equal(calls[0].init.method, "POST");
  assert.equal(calls[0].init.body, blob);
  assert.match(path, /\/assets\/input-[a-f0-9]{64}\.png$/);
});

test("large uploads use the signed PUT without sending app credentials", async (context) => {
  const calls = mockFetch(context, (url, init) => {
    const action = url.searchParams.get("action");
    if (action === "start") return json({ receipt: "receipt", upload: { method: "PUT", url: "https://storage.example/signed", headers: { "Content-Type": "video/mp4" } } });
    if (url.hostname === "storage.example") return new Response(null, { status: 200 });
    if (action === "finish") {
      assert.deepEqual(JSON.parse(init.body), { receipt: "receipt" });
      return json({ path: "saved" });
    }
    throw new Error("Unexpected media request");
  });
  const blob = new Blob([new Uint8Array(600_000)], { type: "video/mp4" });
  assert.equal(await uploadAsset({ ownerId: owner, shaderId: id, role: "fill", blob, fileName: "demo.mp4" }), "saved");
  assert.equal(JSON.parse(calls[0].init.body).byteLength, blob.size);
  assert.equal(calls[1].init.credentials, "omit");
});

test("published thumbnails use snapshot authorization and private thumbnails use their owner session", async () => {
  const urls = await getThumbnailUrls([
    { id, is_public: true, thumbnail_path: "public.webp", thumbnail_bucket: "shader-thumbnails" },
    { id: owner, is_public: false, thumbnail_path: "private.webp" },
  ]);
  assert.equal(new URL(urls.full[id], "https://studio.example").searchParams.get("id"), id);
  assert.equal(new URL(urls.full[owner], "https://studio.example").searchParams.get("id"), null);
  assert.equal(urls.full[id], urls.small[id]);
});

test("commit forwards full visual state, checkpoint pins, and plan lease", async (context) => {
  const calls = mockFetch(context, () => json({ id }));
  const pins = { "cloud:example": { source: "pinned" } };
  const composition = { fills: [{ id: "one" }], effects: [] };
  await commitShaderDocument({
    shaderId: id, expectedStateRevision: 3, expectedUpdatedAt: "now", kind: "composition", composition,
    dependencySnapshots: pins, checkpointDependencySnapshots: pins, checkpointKind: "manual",
    inputPath: null, metadata: { name: "New", is_public: false }, planBuild: { revision: "current", leaseId: "lease" },
  });
  const data = JSON.parse(calls[0].init.body);
  assert.equal(data.action, "commit");
  assert.equal(data.expected, 3);
  assert.equal(data.expectedUpdatedAt, "now");
  assert.equal(data.checkpoint, "manual");
  assert.deepEqual(data.document.composition, composition);
  assert.deepEqual(data.document.dependency_snapshots, pins);
  assert.deepEqual(data.checkpointDependencySnapshots, pins);
  assert.equal(data.document.input_path, null);
  assert.deepEqual(data.planBuild, { revision: "current", leaseId: "lease" });
});

test("metadata and restore preserve stale-state errors", async (context) => {
  const calls = mockFetch(context, () => json({ error: "shader_state_conflict", code: "40001" }, 409));
  const conflict = (error) => error.status === 409 && error.code === "40001";
  await assert.rejects(updateShader(id, { name: "New" }, { expectedStateRevision: 3 }), conflict);
  await assert.rejects(restoreShaderVersion({ shaderId: id, versionId: "saved", expectedStateRevision: 4 }), conflict);
  assert.deepEqual(calls.map(({ init }) => JSON.parse(init.body).expected), [3, 4]);
});

test("missing documents return null and dependencies use repeated ID parameters", async (context) => {
  const calls = mockFetch(context, (url) => url.searchParams.get("action") === "document" ? json({ error: "Unavailable" }, 404) : json([]));
  assert.equal(await getShaderMaybe(id), null);
  assert.equal(await getShaderMaybe("draft:one"), null);
  await getShadersByIds([id, id, owner]);
  await listShaderVersions(id, { beforeVersion: 5, limit: 4 });
  assert.deepEqual(calls[1].url.searchParams.getAll("id"), [id, owner]);
  assert.equal(calls[2].url.searchParams.get("before"), "5");
  assert.equal(calls[2].url.searchParams.get("limit"), "4");
});
