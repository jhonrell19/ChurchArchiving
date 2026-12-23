// Recipient verification wiring: ID registered with the request, server-side
// check gates release, fraud reports block release and go to the Main Administrator.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const read = p => fs.readFileSync(path.join(__dirname, '..', p), 'utf8')

const form = read('src/app/dashboard/components/RequestsPage.tsx')
assert.match(form, /ID you will present at pickup/)
assert.match(form, /pickupIdNumber: normalizeIdNumber\(pickupIdNumber\)/)

const ids = read('src/lib/pickupIds.ts')
const server = read('church_backend/recipient_verification.py')
for (const [, name] of ids.matchAll(/^\s+['"](.+?)['"],$/gm)) {
  assert.ok(server.includes(`"${name}"`), `${name} is accepted by the server too`)
}

const staff = read('src/app/admin/components/RequestsPage.tsx')
assert.match(staff, /<RecipientVerification requestId=\{item\.id\}/)
assert.match(staff, /disabled=\{isBusy \|\| !idUnlocked\[item\.id\]\}/)
assert.doesNotMatch(staff, /I checked the recipient&apos;s valid ID/, 'the checkbox is gone')

const panel = read('src/app/admin/components/RecipientVerification.tsx')
assert.match(panel, /verify\.philsys\.gov\.ph/)
assert.match(panel, /Report suspected fraud/)

const proxy = read('src/app/api/backend/[...path]/route.ts')
assert.match(proxy, /\(verify-recipient\|fraud-report\)\$\/\.test\(path\)\) return m === 'POST' && role === 'STAFF'/)
assert.match(proxy, /path === 'api\/fraud-reports'\) return m === 'GET' && role === 'ADMIN'/)

const flask = read('church_backend/server.py')
assert.match(flask, /verification = _recent_passed_verification\(cert_request\.id\)/)
assert.match(flask, /if _open_fraud_report\(cert_request\.id\):/)
assert.match(flask, /return \{"error": "Only the Main Administrator reviews fraud reports\."\}, 403/)

const sql = read('deploy/migrations/20261223_recipient_verification.sql')
assert.match(sql, /certificate_release_verification_append_only/)
assert.match(sql, /certificate_fraud_report rows cannot be deleted/)
console.log('PASS ID registered with request, server-side check gates release, fraud reports block release')

// The API learns who the Main Administrator is from the proxy (always overwritten).
{
  const proxy = read('src/app/api/backend/[...path]/route.ts')
  assert.match(proxy, /headers\.set\('x-user-main-admin', isSupervisor\(user\) \? '1' : '0'\)/)
  const flask = read('church_backend/server.py')
  assert.match(flask, /if request\.headers\.get\("X-User-Main-Admin"\) == "1":\n        return True/)
  console.log('PASS Main Administrator flag passed from the website to the API')
}
