import { randomBytes } from 'node:crypto'
import { NextRequest, NextResponse } from 'next/server'
import { colors, composition } from '@/pilot/state'
import { commitComposition, createComposition, ownerCookie, ownerDigest, readComposition } from '@/pilot/store'
import { isArchiveId } from '@/pilot/archive'

const reply = (body: object, status = 200) => NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } })
const missing = () => reply({ error: 'Composition unavailable.' }, 404)
const conflict = () => reply({ error: 'This composition changed in another tab. Reload before saving.' }, 409)

export async function GET(request: NextRequest) {
  const id = request.nextUrl.searchParams.get('id')
  if (!isArchiveId(id)) return missing()
  const token = request.cookies.get(ownerCookie)?.value
  const record = await readComposition(id)
  if (!token || !record || ownerDigest(token) !== record.ownerDigest) return missing()
  return reply({ id, revision: record.revision, state: record.state })
}

export async function POST(request: NextRequest) {
  if (!request.headers.get('content-type')?.startsWith('application/json') || request.headers.get('sec-fetch-site') === 'cross-site') {
    return reply({ error: 'Use a same-site JSON request.' }, 415)
  }
  const body = await request.json().catch(() => null)
  if (!body || typeof body !== 'object') return reply({ error: 'Invalid request.' }, 400)
  const token = request.cookies.get(ownerCookie)?.value
  if (body.action === 'create') {
    const owner = token || randomBytes(32).toString('base64url')
    const response = reply(await createComposition(ownerDigest(owner)), 201)
    if (!token) response.cookies.set(ownerCookie, owner, { path: '/', httpOnly: true, sameSite: 'strict', secure: request.nextUrl.protocol === 'https:' })
    return response
  }

  if (!token || !isArchiveId(body.id)) return missing()
  const record = await readComposition(body.id)
  const digest = ownerDigest(token)
  if (!record || digest !== record.ownerDigest) return missing()
  if (body.revision !== record.revision) return conflict()

  const state = record.state
  if (body.action === 'save' || body.action === 'restore') {
    if (state.checkpoints.length >= 12) return reply({ error: 'This pilot composition reached its checkpoint limit.' }, 422)
    if (body.action === 'save') {
      const color = colors.find((choice) => choice === body.color)
      if (!color || !Number.isInteger(body.strength) || body.strength < 0 || body.strength > 100) {
        return reply({ error: 'Choose a fill and a grain strength from 0 to 100.' }, 422)
      }
      state.graph = composition(color, body.strength)
    } else {
      const checkpoint = state.checkpoints.find((entry) => entry.revision === body.checkpoint)
      if (!checkpoint) return reply({ error: 'Checkpoint unavailable.' }, 422)
      state.graph = checkpoint.graph
    }
    state.checkpoints.push({ revision: record.revision + 1, graph: state.graph })
  } else if (body.action === 'share') {
    state.shared = state.graph
  } else if (body.action === 'unshare') {
    state.shared = null
  } else {
    return reply({ error: 'Unknown action.' }, 400)
  }

  if (!(await commitComposition(record.id, digest, record.revision, state))) return conflict()
  return reply({ id: record.id, revision: record.revision + 1, state })
}
