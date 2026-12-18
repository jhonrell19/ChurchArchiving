import { NextRequest, NextResponse } from 'next/server'

export const runtime = 'nodejs'

const response = (error: string, status: number) => NextResponse.json({ error }, { status })
const PAYPAL_HEADERS = ['paypal-auth-algo', 'paypal-cert-url', 'paypal-transmission-id',
  'paypal-transmission-sig', 'paypal-transmission-time']

// PayPal's backup notice that a payment finished. The event is only a hint:
// Flask asks PayPal to verify the signature (when PAYPAL_WEBHOOK_ID is set)
// and reads the order back from PayPal before marking anything Paid.
export async function POST(req: NextRequest) {
  const key = process.env.FLASK_INTERNAL_KEY
  const api = process.env.FLASK_API_URL
  if (!key || !api) return response('Webhook not configured', 503)
  const contentLength = Number(req.headers.get('content-length') || 0)
  if (contentLength > 256 * 1024) return response('Payload too large', 413)
  const raw = await req.text()
  if (Buffer.byteLength(raw) > 256 * 1024) return response('Payload too large', 413)
  let event: unknown
  try { event = JSON.parse(raw) } catch { return response('Invalid JSON', 400) }
  const headers = Object.fromEntries(PAYPAL_HEADERS.map(name => [name, req.headers.get(name) || '']))
  try {
    const upstream = await fetch(new URL('/api/paypal/webhook-internal', api), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Internal-Key': key, 'X-User-Role': 'PAYPAL_WEBHOOK' },
      body: JSON.stringify({ event, headers }),
      cache: 'no-store',
      signal: AbortSignal.timeout(20000),
    })
    if (upstream.status === 401) return response('Signature not verified', 401)
    if (!upstream.ok && upstream.status !== 409) return response('Payment verification pending', 503)
    return NextResponse.json({ received: true })
  } catch {
    return response('Payment verification pending', 503)
  }
}
