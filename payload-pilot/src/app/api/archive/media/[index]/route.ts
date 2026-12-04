import { REST_GET } from '@payloadcms/next/routes'
import type { NextRequest } from 'next/server'
import config from '@/payload.config'
import { PilotMedia } from '@/collections/PilotMedia'
import { accessArchive, cookieName, isArchiveId, snapshotFor, snapshotMediaIndices } from '@/pilot/archive'
import { servePilotImage, storageImageRequest } from '@/pilot/serve-image'

const readFile = REST_GET(config)
const missing = () => new Response(null, { status: 404, headers: { 'Cache-Control': 'no-store' } })

export async function GET(request: NextRequest, { params }: { params: Promise<{ index: string }> }) {
  const id = request.nextUrl.searchParams.get('id')
  const { index } = await params
  if (!isArchiveId(id) || !/^\d+$/.test(index)) return missing()
  const access = await accessArchive(id, request.cookies.get(cookieName(id))?.value)
  if (!access) return missing()
  const version = access.role === 'owner' ? access.head.state.active : access.head.state.shared
  const asset = access.manifest.assets[Number(index)]
  if (version === null || !asset || (asset.mime !== 'image/png' && asset.mime !== 'image/webp')) return missing()
  const entry = await snapshotFor(id, access.head.state, version)
  if (!entry || !snapshotMediaIndices(entry.snapshot, access.manifest).includes(Number(index))) return missing()
  const downstream = await readFile(storageImageRequest(request), { params: Promise.resolve({ slug: [PilotMedia.slug, 'file', asset.filename] }) })
  return servePilotImage(downstream, { mime: asset.mime, size: asset.size })
}
