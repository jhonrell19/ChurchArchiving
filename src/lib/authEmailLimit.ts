import { createHash } from 'node:crypto'

/** Limits account emails (verification, password reset) sent from public forms.
 * Stops someone using the registration or resend form to flood one person's
 * inbox, or to use up the parish Gmail's daily sending limit.
 * In-memory for one server process (the free plan runs one); a restart resets it.
 */
const PER_ADDRESS_PER_DAY = 5
const ALL_ADDRESSES_PER_HOUR = 60
const DAY_MS = 24 * 60 * 60 * 1000
const HOUR_MS = 60 * 60 * 1000

const perAddress = new Map<string, number[]>()
let recent: number[] = []

const keyOf = (email: string) => createHash('sha256').update(email.trim().toLowerCase()).digest('hex')

/** Returns true and records the send if allowed; false if a limit is reached. */
export function authEmailAllowed(email: string, now = Date.now()): boolean {
  recent = recent.filter(t => now - t < HOUR_MS)
  const key = keyOf(email)
  const sent = (perAddress.get(key) || []).filter(t => now - t < DAY_MS)
  if (sent.length >= PER_ADDRESS_PER_DAY || recent.length >= ALL_ADDRESSES_PER_HOUR) {
    perAddress.set(key, sent)
    return false
  }
  sent.push(now)
  recent.push(now)
  perAddress.set(key, sent)
  if (perAddress.size > 5000) {
    for (const [k, times] of perAddress) if (!times.some(t => now - t < DAY_MS)) perAddress.delete(k)
  }
  return true
}

export function resetAuthEmailLimitForTests() {
  perAddress.clear()
  recent = []
}
