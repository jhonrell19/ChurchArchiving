/** Full date and time in Philippine time, e.g. "Monday, December 21, 2026 at 3:15 PM".
 * Flask stores UTC timestamps without a zone; those are read as UTC, not browser time. */
export function formatFullDate(value: string | number | Date | null | undefined): string {
  if (value === null || value === undefined || value === '') return 'date not recorded'
  const raw = typeof value === 'string' && !/(?:Z|[+-]\d{2}:?\d{2})$/i.test(value) ? value + 'Z' : value
  const date = raw instanceof Date ? raw : new Date(raw)
  if (Number.isNaN(date.getTime())) return 'date not recorded'
  return date.toLocaleString('en-US', {
    timeZone: 'Asia/Manila', weekday: 'long', year: 'numeric', month: 'long', day: 'numeric',
    hour: 'numeric', minute: '2-digit',
  })
}

/** Full date only, e.g. "December 21, 2026". */
export function formatFullDay(value: string | null | undefined): string {
  if (!value) return ''
  const raw = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(value) ? value : value + 'Z'
  const date = new Date(raw)
  if (Number.isNaN(date.getTime())) return ''
  return date.toLocaleDateString('en-US', { timeZone: 'Asia/Manila', year: 'numeric', month: 'long', day: 'numeric' })
}
