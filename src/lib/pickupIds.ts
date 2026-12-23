/** Government IDs accepted at certificate pickup. Must match ACCEPTED_IDS in
 * church_backend/recipient_verification.py (the server re-checks every value). */
export const PICKUP_ID_TYPES = [
  'PhilID / ePhilID (National ID)',
  'Philippine Passport',
  "Driver's License (LTO)",
  'UMID',
  'SSS ID',
  'PRC ID',
  'Postal ID',
  "Voter's ID / Certification",
  'Senior Citizen ID',
  'PWD ID',
] as const

/** Letters and digits only, 4–30 characters, as the server normalizes it. */
export function normalizeIdNumber(value: string): string {
  const cleaned = value.toUpperCase().replace(/[^A-Z0-9]/g, '')
  return cleaned.length >= 4 && cleaned.length <= 30 ? cleaned : ''
}
