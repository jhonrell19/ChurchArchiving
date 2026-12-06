import { createHash } from 'node:crypto'

const WINDOW_MS = 15 * 60 * 1000
const MAX_FAILURES = 6
// Defense-in-depth for one Node.js process. Production must ALSO rate-limit
// at the trusted reverse proxy, since this map is neither shared nor durable.
const attempts = new Map<string, { count: number; until: number }>()

const keyOf = (email: string) => createHash('sha256').update(email).digest('hex')

export function loginAllowed(email: string) {
  const key = keyOf(email)
  const entry = attempts.get(key)
  if (!entry) return true
  if (entry.until <= Date.now()) { attempts.delete(key); return true }
  return entry.count < MAX_FAILURES
}

export function loginFailed(email: string) {
  const key = keyOf(email)
  const entry = attempts.get(key)
  if (!entry || entry.until <= Date.now()) attempts.set(key, { count: 1, until: Date.now() + WINDOW_MS })
  else entry.count++
  if (attempts.size > 10000) {
    for (const [k, v] of attempts) if (v.until <= Date.now()) attempts.delete(k)
  }
}

export function loginSucceeded(email: string) { attempts.delete(keyOf(email)) }

// Staff authenticator codes: a fresh password sign-in starts a new 5-try
// challenge, so the limit must also hold per ACCOUNT across challenges.
const MFA_MAX_FAILURES = 10
const mfaKey = (userId: number) => createHash('sha256').update('mfa:' + userId).digest('hex')

export function mfaAllowed(userId: number) {
  const entry = attempts.get(mfaKey(userId))
  if (!entry) return true
  if (entry.until <= Date.now()) { attempts.delete(mfaKey(userId)); return true }
  return entry.count < MFA_MAX_FAILURES
}

export function mfaFailed(userId: number) {
  const key = mfaKey(userId)
  const entry = attempts.get(key)
  if (!entry || entry.until <= Date.now()) attempts.set(key, { count: 1, until: Date.now() + WINDOW_MS })
  else entry.count++
}

export function mfaSucceeded(userId: number) { attempts.delete(mfaKey(userId)) }
