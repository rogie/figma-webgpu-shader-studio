import { createHash, randomBytes, randomUUID } from 'node:crypto'
import type { NextRequest } from 'next/server'
import { commitComposition, readComposition } from './store'
import { verifiedStudioEmail } from './identity-email'
import { studioOrigin } from './identity-origin'
export { verifiedStudioEmail } from './identity-email'

export type StudioProvider = 'figma' | 'github' | 'email'
export type StudioIdentity = {
  id: string
  provider: StudioProvider
  subject: string
  email: string
  name: string
  avatarUrl?: string
}
export type StudioAccount = Pick<StudioIdentity, 'id' | 'name' | 'email' | 'avatarUrl'>
type VerifiedIdentity = Omit<StudioIdentity, 'id'>
type IdentityAlias = { ownerId: string; migrated?: true }
type LegacyIdentity = { provider: StudioProvider; subject: string; email?: string; ownerId: string }
type LegacyAlias = Omit<LegacyIdentity, 'email'>
type StudioSession = { identity: StudioIdentity; expiresAt: number; revokedAt?: number }
const sessionName = 'shader-studio-session'
export const studioSessionSeconds = 60 * 60 * 24 * 7
const systemOwner = 'shader-studio-identity'
const uuid = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i
const randomTokenPattern = /^[\w-]{43}$/

export const studioNewToken = () => randomBytes(32).toString('base64url')
export const studioDigest = (value: string) => createHash('sha256').update(value).digest('hex')

function aliasKey(provider: StudioProvider, subject: string) {
  return `identity-alias:${provider}:${studioDigest(subject)}`
}

function assertOwnerId(value: string) {
  if (!uuid.test(value)) throw new Error('Invalid Shader Studio owner ID.')
}

async function lookupAlias(provider: StudioProvider, subject: string) {
  return (await readComposition<IdentityAlias>(aliasKey(provider, subject)))?.state
}

async function claimAlias(provider: StudioProvider, subject: string, ownerId: string, migrated?: true) {
  const key = aliasKey(provider, subject)
  for (let tries = 0; tries < 4; tries += 1) {
    const current = await readComposition<IdentityAlias>(key)
    if (current) {
      assertOwnerId(current.state.ownerId)
      if (current.state.ownerId !== ownerId || !migrated || current.state.migrated) return current.state
    }
    const asserted = { ownerId, ...(migrated ? { migrated } : {}) }
    if (await commitComposition(key, systemOwner, current?.revision ?? 0, asserted)) return asserted
  }
  throw new Error('Shader Studio identity could not be saved.')
}

function legacyAliases({ provider, subject, email, ownerId }: LegacyIdentity): LegacyAlias[] {
  assertOwnerId(ownerId)
  if (provider !== 'figma' && provider !== 'github' && provider !== 'email') throw new Error('Invalid legacy identity provider.')
  const verifiedEmail = email === undefined ? undefined : verifiedStudioEmail(email)
  if (email !== undefined && !verifiedEmail) throw new Error('Legacy email must be a verified Figma workplace address.')
  const normalized = provider === 'email' ? verifiedStudioEmail(subject) : subject.trim()
  if (!normalized || normalized.length > 256 || /[\x00-\x1f\x7f]/.test(normalized) ||
      (provider === 'email' && verifiedEmail && normalized !== verifiedEmail)) {
    throw new Error('Invalid legacy identity subject.')
  }
  return [
    { provider, subject: normalized, ownerId },
    ...(provider !== 'email' && verifiedEmail ? [{ provider: 'email' as const, subject: verifiedEmail, ownerId }] : []),
  ]
}

/** Check the target aliases for conflicts, or verify that every mapping was already imported. */
export async function preflightStudioLegacyIdentities(identities: LegacyIdentity[], requireImported = false) {
  const pending = new Map<string, LegacyAlias>()
  for (const alias of identities.flatMap(legacyAliases)) {
    const key = aliasKey(alias.provider, alias.subject)
    const previous = pending.get(key)
    if (previous && previous.ownerId !== alias.ownerId) throw new Error('Legacy identity is mapped to multiple Shader Studio owners.')
    pending.set(key, alias)
  }
  for (const alias of pending.values()) {
    const current = await lookupAlias(alias.provider, alias.subject)
    if (current && current.ownerId !== alias.ownerId) throw new Error('Legacy identity points to another Shader Studio owner.')
    if (requireImported && !current?.migrated) throw new Error('An imported identity mapping is missing.')
  }
}

/** Claim provider IDs and email addresses verified by the legacy provider. */
export async function linkStudioLegacyIdentity(identity: LegacyIdentity) {
  await preflightStudioLegacyIdentities([identity])
  for (const alias of legacyAliases(identity)) {
    if ((await claimAlias(alias.provider, alias.subject, alias.ownerId, true)).ownerId !== alias.ownerId) {
      throw new Error('Legacy identity changed during migration.')
    }
  }
}

function accountKey(id: string) { return `identity-account:${id}` }

export async function getStudioAccount(id: string): Promise<StudioAccount | null> {
  if (!uuid.test(id)) return null
  return (await readComposition<StudioAccount>(accountKey(id)))?.state || null
}

export class StudioIdentityLinkError extends Error {}

export async function resolveStudioIdentity(verified: VerifiedIdentity): Promise<StudioIdentity> {
  const email = verifiedStudioEmail(verified.email)
  if (!email) throw new Error('Use an account with a verified @figma.com email.')
  const subject = verified.provider === 'email' ? email : verified.subject.trim()
  if (!subject || subject.length > 256) throw new Error('The sign-in provider returned no valid account ID.')
  const [knownProvider, knownEmail] = await Promise.all([
    lookupAlias(verified.provider, subject),
    lookupAlias('email', email),
  ])
  if (knownProvider && knownEmail && knownProvider.ownerId !== knownEmail.ownerId) {
    throw new StudioIdentityLinkError('This provider and email are linked to different Shader Studio accounts. Contact support.')
  }
  const emailAlias = knownEmail && (!knownProvider?.migrated || knownEmail.migrated)
    ? knownEmail
    : await claimAlias('email', email, knownProvider?.ownerId ?? randomUUID(), knownProvider?.migrated)
  if (!knownProvider && emailAlias.migrated) {
    throw new StudioIdentityLinkError('Sign in with a provider linked to your migrated Shader Studio account.')
  }
  const id = emailAlias.ownerId
  assertOwnerId(id)
  if (knownProvider && knownProvider.ownerId !== id) throw new StudioIdentityLinkError('The verified email is linked to a different Shader Studio account. Contact support.')
  if (!knownProvider && (await claimAlias(verified.provider, subject, id)).ownerId !== id) {
    throw new StudioIdentityLinkError('The sign-in provider is linked to a different Shader Studio account. Contact support.')
  }
  const account = { id, email, name: verified.name.trim().slice(0, 160) || email.split('@')[0], avatarUrl: verified.avatarUrl }
  const key = accountKey(id)
  for (let tries = 0; tries < 4; tries += 1) {
    const saved = await readComposition<StudioAccount>(key)
    if (saved?.state.email === account.email && saved.state.name === account.name && saved.state.avatarUrl === account.avatarUrl) break
    if (await commitComposition(key, id, saved?.revision || 0, account)) break
    if (tries === 3) throw new Error('The account profile changed while signing in. Try again.')
  }
  return { ...account, provider: verified.provider, subject }
}

function studioSessionKey(token: string) { return `identity-session:${studioDigest(token)}` }

export async function issueStudioSession(identity: StudioIdentity) {
  const token = studioNewToken()
  const saved = await commitComposition(studioSessionKey(token), identity.id, 0, {
    identity, expiresAt: Date.now() + studioSessionSeconds * 1000,
  })
  if (!saved) throw new Error('Could not start a Shader Studio session. Try again.')
  return token
}

function requestSessionToken(request: NextRequest) {
  let secure
  try { secure = studioOrigin().startsWith('https:') } catch { return null }
  const token = request.cookies.get(studioSessionCookie(secure))?.value
  return token && randomTokenPattern.test(token) ? token : null
}

export async function getStudioIdentity(request: NextRequest): Promise<StudioIdentity | null> {
  const token = requestSessionToken(request)
  if (!token) return null
  const row = await readComposition<StudioSession>(studioSessionKey(token))
  return row && row.state.expiresAt > Date.now() && !row.state.revokedAt ? row.state.identity : null
}

export function getStudioSessionBinding(request: NextRequest) {
  const token = requestSessionToken(request)
  return token ? studioDigest(token) : null
}

export async function revokeStudioSession(request: NextRequest) {
  const token = requestSessionToken(request)
  if (!token) return
  const key = studioSessionKey(token)
  for (let tries = 0; tries < 4; tries += 1) {
    const row = await readComposition<StudioSession>(key)
    if (!row || row.state.revokedAt || row.state.expiresAt <= Date.now()) return
    if (await commitComposition(key, row.ownerDigest, row.revision, { ...row.state, revokedAt: Date.now() })) return
  }
  throw new Error('Session changed while signing out. Try again.')
}

export function studioCookieOptions(secure: boolean, maxAge: number) {
  return { httpOnly: true, secure, path: '/', sameSite: 'lax' as const, maxAge }
}

export function studioCookieName(name: string, secure: boolean) {
  return secure ? `__Host-${name}` : name
}

export const studioSessionCookie = (secure: boolean) => studioCookieName(sessionName, secure)
