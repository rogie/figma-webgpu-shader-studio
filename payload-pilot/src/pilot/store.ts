import config from '@/payload.config'
import { createHash, randomUUID } from 'node:crypto'
import { getPayload } from 'payload'
import { PilotCompositions } from '../collections/PilotCompositions'
import { PilotMedia } from '../collections/PilotMedia'
import type { PilotState } from './state'
import { starterState } from './state'

const collection = PilotCompositions.slug
export const ownerCookie = 'shader-studio-pilot-owner'
export const ownerDigest = (token: string) => createHash('sha256').update(token).digest('hex')

export async function managedPayload() {
  const payload = await getPayload({ config })
  if (payload.db.name !== 'content-api') throw new Error('The pilot requires managed Payload storage.')
  return payload
}

export async function readComposition<State = PilotState>(id: string) {
  const payload = await managedPayload()
  const { docs: [row] } = await payload.find({ collection, where: { compositionId: { equals: id } }, sort: '-revision', limit: 1, depth: 0, overrideAccess: true, pagination: false })
  return row && { id, revision: row.revision, ownerDigest: row.ownerDigest, state: row.state as State }
}

export async function createComposition(digest: string) {
  const id = randomUUID()
  const payload = await managedPayload()
  // Fixed 16×16 test PNG. This route never accepts uploaded user content.
  const data = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAJUlEQVR4nGPYcfY3HCnohsMRLnGGQaiBGEXI4oNRwyAM1pEYDwB6GZIQHpeBbwAAAABJRU5ErkJggg==', 'base64')
  const media = await payload.create({ collection: PilotMedia.slug, data: {}, file: { data, mimetype: 'image/png', name: `${id}.png`, size: data.length }, overrideAccess: true })
  try {
    if (!media.filename) throw new Error('Managed storage produced no filename.')
    const state = starterState(media.filename)
    if (!(await commitComposition(id, digest, 0, state))) throw new Error('Could not allocate a composition ID.')
    return { id, revision: 1, state }
  } catch (error) {
    // A request can fail after its create reached storage. Check before removing
    // the fixture so we don't delete an asset already referenced by a revision.
    const saved = await readComposition(id)
    if (!saved) await payload.delete({ collection: PilotMedia.slug, id: media.id, overrideAccess: true })
    throw error
  }
}

export async function commitComposition(id: string, digest: string, revision: number, state: Record<string, unknown>) {
  const payload = await managedPayload()
  // Only one writer can create the next revision. The immutable document also
  // carries its checkpoint and shared snapshot, so readers never see half of a save.
  const nextRevision = revision + 1
  const commitKey = `${id}:${nextRevision}`
  try {
    await payload.create({ collection, data: { compositionId: id, commitKey, ownerDigest: digest, revision: nextRevision, state }, overrideAccess: true })
    return true
  } catch (error) {
    const { docs } = await payload.find({ collection, where: { commitKey: { equals: commitKey } }, limit: 1, depth: 0, overrideAccess: true, pagination: false })
    if (docs.length) return false
    throw error
  }
}
