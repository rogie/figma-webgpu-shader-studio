import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { registerHooks } from 'node:module'
import { beforeEach, test } from 'node:test'

const assets = new Map()
const cleanup = new Map()
const owner = '01111111-1111-4111-8111-111111111111'
const secondOwner = '02222222-2222-4222-8222-222222222222'
const id = '08888888-8888-4888-8888-888888888888'
const fixture = Buffer.from('Shader Studio media receipt test')
const hash = createHash('sha256').update(fixture).digest('hex')
let staged = fixture
let published = null
let retainedDocuments = []
let stagedInstructions = null
const payload = {
  secret: 'test-media-receipts',
  collections: { 'studio-media': { config: { upload: { handlers: [
    async (_req, { doc }) => doc ? new Response(doc.data) : new Response(staged),
  ] } } } },
  find: async ({ collection, where }) => {
    if (collection === 'pilot-revisions') return { docs: [...cleanup.values()].map((row) => ({ ...row, compositionId: row.id })) }
    return { docs: where ? [assets.get(where.assetKey?.equals)].filter(Boolean) : [...assets.values()] }
  },
  create: async ({ data, file }) => {
    if (assets.has(data.assetKey)) throw new Error('Duplicate media key.')
    const asset = { ...data, filename: file.name, mimeType: file.mimetype, data: file.data, filesize: file.size, createdAt: '2026-01-01T00:00:00Z' }
    assets.set(data.assetKey, asset)
    return asset
  },
}
globalThis.studioMediaTests = {
  payload,
  start: async ({ filesize, filename, mimeType }) => {
    stagedInstructions = { filesize, filename, mimeType }
    return {
      type: 'http', file: { filename, mimeType, size: filesize, uploadReference: {} },
      request: { method: 'PUT', headers: { 'Content-Type': mimeType }, url: 'https://example.test/upload' },
    }
  },
  finish: async () => ({ data: staged, name: 'staged-png' }),
  publicDocument: async () => published,
  retainedMediaDocuments: async () => retainedDocuments,
  readComposition: async (id) => cleanup.get(id),
  commitComposition: async (id, ownerDigest, revision, state) => {
    if ((cleanup.get(id)?.revision ?? 0) !== revision) return false
    cleanup.set(id, { id, ownerDigest, revision: revision + 1, state })
    return true
  },
}
const mock = {
  payload: 'export const createPayloadRequest=async ({req})=>req||{}',
  'payload/internal': 'export const {start:getUploadInstructions,finish:getFileFromUploadInstructions}=globalThis.studioMediaTests',
  './store': 'export const managedPayload=async()=>globalThis.studioMediaTests.payload; export const {readComposition,commitComposition}=globalThis.studioMediaTests',
  './studio': 'export const {publicDocument:studioPublicDocument,retainedMediaDocuments:studioRetainedMediaDocuments}=globalThis.studioMediaTests; export const publicDocumentHasAsset=(doc,path,bucket)=>doc.path===path&&doc.bucket===bucket; export const studioAssetOwnerCanRead=async()=>true',
}
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (['/studio-media.ts', '/studio-media-gc.ts'].some((source) => context.parentURL?.endsWith(source))) {
      if (mock[specifier]) return { shortCircuit: true, url: `data:text/javascript,${encodeURIComponent(mock[specifier])}` }
      if (specifier.startsWith('./') || specifier.startsWith('../')) return next(`${specifier}.ts`, context)
    }
    if (context.parentURL?.endsWith('/StudioMedia.ts') && specifier.startsWith('../')) return next(`${specifier}.ts`, context)
    return next(specifier, context)
  },
})
const {
  beginStudioUpload, finishStudioUpload, normalizedUploadMetadata, readBoundedBytes,
  queueStudioMediaRemoval, storeStudioAsset, studioAssetAccess, studioUploadPath, uploadStudioBytes,
} = await import('../src/pilot/studio-media.ts')
const { studioMediaCleanupReport } = await import('../src/pilot/studio-media-gc.ts')
hooks.deregister()

const metadata = { ownerId: owner, id, role: 'input!', bucket: 'shader-assets', contentType: 'image/png' }
beforeEach(() => {
  assets.clear()
  cleanup.clear()
  staged = fixture
  stagedInstructions = null
  published = null
  retainedDocuments = []
})

test('pins the receipt to owner and digest before copying bytes to an immutable final key', async () => {
  const started = await beginStudioUpload(metadata, fixture.length, hash)
  assert.equal(started.upload.method, 'PUT')
  assert.equal(await finishStudioUpload(secondOwner, started.receipt), null)
  assert.equal(await finishStudioUpload(owner, `${started.receipt}x`), null)
  staged = Buffer.alloc(fixture.length, 'X')
  assert.equal(await finishStudioUpload(owner, started.receipt), null)
  staged = fixture
  assert.equal(await finishStudioUpload(owner, started.receipt), started.path)
  assert.deepEqual((await beginStudioUpload(metadata, fixture.length, hash)), { done: true, path: started.path })
  const row = [...assets.values()][0]
  assert.equal(row.filename.startsWith('asset-'), true)
  assert.ok(row.data.equals(fixture))
})

test('rejects cross-owner media metadata and browser-selected paths with a mismatched digest', async () => {
  assert.equal(normalizedUploadMetadata({ ...metadata, ownerId: secondOwner }, owner), null)
  const invalid = { ...metadata, path: `${owner}/${id}/assets/input-${'0'.repeat(64)}.png` }
  await assert.rejects(uploadStudioBytes(invalid, fixture), /digest|content-addressed/)
  const path = studioUploadPath(metadata, hash)
  assert.equal(await uploadStudioBytes({ ...metadata, path }, fixture), path)
  await assert.rejects(storeStudioAsset({ bucket: 'shader-assets', path, mime: 'image/png', data: Buffer.from('changed') }), /Different media/)
  assert.equal(await readBoundedBytes(new Response(fixture).body, fixture.length - 1), null)
  assert.ok((await readBoundedBytes(new Response(fixture).body, fixture.length)).equals(fixture))
})

test('allows public media only when referenced by the requested publication', async () => {
  const path = await uploadStudioBytes(metadata, fixture)
  const request = new Request('https://studio.test/api/studio/media')
  const lookup = (access, sharedId = null) => studioAssetAccess({ request, access, bucket: metadata.bucket, path, sharedId })
  assert.equal(await lookup(null), null)
  assert.equal(await lookup({ id: secondOwner }), null)
  assert.ok(await lookup({ id: owner }))
  assert.equal(await lookup({ id: owner }, id), null)
  published = { path, bucket: metadata.bucket }
  const shared = await lookup(null, id)
  assert.equal(shared.mime, 'image/png')
  assert.ok(Buffer.from(await shared.response.arrayBuffer()).equals(fixture))
})

test('confirms a large SVG travels as opaque bytes and reaches the native SVG collection with its original MIME', async () => {
  const svg = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg"><!--${'x'.repeat(4 * 1024 * 1024)}--></svg>`)
  const svgHash = createHash('sha256').update(svg).digest('hex')
  const svgMetadata = { ...metadata, contentType: 'image/svg+xml' }
  const upload = await beginStudioUpload(svgMetadata, svg.length, svgHash)
  assert.match(stagedInstructions.filename, /^upload-.*\.bin$/)
  assert.equal(stagedInstructions.mimeType, 'application/octet-stream')
  assert.equal(upload.upload.headers['Content-Type'], 'application/octet-stream')
  assert.equal(await finishStudioUpload(owner, upload.receipt), null)
  staged = svg
  assert.equal(await finishStudioUpload(owner, upload.receipt), upload.path)
  const [publishedSvg] = assets.values()
  assert.equal(publishedSvg.mimeType, 'image/svg+xml')
  assert.match(publishedSvg.filename, /^asset-.*\.svg$/)
  assert.equal(publishedSvg.digest, svgHash)
  assert.equal(await beginStudioUpload(svgMetadata, 25 * 1024 * 1024 + 1, svgHash), null)
})

test('queues cleanup without deleting bytes, protects retained snapshots, and cancels a request on identical reupload', async () => {
  const path = await uploadStudioBytes(metadata, fixture)
  const thumbPath = await uploadStudioBytes({ ...metadata, bucket: 'shader-thumbnails' }, fixture)
  assert.equal(thumbPath, path)
  assert.equal(await queueStudioMediaRemoval({ id: secondOwner }, 'shader-assets', [path]), 0)
  assert.equal(await queueStudioMediaRemoval({ id: owner }, 'shader-assets', [path, path]), 1)
  assert.equal(await queueStudioMediaRemoval({ id: owner }, 'shader-thumbnails', [path]), 1)
  assert.equal(assets.size, 2)
  retainedDocuments = [{ input_path: path, thumbnail_path: path, thumbnail_bucket: 'shader-thumbnails' }]
  const retained = await studioMediaCleanupReport(0)
  assert.equal(retained.pending, 2)
  assert.equal(retained.queuedButRetained, 2)
  assert.equal(retained.reviewable, 0)
  retainedDocuments = [{ thumbnail_path: path, thumbnail_bucket: 'shader-thumbnails' }]
  const grace = await studioMediaCleanupReport()
  assert.equal(grace.awaitingGracePeriod, 1)
  const report = await studioMediaCleanupReport(0)
  assert.equal(report.reviewable, 1)
  assert.equal(report.candidates[0].bucket, 'shader-assets')
  assert.equal(await uploadStudioBytes(metadata, fixture), path)
  assert.equal(assets.size, 2)
  const reused = await studioMediaCleanupReport(0)
  assert.equal(reused.pending, 1)
  assert.equal(reused.reviewable, 0)
})
