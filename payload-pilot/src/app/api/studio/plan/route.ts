import type { NextRequest } from 'next/server'
import { isStudioId, planPath, studioAccess, studioHead, studioSetPlan } from '@/pilot/studio'

const headers = { 'Cache-Control': 'private, no-store' }
const missing = () => Response.json({ error: 'Shader plan unavailable.' }, { status: 404, headers })

async function authorizedPlan(request: NextRequest) {
  const owner = request.nextUrl.searchParams.get('ownerId')
  const id = request.nextUrl.searchParams.get('id')
  const access = await studioAccess(request)
  if (!access || !isStudioId(id) || owner !== access.id) return null
  return { head: await studioHead(access, id) }
}

export async function GET(request: NextRequest) {
  const head = (await authorizedPlan(request))?.head
  if (typeof head?.state.plan !== 'string') return missing()
  return new Response(head.state.plan, { headers: { ...headers, 'Content-Type': 'text/plain; charset=utf-8' } })
}

async function writePlan(request: NextRequest, deletePlan = false) {
  if (request.headers.get('sec-fetch-site') === 'cross-site') return missing()
  const authorization = await authorizedPlan(request)
  if (!authorization) return missing()
  const { head } = authorization
  if (!head) return deletePlan ? Response.json(null, { headers }) : missing()
  const markdown = deletePlan ? null : await request.text()
  if (markdown && Buffer.byteLength(markdown) > 512 * 1024) {
    return Response.json({ error: 'Shader plan is too large.' }, { status: 413, headers })
  }
  if (!await studioSetPlan(head, markdown)) {
    return Response.json({ error: 'shader_state_conflict', code: '40001' }, { status: 409, headers })
  }
  return Response.json(deletePlan ? null : planPath(head.state.document.owner_id, head.state.document.id), { headers })
}

export function PUT(request: NextRequest) { return writePlan(request) }
export function DELETE(request: NextRequest) { return writePlan(request, true) }
