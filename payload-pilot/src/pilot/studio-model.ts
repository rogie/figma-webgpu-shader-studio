import { isDeepStrictEqual } from 'node:util'

export type StudioRow = Record<string, unknown>
export type Checkpoint = {
  id: string
  shader_id: string
  version_number: number
  state_revision: number
  checkpoint_kind: string
  summary: string | null
  snapshot_schema_version: number
  restored_from_version_id: string | null
  created_at: string
  storedRevision?: number
}
export type Build = { leaseId: string; expiresAt: number; builtStateRevision?: number }
export type PublishedDependency = { id: string; revision: number; at?: string }
export type StudioState = {
  document: StudioRow
  checkpoints: Checkpoint[]
  publishedRevision?: number | null
  publishedDependencies?: PublishedDependency[]
  publicationChangedAt?: string
  deleted?: boolean
  plan?: string | null
  builds?: Record<string, Build>
}

export const ASSET_BUCKET = 'shader-assets'
export const THUMBNAIL_BUCKET = 'shader-thumbnails'
export const PLAN_BUCKET = 'shader-plans'
export const mediaBuckets = new Set([ASSET_BUCKET, THUMBNAIL_BUCKET])
export const supportedKinds = new Set(['composition', 'effect', 'fill'])
export const shaderStateFields = [
  'source', 'kind', 'composition', 'dependency_snapshots', 'parameter_values', 'features',
  'input_path', 'input_name', 'input_mime_type',
] as const
const metadataFields = [
  'name', 'description', 'thumbnail_path', 'thumbnail_small_path', 'thumbnail_bucket',
  'figma_shader_id', 'figma_shader_kind', 'figma_shader_version',
] as const

export function isStudioId(id: unknown): id is string {
  return typeof id === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)
}

export const isPlanRevision = (revision: unknown): revision is string =>
  typeof revision === 'string' && /^[0-9a-f]{64}$/.test(revision)

export const isRow = (value: unknown): value is StudioRow =>
  Boolean(value && typeof value === 'object' && !Array.isArray(value))

export function assetPathOwner(path: unknown) {
  if (typeof path !== 'string' || path.length > 768) return null
  const segments = path.split('/')
  if (segments.length < 3 || !isStudioId(segments[0]) || !isStudioId(segments[1]) ||
      segments.slice(2).some((segment) => !segment || segment === '.' || segment === '..' || /[\\\x00-\x1f\x7f]/.test(segment))) return null
  return { ownerId: segments[0], shaderId: segments[1] }
}

export function isLegacyStudioAsset(path: unknown): path is string {
  return typeof path === 'string' && /^(?:archive-\d+|studio-[a-f0-9]{64}\.(?:png|webp))$/.test(path)
}

export function isStudioAsset(path: unknown): path is string {
  return isLegacyStudioAsset(path) || assetPathOwner(path) !== null
}

export function snapshotFields(row: StudioRow) {
  return Object.fromEntries(shaderStateFields.map((field) => [field, row[field] ?? null]))
}

export function studioMetadataChanges(metadata: unknown) {
  if (!isRow(metadata)) return null
  const changes: StudioRow = {}
  for (const key of metadataFields) {
    if (!Object.hasOwn(metadata, key)) continue
    const value = metadata[key]
    if ((key === 'thumbnail_path' || key === 'thumbnail_small_path') && value != null && !isStudioAsset(value)) return null
    if (key === 'thumbnail_bucket' && !mediaBuckets.has(String(value))) return null
    if ((key === 'name' || key === 'description') && (typeof value !== 'string' || value.length > 3000)) return null
    if (key === 'figma_shader_id' && value != null && (typeof value !== 'string' || value.length > 256)) return null
    if (key === 'figma_shader_kind' && value != null && value !== 'fill' && value !== 'effect') return null
    if (key === 'figma_shader_version' && value != null) {
      // MCP returns opaque version strings. Keep accepting older numeric versions.
      const valid = typeof value === 'string'
        ? value.trim().length > 0 && value.length <= 256
        : typeof value === 'number' && Number.isSafeInteger(value) && value > 0
      if (!valid) return null
    }
    changes[key] = value
  }
  if (Object.hasOwn(metadata, 'is_public') && typeof metadata.is_public !== 'boolean') return null
  return changes
}

export function studioDocumentChanges(document: unknown, metadata: unknown) {
  const changes = studioMetadataChanges(metadata)
  if (!changes || !isRow(document) || !supportedKinds.has(String(document.kind)) ||
      typeof document.source !== 'string' || !isRow(document.composition) ||
      collectAssetPaths(document).some((path) => !isStudioAsset(path))) return null
  if (document.kind === 'composition' && !Array.isArray(document.composition.fills) && !isRow(document.composition.fill)) return null
  if (document.kind !== 'composition' && !document.source.trim()) return null
  for (const field of ['parameter_values', 'features', 'dependency_snapshots']) {
    if (document[field] != null && !isRow(document[field])) return null
  }
  for (const field of ['input_path', 'input_name', 'input_mime_type']) {
    if (document[field] != null && (typeof document[field] !== 'string' || String(document[field]).length > 768)) return null
  }
  for (const field of shaderStateFields) {
    if (!Object.hasOwn(document, field)) continue
    changes[field] = document[field]
  }
  if (document.kind === 'composition') changes.source = ''
  return changes
}

export function collectAssetPaths(value: unknown): string[] {
  const paths = new Set<string>()
  const visit = (node: unknown) => {
    if (!node || typeof node !== 'object') return
    for (const [key, value] of Object.entries(node)) {
      if (typeof value === 'string' && ['assetPath', 'input_path', 'thumbnail_path', 'thumbnail_small_path'].includes(key)) {
        if (value) paths.add(value)
      } else if (value && typeof value === 'object') visit(value)
    }
  }
  visit(value)
  return [...paths]
}

function fillsFor(row: StudioRow, graph: StudioRow) {
  if (row.kind === 'effect') {
    return Array.isArray(graph.effectFills) ? graph.effectFills : isRow(graph.effectFill) ? [graph.effectFill] : []
  }
  return Array.isArray(graph.fills) ? graph.fills : isRow(graph.fill) ? [graph.fill] : []
}

export function studioReferenceKeys(row: StudioRow): string[] {
  const graph = isRow(row.composition) ? row.composition : {}
  const fills = fillsFor(row, graph).filter((fill) => isRow(fill) && fill.type === 'shader')
  const effects = row.kind === 'composition' && Array.isArray(graph.effects) ? graph.effects : []
  return [...new Set([...fills, ...effects]
    .flatMap((layer) => isRow(layer) && typeof layer.shaderId === 'string' && layer.shaderId ? [layer.shaderId] : []))]
}

export function referenceId(key: string) {
  return key.startsWith('cloud:') ? key.slice('cloud:'.length) : key
}

export function safePublishedPreview(row: StudioRow): StudioRow {
  const graph = isRow(row.composition) ? row.composition : {}
  if (row.kind !== 'composition') return { ...row, source: '', composition: {}, dependency_snapshots: {} }
  const fills = fillsFor(row, graph).filter((fill) => isRow(fill) && !['shader', 'html', 'video'].includes(String(fill.type)))
    .filter((fill) => isRow(fill) && (!isRow(fill.paint) || ['solid', 'gradient', 'image'].includes(String(fill.paint.type))))
    .map((fill) => {
      if (!isRow(fill) || !isRow(fill.paint) || fill.paint.type !== 'image') return fill
      const image = isRow(fill.paint.image) ? fill.paint.image : {}
      return { ...fill, paint: { ...fill.paint, image: { ...image, url: undefined } } }
    })
  return {
    ...row, source: '', composition: { fills, effects: [], inputs: [] }, dependency_snapshots: {},
    input_path: row.input_mime_type && !String(row.input_mime_type).startsWith('image/') ? null : row.input_path,
  }
}

export function publicShaderRow(row: StudioRow) {
  const { id, owner_id, name, description, thumbnail_path, thumbnail_small_path, thumbnail_bucket, state_revision,
    versioned_state_revision, created_at, updated_at, figma_shader_id, figma_shader_kind, figma_shader_version } = row
  return {
    ...snapshotFields(row), id, owner_id, name, description, thumbnail_path, thumbnail_small_path, thumbnail_bucket,
    state_revision, versioned_state_revision, created_at, updated_at, figma_shader_id, figma_shader_kind, figma_shader_version,
    is_public: true,
  }
}

export function libraryCard(row: StudioRow) {
  const { source, composition, dependency_snapshots, input_path, input_name, input_mime_type, parameter_values, ...card } = row
  return card
}

export function buildStatus(build: Build | undefined, now = Date.now()) {
  return !build ? 'unknown' : build.builtStateRevision != null ? 'built' : build.expiresAt > now ? 'building' : 'ready'
}

export function makeStudioRevision(
  state: StudioState,
  revision: number,
  changes: StudioRow,
  options: { kind?: string; summary?: string; restoredFrom?: string; visibility?: boolean; deleted?: boolean; publicationDependencies?: PublishedDependency[]; planBuild?: { revision: string; leaseId: string } },
  now = new Date().toISOString(),
) {
  const {
    kind, summary, restoredFrom, visibility, deleted,
    publicationDependencies = [], planBuild,
  } = options
  const previous = state.document
  const publishedRevision = visibility === true ? revision : visibility === false || deleted ? null : state.publishedRevision ?? null
  const document: StudioRow = { ...previous, ...changes, is_public: Boolean(publishedRevision), updated_at: now }
  const visualChange = [...shaderStateFields, 'name', 'description', 'is_public'].some((key) => !isDeepStrictEqual(previous[key], document[key]))
  const stateRevision = Math.max(Number(previous.state_revision) || 0, 0) + (visualChange || !previous.state_revision || kind === 'restore' ? 1 : 0)
  document.state_revision = stateRevision
  const checkpoints = [...state.checkpoints]
  if (kind === 'restore' && previous.state_revision !== previous.versioned_state_revision && revision > 1 &&
      !checkpoints.some((item) => item.state_revision === previous.state_revision)) {
    checkpoints.push({
      id: `checkpoint-${revision - 1}`, shader_id: String(document.id),
      version_number: Math.max(0, ...checkpoints.map(({ version_number }) => version_number)) + 1,
      state_revision: Number(previous.state_revision), checkpoint_kind: 'before_restore',
      summary: 'Before restoring an earlier version', snapshot_schema_version: 2,
      restored_from_version_id: null, created_at: now,
    })
  }
  if (kind && (kind === 'restore' || !checkpoints.some((item) => item.state_revision === stateRevision))) {
    const version = Math.max(0, ...checkpoints.map(({ version_number }) => version_number)) + 1
    checkpoints.push({
      id: `checkpoint-${revision}`, shader_id: String(document.id), version_number: version, state_revision: stateRevision,
      checkpoint_kind: kind, summary: summary?.trim().slice(0, 500) || null, snapshot_schema_version: 2,
      restored_from_version_id: restoredFrom || null, created_at: now,
    })
  }
  if (kind) document.versioned_state_revision = stateRevision
  const receipt = planBuild && state.builds?.[planBuild.revision]
  const builds = receipt && planBuild ? {
    ...state.builds, [planBuild.revision]: { ...receipt, builtStateRevision: stateRevision },
  } : state.builds
  const grants = new Map((state.publishedDependencies || []).map((entry) => [entry.id, entry]))
  if (visibility === true) {
    for (const entry of publicationDependencies) grants.set(entry.id, { ...entry, at: now })
  }
  return {
    ...state, document, checkpoints, publishedRevision, builds: deleted ? {} : builds,
    ...(deleted ? { plan: null } : {}),
    deleted: deleted || state.deleted,
    publicationChangedAt: visibility != null || deleted ? now : state.publicationChangedAt,
    publishedDependencies: [...grants.values()],
  }
}
