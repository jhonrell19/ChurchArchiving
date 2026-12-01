// Run: node --experimental-strip-types tests/test_member_details.mjs
import assert from 'node:assert/strict'
import { validateMemberDetails, ageOn, latestBirthDate, sanitizeAddress } from '../src/lib/memberDetails.ts'

const now = new Date('2026-12-02T04:00:00Z') // 12:00 noon in Manila
const good = {
  birthDate: '1990-05-14', sex: 'Female', civilStatus: 'Married',
  addressLine: '12 Rizal St.', barangay: 'Poblacion I-A', municipality: 'Maragondon', province: 'Cavite',
}

let r = validateMemberDetails(good, now)
assert.equal(r.ok, true)
assert.equal(r.value.addressLine, '12 Rizal St.')

r = validateMemberDetails({ ...good, addressLine: '  12   Rizal  St. ' }, now)
assert.equal(r.ok, true, 'spaces are collapsed')
assert.equal(r.value.addressLine, '12 Rizal St.')

const fails = (patch, key) => {
  const result = validateMemberDetails({ ...good, ...patch }, now)
  assert.equal(result.ok, false, JSON.stringify(patch))
  assert.ok(result.errors[key], `expected error on ${key} for ${JSON.stringify(patch)}`)
}
fails({ birthDate: '' }, 'birthDate')
fails({ birthDate: '1990-02-30' }, 'birthDate')        // not a real date
fails({ birthDate: '2027-01-01' }, 'birthDate')        // future
fails({ birthDate: '2020-01-01' }, 'birthDate')        // under 13
fails({ birthDate: '1890-01-01' }, 'birthDate')        // over 120
fails({ sex: 'Other' }, 'sex')
fails({ civilStatus: 'Complicated' }, 'civilStatus')
fails({ addressLine: '' }, 'addressLine')
fails({ addressLine: '<script>' }, 'addressLine')
fails({ barangay: 'x' }, 'barangay')
fails({ municipality: 'Mara;gondon' }, 'municipality')
fails({ province: '' }, 'province')

// Exactly 13 today (Manila) is allowed; one day short is not.
assert.equal(validateMemberDetails({ ...good, birthDate: '2013-12-02' }, now).ok, true)
assert.equal(validateMemberDetails({ ...good, birthDate: '2013-12-03' }, now).ok, false)
assert.equal(latestBirthDate(now), '2013-12-02')
assert.equal(ageOn('2000-02-29', '2026-02-28'), 25)

assert.equal(sanitizeAddress('Blk 5 Lot 3; <b>Brgy</b>'), 'Blk 5 Lot 3 bBrgy/b')
assert.equal(validateMemberDetails(null, now).ok, false)
console.log('member details validation: ok')
