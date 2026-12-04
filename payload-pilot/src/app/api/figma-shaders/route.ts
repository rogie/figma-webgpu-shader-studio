import type { NextRequest } from 'next/server'
import { figmaResponse, runFigmaShaderOperation } from '@/pilot/figma-mcp'
import type { FigmaShaderRequest } from '@/pilot/figma-mcp'
import { getStudioIdentity } from '@/pilot/identity'
import { disconnectStudioFigma, requireStudioFigmaToken } from '@/pilot/identity-connection'
import { isSameStudioOrigin } from '@/pilot/identity-origin'
import { StudioOAuthError } from '@/pilot/identity-providers'

const authRequired = () => figmaResponse(401, { error: 'Sign in before using Figma shaders.', code: 'studio_signin_required' })

export async function POST(request: NextRequest) {
  if (!isSameStudioOrigin(request) || !request.headers.get('content-type')?.startsWith('application/json')) {
    return figmaResponse(415, { error: 'Use a same-origin JSON request.' })
  }
  const identity = await getStudioIdentity(request)
  if (!identity) return authRequired()
  const raw = await request.text()
  if (Buffer.byteLength(raw) > 512 * 1024) return figmaResponse(413, { error: 'Figma shader request is too large.' })
  let body: FigmaShaderRequest
  try { body = JSON.parse(raw) } catch { return figmaResponse(400, { error: 'Invalid JSON body.', code: 'bad_json' }) }
  if (!body || typeof body.op !== 'string') return figmaResponse(400, { error: 'Missing op.', code: 'missing_op' })
  try {
    const token = await requireStudioFigmaToken(identity.id)
    const response = await runFigmaShaderOperation(token, body)
    if (response.status !== 401) return response
    const refreshed = await requireStudioFigmaToken(identity.id, token)
    return runFigmaShaderOperation(refreshed, body)
  } catch (error) {
    if (error instanceof StudioOAuthError) return figmaResponse(error.status, { error: error.message, code: error.code })
    return figmaResponse(502, { error: 'Figma shader request failed.', code: 'figma_proxy_error' })
  }
}

export async function DELETE(request: NextRequest) {
  if (!isSameStudioOrigin(request)) return figmaResponse(403, { error: 'Use a same-origin request.' })
  const identity = await getStudioIdentity(request)
  if (!identity) return authRequired()
  await disconnectStudioFigma(identity.id)
  return figmaResponse(200, { connected: false })
}
