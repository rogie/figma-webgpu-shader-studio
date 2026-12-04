import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { beforeEach, test } from 'node:test'

const rows = new Map()
const archive = new Map()
const trail = (id) => rows.get(id) || []
let revisionScans = 0
const service = {
  readComposition: async (id) => structuredClone(trail(id).at(-1)),
  commitComposition: async (id, ownerDigest, revision, state) => {
    const current = trail(id)
    if ((current.at(-1)?.revision || 0) !== revision) return false
    rows.set(id, [...current, { id, ownerDigest, revision: revision + 1, state: structuredClone(state) }])
    return true
  },
  managedPayload: async () => ({
    find: async ({ collection, where, page = 1, limit, sort }) => {
      assert.equal(collection, 'pilot-revisions')
      if (where.compositionId?.contains) revisionScans += 1
      let docs = [...rows.values()].flat().map((row) => ({
        ...row, compositionId: row.id, commitKey: `${row.id}:${row.revision}`,
      }))
      for (const [key, condition] of Object.entries(where)) {
        docs = docs.filter((row) => 'equals' in condition
          ? row[key] === condition.equals
          : row[key].includes(condition.contains))
      }
      if (sort === '-revision') docs.sort((a, b) => b.revision - a.revision)
      return { docs: docs.slice((page - 1) * limit, page * limit), hasNextPage: docs.length > page * limit }
    },
    create: async ({ collection, data: { key, data } }) => {
      assert.equal(collection, 'pilot-archive')
      if (archive.has(key)) throw new Error('Duplicate archive record.')
      archive.set(key, structuredClone(data))
      return data
    },
  }),
}
globalThis.studioTestDataSource = service
const mock = {
  './store': 'export const {managedPayload,readComposition,commitComposition}=globalThis.studioTestDataSource',
  './identity': 'export const getStudioIdentity=async req=>req.identity; export const getStudioAccount=async id=>({id,name:"Fixture author"})',
  './archive': 'export const accessArchive=async()=>null, cookieName=()=>"", snapshotKey=()=>""; export const archiveEntry=async id=>globalThis.studioTestArchive.get(id)',
  './splat': 'export const splatId="683bc19e-ea4f-4e3a-8445-40fb52cbd082"',
}
globalThis.studioTestArchive = archive
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL?.endsWith('/studio.ts')) {
      if (mock[specifier]) return { shortCircuit: true, url: `data:text/javascript,${encodeURIComponent(mock[specifier])}` }
      if (specifier === './studio-model') return next('./studio-model.ts', context)
    }
    return next(specifier, context)
  },
})
const {
  importStudioProfile, importStudioShader, newStudioHead, preparePublication, publicDocumentHasAsset,
  retainedStudioAssetPaths, saveStudio, studioDependency, studioDocument, studioDocumentChanges, studioHead,
  studioLibrary, studioPlanStatus, studioPlanTransition, studioProfileByHandle, studioPublicDocument,
  studioPublicParents, studioRetainedMediaDocuments, studioRestoreChanges, studioSaveProfile, studioSetPlan,
  studioVersion, studioViewDependencies,
  writableAssetPaths,
} = await import('../src/pilot/studio.ts')
hooks.deregister()

const owner = { id: '01111111-1111-4111-8111-111111111111' }
const viewer = { id: '02222222-2222-4222-8222-222222222222' }
const effect = '08888888-8888-4888-8888-888888888888'
const composition = '09999999-9999-4999-8999-999999999999'
const input = `${owner.id}/${composition}/assets/input-example.png`
const alternate = `${owner.id}/${composition}/assets/input-other.png`
const hidden = `${viewer.id}/${composition}/assets/input-private.png`
const moduleA = 'export function render(device, frame) {}'
const moduleB = 'export function render(device, frame) { return 2 }'
const revision = 'a'.repeat(64)
const makeGraph = (assetPath, reference = null) => ({
  fills: assetPath ? [{ id: 'image', type: 'image', paint: { type: 'image', image: { assetPath } } }] : [],
  effects: reference ? [{ id: 'effect', shaderId: `cloud:${reference}` }] : [],
})

beforeEach(() => {
  rows.clear()
  archive.clear()
  revisionScans = 0
})

test('uses one compare-and-swap winner and preserves draft, checkpoint, and share isolation', async () => {
  const head = newStudioHead(owner, composition)
  const first = await saveStudio(head, { kind: 'composition', source: '', composition: makeGraph(input), input_path: input }, { kind: 'initial' })
  assert.equal(first.state_revision, 1)
  assert.equal(await studioDocument(viewer, composition), null)
  const beforePublish = await studioHead(owner, composition)
  const updated = await saveStudio(beforePublish, {}, { kind: 'publish', visibility: true })
  assert.equal(updated.is_public, true)
  const beforeDraft = await studioHead(owner, composition)
  const competing = await Promise.all([
    saveStudio(beforeDraft, { composition: makeGraph(alternate), input_path: alternate }, { kind: 'manual' }),
    saveStudio(beforeDraft, { composition: makeGraph(), input_path: null }, { kind: 'manual' }),
  ])
  assert.equal(competing.filter(Boolean).length, 1)
  assert.equal((await studioDocument(owner, composition)).input_path, alternate)
  const published = await studioPublicDocument(composition, true)
  assert.equal(published.input_path, input)
  assert.equal(publicDocumentHasAsset(published, alternate, 'shader-assets'), false)
  assert.equal(publicDocumentHasAsset(published, input, 'shader-assets'), true)
  const draft = await studioHead(owner, composition)
  const original = await studioVersion(draft, owner, 'checkpoint-1')
  const restored = await saveStudio(draft, studioRestoreChanges(original), { kind: 'restore', restoredFrom: original.id })
  assert.equal(restored.input_path, input)
  const restoredHead = await studioHead(owner, composition)
  assert.ok(restoredHead.state.checkpoints.some((checkpoint) => checkpoint.restored_from_version_id === original.id))
  assert.deepEqual(new Set(await retainedStudioAssetPaths(restoredHead, owner)), new Set([alternate, input]))
  assert.equal((await studioLibrary(viewer)).length, 1)
  const privateRow = await saveStudio(restoredHead, {}, { visibility: false })
  assert.equal(privateRow.is_public, false)
  assert.equal(await studioPublicDocument(composition), null)
  assert.equal((await studioLibrary(viewer)).length, 0)
})

test('publishes authorized shader dependency and pins exact source only for the isolated reader', async () => {
  await saveStudio(newStudioHead(owner, effect), { kind: 'effect', source: moduleA, composition: {} }, { kind: 'initial' })
  const head = newStudioHead(owner, composition)
  const row = { ...head.state.document, kind: 'composition', source: '', composition: makeGraph(input, effect) }
  assert.equal(await preparePublication(viewer, row, [effect]), null)
  assert.equal(await preparePublication(owner, row, []), null)
  const publication = await preparePublication(owner, row, [effect])
  assert.equal(publication.pins[`cloud:${effect}`].source, moduleA)
  await saveStudio(head, { ...row, dependency_snapshots: publication.pins }, {
    visibility: true, kind: 'publish', publicationDependencies: publication.publicationDependencies,
  })
  assert.equal((await studioPublicDocument(effect, true)).source, moduleA)
  assert.equal((await studioDependency([effect], viewer))[0].source, '')
  assert.equal((await studioDependency([effect], owner))[0].source, moduleA)
  assert.deepEqual((await studioDocument(viewer, composition)).composition.effects, [])
  assert.equal((await studioViewDependencies(composition))[0].source, moduleA)
  const effectHead = await studioHead(owner, effect)
  await saveStudio(effectHead, { source: moduleB }, { kind: 'manual' })
  assert.equal((await studioPublicDocument(effect, true)).source, moduleA)
  assert.equal((await studioPublicParents(effect))[0].id, composition)
  assert.equal(await writableAssetPaths(owner, { input_path: hidden }), false)
  const parentHead = await studioHead(owner, composition)
  await saveStudio(parentHead, {}, { visibility: false })
  assert.equal((await studioPublicParents(effect)).length, 0)
  assert.equal((await studioPublicDocument(effect, true)).source, moduleA)
})

test('a batch of 100 private dependencies scans publication grants once per request', async () => {
  const ids = Array.from({ length: 100 }, (_, index) =>
    `01111111-1111-4111-8111-${String(index + 1).padStart(12, '0')}`)
  for (const id of ids) {
    await saveStudio(newStudioHead(owner, id), { kind: 'effect', source: moduleA, composition: {} })
  }

  const owned = await studioDependency(ids, owner)
  assert.equal(owned.length, ids.length)
  assert.ok(owned.every((row) => row.source === moduleA && row.is_public === false))
  assert.equal(revisionScans, 1)

  const foreign = await studioDependency(ids, viewer)
  assert.deepEqual(foreign, [])
  assert.equal(revisionScans, 2)
})

test('validates shapes, handles profile uniqueness, and hides private metadata', async () => {
  assert.deepEqual(studioDocumentChanges({ kind: 'fill', source: moduleA, composition: {} }, { name: 'Shape' }),
    { kind: 'fill', source: moduleA, composition: {}, name: 'Shape' })
  assert.equal(studioDocumentChanges({ kind: 'fill', source: '', composition: {} }, {}), null)
  assert.equal(studioDocumentChanges({ kind: 'effect', source: moduleA, composition: {}, input_path: '../unrelated' }, {}), null)
  const profile = { id: owner.id, handle: 'shader-author', display_name: 'Shader author', avatar_url: null }
  assert.deepEqual((await studioSaveProfile(profile)).profile, profile)
  assert.equal((await studioSaveProfile({ ...profile, id: viewer.id })).taken, true)
  assert.deepEqual(await studioProfileByHandle('@Shader-Author'), profile)
  await saveStudio(newStudioHead(owner, composition), { kind: 'composition', source: '', composition: makeGraph(input), input_path: input })
  const [card] = await studioLibrary(owner)
  assert.equal(card.author_name, profile.display_name)
  assert.equal(card.input_path, undefined)
})

test('stores plan receipt in the same revision as a successful checkpoint', async () => {
  await saveStudio(newStudioHead(owner, effect), { kind: 'effect', source: moduleA, composition: {} }, { kind: 'initial' })
  const head = await studioHead(owner, effect)
  assert.ok(await studioSetPlan(head, '## Plan\nMake the output stable.'))
  const beforeBuild = await studioHead(owner, effect)
  const claims = await Promise.all([
    studioPlanTransition(beforeBuild, 'plan-claim', revision),
    studioPlanTransition(beforeBuild, 'plan-claim', revision),
  ])
  const [lease] = claims.filter(Boolean)
  assert.equal(claims.filter(Boolean).length, 1)
  assert.equal(lease.status, 'claimed')
  const building = await studioHead(owner, effect)
  assert.equal(studioPlanStatus(building, revision), 'building')
  const saved = await saveStudio(building, { source: moduleB }, {
    kind: 'agent', planBuild: { leaseId: lease.leaseId, revision },
  })
  assert.equal(saved.state_revision, 2)
  const built = await studioHead(owner, effect)
  assert.equal(studioPlanStatus(built, revision), 'built')
  assert.equal(built.state.builds[revision].builtStateRevision, 2)
  assert.equal(built.state.checkpoints.at(-1).checkpoint_kind, 'agent')
  assert.equal(await studioHead(viewer, effect), null)
})

test('imports source IDs and prior checkpoint data idempotently', async () => {
  const profile = { id: owner.id, handle: 'shader-author', display_name: 'Shader author', avatar_url: null }
  const doc = { id: effect, owner_id: owner.id, name: 'Imported Effect', source: moduleB, kind: 'effect', composition: {},
    is_public: true, state_revision: 15, versioned_state_revision: 15, updated_at: '2026-12-01T00:00:00.000Z' }
  const id = '03333333-3333-4333-8333-333333333333'
  const versions = [{ id, shader_id: effect, version_number: 7, state_revision: 8, snapshot_schema_version: 2,
    source: moduleA, kind: 'effect', composition: {}, checkpoint_kind: 'publish', created_at: '2026-11-01T00:00:00.000Z' }]
  const batch = { document: doc, versions, plan: 'Template', builtRevisions: [revision] }
  assert.deepEqual(await importStudioProfile(profile), profile)
  assert.deepEqual(await importStudioProfile(profile), profile)
  assert.deepEqual(await importStudioShader(batch), doc)
  assert.deepEqual(await importStudioShader(batch), doc)
  assert.equal(await studioHead(viewer, effect), null)
  const head = await studioHead(owner, effect)
  assert.equal((await studioVersion(head, owner, id)).source, moduleA)
  assert.equal(head.state.document.state_revision, 15)
  assert.equal(studioPlanStatus(head, revision), 'built')
  assert.equal((await studioPublicDocument(effect, true)).source, moduleB)
  assert.equal((await studioPublicDocument(effect, false)).source, '')
})

test('cleanup sees uncheckpointed publications and historical snapshots across account scopes', async () => {
  const checkpointOnly = `${owner.id}/${composition}/assets/checkpoint.png`
  const otherUsersMedia = `${viewer.id}/${effect}/assets/current.png`
  await saveStudio(newStudioHead(owner, composition), {
    kind: 'composition', source: '', composition: makeGraph(checkpointOnly), input_path: checkpointOnly,
  }, { kind: 'initial' })
  const checkpointed = await studioHead(owner, composition)
  await saveStudio(checkpointed, { composition: makeGraph(input), input_path: input }, { visibility: true })
  const published = await studioHead(owner, composition)
  await saveStudio(published, { composition: makeGraph(alternate), input_path: alternate })
  await saveStudio(newStudioHead(viewer, effect), {
    kind: 'effect', source: moduleA, composition: {}, input_path: otherUsersMedia,
  })
  const retained = await studioRetainedMediaDocuments()
  assert.deepEqual(new Set(retained.map((version) => version.input_path)),
    new Set([checkpointOnly, input, alternate, otherUsersMedia]))
  const beforeDelete = await studioHead(owner, composition)
  await saveStudio(beforeDelete, {}, { deleted: true })
  assert.deepEqual((await studioRetainedMediaDocuments()).map((version) => version.input_path), [otherUsersMedia])
})
