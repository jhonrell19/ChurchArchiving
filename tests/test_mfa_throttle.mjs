// Run: node --experimental-strip-types tests/test_mfa_throttle.mjs
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { mfaAllowed, mfaFailed, mfaSucceeded } from '../src/lib/loginThrottle.ts'

for (let i = 0; i < 10; i++) { assert.equal(mfaAllowed(7), true); mfaFailed(7) }
assert.equal(mfaAllowed(7), false, 'account locked after 10 wrong codes, across sign-ins')
assert.equal(mfaAllowed(8), true, 'other accounts unaffected')
mfaSucceeded(7)
assert.equal(mfaAllowed(7), true)

const mfaRoute = fs.readFileSync('src/app/api/auth/staff-mfa/route.ts', 'utf8')
assert.ok(mfaRoute.indexOf('mfaFailed(challenge.userId)') < mfaRoute.indexOf('matchingTotpStep(secret, code, enrolled.lastUsedStep)'),
  'a guess is counted before it is checked')
assert.match(fs.readFileSync('src/app/api/auth/login/route.ts', 'utf8'), /if \(!mfaAllowed\(user\.id\)\)/,
  'a locked account cannot start a new authenticator challenge by signing in again')
console.log('mfa throttle: ok')
