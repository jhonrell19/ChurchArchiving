// After PayMongo redirects the parishioner back, the provider may need a few
// seconds before the checkout shows a paid charge, and the signed webhook may
// arrive late (for example while the Flask service is waking up). Ask the
// server again for a short, bounded period instead of checking only once.
//
// This helper never marks anything paid. It only reads the server's answer;
// Flask independently verifies the checkout with PayMongo and records the
// payment at most once (ledger keyed by the provider payment ID).

export const PAYMENT_RETURN_DELAYS_MS = [0, 3000, 5000, 8000, 12000, 15000, 20000]

export type PaymentReturnOutcome =
  | { kind: 'paid'; paymentMethod: string | null }
  | { kind: 'pending' }
  | { kind: 'stopped'; message: string }
  | { kind: 'aborted' }

type Fetcher = (url: string, init: RequestInit) => Promise<Response>

type Options = {
  fetcher?: Fetcher
  sleep?: (ms: number) => Promise<void>
  delays?: number[]
  signal?: AbortSignal
  onAttempt?: (attempt: number, total: number) => void
}

// Temporary answers worth asking again: payment not yet visible at PayMongo
// (409), or the service waking up / briefly unreachable.
const RETRY_STATUSES = new Set([409, 502, 503, 504])

const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))

export async function confirmReturnedPayment(requestId: number, options: Options = {}): Promise<PaymentReturnOutcome> {
  const fetcher = options.fetcher ?? ((url, init) => fetch(url, init))
  const sleep = options.sleep ?? wait
  const delays = options.delays ?? PAYMENT_RETURN_DELAYS_MS
  const url = `/api/backend/api/requests/${requestId}/payment-result`

  for (let attempt = 0; attempt < delays.length; attempt++) {
    if (delays[attempt] > 0) await sleep(delays[attempt])
    if (options.signal?.aborted) return { kind: 'aborted' }
    options.onAttempt?.(attempt + 1, delays.length)
    let response: Response
    try {
      response = await fetcher(url, { method: 'POST', cache: 'no-store', signal: options.signal })
    } catch {
      if (options.signal?.aborted) return { kind: 'aborted' }
      continue // network failure while a service restarts: ask again
    }
    const data = await response.json().catch(() => null) as
      { paymentStatus?: string; paymentMethod?: string; error?: string } | null
    if (response.ok && data?.paymentStatus === 'Paid')
      return { kind: 'paid', paymentMethod: data.paymentMethod ?? null }
    if (response.ok)
      return { kind: 'stopped', message: 'No online payment is waiting for this request. Check its tracking details.' }
    if (!RETRY_STATUSES.has(response.status))
      return { kind: 'stopped', message: data?.error || `Payment check failed (HTTP ${response.status}).` }
  }
  return { kind: 'pending' }
}
