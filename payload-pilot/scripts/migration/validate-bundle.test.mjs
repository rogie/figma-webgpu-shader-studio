import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { legacyPlanAsset, verifyBundle } from "./validate-bundle.mjs";

async function sample(context) {
  const dir = await mkdtemp(join(tmpdir(), "shader-studio-import-test-"));
  context.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(join(dir, "files"));
  const owner = "946c997d-241a-47d2-840b-c55eafd32bc7";
  const id = "a3123ec7-ce44-4d00-b0e8-623fa7920611";
  const path = `${owner}/${id}/assets/file.png`;
  const data = Buffer.from("fixture-media");
  const sha256 = createHash("sha256").update(data).digest("hex");
  const bundle = {
    version: 1, owners: [owner], identities: [{ id: owner, provider: "figma", subject: "verified-test-id" }], profiles: [],
    shaders: [{ id, name: "Example", owner_id: owner, kind: "composition", composition: { fills: [{ paint: { image: { assetPath: path } } }] } }],
    versions: [{ id: "da04a334-0bd8-4f3c-b8c8-008c42a6ff41", shader_id: id, version_number: 1, input_path: path }],
    builtPlans: [],
    assets: [{ bucket: "shader-assets", path, sha256, size: data.length, mime: "image/png" }],
  };
  await writeFile(join(dir, "files", sha256), data);
  const write = () => writeFile(join(dir, "manifest.json"), JSON.stringify(bundle));
  await write();
  return { dir, bundle, write, filename: join(dir, "files", sha256) };
}

test("migration preflight accounts for owners, revisions, and shared file bytes", async (context) => {
  const { dir, bundle } = await sample(context);
  assert.deepEqual(await verifyBundle(dir), bundle);
});

test("migration preflight rejects missing shader dependencies and corrupt historical media", async (context) => {
  const { dir, bundle, write, filename } = await sample(context);
  bundle.shaders[0].composition.effects = [{ shaderId: "cloud:a-dependency-missing-from-export" }];
  await write();
  await assert.rejects(verifyBundle(dir), /1 shader dependencies/);
  await writeFile(filename, "invalid bytes");
  await assert.rejects(verifyBundle(dir), /Asset bytes did not match/);
});

test("migration preflight requires verified provider subjects for all document owners", async (context) => {
  const { dir, bundle, write } = await sample(context);
  bundle.identities = [];
  await write();
  await assert.rejects(verifyBundle(dir), /verified Figma or GitHub identity/);
});

test("migration preflight detects implicit email alias collisions across providers", async (context) => {
  const { dir, bundle, write } = await sample(context);
  const other = "43d2921d-4ad5-4939-a340-c6d1a5fb6ed4";
  bundle.owners.push(other);
  bundle.identities[0].email = "fixture@figma.com";
  bundle.identities.push({ id: other, provider: "github", subject: "42", email: "fixture@figma.com" });
  await write();
  await assert.rejects(verifyBundle(dir), /Conflicting identity mapping/);
});

test("migration preflight rejects noncanonical provider subjects before writing aliases", async (context) => {
  const { dir, bundle, write } = await sample(context);
  bundle.identities[0].subject = " verified-test-id ";
  await write();
  await assert.rejects(verifyBundle(dir), /Invalid identity mapping/);
});

test("migration preflight recognizes the original plan build-marker folder", async (context) => {
  const { dir, bundle, write } = await sample(context);
  const id = bundle.shaders[0].id;
  const owner = bundle.owners[0];
  const revision = "d".repeat(64);
  const path = `${owner}/${id}/plan-builds/${revision}.md`;
  bundle.assets.push({ ...bundle.assets[0], bucket: "shader-plans", mime: "text/markdown", path });
  await write();
  assert.deepEqual(legacyPlanAsset(path), { shaderId: id, revision });
  await verifyBundle(dir);
});

test("migration preflight recognizes legacy single shader fills and rejects unsupported media", async (context) => {
  const { dir, bundle, write } = await sample(context);
  bundle.shaders[0].composition = { fill: { type: "shader", shaderId: "cloud:legacy-fill" } };
  await write();
  await assert.rejects(verifyBundle(dir), /1 shader dependencies/);
  bundle.shaders[0].composition = {};
  bundle.assets[0].mime = "application/octet-stream";
  await write();
  await assert.rejects(verifyBundle(dir), /media type or size is unsupported/);
});
