import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'

const [base, bundlePath, codePath] = process.argv.slice(2)
assert.ok(base && bundlePath && codePath, 'Usage: node scripts/smoke-archive.mjs <base-url> <bundle.json> <codes.json>')
const { source, versions, assets } = JSON.parse(await readFile(bundlePath, 'utf8'))
const codes = JSON.parse(await readFile(codePath, 'utf8'))
const id = source.id
const url = new URL(`/api/archive?id=${encodeURIComponent(id)}`, base)
const media = (index) => new URL(`/api/archive/media/${index}?id=${encodeURIComponent(id)}`, base)

async function post(action, data, cookie) {
  const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(cookie ? { cookie } : {}) }, body: JSON.stringify({ action, id, ...data }) })
  return { status: res.status, cookie: res.headers.get('set-cookie')?.split(';')[0], body: await res.json() }
}

const verifiedMedia = new Set()
async function verifyMedia(view, cookie) {
  for (const { index } of view.files) {
    const url = media(index)
    url.searchParams.set('version', view.version)
    const res = await fetch(url, { headers: { cookie }, redirect: 'manual' })
    assert.equal(res.status, 200)
    assert.equal(res.headers.get('content-type'), assets[index].mime)
    assert.equal(res.headers.get('location'), null)
    assert.equal(createHash('sha256').update(Buffer.from(await res.arrayBuffer())).digest('hex'), assets[index].sha256)
    verifiedMedia.add(index)
  }
}

assert.equal((await fetch(url)).status, 404)
for (const index of assets.keys()) assert.equal((await fetch(media(index))).status, 404)
assert.equal((await post('unlock', { code: codes.viewer })).status, 404)
const owner = await post('unlock', { code: codes.owner })
assert.equal(owner.status, 200)
assert.ok(owner.cookie)
const initial = owner.body
assert.equal(initial.version, 'current')
assert.equal(initial.shared, null)
assert.deepEqual(initial.graph, source.composition)
assert.deepEqual(initial.history.map((v) => v.version), versions.map((v) => v.version_number))
assert.deepEqual(initial.history.filter((v) => v.restorable).map((v) => v.version), [6])
await verifyMedia(initial, owner.cookie)

let revision = initial.revision
async function change(action, extra = {}) {
  const res = await post(action, { revision, ...extra }, owner.cookie)
  assert.equal(res.status, 200, JSON.stringify(res.body))
  revision = res.body.revision
  return res.body
}

try {
  assert.equal((await post('restore', { version: 5, revision }, owner.cookie)).status, 422)
  await change('share')
  const viewer = await post('unlock', { code: codes.viewer })
  assert.equal(viewer.status, 200)
  assert.ok(viewer.cookie)
  assert.equal(viewer.body.role, 'viewer')
  assert.equal(viewer.body.version, 'current')
  assert.equal(viewer.body.history, undefined)
  assert.equal(viewer.body.graph, undefined)
  assert.equal((await post('restore', { version: 6, revision }, viewer.cookie)).status, 404)
  await verifyMedia(viewer.body, viewer.cookie)

  const before = revision
  const restored = await change('restore', { version: 6 })
  assert.equal(restored.version, 6)
  assert.equal(restored.shared, 'current')
  assert.deepEqual(restored.graph, versions.find((v) => v.version_number === 6).composition)
  await verifyMedia(restored, owner.cookie)
  assert.equal(verifiedMedia.size, assets.length)
  assert.equal((await post('restore', { version: 'current', revision: before }, owner.cookie)).status, 409)
  for (const file of restored.files.filter(({ index }) => !viewer.body.files.some((f) => f.index === index))) {
    assert.equal((await fetch(media(file.index), { headers: { cookie: viewer.cookie } })).status, 404)
  }
} finally {
  await change('unshare')
  await change('restore', { version: 'current' })
}
assert.equal((await post('unlock', { code: codes.viewer })).status, 404)
console.log('Passed: six imported versions; three media SHA-256 checks; restore of v6; legacy and stale restore rejection; scoped viewer; private after test.')
