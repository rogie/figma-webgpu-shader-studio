import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { REST_GET } from '@payloadcms/next/routes'
import config from '../src/payload.config'
import { PilotMedia } from '../src/collections/PilotMedia'
import { archiveEntry, archiveId, isArchiveId } from '../src/pilot/archive'
import type { Manifest } from '../src/pilot/archive'
import { servePilotImage, storageImageRequest } from '../src/pilot/serve-image'
import { managedPayload } from '../src/pilot/store'

const id = process.argv[2]
assert.ok(isArchiveId(id), 'Pass the archive composition ID.')
assert.equal(process.env.FIGMA_INFRA_ENV, 'staging')
await managedPayload()
const manifest = await archiveEntry<Manifest>(archiveId(id))
assert.ok(manifest?.assets.length)

// Initialize local credentials first, then exercise the hosted storage branch.
const prior = process.env.AWS_EXECUTION_ENV
process.env.AWS_EXECUTION_ENV = 'AWS_Lambda_nodejs24.x'
try {
  const readFile = REST_GET(config)
  for (const asset of manifest.assets) {
    assert.ok(asset.mime === 'image/png' || asset.mime === 'image/webp')
    const signed = await readFile(storageImageRequest(new Request(`http://localhost/api/pilot-image?id=${id}&version=6`)), {
      params: Promise.resolve({ slug: [PilotMedia.slug, 'file', asset.filename] }),
    })
    assert.equal(signed.status, 302)
    const response = await servePilotImage(signed, { size: asset.size, mime: asset.mime })
    assert.equal(response.status, 200)
    assert.equal(response.headers.get('location'), null)
    assert.equal(response.headers.get('content-type'), asset.mime)
    assert.equal(response.headers.get('cache-control'), 'private, no-store')
    assert.equal(createHash('sha256').update(Buffer.from(await response.arrayBuffer())).digest('hex'), asset.sha256)
  }
  console.log(`Passed: all ${manifest.assets.length} real Lambda-style redirects returned verified, same-origin image bytes.`)
} finally {
  if (prior === undefined) delete process.env.AWS_EXECUTION_ENV
  else process.env.AWS_EXECUTION_ENV = prior
}
