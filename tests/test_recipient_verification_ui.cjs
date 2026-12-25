// Recipient verification wiring: ID registered with the request, server-side
// check gates release, fraud reports block release and go to the Main Administrator.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const read = p => fs.readFileSync(path.join(__dirname, '..', p), 'utf8')

const form = read('src/app/dashboard/components/RequestsPage.tsx')
assert.match(form, /Your government ID/)
assert.match(form, /pickupIdNumber: normalizeIdNumber\(idUpload\.idNumber\)/)
assert.match(form, /await uploadIdDocument\(newId, idUpload\)/)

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

// Combined ID check (25 Dec): upload + auto-read, staff blurred review with logged reveal, approval gate.
{
  const upload = read('src/components/IdUpload.tsx')
  assert.match(upload, /\/api\/backend\/api\/id-read/)
  assert.match(upload, /deleted 7 days after my request is released or rejected/)
  const review = read('src/app/admin/components/StaffIdReview.tsx')
  assert.match(review, /photo\?view=blur/)
  assert.match(review, /Reveal ID \(recorded\)/)
  assert.match(review, /disabled=\{busy \|\| !revealed\[latest\.id\]\}/, 'decide only after revealing')
  const staffPage = read('src/app/admin/components/RequestsPage.tsx')
  assert.match(staffPage, /!item\.matchedDocumentId \|\| !idAccepted\[item\.id\]/)
  const proxy = read('src/app/api/backend/[...path]/route.ts')
  assert.match(proxy, /if \(path === 'api\/id-read'\) return m === 'POST' && role === 'USER'/)
  assert.match(proxy, /id-documents\\\/\\d\+\\\/photo\$\/\.test\(path\)\) return m === 'GET' && role === 'STAFF'/)
  const flask = read('church_backend/server.py')
  assert.match(flask, /Review and accept the requester's uploaded ID before approving this request/)
  assert.match(flask, /Open the full ID photo \(Reveal ID\) before deciding/)
  const sql = read('deploy/migrations/20261225_id_documents.sql')
  assert.match(sql, /certificate_id_document rows cannot be deleted/)
  console.log('PASS ID upload, blurred logged review, approval gate')
}
