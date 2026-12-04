import { NextResponse } from 'next/server'
import type { NextRequest } from 'next/server'
import { accessArchive, cookieName } from '@/pilot/archive'
import { splatId, splatRenderData } from '@/pilot/splat'

export async function GET(request: NextRequest) {
  const id = request.nextUrl.searchParams.get('id')
  const headers = { 'Cache-Control': 'private, no-store' }
  const missing = () => NextResponse.json({ error: 'Shader preview unavailable.' }, { status: 404, headers })
  if (id !== splatId) return missing()
  const access = await accessArchive(id, request.cookies.get(cookieName(id))?.value)
  if (!access) return missing()
  const version = access.role === 'owner' ? access.head.state.active : access.head.state.shared
  if (version === null) return missing()
  const data = await splatRenderData(access.head.state, access.manifest, version)
  return data ? NextResponse.json(data, { headers }) : missing()
}
