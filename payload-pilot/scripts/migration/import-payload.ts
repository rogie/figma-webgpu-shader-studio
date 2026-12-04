import { resolve } from 'node:path'
import { isDeepStrictEqual, parseArgs } from 'node:util'
import { resolveImportTarget } from './import-target.mjs'
import { legacyPlanAsset, readVerifiedAsset, verifyBundle } from './validate-bundle.mjs'
import type { StudioProvider } from '../../src/pilot/identity'

type ExportedIdentity = { provider: StudioProvider; subject: string; id: string; email?: string | null }

const { positionals: [directory, ...extras], values } = parseArgs({
  allowPositionals: true,
  options: { apply: { type: 'boolean' }, verify: { type: 'boolean' }, target: { type: 'string' } },
})
if (!directory || extras.length || (values.apply && values.verify) ||
    (values.target && !values.apply && !values.verify)) {
  throw new Error('Usage: tsx scripts/migration/import-payload.ts <private-export-directory> [--apply | --verify] [--target <infra>/<project>/<environment>]')
}
const target = values.apply || values.verify ? resolveImportTarget(process.env, values.target) : null
const root = resolve(directory)
const bundle = await verifyBundle(root)
const counts = `${bundle.owners.length} owners, ${bundle.profiles.length} profiles, ${bundle.shaders.length} items, ` +
  `${bundle.versions.length} versions, and ${bundle.assets.length} assets`
console.log(`Validated ${counts}.`)
if (target) {
  console.log(`${values.apply ? 'Importing into' : 'Verifying'} ${target}.`)
  const { linkStudioLegacyIdentity, preflightStudioLegacyIdentities } = await import('../../src/pilot/identity')
  const { importStudioProfile, importStudioShader, studioHead, studioProfileById, studioVersion } = await import('../../src/pilot/studio')
  const { storeStudioAsset } = await import('../../src/pilot/studio-media')

  const identities = (bundle.identities as ExportedIdentity[]).map((identity) => ({
      provider: identity.provider, subject: identity.subject, ownerId: identity.id, email: identity.email ?? undefined,
  }))
  await preflightStudioLegacyIdentities(identities, !values.apply)
  if (values.apply) {
    for (const identity of identities) await linkStudioLegacyIdentity(identity)
    for (const profile of bundle.profiles) await importStudioProfile(profile)
  }

  const plans = new Map<string, string>()
  const builds = new Map<string, Set<string>>()
  for (const { shaderId, revision } of bundle.builtPlans) {
    if (!builds.has(shaderId)) builds.set(shaderId, new Set())
    builds.get(shaderId)?.add(revision)
  }
  for (const asset of bundle.assets) {
    if (asset.bucket === 'shader-plans') {
      const plan = legacyPlanAsset(asset.path)
      if (!plan) throw new Error('Unrecognized legacy plan object.')
      const { shaderId, revision } = plan
      if (revision) {
        if (!builds.has(shaderId)) builds.set(shaderId, new Set())
        builds.get(shaderId)?.add(revision)
      } else {
        const data = await readVerifiedAsset(root, asset)
        plans.set(shaderId, data.toString('utf8'))
      }
    } else if (values.apply) {
      const data = await readVerifiedAsset(root, asset)
      await storeStudioAsset({ bucket: asset.bucket, path: asset.path, mime: asset.mime, data })
    }
  }
  const versions = new Map<string, Record<string, unknown>[]>()
  for (const version of bundle.versions) {
    if (!versions.has(version.shader_id)) versions.set(version.shader_id, [])
    versions.get(version.shader_id)?.push(version)
  }
  for (const document of bundle.shaders) {
    const checkpoints = versions.get(document.id) || []
    const plan = plans.get(document.id) ?? null
    const builtRevisions = [...(builds.get(document.id) || [])]
    if (values.apply) await importStudioShader({ document, versions: checkpoints, plan, builtRevisions })
    const owner = { id: document.owner_id }
    const head = await studioHead(owner, document.id)
    if (!head || !isDeepStrictEqual(head.state.document, document) || head.state.plan !== plan ||
        head.state.publishedRevision !== (document.is_public ? 1 : null) ||
        !isDeepStrictEqual(Object.keys(head.state.builds || {}).sort(), builtRevisions.sort()) ||
        head.state.checkpoints.length !== checkpoints.length) {
      throw new Error(`Imported document or metadata mismatch for ${document.id}.`)
    }
    for (const checkpoint of checkpoints) {
      const version = await studioVersion(head, owner, checkpoint.id as string)
      if (!version || Object.entries(checkpoint).some(([key, value]) => !isDeepStrictEqual((version as Record<string, unknown>)[key], value))) {
        throw new Error(`Imported version mismatch for ${document.id} at version ${checkpoint.version_number}.`)
      }
    }
  }
  for (const profile of bundle.profiles) {
    const saved = await studioProfileById(profile.id)
    if (!saved || saved.handle !== (profile.handle ?? null) || saved.display_name !== (profile.display_name ?? null) ||
        saved.avatar_url !== (profile.avatar_url ?? null)) throw new Error(`Imported profile mismatch for ${profile.id}.`)
  }
  const { managedPayload } = await import('../../src/pilot/store')
  const { studioMediaKey } = await import('../../src/pilot/studio-media-gc')
  const payload = await managedPayload()
  for (const asset of bundle.assets) {
    if (asset.bucket === 'shader-plans') continue
    const { docs: [stored] } = await payload.find({
      collection: 'studio-media', where: { assetKey: { equals: studioMediaKey(asset.bucket, asset.path) } },
      limit: 1, pagination: false, depth: 0, overrideAccess: true,
    })
    if (!stored?.filename || stored.digest !== asset.sha256 || stored.filesize !== asset.size || stored.mimeType !== asset.mime) {
      throw new Error(`Imported media metadata mismatch for ${asset.sha256}.`)
    }
  }
  console.log(`${values.apply ? 'Imported and verified' : 'Verified'} ${counts} in ${target}.`)
}
