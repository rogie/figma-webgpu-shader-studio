import { NextResponse } from 'next/server'
import type { NextRequest } from 'next/server'
import { getStudioIdentity, revokeStudioSession, studioCookieOptions, studioSessionCookie } from '@/pilot/identity'
import { hasStudioFigmaConnection } from '@/pilot/identity-connection'
import { isSameStudioOrigin, studioOrigin } from '@/pilot/identity-origin'

const options = { headers: { 'Cache-Control': 'private, no-store' } }

function configuredProviders() {
  try { studioOrigin() } catch {
    return { configured: false, providers: { figma: false, github: false }, mcpConfigured: false }
  }
  const secret = /^[\w-]{43}$/.test(process.env.STUDIO_SECRET || '')
  const providers = {
    figma: Boolean(secret && process.env.STUDIO_FIGMA_SIGNIN_OAUTH_CLIENT_ID?.trim() && process.env.STUDIO_FIGMA_SIGNIN_OAUTH_CLIENT_SECRET?.trim()),
    github: Boolean(secret && process.env.STUDIO_GITHUB_CLIENT_ID?.trim() && process.env.STUDIO_GITHUB_CLIENT_SECRET?.trim()),
  }
  return {
    configured: true,
    providers,
    mcpConfigured: Boolean(secret && process.env.STUDIO_FIGMA_OAUTH_CLIENT_ID?.trim() && process.env.STUDIO_FIGMA_OAUTH_CLIENT_SECRET?.trim()),
  }
}

export async function GET(request: NextRequest) {
  const identity = await getStudioIdentity(request)
  const configuration = configuredProviders()
  if (!identity) return NextResponse.json({ user: null, figmaConnected: false, ...configuration }, options)
  return NextResponse.json({
    ...configuration,
    user: {
      id: identity.id, email: identity.email,
      app_metadata: { provider: identity.provider },
      user_metadata: { full_name: identity.name, avatar_url: identity.avatarUrl },
    },
    figmaConnected: await hasStudioFigmaConnection(identity.id),
  }, options)
}

export async function DELETE(request: NextRequest) {
  if (!isSameStudioOrigin(request)) return NextResponse.json({ error: 'Use a same-origin request.' }, { ...options, status: 403 })
  let secure
  try { secure = studioOrigin().startsWith('https:') } catch {
    return NextResponse.json({ error: 'Shader Studio origin is not configured.' }, { ...options, status: 503 })
  }
  await revokeStudioSession(request)
  const response = NextResponse.json({ user: null, figmaConnected: false }, options)
  response.cookies.set(studioSessionCookie(secure), '', studioCookieOptions(secure, 0))
  return response
}
