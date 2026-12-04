import { commitComposition, readComposition } from './store'
import { readStudioSecret, sealStudioSecret } from './identity-crypto'
import { exchangeStudioOAuthTokens, StudioOAuthError } from './identity-providers'
import type { OAuthTokens } from './identity-providers'

type ConnectionState = { sealed: string | null; refreshUntil?: number }
const connectionKey = (id: string) => `identity-mcp:${id}`

async function byAccount(id: string) {
  return readComposition<ConnectionState>(connectionKey(id))
}

async function updateConnection(id: string, state: ConnectionState) {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const current = await byAccount(id)
    if (await commitComposition(connectionKey(id), id, current?.revision || 0, state)) return
  }
  throw new StudioOAuthError('The Figma connection changed. Try again.', 409, 'figma_connection_changed')
}

export function setStudioFigmaConnection(id: string, tokens: OAuthTokens) {
  const sealed = sealStudioSecret(tokens, connectionKey(id))
  return updateConnection(id, { sealed })
}

export const disconnectStudioFigma = (id: string) => updateConnection(id, { sealed: null })

export async function hasStudioFigmaConnection(id: string) {
  const current = await byAccount(id)
  if (!current?.state.sealed) return false
  try {
    return Boolean(readStudioSecret<OAuthTokens>(current.state.sealed, connectionKey(id))?.accessToken)
  } catch {
    return false
  }
}

export async function requireStudioFigmaToken(id: string, rejectedToken?: string) {
  const key = connectionKey(id)
  const reconnect = () => new StudioOAuthError('Connect Figma in Settings to use your shader library.', 401, 'missing_token')
  for (let attempt = 0; attempt < 6; attempt += 1) {
    const current = await byAccount(id)
    if (!current?.state.sealed) throw reconnect()
    const tokens = readStudioSecret<OAuthTokens>(current.state.sealed, key)
    if (!tokens?.accessToken) throw reconnect()
    const now = Date.now()
    const expired = Boolean(tokens.expiresAt && tokens.expiresAt <= now)
    const rejected = rejectedToken === tokens.accessToken
    if (!rejected && !expired && (!tokens.refreshToken || !tokens.expiresAt || tokens.expiresAt > now + 60_000)) {
      return tokens.accessToken
    }
    if (!tokens.refreshToken) {
      if (await commitComposition(key, id, current.revision, { sealed: null })) throw reconnect()
      continue
    }

    if (current.state.refreshUntil && current.state.refreshUntil > now) {
      await new Promise((resolve) => setTimeout(resolve, 300))
      continue
    }
    // Claim the refresh before exchanging rotating credentials. A reconnect or
    // disconnect can supersede this lease without being overwritten by refresh.
    const claiming = await commitComposition(key, id, current.revision, { ...current.state, refreshUntil: now + 20_000 })
    if (!claiming) continue
    const leaseRevision = current.revision + 1
    let next
    try {
      next = await exchangeStudioOAuthTokens('figma-connect', { grant_type: 'refresh_token', refresh_token: tokens.refreshToken })
    } catch (error) {
      const invalidGrant = error instanceof StudioOAuthError && error.code === 'figma_oauth_invalid_grant'
      const saved = await commitComposition(key, id, leaseRevision, { sealed: invalidGrant ? null : current.state.sealed })
      if (!saved) continue
      if (!invalidGrant && !expired && !rejected) return tokens.accessToken
      throw error
    }
    const sealed = sealStudioSecret({ ...next, refreshToken: next.refreshToken || tokens.refreshToken }, key)
    if (await commitComposition(key, id, leaseRevision, { sealed })) return next.accessToken
  }
  throw new StudioOAuthError('Figma is reconnecting. Try again shortly.', 409, 'figma_connection_changed')
}
