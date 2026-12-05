import { parsePhoneNumberFromString, type CountryCode } from 'libphonenumber-js/max'

export const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
export const PH_PHONE_RE = /^09\d{9}$/
export const NAME_RE = /^[\p{L}\p{M} .'’\-]{2,80}$/u

export function normalizeEmail(value: unknown) {
  return typeof value === 'string'
    ? value.trim().toLowerCase()
    : ''
}

export function normalizePhone(value: unknown) {
  if (typeof value !== 'string') return ''

  let phone = value
    .trim()
    .replace(/[\s()\-]/g, '')

  if (phone.startsWith('+63')) {
    phone = `0${phone.slice(3)}`
  } else if (phone.startsWith('63') && phone.length === 12) {
    phone = `0${phone.slice(2)}`
  }

  return phone
}


export function toE164PhilippinePhone(value: unknown) {
  const phone = normalizePhone(value)

  if (!PH_PHONE_RE.test(phone)) return ''

  return `+63${phone.slice(1)}`
}

export const PARISHIONER_PASSWORD_MIN = 10

// Most-used passwords and parish-specific guesses; the server also checks known breaches.
const COMMON_PASSWORDS = new Set([
  'password', 'password1', 'password12', 'password123', 'password1234', 'passw0rd', 'qwerty', 'qwerty123',
  'qwertyuiop', 'qwerty12345', '123456', '1234567', '12345678', '123456789', '1234567890', '0123456789',
  '111111', '000000', 'abc123', 'abcdef', 'abcdefg', 'abcd1234', 'iloveyou', 'iloveyou1', 'iloveyou123',
  'welcome', 'welcome1', 'welcome123', 'admin', 'admin123', 'letmein', 'monkey', 'dragon', 'sunshine',
  'princess', 'football', 'baseball', 'basketball', 'superman', 'batman', 'trustno1', 'starwars',
  'iglesia', 'iglesia123', 'parish', 'parish123', 'church', 'church123', 'maragondon', 'maragondon123',
  'cavite', 'cavite123', 'jesus', 'jesus123', 'jesuschrist', 'godisgood', 'godisgood1', 'blessed',
  'blessed123', 'philippines', 'pilipinas', 'mahalkita', 'mahalkoikaw', 'smartparish', 'ifimaragondon',
])

/** Parishioner passwords: long enough and not guessable, without symbol rules
 * (NIST SP 800-63B). Returns what is still needed, in plain words. */
export function validatePassword(password: string, context: { email?: string; names?: string[] } = {}) {
  const errors: string[] = []
  const value = typeof password === 'string' ? password : ''
  const lower = value.toLowerCase()
  if (value.length < PARISHIONER_PASSWORD_MIN) errors.push(`at least ${PARISHIONER_PASSWORD_MIN} characters`)
  if (value.length > 128) errors.push('at most 128 characters')
  if (value && /^(.)\1+$/.test(value)) errors.push('more than one repeated character')
  const compact = lower.replace(/[^a-z0-9]/g, '')
  if (value && (COMMON_PASSWORDS.has(lower) || COMMON_PASSWORDS.has(compact) || /^(0123456789|1234567890|9876543210)+$/.test(compact)))
    errors.push('to be less common (it is one of the most-used passwords)')
  const personal = [context.email?.split('@')[0], ...(context.names || [])]
    .map(part => (part || '').toLowerCase().replace(/[^a-z0-9]/g, ''))
    .filter(part => part.length >= 4)
  if (value && personal.some(part => compact.includes(part))) errors.push('not to contain your name or email')
  return errors
}

/** Staff, Burial Admin and Super Admin keep the stricter rule (they also use MFA). */
export function validateStaffPassword(password: string) {
  const errors: string[] = []
  if (password.length < 12) errors.push('at least 12 characters')
  if (!/[A-Z]/.test(password)) errors.push('one uppercase letter')
  if (!/[a-z]/.test(password)) errors.push('one lowercase letter')
  if (!/\d/.test(password)) errors.push('one number')
  if (!/[^A-Za-z0-9]/.test(password)) errors.push('one symbol')
  return errors
}

export function cleanName(value: unknown) {
  return typeof value === 'string'
    ? value.trim().replace(/\s+/g, ' ')
    : ''
}

// Numbers are stored as E.164 for new registrations. libphonenumber-js/max
// validates country-specific number patterns, not simply character count.
// IMPORTANT: a valid pattern does not prove number ownership or reachability.
export function validateInternationalPhone(value: unknown, country: unknown) {
  if (typeof value !== 'string' || typeof country !== 'string') return ''
  const raw = value.trim()
  const code = country.toUpperCase()
  if (!/^[A-Z]{2}$/.test(code) || !raw || raw.length > 40) return ''
  try {
    const parsed = parsePhoneNumberFromString(raw, code as CountryCode)
    if (!parsed || !parsed.isValid() || !parsed.country) return ''
    if (parsed.country !== code) return ''
    // Enforce mobile for PH, where the parish needs a reachable mobile contact.
    if (code === 'PH' && parsed.getType() !== 'MOBILE') return ''
    return parsed.number
  } catch {
    return ''
  }
}
