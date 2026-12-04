import { createHash } from 'node:crypto'
import { archiveEntry, snapshotFor, snapshotKey, snapshotMediaIndices } from './archive'
import type { ArchiveState, Manifest, Snapshot, Version } from './archive'

export const splatId = '683bc19e-ea4f-4e3a-8445-40fb52cbd082'
const effectId = '6d2ccaa0-3a45-498d-913a-1cbd1dbb8365'
const effectKey = `cloud:${effectId}`
// This pilot evaluates one fixed, reviewed shader. Editing the graph must not
// allow a different archive to run a different program in this page.
const sourceHash = '01ecc5c8c410d22efa0e96cf63f6f970365833acdfa609cf4ee6a7b75f0d84c7'
type SplatGraph = {
  fills: { id: string; type: string; enabled?: boolean }[]
  effects: { shaderId: string; values: Record<string, number> }[]
  inputs?: unknown[]
}

function readSplatGraph(graph: object) {
  const candidate = graph as Partial<SplatGraph>
  if (candidate.fills?.length !== 1 || candidate.effects?.length !== 1 || candidate.inputs?.length ||
      candidate.effects[0]?.shaderId !== effectKey || !candidate.effects[0]?.values) return null
  return candidate as SplatGraph
}

export function editSplatSize(graph: object, value: unknown) {
  const splat = readSplatGraph(graph)
  if (!splat || typeof value !== 'number' || !Number.isFinite(value) || value < 0.2 || value > 4) return null
  const edited = structuredClone(splat)
  edited.effects[0].values.splatSize = Math.round(value * 100) / 100
  return edited
}

export async function splatRenderData(state: ArchiveState, manifest: Manifest, version: Version) {
  const entry = await snapshotFor(splatId, state, version)
  if (!entry) return null
  const reference = await archiveEntry<Snapshot>(snapshotKey(splatId, 'current'))
  const dependency = (reference?.dependency_snapshots as Record<string, { source: string; features: object }> | undefined)?.[effectKey]
  const graph = readSplatGraph(entry.snapshot.composition)
  if (!graph || typeof dependency?.source !== 'string' || createHash('sha256').update(dependency.source).digest('hex') !== sourceHash) return null

  const assetUrls = Object.fromEntries(snapshotMediaIndices(entry.snapshot, manifest).map((index) => [
    manifest.assets[index].path, `/api/archive/media/${index}?id=${splatId}&snapshot=${encodeURIComponent(version)}`,
  ]))
  // The current snapshot uses a webcam. Use the bundled Shader Studio sample
  // in this comparison so opening a read-only archive never starts the camera.
  const historical = entry.base === 6
  const fill = { id: graph.fills[0].id, type: 'image', enabled: graph.fills[0].enabled, shaderId: null, values: {} }
  const inputPath = historical ? entry.snapshot.input_path : null
  if (historical && (!inputPath || !assetUrls[inputPath])) return null
  return {
    row: {
      id: splatId, name: manifest.name, kind: 'composition', is_public: false,
      composition: { fills: [fill], effects: graph.effects, inputs: [] },
      input_path: inputPath, input_mime_type: entry.snapshot.input_mime_type,
      dependency_snapshots: {},
    },
    dependencies: { [effectId]: { id: effectId, kind: 'effect', is_public: true, source: dependency.source, features: dependency.features } },
    assetUrls,
    notice: historical ? 'Uses the archived input image and the shader pinned by the original saved composition. Version 6 did not pin its own shader.' : 'Uses Shader Studio’s sample image in place of the original live camera.',
    splatSize: graph.effects[0].values.splatSize,
  }
}
