import { NextResponse } from 'next/server'
import type { NextRequest } from 'next/server'
import { cookieName } from '@/pilot/archive'
import { splatId } from '@/pilot/splat'
import {
  checkProfileHandle, isStudioId, newStudioHead, preparePublication, retainedStudioAssetPaths, saveStudio,
  studioAccess, studioDependency, studioDocument, studioDocumentChanges, studioHead, studioLibrary,
  studioMetadataChanges, studioPlanPaths, studioPlanStatus, studioPlanTransition, studioProfile, studioProfileByHandle,
  studioProfileById, studioPublicDocument, studioPublicGraphs, studioPublicParents, studioRestoreChanges,
  studioSaveProfile, studioVersion, studioViewDependencies, writableAssetPaths,
} from '@/pilot/studio'
import { isPlanRevision, isRow, mediaBuckets, PLAN_BUCKET } from '@/pilot/studio-model'
import { listStudioAssets, queueStudioMediaRemoval } from '@/pilot/studio-media'

const reply = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } })
const missing = () => reply({ error: 'Shader unavailable.', code: 'P0002' }, 404)
const invalid = (error: string, code = '22023') => reply({ error, code }, 422)
const conflict = () => reply({ error: 'shader_state_conflict', code: '40001' }, 409)
const checkpointKinds = new Set(['initial', 'manual', 'agent', 'before_restore', 'publish'])

export async function GET(request: NextRequest) {
  const query = request.nextUrl.searchParams
  const action = query.get('action')
  const id = query.get('id')
  if (action === 'view' || action === 'view-dependencies') {
    const published = isStudioId(id) && (action === 'view' ? await studioPublicDocument(id, true) : await studioViewDependencies(id))
    return published ? reply(published) : missing()
  }

  const access = await studioAccess(request)
  if (action === 'session') {
    return access?.legacy ? reply({ user: { id: studioProfile.id, email: 'Payload staging', user_metadata: { full_name: 'Payload staging' } } }) : missing()
  }
  if (action === 'dependencies') return reply(await studioDependency(query.getAll('id').slice(0, 100), access))
  if (action === 'public-graphs') return reply(await studioPublicGraphs())
  if (action === 'library') return reply((await studioLibrary(access)).slice(0, Math.max(1, Math.min(500, Number(query.get('limit')) || 200))))
  if (action === 'profile-handle') return reply(await studioProfileByHandle(query.get('handle')))
  if (action === 'profile') return reply(isStudioId(id) ? await studioProfileById(id) : null)
  if (isStudioId(id) && (action === 'profile-shaders' || action === 'profile-counts')) {
    const rows = await studioLibrary(access, id, query.get('includePrivate') === 'true')
    if (action === 'profile-counts') return reply({
      compositions: rows.filter(({ kind }) => kind === 'composition').length,
      effects: rows.filter(({ kind }) => kind === 'effect').length,
      fills: rows.filter(({ kind }) => kind === 'fill').length,
    })
    const offset = Math.max(0, Math.floor(Number(query.get('offset')) || 0))
    const limit = Math.max(1, Math.min(100, Math.floor(Number(query.get('limit')) || 48)))
    return reply({ shaders: rows.slice(offset, offset + limit), total: rows.length })
  }
  if (!isStudioId(id)) return missing()
  if (action === 'document') {
    const document = await studioDocument(access, id)
    return document ? reply(document) : missing()
  }
  if (!access) return missing()
  const head = await studioHead(access, id)
  if (action === 'assets') {
    if (query.get('ownerId') !== access.id) return missing()
    const bucket = query.get('bucket')
    if (bucket === PLAN_BUCKET) return reply(head ? studioPlanPaths(head) : [])
    if (!bucket || !mediaBuckets.has(bucket)) return invalid('Unknown media bucket.')
    return reply(await listStudioAssets(access, id, bucket))
  }
  if (!head) return missing()
  switch (action) {
    case 'versions':
      return reply(head.state.checkpoints.filter((entry) => entry.version_number < Number(query.get('before') || Infinity))
        .reverse().slice(0, Math.max(1, Math.min(100, Number(query.get('limit')) || 50))))
    case 'version': {
      const version = await studioVersion(head, access, query.get('version') || '')
      return version ? reply(version) : missing()
    }
    case 'retained-assets':
      return reply(await retainedStudioAssetPaths(head, access))
    case 'plan-status': {
      const revision = query.get('revision')
      return reply(isPlanRevision(revision) ? studioPlanStatus(head, revision) : 'unknown')
    }
    default:
      return reply({ error: 'Unknown editor action.' }, 400)
  }
}

export async function POST(request: NextRequest) {
  if (!request.headers.get('content-type')?.startsWith('application/json') || request.headers.get('sec-fetch-site') === 'cross-site') {
    return reply({ error: 'Use a same-site JSON request.' }, 415)
  }
  const access = await studioAccess(request)
  if (!access) return missing()
  const raw = await request.text()
  if (Buffer.byteLength(raw) > 2 * 1024 * 1024) return reply({ error: 'Shader document is too large.' }, 413)
  const body: unknown = (() => { try { return JSON.parse(raw) } catch { return null } })()
  if (!isRow(body)) return reply({ error: 'Invalid editor request.' }, 400)
  if (body.action === 'lock') {
    const response = reply({ ok: true })
    response.cookies.delete(cookieName(splatId))
    return response
  }
  if (body.action === 'remove-assets') {
    if (!Array.isArray(body.paths) || typeof body.bucket !== 'string' || !mediaBuckets.has(body.bucket)) {
      return invalid('Invalid media removal request.')
    }
    const paths = body.paths.filter((path) => typeof path === 'string').slice(0, 1000)
    const pending = await queueStudioMediaRemoval(access, body.bucket, paths)
    return reply({ pending, deferred: pending })
  }
  if (!isStudioId(body.id)) return missing()
  const id = body.id
  if (body.action === 'profile-save') {
    if (access.legacy || access.id !== id) return missing()
    const { handle, error } = checkProfileHandle(body.handle)
    if (!handle) return invalid(error || 'Invalid profile handle.')
    if (typeof body.displayName !== 'string' || body.displayName.length > 200) return invalid('Invalid display name.')
    const existing = await studioProfileById(id)
    const result = await studioSaveProfile({
      id, handle, display_name: body.displayName.trim(), avatar_url: existing?.avatar_url || null,
    })
    if ('taken' in result) return reply({ error: 'That handle is already taken.', code: '23505' }, 409)
    return result.profile ? reply(result.profile) : conflict()
  }
  const stored = await studioHead(access, id)
  const creating = body.action === 'commit' && body.create === true
  if (creating && (stored || access.legacy)) return conflict()
  if (!creating && !stored) return missing()
  const head = stored || newStudioHead(access, id)
  if (body.action === 'plan-claim' || body.action === 'plan-release' || body.action === 'plan-built') {
    if (!isPlanRevision(body.revision)) return invalid('Invalid plan revision.')
    const changed = await studioPlanTransition(head, body.action, body.revision, body.leaseId)
    if (changed) return reply(changed)
    const latest = await studioHead(access, id)
    return latest ? reply({ status: studioPlanStatus(latest, body.revision) }) : missing()
  }
  const planBuild = isRow(body.planBuild) && isPlanRevision(body.planBuild.revision) && isStudioId(body.planBuild.leaseId)
    ? { revision: body.planBuild.revision, leaseId: body.planBuild.leaseId } : undefined
  if (body.planBuild != null && (!planBuild || creating || body.checkpoint !== 'agent')) return invalid('Invalid plan build receipt.')
  if (planBuild) {
    const build = head.state.builds?.[planBuild.revision]
    if (!build || build.leaseId !== planBuild.leaseId || (build.builtStateRevision == null && build.expiresAt <= Date.now())) {
      return reply({ error: 'shader_plan_build_lease_lost', code: 'P0001' }, 409)
    }
    if (build.builtStateRevision != null) {
      if (build.builtStateRevision === head.state.document.state_revision &&
          isRow(body.document) && body.document.source === head.state.document.source) return reply(head.state.document)
      return conflict()
    }
  }
  const requiresRevision = body.action === 'commit' || body.action === 'restore'
  if ((!creating && (requiresRevision || body.expected != null) && body.expected !== head.state.document.state_revision) ||
      (body.expectedUpdatedAt != null && body.expectedUpdatedAt !== head.state.document.updated_at)) return conflict()

  let saved
  if (body.action === 'commit' || body.action === 'update') {
    const metadata = body.metadata ?? {}
    const document = body.checkpoint && isRow(body.document) && isRow(body.checkpointDependencySnapshots)
      ? { ...body.document, dependency_snapshots: body.checkpointDependencySnapshots }
      : body.document
    const changes = body.action === 'commit'
      ? studioDocumentChanges(document, metadata) : studioMetadataChanges(metadata)
    if (!changes || !isRow(metadata) || (body.checkpoint != null && !checkpointKinds.has(String(body.checkpoint)))) {
      return invalid('Invalid shader document or metadata.')
    }
    const candidate = { ...head.state.document, ...changes }
    const publishing = body.checkpoint === 'publish' || (metadata.is_public === true && (creating || body.action === 'update'))
    const hiding = metadata.is_public === false
    if (hiding && (await studioPublicParents(id)).length) return invalid('A published shader depends on this shader.', '23503')
    let publication
    if (publishing) {
      publication = await preparePublication(access, candidate, body.publishDependencies)
      if (!publication) return invalid('A requested shader dependency is unavailable for publication.', '23503')
      changes.dependency_snapshots = publication.pins
    } else if (Array.isArray(body.publishDependencies) && body.publishDependencies.length) {
      return invalid('Publication is required to publish dependencies.')
    }
    if (!await writableAssetPaths(access, { ...head.state.document, ...changes })) return invalid('A referenced media file is unavailable.')
    saved = await saveStudio(head, changes, {
      kind: (typeof body.checkpoint === 'string' && body.checkpoint) || (creating ? 'initial' : undefined),
      summary: typeof body.summary === 'string' ? body.summary : undefined,
      visibility: publishing ? true : hiding ? false : undefined,
      publicationDependencies: publication?.publicationDependencies,
      planBuild,
    })
  } else if (body.action === 'restore' && typeof body.version === 'string') {
    const version = await studioVersion(head, access, body.version)
    if (version?.snapshot_schema_version !== 2) return invalid('This checkpoint lacks a complete visual snapshot.')
    saved = await saveStudio(head, studioRestoreChanges(version), {
      kind: 'restore', summary: `Restored Version ${version.version_number}`, restoredFrom: version.id,
    })
  } else if (body.action === 'delete') {
    if ((await studioPublicParents(id)).length) return invalid('A published shader depends on this shader.', '23503')
    saved = await saveStudio(head, {}, { deleted: true })
    return saved ? reply(null) : conflict()
  } else {
    return reply({ error: 'Unknown editor action.' }, 400)
  }
  return saved ? reply(saved) : conflict()
}
