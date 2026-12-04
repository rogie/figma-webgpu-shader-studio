import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { PilotArchive } from '../src/collections/PilotArchive'
import { PilotMedia } from '../src/collections/PilotMedia'
import { archiveEntry, archiveId, isArchiveId, snapshotKey } from '../src/pilot/archive'
import { commitComposition, managedPayload, ownerDigest, readComposition } from '../src/pilot/store'
import type { Manifest, Snapshot } from '../src/pilot/archive'

const bundleFile = process.argv[2]
assert.ok(bundleFile, 'Pass a private export bundle path.')
assert.equal(process.env.FIGMA_INFRA_ENV, 'staging', 'Import must run against Figma staging.')
assert.ok(process.env.FIGMA_PROJECT_ID, 'Link a separate Payload staging tenant before importing.')

type Export = {
  source: Snapshot & { id: string; name: string; is_public: boolean }
  versions: (Snapshot & { shader_id: string; version_number: number; snapshot_schema_version: number | null; created_at: string })[]
  assets: { bucket: string; path: string; size: number; mime: string; sha256: string; owned: boolean; exists: boolean; file: string }[]
}
const bundle = JSON.parse(await readFile(bundleFile, 'utf8')) as Export
const { id, name } = bundle.source
assert.ok(isArchiveId(id) && bundle.source.kind === 'composition' && bundle.source.is_public)
assert.ok(bundle.versions.length && bundle.versions.every((v) => v.shader_id === id))
assert.equal(new Set(bundle.versions.map((v) => v.version_number)).size, bundle.versions.length)
assert.ok(bundle.versions.some((v) => v.snapshot_schema_version === 2))
const work = dirname(bundleFile)
const codeFile = join(work, 'codes.json')
try {
  await writeFile(codeFile, JSON.stringify({ owner: randomBytes(32).toString('base64url'), viewer: randomBytes(32).toString('base64url') }), { mode: 0o600, flag: 'wx' })
} catch (error) {
  if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
}
const { owner, viewer } = JSON.parse(await readFile(codeFile, 'utf8'))
const payload = await managedPayload()

async function saveEntry(key: string, data: Record<string, unknown>) {
  const prior = await archiveEntry(key)
  if (!prior) await payload.create({ collection: PilotArchive.slug, data: { key, data }, overrideAccess: true })
  assert.deepEqual(await archiveEntry(key), data)
}

const assets: Manifest['assets'] = []
for (const [index, asset] of bundle.assets.entries()) {
  assert.ok(asset.owned && asset.exists && ['shader-assets', 'shader-thumbnails'].includes(asset.bucket))
  assert.equal(basename(asset.file), asset.file)
  assert.ok(['image/png', 'image/webp'].includes(asset.mime))
  const buffer = await readFile(join(work, asset.file))
  assert.equal(buffer.length, Number(asset.size))
  assert.equal(createHash('sha256').update(buffer).digest('hex'), asset.sha256)
  const filename = `${id}-${index}-${asset.sha256.slice(0, 12)}.${asset.mime === 'image/webp' ? 'webp' : 'png'}`
  const { docs: [existing] } = await payload.find({ collection: PilotMedia.slug, where: { filename: { equals: filename } }, limit: 1, overrideAccess: true, pagination: false })
  const stored = existing ?? await payload.create({ collection: PilotMedia.slug, data: {}, file: { data: buffer, mimetype: asset.mime, name: filename, size: buffer.length }, overrideAccess: true })
  assert.equal(stored.filename, filename)
  assert.equal(stored.filesize, buffer.length)
  assets.push({ filename, bucket: asset.bucket, path: asset.path, size: buffer.length, mime: asset.mime, sha256: asset.sha256 })
}

await saveEntry(snapshotKey(id, 'current'), bundle.source)
for (const version of bundle.versions) await saveEntry(snapshotKey(id, version.version_number), version)

const manifest: Manifest = {
  name, ownerDigest: ownerDigest(owner), viewerDigest: ownerDigest(viewer), assets,
  history: bundle.versions.map((version) => ({ version: version.version_number, restorable: version.snapshot_schema_version === 2, created: version.created_at })),
}
await saveEntry(archiveId(id), manifest)
if (!(await readComposition(archiveId(id)))) {
  assert.ok(await commitComposition(archiveId(id), manifest.ownerDigest, 0, { active: 'current', shared: null }))
}
console.log(`Imported one composition, ${manifest.history.length} versions, and ${assets.length} media files.`)
