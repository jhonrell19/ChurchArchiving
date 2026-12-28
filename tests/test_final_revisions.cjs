// Final defense revisions (21 Dec 2026): no "Connecting" banner, proof of pickup,
// full dates on status records, exports hold either the summary or the request list.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const read = p => fs.readFileSync(require('node:path').join(__dirname, '..', p), 'utf8')

const workspace = read('src/components/ApiWorkspace.tsx')
assert.doesNotMatch(workspace, /Connecting to the parish service/, 'no Connecting banner')
assert.match(workspace, /\{children\}\n  <\/>/, 'workspace renders at once')

const staff = read('src/app/admin/components/RequestsPage.tsx')
assert.match(staff, /Proof of pickup \(required\)/)
assert.match(staff, /body\.append\('proof', form\.proof\)/)
assert.match(staff, /if \(!form\.proof\)/)
assert.match(staff, /formatFullDate\(event\.at\)/, 'status changes show the full date')
assert.doesNotMatch(staff, /createdAt\.slice\(0, 10\)/)
const proxy = read('src/app/api/backend/[...path]/route.ts')
assert.match(proxy, /release-proof\$\/\.test\(path\)\) \{\n    return m === 'GET' && \['STAFF'\]/)
assert.match(read('src/app/admin/components/ReleaseRecordSummary.tsx'), /View proof of pickup/)

const fullDate = read('src/lib/fullDate.ts')
assert.match(fullDate, /weekday: 'long', year: 'numeric', month: 'long', day: 'numeric'/)
assert.match(fullDate, /timeZone: 'Asia\/Manila'/)

const report = read('src/app/office-reports/ReportView.tsx')
assert.match(report, /<option value="summary">Monthly summary<\/option>/)
assert.match(report, /<option value="list">Request list only<\/option>/)
assert.match(report, /'&part='\+part\+'&format=pdf'/)
const server = read('church_backend/office_reports.py')
assert.match(server, /part = request\.args\.get\("part", "summary"\)/)
console.log('PASS no Connecting banner, proof of pickup, full dates, summary-or-list exports')

// 2FA switch: on by default, off only when the server sets STAFF_MFA_MODE=off.
{
  const mfa = read('src/lib/staffMfa.ts')
  assert.match(mfa, /\(process\.env\.STAFF_MFA_MODE \|\| ''\)\.trim\(\)\.toLowerCase\(\) === 'off'/)
  const login = read('src/app/api/auth/login/route.ts')
  assert.match(login, /if \(user\.role !== 'USER' && !staffMfaDisabled\(\)\) \{/)
  assert.match(login, /mfaRequired: true/, 'codes still required when the switch is not off')
  console.log('PASS staff 2FA stays on unless STAFF_MFA_MODE=off')
}

// Staff list: finished transactions live in their own tab.
{
  const page = read('src/app/admin/components/RequestsPage.tsx')
  assert.match(page, /const FINISHED_FILTERS: ReqStatus\[\] = \['Finished', 'Released', 'Rejected', 'Cancelled'\]/)
  assert.match(page, /useState<ReqStatus>\('Active'\)/)
  assert.match(page, /The request is now in the Finished tab/)
  console.log('PASS finished requests have their own tab')
}
