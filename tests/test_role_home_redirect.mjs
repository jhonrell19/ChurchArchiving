// A signed-in user who opens another role's page goes to their own home
// (no bare 403 dead end); APIs still answer 403. Home pages never loop.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { accessRule, roleCanAccess, roleHomePath } from '../src/lib/routeAccess.ts'

const roles = ['USER', 'STAFF', 'BURIAL_ADMIN', 'ADMIN']
assert.deepEqual(roles.map(roleHomePath), ['/dashboard', '/staff', '/staff', '/admin'])
for (const role of roles) {
  const home = roleHomePath(role)
  const rule = accessRule(home)
  assert.ok(rule && rule.kind === 'page', `${home} is a protected page`)
  assert.ok(roleCanAccess(rule, role), `${role} may open its own home ${home}, so the redirect cannot loop`)
}
// Wrong-role pages are still refused by the policy (then redirected, not shown).
assert.equal(roleCanAccess(accessRule('/admin'), 'STAFF'), false)
assert.equal(roleCanAccess(accessRule('/staff'), 'USER'), false)
assert.equal(roleCanAccess(accessRule('/dashboard'), 'ADMIN'), false)

const proxy = fs.readFileSync('src/proxy.ts', 'utf8')
assert.match(proxy, /NextResponse\.redirect\(new URL\(roleHomePath\(user\.role\), request\.url\), 303\)/)
assert.match(proxy, /NextResponse\.json\(\{ message: 'Forbidden\.' \}, \{ status: 403 \}\)/, 'APIs still 403')
assert.doesNotMatch(proxy, /403 Forbidden: You do not have access/)
assert.doesNotMatch(fs.readFileSync('next.config.ts', 'utf8'), /ngrok/, 'no leftover tunnel origin')
// auth.ts keeps its own getRoleHome (used after sign-in); both lists must agree.
const auth = fs.readFileSync('src/lib/auth.ts', 'utf8')
for (const [role, home] of [['ADMIN', '/admin'], ['STAFF', '/staff'], ['BURIAL_ADMIN', '/staff']])
  assert.match(auth, new RegExp(`case '${role}':[\\s\\S]*?return '${home}'`), `${role} home agrees with sign-in`)
assert.match(auth, /default: return '\/dashboard'/)
console.log('role home redirect: OK')
