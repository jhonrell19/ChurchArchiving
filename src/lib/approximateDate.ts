// Same rule as church_backend/walk_in.py approximate_date (server is authoritative).
/** YYYY, YYYY-MM or YYYY-MM-DD, not in the future, from 1850 (same rule as the server). */
export function isValidApproximateDate(value: string, today: string) {
  const match = /^(\d{4})(?:-(\d{2})(?:-(\d{2}))?)?$/.exec(value.trim())
  if (!match) return false
  const [, y, m, d] = match
  const year = Number(y), month = m ? Number(m) : 1, day = d ? Number(d) : 1
  if (year < 1850 || month < 1 || month > 12) return false
  const probe = new Date(Date.UTC(year, month - 1, day))
  if (probe.getUTCMonth() !== month - 1 || probe.getUTCDate() !== day) return false
  const earliest = `${y}-${m ?? '01'}-${d ?? '01'}`
  return earliest <= today
}
