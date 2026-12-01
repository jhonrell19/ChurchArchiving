// Run: node --experimental-strip-types tests/test_member_details.mjs
import assert from 'node:assert/strict'
import { validateMemberDetails, ageOn, latestBirthDate } from '../src/lib/memberDetails.ts'

const now = new Date('2026-12-02T04:00:00Z') // 12:00 noon in Manila
const good = { birthDate: '1990-05-14', sex: 'Female' }

let r = validateMemberDetails(good, now)
assert.equal(r.ok, true)
assert.deepEqual(r.value, good)

// Address and civil status are no longer collected; extra keys are ignored, not stored.
r = validateMemberDetails({ ...good, civilStatus: 'Married', addressLine: '12 Rizal St.' }, now)
assert.deepEqual(Object.keys(r.value).sort(), ['birthDate', 'sex'])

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
fails({ sex: '' }, 'sex')

// Exactly 13 today (Manila) is allowed; one day short is not.
assert.equal(validateMemberDetails({ ...good, birthDate: '2013-12-02' }, now).ok, true)
assert.equal(validateMemberDetails({ ...good, birthDate: '2013-12-03' }, now).ok, false)
assert.equal(latestBirthDate(now), '2013-12-02')
assert.equal(ageOn('2000-02-29', '2026-02-28'), 25)

assert.equal(validateMemberDetails(null, now).ok, false)
console.log('member details validation: ok')
