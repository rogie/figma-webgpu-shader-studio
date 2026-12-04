import { resolve } from 'node:path'
import { legacyPlanAsset, readVerifiedAsset, verifyBundle } from './validate-bundle.mjs'
import type { StudioProvider } from '../../src/pilot/identity'

type ExportedIdentity = { provider: StudioProvider; subject: string; id: string; email?: string | null }

const [directory, mode] = process.argv.slice(2)
if (!directory || (mode && mode !== '--apply')) throw new Error('Usage: tsx scripts/migration/import-payload.ts <private-export-directory> [--apply]')
const root = resolve(directory)
const bundle = await verifyBundle(root)
console.log(`Validated ${bundle.shaders.length} items, ${bundle.versions.length} versions, and ${bundle.assets.length} assets.`)
if (mode === '--apply') {
  if (process.env.FIGMA_INFRA_ENV !== 'staging' || !process.env.FIGMA_PROJECT_ID) {
    throw new Error('Link the intended Payload staging project before applying the migration.')
  }
  const { linkStudioLegacyIdentity, preflightStudioLegacyIdentities } = await import('../../src/pilot/identity')
  const { importStudioProfile, importStudioShader } = await import('../../src/pilot/studio')
  const { storeStudioAsset } = await import('../../src/pilot/studio-media')

  const identities = (bundle.identities as ExportedIdentity[]).map((identity) => ({
      provider: identity.provider, subject: identity.subject, ownerId: identity.id, email: identity.email ?? undefined,
  }))
  await preflightStudioLegacyIdentities(identities)
  for (const identity of identities) await linkStudioLegacyIdentity(identity)
  for (const profile of bundle.profiles) await importStudioProfile(profile)

  const plans = new Map<string, string>()
  const builds = new Map<string, Set<string>>()
  for (const { shaderId, revision } of bundle.builtPlans) {
    if (!builds.has(shaderId)) builds.set(shaderId, new Set())
    builds.get(shaderId)?.add(revision)
  }
  for (const asset of bundle.assets) {
    const data = await readVerifiedAsset(root, asset)
    if (asset.bucket === 'shader-plans') {
      const plan = legacyPlanAsset(asset.path)
      if (!plan) throw new Error('Unrecognized legacy plan object.')
      const { shaderId, revision } = plan
      if (revision) {
        if (!builds.has(shaderId)) builds.set(shaderId, new Set())
        builds.get(shaderId)?.add(revision)
      } else {
        plans.set(shaderId, data.toString('utf8'))
      }
    } else {
      await storeStudioAsset({ bucket: asset.bucket, path: asset.path, mime: asset.mime, data })
    }
  }
  const versions = new Map<string, Record<string, unknown>[]>()
  for (const version of bundle.versions) {
    if (!versions.has(version.shader_id)) versions.set(version.shader_id, [])
    versions.get(version.shader_id)?.push(version)
  }
  for (const document of bundle.shaders) {
    await importStudioShader({
      document, versions: versions.get(document.id) || [], plan: plans.get(document.id),
      builtRevisions: [...(builds.get(document.id) || [])],
    })
  }
  console.log('Imported the authorized bundle into Payload staging.')
}
