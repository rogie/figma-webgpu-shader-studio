import { createHash } from 'node:crypto'
import { verifiedStudioEmail } from './identity-email.ts'

export type OAuthFlow = 'figma-signin' | 'figma-connect' | 'github-signin'
export type OAuthTokens = { accessToken: string; refreshToken?: string; expiresAt?: number; userId?: string }
type ProviderConfiguration = {
  authorizeUrl: string
  tokenUrl: string
  clientId: string
  clientSecret: string
  scope: string
  resource?: string
}

export class StudioOAuthError extends Error {
  status: number
  code: string

  constructor(message: string, status: number, code: string) {
    super(message)
    this.name = 'StudioOAuthError'
    this.status = status
    this.code = code
  }
}

function providerUrl(value: string) {
  const candidate = new URL(value)
  const localProvider = /^http:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/.test(candidate.origin)
  const localStudio = /^http:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/.test(process.env.STUDIO_ORIGIN || '')
  if (candidate.username || candidate.password || (candidate.protocol !== 'https:' && !(localProvider && localStudio))) {
    throw new StudioOAuthError('The OAuth provider URL is invalid.', 503, 'oauth_not_configured')
  }
  return candidate.href
}

function figmaEndpoints() {
  const environment = process.env.STUDIO_FIGMA_ENVIRONMENT ?? 'staging'
  if (environment === 'production') {
    return {
      signinAuthorize: 'https://www.figma.com/oauth',
      signinToken: 'https://api.figma.com/v1/oauth/token',
      mcpAuthorize: 'https://www.figma.com/oauth/mcp',
      mcpToken: 'https://api.figma.com/v1/oauth/token',
      mcp: 'https://mcp.figma.com/mcp',
      api: 'https://api.figma.com/v1',
    }
  }
  if (environment !== 'staging') {
    throw new StudioOAuthError('The Figma environment is invalid.', 503, 'oauth_not_configured')
  }
  return {
    signinAuthorize: process.env.FIGMA_SIGNIN_OAUTH_AUTHORIZE_URL || 'https://staging.figma.com/oauth',
    signinToken: process.env.FIGMA_SIGNIN_OAUTH_TOKEN_URL || 'https://api.staging.figma.com/v1/oauth/token',
    mcpAuthorize: process.env.FIGMA_OAUTH_AUTHORIZE_URL || 'https://staging.figma.com/oauth/mcp',
    mcpToken: process.env.FIGMA_OAUTH_TOKEN_URL || 'https://api.staging.figma.com/v1/oauth/token',
    mcp: process.env.FIGMA_MCP_URL || 'https://mcp.staging.figma.com/mcp',
    api: process.env.FIGMA_REST_API_URL || 'https://api.staging.figma.com/v1',
  }
}

export function studioMcpUrl() {
  return providerUrl(figmaEndpoints().mcp)
}

function setup(flow: OAuthFlow): ProviderConfiguration {
  let config: ProviderConfiguration
  if (flow === 'github-signin') {
    config = {
      authorizeUrl: 'https://github.com/login/oauth/authorize',
      tokenUrl: 'https://github.com/login/oauth/access_token',
      clientId: process.env.STUDIO_GITHUB_CLIENT_ID || '',
      clientSecret: process.env.STUDIO_GITHUB_CLIENT_SECRET || '',
      scope: 'read:user user:email',
    }
  } else if (flow === 'figma-signin') {
    const endpoints = figmaEndpoints()
    config = {
      authorizeUrl: endpoints.signinAuthorize,
      tokenUrl: endpoints.signinToken,
      clientId: process.env.STUDIO_FIGMA_SIGNIN_OAUTH_CLIENT_ID || '',
      clientSecret: process.env.STUDIO_FIGMA_SIGNIN_OAUTH_CLIENT_SECRET || '',
      scope: 'current_user:read',
    }
  } else {
    const endpoints = figmaEndpoints()
    config = {
      authorizeUrl: endpoints.mcpAuthorize,
      tokenUrl: endpoints.mcpToken,
      clientId: process.env.STUDIO_FIGMA_OAUTH_CLIENT_ID || '',
      clientSecret: process.env.STUDIO_FIGMA_OAUTH_CLIENT_SECRET || '',
      scope: 'mcp:connect',
      resource: providerUrl(endpoints.mcp),
    }
  }
  if (!config.clientId.trim() || !config.clientSecret.trim()) {
    const service = flow === 'github-signin' ? 'GitHub sign-in' : flow === 'figma-signin' ? 'Figma sign-in' : 'Figma MCP'
    throw new StudioOAuthError(`${service} is not configured on this deployment.`, 503, 'oauth_not_configured')
  }
  return { ...config, authorizeUrl: providerUrl(config.authorizeUrl), tokenUrl: providerUrl(config.tokenUrl) }
}

export function flowFor(provider: string, intent: string | null): OAuthFlow | null {
  if (provider === 'figma') return intent === 'connect' ? 'figma-connect' : 'figma-signin'
  return provider === 'github' && intent !== 'connect' ? 'github-signin' : null
}

export function studioOAuthCallback(origin: string, flow: OAuthFlow) {
  return new URL(flow === 'github-signin' ? '/github/oauth/callback' : '/figma/oauth/callback', origin).href
}

export function makeStudioAuthorizationUrl(flow: OAuthFlow, redirectUri: string, state: string, verifier: string) {
  const config = setup(flow)
  const url = new URL(config.authorizeUrl)
  const challenge = createHash('sha256').update(verifier).digest('base64url')
  const params = {
    client_id: config.clientId,
    redirect_uri: redirectUri,
    scope: config.scope,
    state,
    response_type: 'code',
    code_challenge: challenge,
    code_challenge_method: 'S256',
    ...(config.resource ? { resource: config.resource } : {}),
  }
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value)
  return url
}

function requiredJson(response: Response): Promise<Record<string, unknown>> {
  return response.json().catch(() => ({}))
}

export async function exchangeStudioOAuthTokens(
  flow: OAuthFlow, values: Record<string, string>, fetcher = fetch,
): Promise<OAuthTokens> {
  const config = setup(flow)
  const github = flow === 'github-signin'
  const params = new URLSearchParams({
    ...values,
    ...(github ? { client_id: config.clientId, client_secret: config.clientSecret } : {}),
    ...(config.resource ? { resource: config.resource } : {}),
  })
  if (github) params.delete('grant_type')
  const response = await fetcher(config.tokenUrl, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/x-www-form-urlencoded',
      ...(!github ? { Authorization: `Basic ${Buffer.from(`${config.clientId}:${config.clientSecret}`).toString('base64')}` } : {}),
    },
    body: params,
    redirect: 'error',
    signal: AbortSignal.timeout(15000),
  })
  const result = await requiredJson(response)
  if (!response.ok || result.error || typeof result.access_token !== 'string' || !result.access_token) {
    const invalidGrant = result.error === 'invalid_grant'
    throw new StudioOAuthError(
      invalidGrant ? 'The authorization expired. Reconnect and try again.' : 'The OAuth provider did not grant access.',
      invalidGrant ? 401 : 502,
      invalidGrant ? 'figma_oauth_invalid_grant' : 'oauth_token_error',
    )
  }
  const lifetime = typeof result.expires_in === 'string' ? Number(result.expires_in) : result.expires_in
  return {
    accessToken: result.access_token,
    refreshToken: typeof result.refresh_token === 'string' ? result.refresh_token : undefined,
    expiresAt: typeof lifetime === 'number' && Number.isFinite(lifetime) && lifetime > 0 ? Date.now() + lifetime * 1000 : undefined,
    userId: typeof result.user_id_string === 'string' ? result.user_id_string : undefined,
  }
}

function readAvatar(value: unknown) {
  if (typeof value !== 'string' || value.length > 2048) return undefined
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && !url.username && !url.password ? url.href : undefined
  } catch {
    return undefined
  }
}

const noWorkEmail = () => new StudioOAuthError('Use an account with a verified @figma.com email.', 403, 'oauth_email_not_allowed')
const noProfile = () => new StudioOAuthError('The OAuth provider did not return a valid user profile.', 502, 'oauth_profile_missing')

export async function readFigmaIdentity(tokens: OAuthTokens, fetcher = fetch) {
  const api = providerUrl(figmaEndpoints().api).replace(/\/$/, '')
  const response = await fetcher(`${api}/me`, {
    headers: { Authorization: `Bearer ${tokens.accessToken}`, Accept: 'application/json' },
    redirect: 'error',
    signal: AbortSignal.timeout(15000),
  })
  if (!response.ok) throw noProfile()
  const data = await requiredJson(response)
  const email = typeof data.email === 'string' && verifiedStudioEmail(data.email)
  const subject = typeof data.id === 'string' ? data.id.trim() : tokens.userId
  if (!email || data.email_verified === false) throw noWorkEmail()
  if (!subject || (tokens.userId && tokens.userId !== subject)) throw noProfile()
  return {
    provider: 'figma' as const, subject, email,
    name: typeof data.name === 'string' ? data.name : typeof data.handle === 'string' ? data.handle : '',
    avatarUrl: readAvatar(data.img_url),
  }
}

export async function readGithubIdentity(tokens: OAuthTokens, fetcher = fetch) {
  const headers = {
    Authorization: `Bearer ${tokens.accessToken}`,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'Shader Studio',
  }
  const options = { headers, redirect: 'error' as const, signal: AbortSignal.timeout(15000) }
  const response = await fetcher('https://api.github.com/user', options)
  if (!response.ok) throw noProfile()
  const profile = await requiredJson(response)
  if (!(typeof profile.id === 'number' && Number.isSafeInteger(profile.id) && profile.id > 0)) throw noProfile()
  const candidates: { email: string; primary: boolean }[] = []
  for (let page = 1; page <= 5; page += 1) {
    const emailsResponse = await fetcher(`https://api.github.com/user/emails?per_page=100&page=${page}`, options)
    if (!emailsResponse.ok) throw noProfile()
    const emails: unknown = await emailsResponse.json().catch(() => null)
    if (!Array.isArray(emails)) throw noProfile()
    for (const row of emails) {
      if (row?.verified !== true || typeof row.email !== 'string') continue
      const email = verifiedStudioEmail(row.email)
      if (email) candidates.push({ email, primary: row.primary === true })
    }
    if (emails.length < 100) break
  }
  const email = candidates.find((entry) => entry.primary)?.email ?? (candidates.length === 1 ? candidates[0].email : '')
  if (!email) throw noWorkEmail()
  return {
    provider: 'github' as const, subject: String(profile.id), email,
    name: typeof profile.name === 'string' ? profile.name : typeof profile.login === 'string' ? profile.login : '',
    avatarUrl: readAvatar(profile.avatar_url),
  }
}
