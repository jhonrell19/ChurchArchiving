// Run: node --experimental-strip-types tests/test_transcription_progress.mjs
import assert from 'node:assert/strict'
import { expectedProcessingSeconds, overallPercent, stageLabel, UPLOAD_SHARE, PROCESSING_CAP }
  from '../src/lib/transcriptionProgress.ts'

// Upload is exact and fills only its share of the bar.
assert.equal(overallPercent('uploading', 0, 0, 30), 0)
assert.equal(overallPercent('uploading', 0.5, 0, 30), Math.floor(UPLOAD_SHARE / 2))
assert.equal(overallPercent('uploading', 1, 0, 30), UPLOAD_SHARE)

// Processing grows over time but never claims 100% before the transcript arrives.
const expected = expectedProcessingSeconds(20 * 60, 18 * 1024 * 1024) // 20-minute homily
assert.ok(expected >= 15 && expected <= 110)
let last = UPLOAD_SHARE
for (const t of [1, 5, 10, 20, 40, 80, 300]) {
  const p = overallPercent('processing', 1, t, expected)
  assert.ok(p >= last, 'never goes backwards')
  assert.ok(p <= PROCESSING_CAP, 'capped below 100 while waiting')
  last = p
}
assert.equal(overallPercent('done', 1, 3, expected), 100)

// Size fallback when the browser cannot read the duration.
assert.ok(expectedProcessingSeconds(null, 10 * 1024 * 1024) > expectedProcessingSeconds(null, 1024 * 1024))

assert.match(stageLabel('uploading', 12, 0, 30), /Uploading recording… 12%/)
assert.match(stageLabel('processing', 60, 10, 30), /estimated/)
assert.match(stageLabel('processing', 96, 90, 30), /taking longer than usual/)
console.log('transcription progress: ok')
