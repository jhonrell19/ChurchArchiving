// Regression: after the PayMongo redirect, the Parishioner page must keep
// asking the server (bounded) while confirmation is delayed, and must never
// treat the redirect itself as payment. Run: node --experimental-strip-types
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { confirmReturnedPayment, PAYMENT_RETURN_DELAYS_MS } from '../src/lib/paymentReturn.ts'

const reply = (status, body) => async () =>
  new Response(body === undefined ? '<html>Service waking up</html>' : JSON.stringify(body), { status })

function scripted(replies) {
  const calls = []
  const fetcher = async (url, init) => {
    calls.push({ url, method: init.method, cache: init.cache })
    const next = replies.shift()
    if (!next) throw new Error('unexpected extra request')
    return next()
  }
  return { calls, fetcher }
}
const noSleep = async () => {}

// 1. Delayed confirmation: not visible yet (409), backend waking (503, HTML
//    body, network error), then paid -> stops polling at the first Paid.
{
  const { calls, fetcher } = scripted([
    reply(409, { error: 'Verified paid transaction not found or ambiguous' }),
    reply(503),
    async () => { throw new TypeError('fetch failed') },
    reply(200, { ok: true, paymentStatus: 'Paid', paymentMethod: 'PAYMONGO_TEST' }),
  ])
  const attempts = []
  const outcome = await confirmReturnedPayment(41, { fetcher, sleep: noSleep, onAttempt: n => attempts.push(n) })
  assert.deepEqual(outcome, { kind: 'paid', paymentMethod: 'PAYMONGO_TEST' })
  assert.equal(calls.length, 4, 'stops as soon as the server confirms')
  assert.deepEqual(attempts, [1, 2, 3, 4])
  for (const call of calls) {
    assert.equal(call.url, '/api/backend/api/requests/41/payment-result')
    assert.equal(call.method, 'POST')
    assert.equal(call.cache, 'no-store')
  }
}

// 2. Already credited by the webhook: one call, reported paid.
{
  const { calls, fetcher } = scripted([reply(200, { paymentStatus: 'Paid' })])
  assert.deepEqual(await confirmReturnedPayment(42, { fetcher, sleep: noSleep }), { kind: 'paid', paymentMethod: null })
  assert.equal(calls.length, 1)
}

// 3. Never confirmed (e.g. cancelled or webhook missing): bounded, ends pending.
{
  const replies = PAYMENT_RETURN_DELAYS_MS.map(() => reply(409, { error: 'Verified paid transaction not found or ambiguous' }))
  const { calls, fetcher } = scripted(replies)
  const slept = []
  const outcome = await confirmReturnedPayment(43, { fetcher, sleep: async ms => { slept.push(ms) } })
  assert.deepEqual(outcome, { kind: 'pending' })
  assert.equal(calls.length, PAYMENT_RETURN_DELAYS_MS.length)
  const totalMs = slept.reduce((a, b) => a + b, 0)
  assert.ok(totalMs >= 30_000 && totalMs <= 120_000, `waits a bounded ${totalMs} ms`)
}

// 4. Definite answers stop immediately and are never shown as paid.
for (const [status, body] of [[404, { error: 'Not found' }], [401, { message: 'Session expired' }],
                              [200, { paymentStatus: 'Unpaid' }]]) {
  const { calls, fetcher } = scripted([reply(status, body)])
  const outcome = await confirmReturnedPayment(44, { fetcher, sleep: noSleep })
  assert.equal(outcome.kind, 'stopped', `HTTP ${status} stops`)
  assert.equal(calls.length, 1)
}

// 5. Leaving the page cancels further checks.
{
  const controller = new AbortController()
  const { calls, fetcher } = scripted([async () => { controller.abort(); return new Response('{}', { status: 409 }) }])
  assert.deepEqual(await confirmReturnedPayment(45, { fetcher, sleep: noSleep, signal: controller.signal }), { kind: 'aborted' })
  assert.equal(calls.length, 1)
}

// 6. The page uses the helper, keeps one Pay Online action, and never marks
//    a request paid from the return URL alone.
const view = fs.readFileSync('src/app/dashboard/components/RequestsPage.tsx', 'utf8')
assert.match(view, /import \{ confirmReturnedPayment \} from '@\/lib\/paymentReturn'/)
assert.match(view, /void confirmReturnedPayment\(Number\(id\), \{/)
assert.match(view, /if \(outcome\.kind === 'paid'\) \{/)
assert.match(view, /Do not pay again/)
assert.equal((view.match(/onClick=\{\(\) => void payMongoCheckout\(/g) || []).length, 1, 'exactly one Pay Online button')
assert.doesNotMatch(view, /checkout'\)\s*===\s*'returned'[^\n]*paymentStatus\s*=/, 'return URL never sets payment status')

const helper = fs.readFileSync('src/lib/paymentReturn.ts', 'utf8')
assert.doesNotMatch(helper, /paymentStatus\s*=\s*'Paid'/, 'helper only reads the server answer')

console.log('payment return confirmation: OK')
