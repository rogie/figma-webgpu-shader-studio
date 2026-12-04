import config from '@/payload.config'
import { ownerCookie, ownerDigest, readComposition } from '@/pilot/store'
import { PilotMedia } from '@/collections/PilotMedia'
import { REST_GET } from '@payloadcms/next/routes'
import type { NextRequest } from 'next/server'
import { isArchiveId } from '@/pilot/archive'
import { servePilotImage, storageImageRequest } from '@/pilot/serve-image'

const readFile = REST_GET(config)

export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  if (!isArchiveId(id)) return new Response(null, { status: 404 })
  const record = await readComposition(id)
  const owner = request.cookies.get(ownerCookie)?.value
  if (!record?.state.mediaFilename || (!record.state.shared && (!owner || ownerDigest(owner) !== record.ownerDigest))) {
    return new Response(null, { status: 404, headers: { 'Cache-Control': 'no-store' } })
  }
  const downstream = await readFile(storageImageRequest(request), { params: Promise.resolve({ slug: [PilotMedia.slug, 'file', record.state.mediaFilename] }) })
  return servePilotImage(downstream, { mime: 'image/png' })
}
