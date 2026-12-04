import { NextRequest, NextResponse } from 'next/server'
import { accessArchive, archiveId, cookieName, getArchiveView, isArchiveId, snapshotFor } from '@/pilot/archive'
import { editSplatSize, splatId } from '@/pilot/splat'
import { commitComposition } from '@/pilot/store'

const reply = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } })
const missing = () => reply({ error: 'Archive unavailable.' }, 404)
const conflict = () => reply({ error: 'Archive changed. Reload and try again.' }, 409)

export async function GET(request: NextRequest) {
  const id = request.nextUrl.searchParams.get('id')
  if (!isArchiveId(id)) return missing()
  const access = await accessArchive(id, request.cookies.get(cookieName(id))?.value)
  const view = access && await getArchiveView(id, access)
  return view ? reply(view) : missing()
}

export async function POST(request: NextRequest) {
  if (!request.headers.get('content-type')?.startsWith('application/json') || request.headers.get('sec-fetch-site') === 'cross-site') return reply({ error: 'Use a same-site JSON request.' }, 415)
  const body = await request.json().catch(() => null)
  if (!isArchiveId(body?.id)) return missing()
  const { id } = body
  if (body.action === 'unlock') {
    const access = typeof body.code === 'string' ? await accessArchive(id, body.code) : null
    const view = access && await getArchiveView(id, access)
    if (!view) return missing()
    const response = reply(view)
    response.cookies.set(cookieName(id), body.code, { path: '/', httpOnly: true, sameSite: 'strict', secure: request.nextUrl.protocol === 'https:', maxAge: 3600 })
    return response
  }
  const access = await accessArchive(id, request.cookies.get(cookieName(id))?.value)
  if (!access || access.role !== 'owner') return missing()
  const { head, manifest } = access
  if (body.revision !== head.revision) return conflict()
  const state = { ...head.state }
  if (body.action === 'restore') {
    if (body.version !== 'current' && !manifest.history.some((entry) => entry.version === body.version && entry.restorable) &&
        !state.edits?.some((entry) => entry.version === body.version)) {
      return reply({ error: 'This checkpoint lacks a complete visual snapshot.' }, 422)
    }
    state.active = body.version
  } else if (body.action === 'save') {
    if (id !== splatId) return missing()
    if ((state.edits?.length ?? 0) >= 20) return reply({ error: 'This pilot reached its edit limit.' }, 422)
    const entry = await snapshotFor(id, state, state.active)
    const graph = entry && editSplatSize(entry.snapshot.composition, body.splatSize)
    if (!graph || !entry || (entry.base !== 'current' && entry.base !== 6)) return reply({ error: 'Splat size must be between 0.2 and 4.' }, 422)
    const version = `edit-${head.revision + 1}` as const
    state.edits = [...(state.edits ?? []), { version, base: entry.base, graph }]
    state.active = version
  } else if (body.action === 'share') {
    state.shared = state.active
  } else if (body.action === 'unshare') {
    state.shared = null
  } else {
    return reply({ error: 'Unknown action.' }, 400)
  }
  if (!(await commitComposition(archiveId(id), manifest.ownerDigest, head.revision, state))) return conflict()
  return reply(await getArchiveView(id, { ...access, head: { ...head, revision: head.revision + 1, state } }))
}
