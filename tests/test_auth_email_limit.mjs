// Run: node --experimental-strip-types tests/test_auth_email_limit.mjs
import assert from 'node:assert/strict'
import { authEmailAllowed, resetAuthEmailLimitForTests } from '../src/lib/authEmailLimit.ts'

const t0 = Date.parse('2026-12-02T00:00:00Z')
for (let i = 0; i < 5; i++) assert.equal(authEmailAllowed('victim@example.test', t0 + i), true)
assert.equal(authEmailAllowed('VICTIM@example.test ', t0 + 10), false, 'sixth email to one address in a day is refused')
assert.equal(authEmailAllowed('other@example.test', t0 + 11), true, 'other addresses are unaffected')
assert.equal(authEmailAllowed('victim@example.test', t0 + 24 * 3600e3 + 1), true, 'allowed again after a day')

resetAuthEmailLimitForTests()
let allowed = 0
for (let i = 0; i < 100; i++) if (authEmailAllowed(`user${i}@example.test`, t0 + i)) allowed++
assert.equal(allowed, 60, 'at most 60 account emails per hour overall')
assert.equal(authEmailAllowed('late@example.test', t0 + 3600e3 + 200), true, 'hourly budget refills')
console.log('auth email limit: ok')
