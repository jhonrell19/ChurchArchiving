// Offline request-form regression checks; no DB, cookies, or production network.
const assert = require('node:assert/strict')
const fs = require('node:fs')

const userPage = fs.readFileSync('src/app/dashboard/components/RequestsPage.tsx', 'utf8')
const details = fs.readFileSync('src/components/RequestDetails.tsx', 'utf8')
const staff = fs.readFileSync('src/app/admin/components/RequestsPage.tsx', 'utf8')
const server = fs.readFileSync('church_backend/server.py', 'utf8')

const account = userPage.slice(
  userPage.indexOf('Requester Information'),
  userPage.indexOf('Document Fee'),
)
assert.match(account, /profile\.fullName/)
assert.match(account, /profile\.email/)
assert.match(account, /profile\.phoneNumber/)
assert.doesNotMatch(account, /motherFullName|fatherFullName|Your mother|Your father/,
  'Requester account summary must never ask for parents')

const record = userPage.slice(
  userPage.indexOf('Full name on the church record'),
  userPage.indexOf('Notes', userPage.indexOf('Full name on the church record')),
)
assert.match(record, /\{needsParentNames && \(/)
// Evaluator wording: father's full name and mother's full MAIDEN name.
assert.match(record, /Mother’s full maiden name/)
assert.match(record, /Father’s full name/)
assert.match(userPage, /SACRAMENTAL_TYPES = new Set<RequestType>\(\['Baptismal', 'Confirmation', 'Marriage'\]\)/)
assert.match(userPage, /motherFullName: needsParentNames \?/)
assert.match(userPage, /fatherFullName: needsParentNames \?/)
assert.match(userPage, /if \(needsParentNames\) \{/)

const accountHeading = 'title={office ? "Account information" : "Requester information"}'
const requestedHeading = 'title={office ? "Requested information" : "Request information"}'
const accountStart = details.indexOf(accountHeading)
const requestedStart = details.indexOf(requestedHeading)
assert.ok(accountStart >= 0 && requestedStart > accountStart,
  'Staff must retain separate Account information and Requested information tables')
const requesterRows = details.slice(accountStart, requestedStart)
assert.match(requesterRows, /r\.requesterName/)
assert.match(requesterRows, /r\.requesterEmail/)
assert.match(requesterRows, /r\.contactNumber/)
assert.doesNotMatch(requesterRows, /motherFullName|fatherFullName/)
const requestRows = details.slice(requestedStart)
assert.match(requestRows, /isSacramental/)
assert.match(requestRows, /r\.motherFullName/)
assert.match(requestRows, /r\.fatherFullName/)

assert.match(userPage, /needsAvailableCemeteryLot = activeType === 'Land Agreement'/)
assert.match(userPage, /if \(!needsAvailableCemeteryLot\) return/)
assert.match(userPage, /\{needsAvailableCemeteryLot && \(/)
assert.match(userPage, /cemeterySlotId: needsAvailableCemeteryLot \? selectedSlotId : undefined/)
assert.match(userPage, /recordDetails: \['Certificate of Ownership', 'Land Agreement'\]/)
assert.match(userPage, /'Agreement \/ Lot Reference \(if known\)'/)
assert.doesNotMatch(userPage, /Burial Admin will verify|Contact the Burial Office/)
assert.match(userPage, /Parish confirmation required/)
assert.match(userPage, /type="date"\s+max=\{philippineToday\(\)\}/)
assert.doesNotMatch(userPage, /placeholder="e\.g\. 2018 or 2018-06-15 \(if known\)"/)

const proxy = fs.readFileSync('src/app/api/backend/[...path]/route.ts', 'utf8')
assert.doesNotMatch(userPage, /Email me a code|Email verification code|verificationCode/)
assert.match(userPage, /No extra email code is needed/)
const requestHandler = server.slice(server.indexOf('def api_create_request():'), server.indexOf('def api_get_requests():'))
assert.doesNotMatch(requestHandler, /from request_codes import consume|verificationCode|Email OTP verified/)
assert.match(requestHandler, /validate_identity\(sacrament_type, data, person_name\)/)
assert.match(requestHandler, /Certificate identity details submitted for staff review/)
assert.match(proxy, /!user\.emailVerified/)
assert.match(proxy, /Verify your account email before requesting a certificate/)
assert.match(server, /if sacrament_type in MAIN_ADMIN_TYPES:/)
assert.match(server, /"motherFullName": None, "fatherFullName": None/)
assert.match(server, /purpose_name == "Apply for Cemetery Lot Agreement"/)
assert.match(server, /if sacrament_type == "land_agreement" and purpose_name/)
assert.match(staff, /const canAutoGenerate = \['baptismal', 'confirmation', 'marriage'\]/)
assert.doesNotMatch(staff, /No automatic ownership-certificate template is configured/)
// Find My Record: submit waits for a search of the CURRENT details; "not found"
// offers staff help; optional spouse-parent fields stay open while typing.
assert.match(userPage, /if \(isSacrament && !lookupFresh\) \{/)
assert.match(userPage, /Ask the parish staff to search for me/)
assert.match(userPage, /specs\.filter\(field => !field\.onlyWhenUnclear \|\| askMoreFor === activeType\)/)
assert.doesNotMatch(userPage, /onlyWhenUnclear \|\| \(lookupFresh/, 'typing must not hide the extra fields')
for (const text of ['Good news! We found a possible matching record in our church archives.',
  'We found possible matching records, but additional verification is needed.',
  'We could not find a matching record using the information provided. Please check the details or request assistance from Church Staff.'])
  assert.ok(userPage.includes(text), 'evaluator wording: ' + text)
console.log('PASS request-only identity placement, category validation, land copies without lot lookup, no unsupported staff templates')
