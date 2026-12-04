import { REST_GET } from '@payloadcms/next/routes'
import type { NextRequest } from 'next/server'
import config from '@/payload.config'
import { PilotMedia } from '@/collections/PilotMedia'
import { servePilotImage, storageImageRequest } from '@/pilot/serve-image'
import { managedPayload } from '@/pilot/store'
import { imageLimit, isLegacyStudioAsset, isStudioId, publicDocumentHasAsset, studioAccess, studioImageName, studioPublicDocument } from '@/pilot/studio'
import {
  beginStudioUpload, finishStudioUpload, normalizedUploadMetadata, readBoundedBytes, studioAssetAccess, uploadStudioBytes,
} from '@/pilot/studio-media'
import { MAX_STUDIO_INLINE_BYTES } from '@/pilot/studio-media-types'
import { ASSET_BUCKET, isRow, mediaBuckets } from '@/pilot/studio-model'

const readFile = REST_GET(config)
const headers = { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' }
const missing = () => new Response(null, { status: 404, headers })
const error = (message: string, status: number) => Response.json({ error: message }, { status, headers })
const result = (body: unknown) => Response.json(body, { headers })

export async function GET(request: NextRequest) {
  const path = request.nextUrl.searchParams.get('path')
  const sharedId = request.nextUrl.searchParams.get('id')
  const bucket = request.nextUrl.searchParams.get('bucket') ?? ASSET_BUCKET
  if (!path || !mediaBuckets.has(bucket) || (sharedId !== null && !isStudioId(sharedId))) return missing()
  const access = await studioAccess(request)
  if (isLegacyStudioAsset(path)) {
    if (process.env.STUDIO_LEGACY_EDITOR_ENABLED !== 'true') return missing()
    let asset
    if (sharedId !== null) {
      const document = await studioPublicDocument(sharedId, true)
      if (!document || !publicDocumentHasAsset(document, path, bucket)) return missing()
    } else {
      if (!access?.legacy) return missing()
      if (path.startsWith('archive-')) {
        asset = access.legacy.manifest.assets[Number(path.slice(8))]
        if (!asset) return missing()
      }
    }
    const mime = asset?.mime || (path.endsWith('.png') ? 'image/png' : 'image/webp')
    if (mime !== 'image/png' && mime !== 'image/webp') return missing()
    const downstream = await readFile(storageImageRequest(request), {
      params: Promise.resolve({ slug: [PilotMedia.slug, 'file', asset?.filename || path] }),
    })
    if (downstream.status === 404) return missing()
    return servePilotImage(downstream, { mime, size: asset?.size })
  }

  const asset = await studioAssetAccess({ request, access, path, bucket, sharedId })
  if (!asset) return missing()
  const { mime, size } = asset
  let media = asset.response
  if (media.status === 302) {
    const location = media.headers.get('Location')
    let url
    try { url = location ? new URL(location) : null } catch { url = null }
    if (!url || url.protocol !== 'https:' || url.username || url.password || url.port ||
        !/^(?:[a-z0-9.-]+\.)?s3(?:[.-][a-z0-9-]+)*\.amazonaws\.com$/i.test(url.hostname) ||
        !url.searchParams.has('X-Amz-Signature')) return error('Media storage unavailable.', 502)
    if (Number(size) > MAX_STUDIO_INLINE_BYTES) {
      return new Response(null, { status: 302, headers: { ...headers, Location: url.href, 'Referrer-Policy': 'no-referrer' } })
    }
    const range = request.headers.get('Range')
    try {
      media = await fetch(url, {
        headers: range ? { Range: range } : undefined,
        redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(15000),
      })
    } catch {
      return error('Media storage unavailable.', 502)
    }
  }
  if (![200, 206, 416].includes(media.status)) return missing()
  const mediaHeaders = new Headers(headers)
  mediaHeaders.set('Content-Type', mime)
  // SVG assets are images in the editor. A top-level SVG response must not run scripts.
  mediaHeaders.set('Content-Security-Policy', "sandbox; default-src 'none'; style-src 'unsafe-inline'")
  for (const key of ['Content-Length', 'Content-Range', 'Accept-Ranges']) {
    const value = media.headers.get(key)
    if (value) mediaHeaders.set(key, value)
  }
  return new Response(media.body, { status: media.status, headers: mediaHeaders })
}

export async function POST(request: NextRequest) {
  if (request.headers.get('sec-fetch-site') === 'cross-site') return missing()
  const access = await studioAccess(request)
  if (!access) return missing()
  const query = request.nextUrl.searchParams
  const action = query.get('action')
  if (action === 'start' || action === 'finish') {
    if (access.legacy || !request.headers.get('content-type')?.startsWith('application/json')) return missing()
    const body: unknown = await request.json().catch(() => null)
    if (!isRow(body)) return error('Invalid media upload.', 422)
    if (action === 'finish') {
      const path = await finishStudioUpload(access.id, body.receipt)
      return path ? result({ path }) : error('Upload receipt or file contents did not match.', 422)
    }
    const metadata = normalizedUploadMetadata(body, access.id)
    const upload = metadata && await beginStudioUpload(metadata, Number(body.byteLength), String(body.sha256 ?? ''))
    return upload ? result(upload) : error('Invalid media type, size, or content digest.', 422)
  }
  const mime = request.headers.get('content-type')
  const maximum = access.legacy ? imageLimit : MAX_STUDIO_INLINE_BYTES
  if (Number(request.headers.get('content-length')) > maximum) return error('Use a direct upload for a larger media file.', 413)
  const data = await readBoundedBytes(request.body, maximum)
  if (!data) return error('Use a direct upload for a larger media file.', 413)
  if (!data.length) return error('The media file is empty.', 422)
  if (access.legacy) return uploadLegacyImage(data, mime)
  const metadata = normalizedUploadMetadata({ ...Object.fromEntries(query), contentType: mime }, access.id)
  if (!metadata) return error('Invalid media type or owner.', 422)
  const path = await uploadStudioBytes(metadata, data)
  return result({ path })
}

async function uploadLegacyImage(data: Buffer, mime: string | null) {
  if (mime !== 'image/png' && mime !== 'image/webp') return error('Legacy staging accepts PNG and WebP images.', 415)
  const png = data.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))
  const webp = data.toString('ascii', 0, 4) === 'RIFF' && data.toString('ascii', 8, 12) === 'WEBP'
  if (mime === 'image/png' ? !png : !webp) return error('Image bytes do not match the selected format.', 422)
  const path = studioImageName(data, mime)
  const payload = await managedPayload()
  const existing = await payload.find({
    collection: PilotMedia.slug, where: { filename: { equals: path } },
    limit: 1, pagination: false, depth: 0, overrideAccess: true,
  })
  if (!existing.docs.length) {
    const stored = await payload.create({
      collection: PilotMedia.slug, data: {}, file: { data, mimetype: mime, name: path, size: data.length },
      overwriteExistingFiles: true, overrideAccess: true,
    })
    if (stored.filename !== path) throw new Error('Managed storage changed the image filename.')
  }
  return result({ path })
}
