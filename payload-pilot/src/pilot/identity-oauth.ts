import { NextResponse } from 'next/server'
import type { NextRequest } from 'next/server'
import {
  getStudioIdentity, getStudioSessionBinding, issueStudioSession, resolveStudioIdentity,
  revokeStudioSession, studioCookieName, studioCookieOptions, studioDigest, StudioIdentityLinkError, studioNewToken, studioSessionCookie, studioSessionSeconds,
} from './identity'
import { equalStudioSecret, readStudioSecret, sealStudioSecret } from './identity-crypto'
import { setStudioFigmaConnection } from './identity-connection'
import { studioDefaultPath, studioOrigin, studioReturnTo } from './identity-origin'
import {
  exchangeStudioOAuthTokens, flowFor, makeStudioAuthorizationUrl, readFigmaIdentity, readGithubIdentity,
  StudioOAuthError, studioOAuthCallback,
} from './identity-providers'
import type { OAuthFlow } from './identity-providers'
import { commitComposition } from './store'

const flowCookie = (provider: string, secure: boolean) => studioCookieName(`shader-studio-oauth-${provider}`, secure)
const flowScope = (provider: string) => `studio-oauth:${provider}`
const flowSeconds = 600
type Challenge = {
  flow: OAuthFlow
  state: string
  verifier: string
  returnTo: string
  expiresAt: number
  sessionBinding?: string
}

function redirect(url: string | URL) {
  return new NextResponse(null, {
    status: 303,
    headers: { Location: String(url), 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' },
  })
}

function errorLocation(path: string, origin: string, message: string) {
  const url = new URL(path, origin)
  url.searchParams.set('error_description', message)
  return url.pathname + url.search + url.hash
}

const configurationError = () => NextResponse.json({ error: 'Shader Studio sign-in is not configured.' }, {
  status: 503, headers: { 'Cache-Control': 'no-store' },
})

export async function startStudioOAuth(request: NextRequest) {
  const query = request.nextUrl.searchParams
  const provider = query.get('provider') || ''
  const flow = flowFor(provider, query.get('intent'))
  if (!flow) return NextResponse.json({ error: 'Unknown sign-in provider.' }, { status: 400 })
  let origin
  try { origin = studioOrigin() } catch { return configurationError() }
  const secure = origin.startsWith('https:')
  const returnTo = studioReturnTo(query.get('returnTo'), origin)
  try {
    const challenge: Challenge = { flow, state: studioNewToken(), verifier: studioNewToken(), returnTo, expiresAt: Date.now() + flowSeconds * 1000 }
    if (flow === 'figma-connect') {
      const identity = await getStudioIdentity(request)
      const binding = getStudioSessionBinding(request)
      if (!identity || !binding) throw new StudioOAuthError('Sign in before connecting Figma.', 401, 'studio_signin_required')
      challenge.sessionBinding = binding
    }
    const sealed = sealStudioSecret(challenge, flowScope(provider))
    const url = makeStudioAuthorizationUrl(flow, studioOAuthCallback(origin, flow), challenge.state, challenge.verifier)
    const response = redirect(url)
    response.cookies.set(flowCookie(provider, secure), sealed, studioCookieOptions(secure, flowSeconds))
    return response
  } catch (error) {
    const message = error instanceof StudioOAuthError ? error.message : 'Shader Studio could not start sign-in. Check staging configuration.'
    return redirect(errorLocation(returnTo, origin, message))
  }
}

export async function completeStudioOAuth(request: NextRequest, provider: string) {
  if (provider !== 'figma' && provider !== 'github') return new NextResponse(null, { status: 404 })
  let origin
  try { origin = studioOrigin() } catch { return configurationError() }
  const secure = origin.startsWith('https:')
  const query = request.nextUrl.searchParams
  let returnTo = studioDefaultPath()
  try {
    const sealed = request.cookies.get(flowCookie(provider, secure))?.value
    const challenge = sealed && readStudioSecret<Challenge>(sealed, flowScope(provider))
    const state = query.get('state')
    if (!challenge || !state || !equalStudioSecret(state, challenge.state) || challenge.expiresAt <= Date.now()) {
      throw new StudioOAuthError('Sign-in could not be verified. Start sign-in again.', 400, 'oauth_state_mismatch')
    }
    returnTo = studioReturnTo(challenge.returnTo, origin)
    const isConnect = challenge.flow === 'figma-connect'
    if (query.has('error')) throw new StudioOAuthError('Authorization was canceled. Try again when ready.', 400, 'oauth_access_denied')
    const code = query.get('code')
    if (!code?.trim() || code.length > 4096) throw new StudioOAuthError('The provider returned no authorization code.', 400, 'oauth_code_missing')
    const identity = isConnect ? await getStudioIdentity(request) : null
    if (isConnect && (!identity || challenge.sessionBinding !== getStudioSessionBinding(request))) {
      throw new StudioOAuthError('Your Shader Studio session changed. Connect Figma again.', 401, 'studio_session_changed')
    }
    const used = await commitComposition(`identity-oauth-used:${studioDigest(state)}`, 'shader-studio-identity', 0, {
      expiresAt: challenge.expiresAt, usedAt: Date.now(),
    })
    if (!used) throw new StudioOAuthError('This sign-in was already used. Start sign-in again.', 400, 'oauth_already_used')
    const tokens = await exchangeStudioOAuthTokens(challenge.flow, {
      grant_type: 'authorization_code',
      code,
      redirect_uri: studioOAuthCallback(origin, challenge.flow),
      code_verifier: challenge.verifier,
    })
    const response = redirect(returnTo)
    response.cookies.set(flowCookie(provider, secure), '', studioCookieOptions(secure, 0))
    if (identity) {
      await setStudioFigmaConnection(identity.id, tokens)
    } else {
      const verified = challenge.flow === 'github-signin' ? await readGithubIdentity(tokens) : await readFigmaIdentity(tokens)
      const account = await resolveStudioIdentity(verified)
      await revokeStudioSession(request)
      const session = await issueStudioSession(account)
      response.cookies.set(studioSessionCookie(secure), session, studioCookieOptions(secure, studioSessionSeconds))
    }
    return response
  } catch (error) {
    const message = error instanceof StudioOAuthError || error instanceof StudioIdentityLinkError
      ? error.message
      : 'Shader Studio could not finish sign-in. Try again or contact support.'
    const response = redirect(errorLocation(returnTo, origin, message))
    response.cookies.set(flowCookie(provider, secure), '', studioCookieOptions(secure, 0))
    return response
  }
}
