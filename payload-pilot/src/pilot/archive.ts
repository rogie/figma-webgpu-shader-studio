import { timingSafeEqual } from 'node:crypto'
import { PilotArchive } from '../collections/PilotArchive'
import { managedPayload, ownerDigest, readComposition } from './store'

export type ImportedVersion = 'current' | number
export type Version = ImportedVersion | `edit-${number}`
export type PilotEdit = { version: `edit-${number}`; base: ImportedVersion; graph: object }
export type ArchiveState = { active: Version; shared: Version | null; edits?: PilotEdit[] }
export type Asset = { bucket: string; path: string; size: number; mime: string; sha256: string; filename: string }
export type VersionInfo = { version: number; restorable: boolean; created: string }
export type Manifest = { name: string; ownerDigest: string; viewerDigest: string; history: VersionInfo[]; assets: Asset[] }
export type Snapshot = { kind: string; composition: object; dependency_snapshots: object; input_path?: string | null; thumbnail_path?: string | null; [key: string]: unknown }
export const archiveId = (id: string) => `archive:${id}`
export const cookieName = (id: string) => `pilot-archive-${id}`
export const isArchiveId = (id: unknown): id is string => typeof id === 'string' && /^[a-f0-9-]{36}$/.test(id)
export const snapshotKey = (id: string, version: Version) => `${archiveId(id)}:${version}`

export async function snapshotFor(id: string, state: ArchiveState, version: Version) {
  const edit = state.edits?.find((item) => item.version === version)
  const snapshot = await archiveEntry<Snapshot>(snapshotKey(id, edit?.base ?? version))
  return snapshot && { base: edit?.base ?? version, snapshot: edit ? { ...snapshot, composition: edit.graph } : snapshot }
}

export async function archiveEntry<T>(key: string) {
  const payload = await managedPayload()
  const { docs: [row] } = await payload.find({ collection: PilotArchive.slug, where: { key: { equals: key } }, limit: 1, pagination: false, depth: 0, overrideAccess: true })
  return row ? row.data as T : undefined
}

function matches(token: string, digest: string) {
  return timingSafeEqual(Buffer.from(ownerDigest(token), 'hex'), Buffer.from(digest, 'hex'))
}

export async function accessArchive(id: string, token?: string) {
  if (!isArchiveId(id) || !token || !/^[A-Za-z0-9_-]{43}$/.test(token)) return null
  const manifest = await archiveEntry<Manifest>(archiveId(id))
  if (!manifest) return null
  const role = matches(token, manifest.ownerDigest) ? 'owner' : matches(token, manifest.viewerDigest) ? 'viewer' : null
  if (!role) return null
  const head = await readComposition<ArchiveState>(archiveId(id))
  return head ? { role, manifest, head } : null
}

export async function getArchiveView(id: string, access: NonNullable<Awaited<ReturnType<typeof accessArchive>>>) {
  const { role, head, manifest } = access
  const version = role === 'owner' ? head.state.active : head.state.shared
  if (version === null) return null
  const entry = await snapshotFor(id, head.state, version)
  if (!entry) return null
  const { snapshot } = entry
  const indices = snapshotMediaIndices(snapshot, manifest)
  return {
    name: manifest.name, role, version,
    // The viewer sees the selected visual graph and its files. History, asset keys,
    // dependency source code and ownership data stay on the server.
    files: indices.map((index) => ({ index, type: manifest.assets[index].mime, size: manifest.assets[index].size, role: manifest.assets[index].path === snapshot.input_path ? 'Input image' : 'Thumbnail' })),
    ...(role === 'owner' ? { revision: head.revision, shared: head.state.shared, history: manifest.history, graph: snapshot.composition, edits: head.state.edits?.map(({ version }) => version) ?? [] } : {}),
  }
}

export function snapshotMediaIndices(snapshot: Snapshot, manifest: Manifest) {
  const paths = new Set<unknown>([snapshot.input_path, snapshot.thumbnail_path, snapshot.thumbnail_small_path])
  function visit(value: unknown) {
    if (!value || typeof value !== 'object') return
    for (const [key, item] of Object.entries(value)) {
      if (key === 'assetPath' || key === 'input_path') paths.add(item)
      else visit(item)
    }
  }
  visit(snapshot.composition)
  visit(snapshot.dependency_snapshots)
  return manifest.assets.flatMap((asset, index) => paths.has(asset.path) ? [index] : [])
}
