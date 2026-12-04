import { createHash } from 'node:crypto'
import { StudioMedia } from '../collections/StudioMedia'
import { collectAssetPaths, isRow, ASSET_BUCKET, THUMBNAIL_BUCKET } from './studio-model'
import type { StudioRow } from './studio-model'
import { studioRetainedMediaDocuments } from './studio'
import { commitComposition, managedPayload, readComposition } from './store'

type Reference = { assetKey: string; assetPath: string; bucket: string; ownerId: string; digest: string }
type Cleanup = Reference & { requestedAt: string | null; reusedAt?: string }
type Asset = Reference & { createdAt: string; filesize?: number | null }

export const studioMediaKey = (bucket: string, path: string) =>
  createHash('sha256').update(`${bucket}\0${path}`).digest('hex')

const cleanupId = (key: string) => `studio-media-gc:${key}`

async function saveCleanup(reference: Reference, requested: boolean) {
  const id = cleanupId(reference.assetKey)
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const head = await readComposition<Cleanup>(id)
    if (head && head.state.digest !== reference.digest) throw new Error('Media cleanup identity changed.')
    if (requested && head?.state.requestedAt) return true
    if (!requested && !head?.state.requestedAt) return false
    const now = new Date().toISOString()
    const state: Cleanup = {
      assetKey: reference.assetKey, assetPath: reference.assetPath, bucket: reference.bucket,
      ownerId: reference.ownerId, digest: reference.digest,
      requestedAt: requested ? now : null,
      reusedAt: requested ? head?.state.reusedAt : now,
    }
    if (await commitComposition(id, reference.ownerId, head?.revision ?? 0, state)) return requested
  }
  throw new Error('Media cleanup changed. Retry the request.')
}

export function requestStudioMediaCleanup(reference: Reference) {
  return saveCleanup(reference, true)
}

export function keepReusedStudioMedia(reference: Reference) {
  return saveCleanup(reference, false)
}

function protectedKeys(documents: StudioRow[]) {
  const keys = new Set<string>()
  for (const row of documents) {
    for (const path of collectAssetPaths({
      composition: row.composition, dependency_snapshots: row.dependency_snapshots, input_path: row.input_path,
    })) {
      keys.add(studioMediaKey(ASSET_BUCKET, path))
      // Historical imported pins did not preserve a separate thumbnail bucket.
      keys.add(studioMediaKey(THUMBNAIL_BUCKET, path))
    }
    const thumbnails = [row.thumbnail_path, row.thumbnail_small_path].filter((value): value is string => typeof value === 'string' && value.length > 0)
    const bucket = row.thumbnail_bucket === THUMBNAIL_BUCKET ? THUMBNAIL_BUCKET : ASSET_BUCKET
    for (const path of thumbnails) keys.add(studioMediaKey(bucket, path))
  }
  return keys
}

export function assessStudioMediaCleanup({ assets, candidates, documents, checkedAt, minimumAgeMs }: {
  assets: Asset[]; candidates: ReadonlyMap<string, Cleanup>; documents: StudioRow[]; checkedAt: Date; minimumAgeMs: number
}) {
  const retained = protectedKeys(documents)
  let retainedCount = 0
  const pending = [...candidates.values()].filter((candidate) => Boolean(candidate.requestedAt)).length
  let withoutRequest = 0
  let awaitingGracePeriod = 0
  let queuedButRetained = 0
  const assetKeys = new Set(assets.map((asset) => asset.assetKey))
  const missingObjects = [...candidates.values()].filter((candidate) => candidate.requestedAt && !assetKeys.has(candidate.assetKey)).length
  let inconsistent = missingObjects
  const reclaimable: { key: string; bucket: string; bytes: number }[] = []
  for (const asset of assets) {
    const candidate = candidates.get(asset.assetKey)
    if (candidate && candidate.digest !== asset.digest) {
      inconsistent += 1
      continue
    }
    const queued = Boolean(candidate?.requestedAt)
    if (retained.has(asset.assetKey)) {
      retainedCount += 1
      if (queued) queuedButRetained += 1
      continue
    }
    if (!candidate?.requestedAt) {
      withoutRequest += 1
      continue
    }
    const requested = Date.parse(candidate.requestedAt)
    const created = Date.parse(asset.createdAt)
    if (!Number.isFinite(requested) || !Number.isFinite(created)) {
      inconsistent += 1
      continue
    }
    if (checkedAt.getTime() - Math.max(created, requested) < minimumAgeMs) {
      awaitingGracePeriod += 1
      continue
    }
    reclaimable.push({ key: asset.assetKey, bucket: asset.bucket, bytes: asset.filesize ?? 0 })
  }
  return {
    dryRun: true,
    checkedAt: checkedAt.toISOString(),
    inventory: assets.length,
    retained: retainedCount,
    pending,
    queuedButRetained,
    awaitingGracePeriod,
    withoutRequest,
    inconsistent,
    reviewable: reclaimable.length,
    reviewableBytes: reclaimable.reduce((sum, asset) => sum + asset.bytes, 0),
    candidates: reclaimable,
  }
}

export async function studioMediaCleanupReport(minimumAgeMs = 24 * 60 * 60_000) {
  const payload = await managedPayload()
  const assets = new Map<string, Asset>()
  const rows = new Map<string, { revision: number; state: Cleanup }>()
  for (let page = 1; ; page += 1) {
    const result = await payload.find({
      collection: StudioMedia.slug, limit: 100, page, sort: 'assetKey', depth: 0, overrideAccess: true,
    })
    for (const row of result.docs) assets.set(row.assetKey, row)
    if (!result.hasNextPage) break
  }
  for (let page = 1; ; page += 1) {
    const result = await payload.find({
      collection: 'pilot-revisions', where: { compositionId: { contains: 'studio-media-gc:' } },
      limit: 100, page, sort: '-revision', depth: 0, overrideAccess: true,
    })
    for (const row of result.docs) {
      if (!row.compositionId.startsWith('studio-media-gc:') || !isRow(row.state)) continue
      const state = row.state as Cleanup
      if (row.compositionId !== cleanupId(state.assetKey)) throw new Error('Media cleanup inventory is inconsistent.')
      if ((rows.get(state.assetKey)?.revision ?? 0) < row.revision) rows.set(state.assetKey, { revision: row.revision, state })
    }
    if (!result.hasNextPage) break
  }
  const documents = await studioRetainedMediaDocuments()
  return assessStudioMediaCleanup({
    assets: [...assets.values()],
    candidates: new Map([...rows].map(([id, { state }]) => [id, state])),
    documents, checkedAt: new Date(), minimumAgeMs,
  })
}
