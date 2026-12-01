/** Extra parishioner details asked at registration (evaluator revision: "need more details").
 * Pure functions only, so the same rules run in the browser and on the server.
 */

export const SEX_OPTIONS = ['Male', 'Female'] as const
export const CIVIL_STATUS_OPTIONS = ['Single', 'Married', 'Widowed', 'Separated', 'Annulled'] as const
export const MIN_ACCOUNT_AGE = 13
export const MAX_AGE = 120

export type MemberDetails = {
  birthDate: string
  sex: string
  civilStatus: string
  addressLine: string
  barangay: string
  municipality: string
  province: string
}

export const EMPTY_MEMBER_DETAILS: MemberDetails = {
  birthDate: '', sex: '', civilStatus: '', addressLine: '',
  barangay: '', municipality: 'Maragondon', province: 'Cavite',
}

// Letters (any language), digits, spaces and common address punctuation.
const ADDRESS_RE = /^[\p{L}\p{M}\d .,'’#/()\-]+$/u

export const sanitizeAddress = (value: string): string =>
  value.replace(/[^\p{L}\p{M}\d .,'’#/()\-]/gu, '')

const clean = (value: unknown): string =>
  typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : ''

function manilaToday(now: Date): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Manila', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(now)
  const get = (type: string) => parts.find(part => part.type === type)?.value || ''
  return `${get('year')}-${get('month')}-${get('day')}`
}

/** Whole years between an ISO birth date and an ISO "today". */
export function ageOn(birthDate: string, today: string): number {
  const [by, bm, bd] = birthDate.split('-').map(Number)
  const [ty, tm, td] = today.split('-').map(Number)
  return ty - by - (tm < bm || (tm === bm && td < bd) ? 1 : 0)
}

/** Latest birth date allowed (account holder must be at least MIN_ACCOUNT_AGE). */
export function latestBirthDate(now = new Date()): string {
  const today = manilaToday(now)
  const [y, m, d] = today.split('-')
  return `${Number(y) - MIN_ACCOUNT_AGE}-${m}-${d}`
}

export function earliestBirthDate(now = new Date()): string {
  const today = manilaToday(now)
  return `${Number(today.slice(0, 4)) - MAX_AGE}-01-01`
}

/** Validates and normalizes the details. Returns either clean values or one readable error per field. */
export function validateMemberDetails(input: unknown, now = new Date()):
  { ok: true; value: MemberDetails } | { ok: false; errors: Partial<Record<keyof MemberDetails, string>> } {
  const raw = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>
  const value: MemberDetails = {
    birthDate: clean(raw.birthDate),
    sex: clean(raw.sex),
    civilStatus: clean(raw.civilStatus),
    addressLine: clean(raw.addressLine),
    barangay: clean(raw.barangay),
    municipality: clean(raw.municipality),
    province: clean(raw.province),
  }
  const errors: Partial<Record<keyof MemberDetails, string>> = {}
  const today = manilaToday(now)

  if (!/^\d{4}-\d{2}-\d{2}$/.test(value.birthDate)) {
    errors.birthDate = 'Enter your birth date.'
  } else {
    const date = new Date(value.birthDate + 'T00:00:00Z')
    if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value.birthDate) {
      errors.birthDate = 'Enter a real calendar date.'
    } else if (value.birthDate > today) {
      errors.birthDate = 'Birth date cannot be in the future.'
    } else {
      const age = ageOn(value.birthDate, today)
      if (age < MIN_ACCOUNT_AGE) errors.birthDate = `Account holders must be at least ${MIN_ACCOUNT_AGE}. A parent or guardian can request for a child.`
      else if (age > MAX_AGE) errors.birthDate = 'Check the birth year.'
    }
  }
  if (!(SEX_OPTIONS as readonly string[]).includes(value.sex)) errors.sex = 'Choose Male or Female.'
  if (!(CIVIL_STATUS_OPTIONS as readonly string[]).includes(value.civilStatus)) errors.civilStatus = 'Choose your civil status.'

  const place = (key: 'addressLine' | 'barangay' | 'municipality' | 'province', label: string, min: number, max: number) => {
    const text = value[key]
    if (!text) errors[key] = `Enter your ${label}.`
    else if (text.length < min || text.length > max) errors[key] = `${label[0].toUpperCase() + label.slice(1)} must be ${min}–${max} characters.`
    else if (!ADDRESS_RE.test(text) || !/\p{L}|\d/u.test(text)) errors[key] = `${label[0].toUpperCase() + label.slice(1)} has characters that are not allowed.`
  }
  place('addressLine', 'house number and street', 3, 120)
  place('barangay', 'barangay', 2, 80)
  place('municipality', 'municipality or city', 2, 80)
  place('province', 'province', 2, 80)

  return Object.keys(errors).length ? { ok: false, errors } : { ok: true, value }
}

export function firstDetailError(errors: Partial<Record<keyof MemberDetails, string>>): string {
  return Object.values(errors)[0] || 'Please check your details.'
}
