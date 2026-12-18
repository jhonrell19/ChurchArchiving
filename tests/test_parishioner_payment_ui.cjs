// Keep exactly one familiar Pay Online action while preserving secure checkout
// creation/resumption and PayMongo sandbox-vs-live release restrictions.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const view = fs.readFileSync('src/app/dashboard/components/RequestsPage.tsx', 'utf8')
const backend = fs.readFileSync('church_backend/server.py', 'utf8')
const tracker = fs.readFileSync('src/components/RequestTracking.tsx', 'utf8')
const release = fs.readFileSync('src/lib/certificatePayment.ts', 'utf8')
const proxy = fs.readFileSync('src/app/api/backend/[...path]/route.ts', 'utf8')

// Local configuration and backend mode agreement are still required.
assert.match(backend, /"onlineCheckoutConfigured": online_checkout_configured/)
assert.match(backend, /configured_mode, configured_key = _paymongo_mode\(\)/)
assert.match(view, /setCheckoutConfigured\(data\.onlineCheckoutConfigured === true\)/)
assert.match(view, /const canStartCheckout = eligibleForPayment && pricingReady &&\s+checkoutConfigured && !hasUnresolvedCheckout/)
assert.match(view, /const canPayOnline = canStartCheckout && paymentMode === 'live'/)
// Parishioners are never offered a sandbox (test-mode) checkout.
assert.doesNotMatch(view, /canSimulateTest|TEST MODE/)
assert.match(view, /const canResumeCheckout = eligibleForPayment && pricingReady && checkoutConfigured/)
assert.match(view, /const canUsePayMongo = !paypal\.available && !useParishQr && req\.paymentMethod !== 'PAYMONGO_TEST_RECONCILED' &&\s+\(canPayOnline \|\| canResumeCheckout\)/)
// Staff-verified parish QR Ph replaces (never sits beside) the PayMongo button: still one Pay Online.
assert.match(view, /const useParishQr = manualQrph && paymentMode !== 'live'/)
assert.match(view, /const canPayByQr = useParishQr && eligibleForPayment && pricingReady && !qrReportOpen/)
assert.equal((view.match(/onClick=\{\(\) => setQrPay\(/g) || []).length, 1, 'exactly one QR Ph pay button')
assert.match(view, /canUsePayMongo && \(\s*<button/)
assert.equal((view.match(/onClick=\{\(\) => void payMongoCheckout\(/g) || []).length, 1, 'exactly one PayMongo checkout button')
assert.match(view, /Pay Online \$\{formatPeso\(req\.totalFee\)\}/)
// Demo charge: the full fee stays visible; the amount charged now is labelled.
assert.match(view, /amount: req\.amountDue \?\? req\.totalFee, fee: req\.totalFee/)
assert.match(backend, /def qrph_charge_cents\(cert\):/)
assert.doesNotMatch(view, /Simulate Test Payment \{formatPeso/)
assert.doesNotMatch(view, /Verify Existing \$\{resumeMode/)
assert.doesNotMatch(view, /Resume \$\{resumeMode/)

// The original button opens the provider's HTTPS checkout page when safe.
// Explicit second confirmation remains mandatory only for expired replacement.
assert.match(view, /window\.location\.assign\(data\.checkoutUrl\)/)
assert.match(view, /data\.checkoutUrl\?\.startsWith\('https:\/\/checkout\.paymongo\.com\/'\)/)
assert.match(view, /if \(replaceExpired && !\(await confirmAction\(/)
assert.match(view, /body: JSON\.stringify\(\{ expectedMode, replaceExpired \}\)/)
assert.match(view, /data\.error\.includes\('Prior checkout may be paid'\)/)
assert.match(view, /await verifyExistingCheckout\(requestId\)/)
assert.match(view, /method: 'POST',\s+cache: 'no-store'/)
assert.match(view, /fetch\(\`\/api\/backend\/api\/requests\/\$\{requestId\}\/payment-result\`, \{/)
assert.match(view, /if \(data\.paymentStatus === 'Paid' && data\.paymentMethod === 'PAYMONGO_TEST'\)/)
assert.match(view, /Existing sandbox payment verified and recorded\. NO real money was collected/)

// Backend still blocks duplicate, wrong-mode, paid and reconciled checkouts.
assert.match(backend, /requested_mode not in \("test", "live"\) or requested_mode != pay_mode/)
assert.match(backend, /if cert\.payment_status == "Paid": return \{"error": "Already paid"\}, 409/)
assert.match(backend, /if cert\.payment_method == "PAYMONGO_TEST_RECONCILED"/)
assert.match(backend, /Prior checkout may be paid\. Await payment confirmation; do not retry/)
assert.match(backend, /payload\.get\("replaceExpired"\) is not True/)
assert.match(backend, /prior\.get\("reference_number"\) != "PARISH-CERT-" \+ str\(cert\.id\)/)
assert.match(proxy, /payment-result\$\/\.test\(path\)\) return m === 'POST' && role === 'USER'/)

// A sandbox test payment must NEVER authorize official certificate release.
assert.match(tracker, /Test payment recorded — no real funds collected/)
assert.match(release, /\['CASH', 'PAYMONGO_LIVE', 'QRPH_VERIFIED', 'PAYPAL_LIVE'\]/)
assert.match(backend, /Official release requires a verified real cash receipt or live payment/)
console.log('PASS: one original-style Pay Online button, old-session resume and verification, no duplicate charges or sandbox release')
