import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto'
import { readFile, rm } from 'node:fs/promises'
import { createPayloadRequest } from 'payload'
import { getFileFromUploadInstructions, getUploadInstructions } from 'payload/internal'
import type { UploadInstructions } from 'payload'
import { StudioMedia } from '../collections/StudioMedia'
import { managedPayload } from './store'
import { publicDocumentHasAsset, studioAssetOwnerCanRead, studioPublicDocument } from './studio'
import type { StudioAccess } from './studio'
import { keepReusedStudioMedia, requestStudioMediaCleanup, studioMediaKey } from './studio-media-gc'
import { assetPathOwner, isStudioId, mediaBuckets, THUMBNAIL_BUCKET } from './studio-model'
import { isStudioMime, MAX_STUDIO_MEDIA_BYTES, STUDIO_MEDIA_TYPES, SVG_TRANSFER_MIME } from './studio-media-types'
import type { StudioMime } from './studio-media-types'

const collection = StudioMedia.slug
const digestPattern = /^[a-f0-9]{64}$/
const sha256 = (value: Buffer | string) => createHash('sha256').update(value).digest('hex')

export type UploadMetadata = { ownerId: string; id: string; role?: string; fileName?: string; bucket: string; contentType: StudioMime; path?: string }

export function normalizedUploadMetadata(value: Record<string, unknown>, ownerId: string): UploadMetadata | null {
  if (value.ownerId !== ownerId || !isStudioId(value.id) || !isStudioMime(value.contentType) ||
      !mediaBuckets.has(String(value.bucket)) || (value.bucket === THUMBNAIL_BUCKET && !String(value.contentType).startsWith('image/'))) return null
  if (value.path != null && (typeof value.path !== 'string' ||
      assetPathOwner(value.path)?.ownerId !== ownerId || assetPathOwner(value.path)?.shaderId !== value.id)) return null
  return {
    ownerId, id: value.id, bucket: String(value.bucket), contentType: value.contentType,
    path: typeof value.path === 'string' ? value.path : undefined,
    role: typeof value.role === 'string' ? value.role.slice(0, 160) : undefined,
    fileName: typeof value.fileName === 'string' ? value.fileName.slice(0, 512) : undefined,
  }
}

export function studioUploadPath(metadata: UploadMetadata, digest: string) {
  const role = (metadata.role || 'asset').replace(/[^a-zA-Z0-9_-]/g, '-').replace(/^-+|-+$/g, '').slice(0, 160) || 'asset'
  const extension = STUDIO_MEDIA_TYPES[metadata.contentType]
  return metadata.path || `${metadata.ownerId}/${metadata.id}/assets/${role}-${digest}.${extension}`
}

async function findAsset(bucket: string, path: string) {
  const payload = await managedPayload()
  const { docs: [asset] } = await payload.find({
    collection, where: { assetKey: { equals: studioMediaKey(bucket, path) } },
    limit: 1, pagination: false, depth: 0, overrideAccess: true,
  })
  return asset
}

export async function storeStudioAsset({ bucket, path, mime, data }: {
  bucket: string; path: string; mime: string; data: Buffer
}) {
  const ids = assetPathOwner(path)
  if (!ids || !mediaBuckets.has(bucket) || !isStudioMime(mime) || !data.length || data.length > MAX_STUDIO_MEDIA_BYTES) {
    throw new Error('Invalid Shader Studio media.')
  }
  const digest = sha256(data)
  const existing = await findAsset(bucket, path)
  if (existing) {
    if (existing.digest !== digest) throw new Error('Different media already uses that asset path.')
    await keepReusedStudioMedia(existing)
    return existing
  }
  const key = studioMediaKey(bucket, path)
  const name = `asset-${key}.${STUDIO_MEDIA_TYPES[mime]}`
  const payload = await managedPayload()
  try {
    return await payload.create({
      collection,
      data: { assetKey: key, assetPath: path, bucket, ...ids, digest },
      file: { data, mimetype: mime, name, size: data.length },
      overrideAccess: true,
    })
  } catch (error) {
    // A concurrent upload of the identical content may finish before this request.
    const raced = await findAsset(bucket, path)
    if (raced?.digest === digest) {
      await keepReusedStudioMedia(raced)
      return raced
    }
    throw error
  }
}

export async function uploadStudioBytes(metadata: UploadMetadata, data: Buffer) {
  const digest = sha256(data)
  const path = studioUploadPath(metadata, digest)
  // A supplied content-addressed path must be bound to these exact bytes.
  if (metadata.path && !new RegExp(`-${digest}\\.[a-z0-9]+$`).test(metadata.path)) {
    throw new Error('Asset bytes do not match the requested content-addressed path.')
  }
  await storeStudioAsset({ bucket: metadata.bucket, path, mime: metadata.contentType, data })
  return path
}

type UploadReceipt = {
  metadata: UploadMetadata
  path: string
  digest: string
  file: UploadInstructions['file']
  expiresAt: number
}

function signReceipt(secret: string, encoded: string) {
  return createHmac('sha256', secret).update('shader-studio-upload\0').update(encoded).digest('base64url')
}

function encodeReceipt(secret: string, receipt: UploadReceipt) {
  const encoded = Buffer.from(JSON.stringify(receipt)).toString('base64url')
  return `${encoded}.${signReceipt(secret, encoded)}`
}

function verifyReceipt(secret: string, value: unknown): UploadReceipt | null {
  if (typeof value !== 'string' || value.length > 8192) return null
  const [encoded, signature, ...unexpected] = value.split('.')
  const calculated = Buffer.from(signReceipt(secret, encoded))
  if (!signature || unexpected.length || signature.length !== calculated.length ||
      !timingSafeEqual(Buffer.from(signature), calculated)) return null
  try {
    const receipt = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as UploadReceipt
    return receipt.expiresAt > Date.now() ? receipt : null
  } catch {
    return null
  }
}

export async function beginStudioUpload(metadata: UploadMetadata, byteLength: number, digest: string) {
  if (!Number.isSafeInteger(byteLength) || byteLength < 1 || byteLength > MAX_STUDIO_MEDIA_BYTES ||
      !digestPattern.test(digest)) return null
  if (metadata.path && !new RegExp(`-${digest}\\.[a-z0-9]+$`).test(metadata.path)) return null
  const path = studioUploadPath(metadata, digest)
  const existing = await findAsset(metadata.bucket, path)
  if (existing) {
    if (existing.digest !== digest) return null
    await keepReusedStudioMedia(existing)
    return { path, done: true } as const
  }
  const payload = await managedPayload()
  const req = await createPayloadRequest({ payload })
  // The signed object is private transport only. Payload rejects a direct
  // .svg upload, so send it as opaque data and run native SVG validation when
  // creating the separate, content-addressed document below.
  const svg = metadata.contentType === 'image/svg+xml'
  const name = `upload-${randomUUID()}.${svg ? 'bin' : STUDIO_MEDIA_TYPES[metadata.contentType]}`
  const instructions = await getUploadInstructions({
    collectionSlug: collection, filename: name, filesize: byteLength,
    mimeType: svg ? SVG_TRANSFER_MIME : metadata.contentType, overrideAccess: true, req,
  })
  if (instructions.type !== 'http' || instructions.request.method !== 'PUT' || !instructions.request.url.startsWith('https://')) {
    throw new Error('Managed direct uploads are unavailable.')
  }
  return {
    path,
    upload: instructions.request,
    receipt: encodeReceipt(payload.secret, { metadata, path, digest, file: instructions.file, expiresAt: Date.now() + 30 * 60_000 }),
  } as const
}

export async function readBoundedBytes(stream: ReadableStream<Uint8Array> | null, limit: number) {
  if (!stream) return null
  const chunks: Uint8Array[] = []
  let length = 0
  const reader = stream.getReader()
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      length += value.length
      if (length > limit) {
        await reader.cancel()
        return null
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  return Buffer.concat(chunks, length)
}

async function storageResponse(
  payload: Awaited<ReturnType<typeof managedPayload>>,
  req: Awaited<ReturnType<typeof createPayloadRequest>>,
  doc: NonNullable<Awaited<ReturnType<typeof findAsset>>> | undefined,
  filename: string,
  uploadReference?: unknown,
) {
  const upload = payload.collections[collection]?.config.upload
  if (!upload || typeof upload !== 'object') return null
  for (const handler of upload.handlers ?? []) {
    const response = await handler(req, {
      ...(doc ? { doc } : {}), headers: new Headers(),
      params: { collection, filename, isOriginal: true, uploadReference },
    } as Parameters<typeof handler>[1])
    if (response) return response
  }
  return null
}

export async function finishStudioUpload(ownerId: string, token: unknown) {
  const payload = await managedPayload()
  const receipt = verifyReceipt(payload.secret, token)
  if (!receipt || receipt.metadata.ownerId !== ownerId) return null
  const existing = await findAsset(receipt.metadata.bucket, receipt.path)
  if (existing) {
    if (existing.digest !== receipt.digest) return null
    await keepReusedStudioMedia(existing)
    return receipt.path
  }
  const req = await createPayloadRequest({ payload })
  const staged = await getFileFromUploadInstructions({ collectionSlug: collection, file: receipt.file, req })
  try {
    const raw = staged.tempFilePath
      ? await readFile(staged.tempFilePath)
      : staged.data.length === receipt.file.size ? staged.data
        : await readBoundedBytes((await storageResponse(payload, req, undefined, staged.name, staged.uploadReference))?.body ?? null, receipt.file.size)
    if (!raw || raw.length !== receipt.file.size || sha256(raw) !== receipt.digest) return null
    // Copy verified bytes to a separate storage key. The browser still holds the
    // signed staging PUT URL and must never be able to overwrite committed bytes.
    await storeStudioAsset({ bucket: receipt.metadata.bucket, path: receipt.path, mime: receipt.metadata.contentType, data: raw })
    return receipt.path
  } finally {
    if (staged.tempFilePath) await rm(staged.tempFilePath, { force: true })
  }
}

export async function listStudioAssets(access: StudioAccess, id: string, bucket: string) {
  if (access.legacy) return []
  const payload = await managedPayload()
  const paths: string[] = []
  for (let page = 1; ; page += 1) {
    const result = await payload.find({
      collection, where: { and: [
        { ownerId: { equals: access.id } }, { shaderId: { equals: id } }, { bucket: { equals: bucket } },
      ] }, limit: 100, page, depth: 0, overrideAccess: true,
    })
    paths.push(...result.docs.map((item) => item.assetPath))
    if (!result.hasNextPage) break
  }
  return paths
}

export async function queueStudioMediaRemoval(access: StudioAccess, bucket: string, paths: string[]) {
  if (access.legacy) return 0
  let pending = 0
  for (const path of new Set(paths)) {
    if (assetPathOwner(path)?.ownerId !== access.id) continue
    const asset = await findAsset(bucket, path)
    if (asset?.ownerId === access.id && await requestStudioMediaCleanup(asset)) pending += 1
  }
  return pending
}

export async function studioAssetAccess({
  request, access, bucket, path, sharedId,
}: {
  request: Request; access: StudioAccess | null; bucket: string; path: string; sharedId: string | null
}) {
  const ids = assetPathOwner(path)
  if (!ids) return null
  const owned = sharedId === null && access?.id === ids.ownerId && !access.legacy &&
    await studioAssetOwnerCanRead(access.id, ids.shaderId)
  if (!owned) {
    const sharedDocument = await studioPublicDocument(sharedId ?? ids.shaderId, true)
    if (!sharedDocument || !publicDocumentHasAsset(sharedDocument, path, bucket)) return null
  }
  const asset = await findAsset(bucket, path)
  if (!asset?.filename || !isStudioMime(asset.mimeType)) return null
  const payload = await managedPayload()
  const headers = new Headers()
  const range = request.headers.get('range')
  if (range) headers.set('range', range)
  const req = await createPayloadRequest({ payload, req: { headers } })
  const response = await storageResponse(payload, req, asset, asset.filename)
  return response && { response, mime: asset.mimeType, size: asset.filesize }
}
