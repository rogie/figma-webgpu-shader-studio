import { createHash, randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import type { NextRequest } from 'next/server'
import { getStudioIdentity, getStudioAccount } from './identity'
import { accessArchive, archiveEntry, cookieName, snapshotKey } from './archive'
import type { Manifest, Snapshot } from './archive'
import { splatId } from './splat'
import { commitComposition, managedPayload, readComposition } from './store'
import {
  assetPathOwner, buildStatus, collectAssetPaths, isLegacyStudioAsset, isPlanRevision, isRow, isStudioId,
  libraryCard, makeStudioRevision, publicShaderRow, referenceId, safePublishedPreview,
  snapshotFields, studioReferenceKeys, supportedKinds,
} from './studio-model'
import type { Checkpoint, PublishedDependency, StudioRow, StudioState } from './studio-model'

export { isStudioId, isStudioAsset, isLegacyStudioAsset, studioDocumentChanges, studioMetadataChanges } from './studio-model'
export const imageLimit = 512 * 1024
const storageId = (id: string) => `shader:${id}`
const legacyStorageId = (id: string) => `studio:${id}`
const importedCheckpointKey = (shader: string, checkpoint: string) => `migration:${shader}:version:${checkpoint}`
const splatEffectId = '6d2ccaa0-3a45-498d-913a-1cbd1dbb8365'
const splatEffectKey = `cloud:${splatEffectId}`
const legacyOwner = 'afda88d4-e7b6-46f6-9376-b004bb5ba49e'
const profilesId = 'studio-profiles'
export const studioProfile = { id: legacyOwner, display_name: 'Payload staging', handle: null, avatar_url: null }
type LegacyAccess = NonNullable<Awaited<ReturnType<typeof accessArchive>>>
export type StudioAccess = { id: string; legacy?: LegacyAccess }
export type StudioHead = NonNullable<Awaited<ReturnType<typeof readComposition<StudioState>>>>
type Profile = { id: string; display_name: string | null; handle: string | null; avatar_url: string | null }
type Profiles = { profiles: Record<string, Profile> }

export async function studioAccess(request: NextRequest): Promise<StudioAccess | null> {
  const identity = await getStudioIdentity(request)
  if (identity) return { id: identity.id }
  if (process.env.STUDIO_LEGACY_EDITOR_ENABLED !== 'true') return null
  const legacy = await accessArchive(splatId, request.cookies.get(cookieName(splatId))?.value)
  return legacy?.role === 'owner' ? { id: legacyOwner, legacy } : null
}

function archivedPath(path: unknown, manifest: Manifest) {
  const index = manifest.assets.findIndex((asset) => asset.path === path)
  return index === -1 ? null : `archive-${index}`
}

async function archivedVersion(version: number, manifest: Manifest) {
  const [snapshot, original] = await Promise.all([
    archiveEntry<Snapshot>(snapshotKey(splatId, version)),
    archiveEntry<Snapshot>(snapshotKey(splatId, 'current')),
  ])
  if (!snapshot || !original) throw new Error('Imported checkpoint unavailable.')
  const pinned = snapshot.dependency_snapshots as StudioRow
  const originalPin = (original.dependency_snapshots as StudioRow)[splatEffectKey]
  const inputPath = archivedPath(snapshot.input_path, manifest)
  const graph = snapshot.composition as { fills?: StudioRow[] }
  const composition = version === 6 && inputPath ? {
    ...graph,
    fills: graph.fills?.map((fill, index) => index === 0 ? {
      ...fill, type: 'image', paint: { type: 'image', image: { assetPath: inputPath, scaleMode: 'fill' } },
    } : fill),
  } : graph
  return {
    ...snapshotFields(snapshot),
    composition,
    dependency_snapshots: Object.keys(pinned || {}).length ? pinned : originalPin ? { [splatEffectKey]: originalPin } : {},
    input_path: inputPath,
  }
}

async function initialSplatHead(legacy: LegacyAccess): Promise<StudioHead> {
  const { manifest } = legacy
  const checkpoints = manifest.history.map((entry) => ({
    id: `import-${entry.version}`, shader_id: splatId, version_number: entry.version,
    state_revision: 1, checkpoint_kind: 'manual',
    summary: entry.version === 6 ? "Imported from Shader Studio. Uses the shader pinned by the original saved composition." : 'Imported checkpoint',
    snapshot_schema_version: entry.restorable ? 2 : 1, restored_from_version_id: null, created_at: entry.created,
  }))
  const original = await archiveEntry<Snapshot>(snapshotKey(splatId, 'current'))
  if (!original) throw new Error('Imported composition unavailable.')
  const document = {
    ...await archivedVersion(6, manifest),
    id: splatId, owner_id: legacyOwner, name: manifest.name,
    description: original.description || '', is_public: false,
    thumbnail_path: archivedPath(original.thumbnail_path, manifest),
    thumbnail_small_path: archivedPath(original.thumbnail_small_path, manifest),
    thumbnail_bucket: 'shader-assets',
    created_at: original.created_at, updated_at: original.updated_at,
    state_revision: 1, versioned_state_revision: 1,
  }
  return { id: legacyStorageId(splatId), revision: 0, state: { document, checkpoints }, ownerDigest: manifest.ownerDigest }
}

export async function studioHead(access: StudioAccess, id: string): Promise<StudioHead | null> {
  const head = await readComposition<StudioState>(access.legacy ? legacyStorageId(id) : storageId(id))
  if (head) {
    const owner = access.legacy ? head.ownerDigest === access.legacy.manifest.ownerDigest : head.state.document.owner_id === access.id
    return owner && !head.state.deleted ? head : null
  }
  return access.legacy && id === splatId ? initialSplatHead(access.legacy) : null
}

async function studioHeads() {
  const payload = await managedPayload()
  const heads = new Map<string, StudioHead>()
  for (const prefix of process.env.STUDIO_LEGACY_EDITOR_ENABLED === 'true' ? ['shader:', 'studio:'] : ['shader:']) {
    for (let page = 1; ; page += 1) {
      const { docs, hasNextPage } = await payload.find({
        collection: 'pilot-revisions',
        where: { compositionId: { contains: prefix } },
        sort: '-revision', limit: 100, page, depth: 0, overrideAccess: true,
      })
      for (const row of docs) {
        if (!row.compositionId.startsWith(prefix) || !isStudioId(row.compositionId.slice(prefix.length))) continue
        if ((heads.get(row.compositionId)?.revision ?? 0) >= row.revision) continue
        heads.set(row.compositionId, {
          id: row.compositionId, revision: row.revision, ownerDigest: row.ownerDigest, state: row.state as StudioState,
        })
      }
      if (!hasNextPage) break
    }
  }
  return [...heads.values()]
}

async function revisionState(id: string, revision: number) {
  const payload = await managedPayload()
  const { docs: [row] } = await payload.find({
    collection: 'pilot-revisions', where: { commitKey: { equals: `${id}:${revision}` } },
    limit: 1, pagination: false, depth: 0, overrideAccess: true,
  })
  return row?.state as StudioState | undefined
}

export async function studioVersion(head: StudioHead, access: StudioAccess, id: string) {
  const checkpoint = head.state.checkpoints.find((entry) => entry.id === id)
  if (!checkpoint) return null
  if (access.legacy && id.startsWith('import-')) return { ...await archivedVersion(checkpoint.version_number, access.legacy.manifest), ...checkpoint }
  const shader = String(head.state.document.id)
  if (!id.startsWith('checkpoint-') && checkpoint.storedRevision == null) {
    const imported = await archiveEntry<StudioRow>(importedCheckpointKey(shader, id))
    return imported ? { ...imported, ...checkpoint } : null
  }
  const revision = checkpoint.storedRevision ?? Number(id.slice('checkpoint-'.length))
  const saved = await revisionState(head.id, revision)
  if (!saved) return null
  return {
    ...snapshotFields(saved.document), ...checkpoint,
    shader_name: saved.document.name, shader_description: saved.document.description, shader_is_public: saved.document.is_public,
  }
}

export function newStudioHead(access: StudioAccess, id: string): StudioHead {
  return {
    id: access.legacy ? legacyStorageId(id) : storageId(id),
    ownerDigest: access.legacy?.manifest.ownerDigest || access.id,
    revision: 0,
    state: {
      document: {
        id, owner_id: access.id, name: 'Untitled Shader', description: '',
        created_at: new Date().toISOString(), thumbnail_bucket: 'shader-assets', is_public: false,
        versioned_state_revision: 0,
      },
      checkpoints: [],
    },
  } satisfies StudioHead
}

async function publicHead(id: string) {
  const head = await readComposition<StudioState>(storageId(id))
  if (head || process.env.STUDIO_LEGACY_EDITOR_ENABLED !== 'true') return head
  return readComposition<StudioState>(legacyStorageId(id))
}

type PublicationGrants = Map<unknown, PublishedDependency[]>

function indexPublicationGrants(heads: StudioHead[]): PublicationGrants {
  const grants: PublicationGrants = new Map()
  for (const { state } of heads) {
    for (const entry of state.publishedDependencies ?? []) {
      const candidates = grants.get(entry.id)
      if (candidates) candidates.push(entry)
      else grants.set(entry.id, [entry])
    }
  }
  for (const candidates of grants.values()) {
    candidates.sort((a, b) => String(b.at || '').localeCompare(String(a.at || '')))
  }
  return grants
}

async function loadPublicationGrants() {
  return indexPublicationGrants(await studioHeads())
}

function batchPublicationGrants() {
  let pending: Promise<PublicationGrants> | undefined
  return () => pending ??= loadPublicationGrants()
}

function visiblePublication(head: StudioHead, grants?: PublicationGrants) {
  if (head.state.deleted) return null
  const grant = grants?.get(head.state.document.id)?.find((entry) =>
    !head.state.publicationChangedAt || String(entry.at || '') > head.state.publicationChangedAt)
  return grant?.revision ?? head.state.publishedRevision ?? null
}

async function publicationFor(head: StudioHead, grants: PublicationGrants | typeof loadPublicationGrants = loadPublicationGrants) {
  const index = typeof grants === 'function'
    ? (head.state.publishedRevision ? undefined : await grants()) : grants
  const revision = visiblePublication(head, index)
  if (!revision) return null
  return revision === head.revision ? head.state.document : (await revisionState(head.id, revision))?.document ?? null
}

export async function studioPublicDocument(id: string, executable = false, loadGrants = loadPublicationGrants): Promise<StudioRow | null> {
  const head = await publicHead(id)
  if (!head || head.state.deleted) return null
  const published = await publicationFor(head, loadGrants)
  if (!published) return null
  const row = publicShaderRow(published)
  return withAuthor(executable ? row : safePublishedPreview(row))
}

export async function studioDocument(access: StudioAccess | null, id: string) {
  const own = access && await studioHead(access, id)
  if (!own) return studioPublicDocument(id)
  return withAuthor({ ...own.state.document, is_public: Boolean(await publicationFor(own)) })
}

export async function studioAssetOwnerCanRead(ownerId: string, id: string) {
  const head = await readComposition<StudioState>(storageId(id))
  return !head || (!head.state.deleted && head.state.document.owner_id === ownerId)
}

export async function studioDependency(ids: string[], access: StudioAccess | null, executable = false) {
  const loadGrants = batchPublicationGrants()
  const dependencies = await Promise.all(ids.filter(isStudioId).map(async (id) => {
    if (access?.legacy && id === splatEffectId) {
      const fields = await archivedVersion(6, access.legacy.manifest)
      const pin = fields.dependency_snapshots[splatEffectKey]
      if (isRow(pin)) return { ...pin, id, name: 'Splat', is_public: false }
    }
    const own = access && await studioHead(access, id)
    if (own) return withAuthor({ ...own.state.document, is_public: Boolean(await publicationFor(own, loadGrants)) })
    return studioPublicDocument(id, executable, loadGrants)
  }))
  return dependencies.filter((row) => Boolean(row))
}

export async function studioViewDependencies(id: string) {
  const loadGrants = batchPublicationGrants()
  const row = await studioPublicDocument(id, true, loadGrants)
  if (!row) return null
  const pins = isRow(row.dependency_snapshots) ? row.dependency_snapshots : {}
  const entries = await Promise.all(studioReferenceKeys(row).map(async (key) => {
    const dependencyId = referenceId(key)
    if (!isStudioId(dependencyId)) return null
    const pin = pins[key] || pins[dependencyId] || pins[`cloud:${dependencyId}`]
    if (isRow(pin) && typeof pin.source === 'string') return { ...pin, id: dependencyId, is_public: true }
    return studioPublicDocument(dependencyId, true, loadGrants)
  }))
  return entries.filter(Boolean)
}

export async function studioLibrary(access: StudioAccess | null, owner?: string, privateRows = true) {
  const heads = await studioHeads()
  if (access?.legacy && !heads.some((head) => head.id === legacyStorageId(splatId))) heads.push(await initialSplatHead(access.legacy))
  const canonical = new Set(heads.filter((head) => head.id.startsWith('shader:')).map((head) => head.state.document.id))
  const grants = indexPublicationGrants(heads)
  const rows = await Promise.all(heads.map(async (head) => {
    const { document, deleted } = head.state
    if (deleted || (owner && document.owner_id !== owner)) return null
    const own = privateRows && access?.id === document.owner_id
    if (!own && head.id.startsWith('studio:') && canonical.has(document.id)) return null
    const visible = await publicationFor(head, grants)
    if (own) return libraryCard({ ...document, is_public: Boolean(visible) })
    return visible ? libraryCard(publicShaderRow(visible)) : null
  }))
  return attachAuthors(rows.filter((row): row is StudioRow => Boolean(row))
    .sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at))))
}

export async function studioPublicGraphs() {
  const heads = await studioHeads()
  const grants = indexPublicationGrants(heads)
  const rows = await Promise.all(heads.map((head) => publicationFor(head, grants)))
  return rows.filter((row): row is StudioRow => Boolean(row))
    .map(({ id, name, kind, composition }) => ({ id, name, kind, composition, is_public: true }))
}

export async function studioPublicParents(id: string) {
  const rows = await studioPublicGraphs()
  return rows.filter((row) => row.id !== id && studioReferenceKeys(row).some((key) => referenceId(key) === id))
}

export function publicDocumentHasAsset(document: StudioRow, path: string, bucket: string) {
  if (path.startsWith('archive-')) return false
  if (document.thumbnail_bucket === bucket && (document.thumbnail_path === path || document.thumbnail_small_path === path)) return true
  return bucket === 'shader-assets' && collectAssetPaths({
    composition: document.composition, dependency_snapshots: document.dependency_snapshots, input_path: document.input_path,
  }).includes(path)
}

export async function writableAssetPaths(access: StudioAccess, row: StudioRow) {
  const paths = collectAssetPaths(row)
  const bucket = String(row.thumbnail_bucket || 'shader-assets')
  const decisions = await Promise.all(paths.map(async (path) => {
    if (isLegacyStudioAsset(path)) return Boolean(access.legacy)
    const identity = assetPathOwner(path)
    if (!identity) return false
    if (identity.ownerId === access.id) return true
    const resolved = await studioPublicDocument(identity.shaderId, true)
    return Boolean(resolved && publicDocumentHasAsset(resolved, path,
      path === row.thumbnail_path || path === row.thumbnail_small_path ? bucket : 'shader-assets'))
  }))
  return decisions.every(Boolean)
}

export async function preparePublication(access: StudioAccess, row: StudioRow, requested: unknown) {
  if (requested != null && (!Array.isArray(requested) || requested.some((id) => !isStudioId(id)))) return null
  if (collectAssetPaths(row).some((path) => path.startsWith('archive-'))) return null
  const requestedIds = new Set((requested || []) as string[])
  const pins: StudioRow = {}
  const publicationDependencies: PublishedDependency[] = []
  const known = isRow(row.dependency_snapshots) ? row.dependency_snapshots : {}
  for (const key of studioReferenceKeys(row)) {
    const id = referenceId(key)
    if (!isStudioId(id) || id === row.id) return null
    const ownerDependency = await studioHead(access, id)
    const publicDependency = await studioPublicDocument(id, true)
    const dependency = publicDependency || (requestedIds.has(id) && ownerDependency?.state.document)
    if (!dependency || !['effect', 'fill'].includes(String(dependency.kind))) return null
    if (!publicDependency && ownerDependency && ownerDependency.revision > 0) {
      for (const nested of studioReferenceKeys(dependency)) {
        const nestedId = referenceId(nested)
        if (!isStudioId(nestedId) || nestedId === id || !await studioPublicDocument(nestedId, true)) return null
      }
      // This parent revision carries the visibility grant and the immutable dependency
      // revision together. A competing parent write cannot publish only half a graph.
      publicationDependencies.push({ id, revision: ownerDependency.revision })
    }
    const pin = known[key] || known[id] || known[`cloud:${id}`]
    // Never accept a submitted implementation for a foreign published shader.
    const trusted = ownerDependency && isRow(pin) ? pin : dependency
    pins[key] = { ...snapshotFields(trusted), shader_id: id, state_revision: trusted.state_revision }
    requestedIds.delete(id)
  }
  if (requestedIds.size) return null
  return { pins, publicationDependencies }
}

export async function saveStudio(head: StudioHead, changes: StudioRow, options: Parameters<typeof makeStudioRevision>[3] = {}) {
  const state = makeStudioRevision(head.state, head.revision + 1, changes, options)
  const saved = await commitComposition(head.id, head.ownerDigest, head.revision, state)
  return saved ? state.document : null
}

export function studioRestoreChanges(checkpoint: StudioRow) {
  return snapshotFields(checkpoint)
}

export async function retainedStudioAssetPaths(head: StudioHead, access: StudioAccess) {
  const paths = new Set(collectAssetPaths(head.state.document))
  const snapshots = await Promise.all(head.state.checkpoints.map(({ id }) => studioVersion(head, access, id)))
  for (const row of snapshots) for (const path of collectAssetPaths(row)) paths.add(path)
  const published = await publicationFor(head)
  for (const path of collectAssetPaths(published)) paths.add(path)
  return [...paths]
}

export async function studioRetainedMediaDocuments() {
  const heads = (await studioHeads()).filter((head) => head.id.startsWith('shader:'))
  const grants = indexPublicationGrants(heads)
  const documents: StudioRow[] = []
  for (const head of heads) {
    if (head.state.deleted) continue
    documents.push(head.state.document)
    for (const checkpoint of head.state.checkpoints) {
      const revision = checkpoint.storedRevision ??
        (checkpoint.id.startsWith('checkpoint-') ? Number(checkpoint.id.slice('checkpoint-'.length)) : null)
      const snapshot = revision === null
        ? await archiveEntry<StudioRow>(importedCheckpointKey(checkpoint.shader_id, checkpoint.id))
        : (await revisionState(head.id, revision))?.document
      if (!snapshot) throw new Error('The retained checkpoint inventory is incomplete.')
      documents.push(snapshot)
    }
    if (visiblePublication(head, grants)) {
      const published = await publicationFor(head, grants)
      if (!published) throw new Error('The published snapshot inventory is incomplete.')
      documents.push(published)
    }
  }
  return documents
}

export function studioImageName(data: Buffer, mime: 'image/png' | 'image/webp') {
  return `studio-${createHash('sha256').update(data).digest('hex')}.${mime === 'image/png' ? 'png' : 'webp'}`
}

export function checkProfileHandle(value: unknown) {
  const handle = String(value || '').trim().replace(/^@+/, '').toLowerCase()
  if (handle.length < 3 || handle.length > 30) return { error: 'Handle must be 3–30 characters.' }
  if (!/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(handle)) {
    return { error: 'Use lowercase letters, numbers, and hyphens; start and end with a letter or number.' }
  }
  if (new Set(['admin', 'api', 'composer', 'embed', 'figma', 'login', 'me', 'profile', 'settings', 'shader', 'sign-in', 'signup']).has(handle)) {
    return { error: 'That handle is reserved.' }
  }
  return { handle }
}

export async function studioProfileById(id: string) {
  if (id === legacyOwner && process.env.STUDIO_LEGACY_EDITOR_ENABLED === 'true') return studioProfile
  const stored = (await readComposition<Profiles>(profilesId))?.state.profiles[id]
  if (stored) return stored
  const account = await getStudioAccount(id)
  return account ? { id, display_name: account.name, handle: null, avatar_url: account.avatarUrl || null } : null
}

export async function studioProfileByHandle(value: unknown) {
  const { handle } = checkProfileHandle(value)
  if (!handle) return null
  const profiles = (await readComposition<Profiles>(profilesId))?.state.profiles || {}
  return Object.values(profiles).find((item) => item.handle === handle) || null
}

export async function studioSaveProfile(profile: Profile, replace = true) {
  for (let retry = 0; retry < 5; retry += 1) {
    const head = await readComposition<Profiles>(profilesId)
    const profiles = head?.state.profiles || {}
    const latest = profiles[profile.id]
    if (latest && !replace) {
      if (!isDeepStrictEqual(latest, profile)) return { conflict: true as const }
      return { profile }
    }
    if (Object.values(profiles).some((row) => row.id !== profile.id && row.handle && row.handle === profile.handle)) {
      return { taken: true as const }
    }
    const saved = await commitComposition(profilesId, profilesId, head?.revision ?? 0, { profiles: { ...profiles, [profile.id]: profile } })
    if (saved) return { profile }
  }
  return { conflict: true as const }
}

async function attachAuthors(rows: StudioRow[]) {
  const registry = (await readComposition<Profiles>(profilesId))?.state.profiles || {}
  const owners = new Map<unknown, Promise<Profile | null>>()
  return Promise.all(rows.map(async (row) => {
    const id = row.owner_id
    if (!isStudioId(id)) return row
    if (!owners.has(id)) {
      owners.set(id, registry[id] ? Promise.resolve(registry[id]) : getStudioAccount(id).then((account) =>
        account ? { id, display_name: account.name, handle: null, avatar_url: account.avatarUrl || null } :
          id === legacyOwner && process.env.STUDIO_LEGACY_EDITOR_ENABLED === 'true' ? studioProfile : null))
    }
    const profile = await owners.get(id)
    return {
      ...row, author_name: profile?.display_name || null, author_handle: profile?.handle || null,
      author_avatar_url: profile?.avatar_url || null,
    }
  }))
}

async function withAuthor(row: StudioRow) {
  return (await attachAuthors([row]))[0]
}

export function planPath(owner: unknown, shader: unknown) {
  return `${owner}/${shader}/plan.md`
}

export function studioPlanPaths(head: StudioHead) {
  const { owner_id: owner, id } = head.state.document
  const paths = typeof head.state.plan === 'string' ? [planPath(owner, id)] : []
  for (const [revision, build] of Object.entries(head.state.builds || {})) {
    if (build.builtStateRevision != null) paths.push(`${owner}/${id}/plan-builds/${revision}.md`)
  }
  return paths
}

export function studioPlanStatus(head: StudioHead, revision: string) {
  return buildStatus(head.state.builds?.[revision])
}

export async function studioPlanTransition(head: StudioHead, action: string, revision: string, leaseId?: unknown) {
  const status = studioPlanStatus(head, revision)
  const existing = head.state.builds?.[revision]
  if (action === 'plan-claim' && status !== 'unknown' && status !== 'ready') return { status }
  if (action === 'plan-release' && (status !== 'building' || existing?.leaseId !== leaseId)) return { status }
  if (action === 'plan-built' && status === 'built') return { status }
  const nextLease = action === 'plan-claim' ? randomUUID() : existing?.leaseId || randomUUID()
  const build = {
    leaseId: nextLease,
    expiresAt: action === 'plan-claim' ? Date.now() + 45 * 60_000 : Date.now(),
    ...(action === 'plan-built' ? { builtStateRevision: Number(head.state.document.state_revision) } : {}),
  }
  const state = { ...head.state, builds: { ...head.state.builds, [revision]: build } }
  const saved = await commitComposition(head.id, head.ownerDigest, head.revision, state)
  return saved ? { status: action === 'plan-claim' ? 'claimed' : buildStatus(build), leaseId: nextLease } : null
}

export async function studioSetPlan(head: StudioHead, markdown: string | null) {
  const state = { ...head.state, plan: markdown, ...(markdown == null ? { builds: {} } : {}) }
  return commitComposition(head.id, head.ownerDigest, head.revision, state)
}

export async function importStudioProfile(profile: Profile) {
  if (!isStudioId(profile.id) || (profile.handle != null && checkProfileHandle(profile.handle).handle !== profile.handle)) {
    throw new Error('Invalid imported profile.')
  }
  const saved = await studioSaveProfile({ ...profile, avatar_url: profile.avatar_url ?? null }, false)
  if (!saved.profile) throw new Error('Imported Profile conflicts with an existing profile.')
  return saved.profile
}

export async function importStudioShader({ document, versions, plan, builtRevisions }: {
  document: StudioRow; versions: StudioRow[]; plan?: string | null; builtRevisions?: string[]
}) {
  if (!isStudioId(document.id) || !isStudioId(document.owner_id) || !supportedKinds.has(String(document.kind))) throw new Error('Invalid imported shader.')
  const shaderId = document.id
  const ownerId = document.owner_id
  const checkpoints: Checkpoint[] = []
  const payload = await managedPayload()
  for (const version of versions) {
    const id = version.id
    if (!isStudioId(id) || version.shader_id !== shaderId || !Number.isSafeInteger(version.version_number)) throw new Error('Invalid imported checkpoint.')
    const key = importedCheckpointKey(shaderId, id)
    try {
      await payload.create({ collection: 'pilot-archive', data: { key, data: version }, overrideAccess: true })
    } catch (error) {
      const stored = await archiveEntry<StudioRow>(key)
      if (!stored || !isDeepStrictEqual(stored, version)) throw error
    }
    checkpoints.push({
      id, shader_id: shaderId, version_number: Number(version.version_number), state_revision: Number(version.state_revision),
      checkpoint_kind: String(version.checkpoint_kind), summary: version.summary == null ? null : String(version.summary),
      snapshot_schema_version: Number(version.snapshot_schema_version), created_at: String(version.created_at),
      restored_from_version_id: typeof version.restored_from_version_id === 'string' ? version.restored_from_version_id : null,
    })
  }
  const builds = Object.fromEntries((builtRevisions || []).filter(isPlanRevision).map((revision) => [
    revision, { leaseId: randomUUID(), expiresAt: 0, builtStateRevision: Number(document.state_revision) },
  ]))
  const state = {
    document, checkpoints: checkpoints.sort((a, b) => a.version_number - b.version_number), plan: plan ?? null, builds,
    publishedRevision: document.is_public ? 1 : null,
  }
  const key = storageId(shaderId)
  if (await commitComposition(key, ownerId, 0, state)) return document
  const existing = await revisionState(key, 1)
  if (existing && isDeepStrictEqual(existing.document, document) && isDeepStrictEqual(existing.checkpoints, state.checkpoints) &&
      existing.plan === state.plan && isDeepStrictEqual(Object.keys(existing.builds || {}).sort(), Object.keys(builds).sort())) return document
  throw new Error('Imported shader conflicts with an existing shader.')
}
