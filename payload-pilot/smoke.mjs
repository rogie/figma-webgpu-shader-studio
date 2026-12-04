import assert from 'node:assert/strict'

const baseUrl = process.argv[2]
if (!baseUrl) throw new Error('Usage: node smoke.mjs <pilot base URL>')

async function write(body, cookie) {
  const response = await fetch(new URL('/api/pilot', baseUrl), {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...(cookie ? { cookie } : {}) },
    body: JSON.stringify(body),
  })
  const result = await response.json()
  return { status: response.status, cookie: response.headers.get('set-cookie')?.split(';')[0], result }
}

const created = await write({ action: 'create' })
assert.equal(created.status, 201)
assert.ok(created.cookie)
const { id, state: original } = created.result
const cookie = created.cookie
const shareUrl = new URL(`/share/${encodeURIComponent(id)}`, baseUrl)
const editorUrl = new URL(`/api/pilot?id=${encodeURIComponent(id)}`, baseUrl)
const mediaUrl = new URL(`/api/pilot-media/${encodeURIComponent(id)}`, baseUrl)
const read = async () => (await fetch(editorUrl, { headers: { cookie } })).json()
const ownerWrite = (action, revision, extra = {}) => write({ action, id, revision, ...extra }, cookie)

assert.equal((await fetch(editorUrl)).status, 404)
assert.equal((await fetch(mediaUrl)).status, 404)
const ownedMedia = await fetch(mediaUrl, { headers: { cookie } })
assert.equal(ownedMedia.status, 200)
assert.match(ownedMedia.headers.get('content-type') ?? '', /^image\/png/)
const originalMedia = new Uint8Array(await ownedMedia.arrayBuffer())
assert.ok(originalMedia.length > 0)
assert.doesNotMatch(await (await fetch(shareUrl)).text(), /aria-label="Sample composition,/)
assert.equal((await write({ action: 'share', id, revision: 1 })).status, 404)

const contenders = await Promise.all([
  ownerWrite('save', 1, { color: '#aa385e', strength: 55 }),
  ownerWrite('save', 1, { color: '#16755d', strength: 75 }),
])
assert.deepEqual(contenders.map((entry) => entry.status).sort(), [200, 409])
const saved = await read()
assert.equal(saved.revision, 2)
assert.equal(saved.state.checkpoints.length, 2)
assert.notDeepEqual(saved.state.graph, original.graph)
assert.deepEqual(saved.state.checkpoints[1].graph, saved.state.graph)

assert.equal((await ownerWrite('save', 2, { color: '#aa385e', strength: 101 })).status, 422)
assert.deepEqual(await read(), saved)
assert.equal((await ownerWrite('share', 2)).status, 200)
const shared = await fetch(shareUrl)
assert.equal(shared.status, 200)
const published = await shared.text()
assert.match(published, new RegExp(`aria-label="Sample composition, fill ${saved.state.graph.fill.color}, grain`))
assert.doesNotMatch(published, /ownerDigest|checkpoints/)
assert.equal((await fetch(editorUrl)).status, 404)
const sharedMedia = await fetch(mediaUrl)
assert.equal(sharedMedia.status, 200)
assert.deepEqual(new Uint8Array(await sharedMedia.arrayBuffer()), originalMedia)

assert.equal((await ownerWrite('restore', 3, { checkpoint: 1 })).status, 200)
const restored = await read()
assert.equal(restored.revision, 4)
assert.deepEqual(restored.state.graph, original.graph)
assert.deepEqual(restored.state.shared, saved.state.graph)
assert.equal((await ownerWrite('share', 4)).status, 200)
assert.match(await (await fetch(shareUrl)).text(), /aria-label="Sample composition, fill #4234a0, grain 25%"/)
assert.equal((await ownerWrite('unshare', 5)).status, 200)
assert.doesNotMatch(await (await fetch(shareUrl)).text(), /aria-label="Sample composition,/)
assert.equal((await fetch(mediaUrl)).status, 404)
console.log('Passed: private draft and media, concurrent save, invalid save, non-owner sharing, checkpoint restore, republish, unshare.')
