import assert from 'node:assert/strict'

assert.equal(process.env.FIGMA_INFRA_ENV, 'staging', 'Set FIGMA_INFRA_ENV=staging for this read-only report.')
assert.ok(process.env.FIGMA_PROJECT_ID, 'Link an explicit Figma staging project before counting cleanup.')
assert.ok(process.argv.slice(2).every((arg) => arg === '--json'), 'Usage: plan-media-cleanup.ts [--json]')

const { studioMediaCleanupReport } = await import('../../src/pilot/studio-media-gc')
const report = await studioMediaCleanupReport()
if (process.argv.includes('--json')) {
  console.log(JSON.stringify(report, null, 2))
} else {
  const { candidates: _candidates, ...summary } = report
  console.log(JSON.stringify(summary, null, 2))
}
