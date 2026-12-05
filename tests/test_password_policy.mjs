// Run: node --experimental-strip-types tests/test_password_policy.mjs
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { validatePassword, validateStaffPassword } from '../src/lib/validation.ts'
import { passwordIsBreached } from '../src/lib/breachedPassword.ts'

// Parishioners: length, not common, not personal. No symbol/uppercase rules.
assert.deepEqual(validatePassword('sampaguita tuwing linggo'), [])
assert.deepEqual(validatePassword('mangga at saging 7'), [])
assert.ok(validatePassword('short1').some(e => e.includes('10 characters')))
assert.ok(validatePassword('password123').some(e => e.includes('less common')))
assert.ok(validatePassword('Maragondon123').some(e => e.includes('less common')))
assert.ok(validatePassword('1234567890').some(e => e.includes('less common')))
assert.ok(validatePassword('aaaaaaaaaaaa').some(e => e.includes('repeated')))
assert.ok(validatePassword('jhonrell2026!!', { email: 'jhonrell@example.test' }).some(e => e.includes('name or email')))
assert.ok(validatePassword('halimbawa family 1', { names: ['Maria', 'Halimbawa'] }).some(e => e.includes('name or email')))
assert.ok(validatePassword('x'.repeat(129)).some(e => e.includes('128')))

// Staff keep the strict rule.
assert.ok(validateStaffPassword('sampaguita tuwing linggo').length > 0)
assert.deepEqual(validateStaffPassword('Fictional-Staff-123'), [])

// Breach check: only a 5-character hash prefix is sent; result parsed from the range list.
const pw = 'sampaguita tuwing linggo'
const digest = createHash('sha1').update(pw).digest('hex').toUpperCase()
let requested = ''
const fakeFetch = async (url, init) => {
  requested = String(url)
  assert.equal(init.headers['Add-Padding'], 'true')
  return { ok: true, text: async () => `00000000000000000000000000000000000:0\r\n${digest.slice(5)}:42\r\n` }
}
assert.equal(await passwordIsBreached(pw, fakeFetch), true)
assert.equal(requested, 'https://api.pwnedpasswords.com/range/' + digest.slice(0, 5))
assert.ok(!requested.includes(digest.slice(5)), 'full hash never leaves the server')
assert.equal(await passwordIsBreached(pw, async () => ({ ok: true, text: async () => 'ABC:3' })), false)
assert.equal(await passwordIsBreached(pw, async () => { throw new Error('offline') }), null, 'fails open when offline')
assert.equal(await passwordIsBreached(pw, async () => ({ ok: false, text: async () => '' })), null)
console.log('password policy: ok')
