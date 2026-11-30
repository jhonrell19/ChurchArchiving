// The browser accepts the same approximate dates the server does.
import assert from 'node:assert/strict'
import { isValidApproximateDate as ok } from '../src/lib/approximateDate.ts'

const today = '2026-11-30'
for (const good of ['1990', '1990-03', '1990-03-12', '2000-02-29', '1850', '2026-11', '2026-11-30'])
  assert.equal(ok(good, today), true, good)
for (const bad of ['', '90', '1849', '2027', '2026-12', '1990-13', '1990-00', '1990-02-30', '2023-02-29',
                   '03/12/1990', 'March 1990', '1990-3', ' 1990x'])
  assert.equal(ok(bad, today), false, bad)
console.log('approximate date rule: OK')
