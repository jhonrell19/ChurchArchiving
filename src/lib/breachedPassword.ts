import { createHash } from 'node:crypto'

/** Have I Been Pwned "range" check (k-anonymity): only the first 5 characters of
 * the password's SHA-1 leave the server, never the password or its full hash.
 * Returns true if the password appears in known breaches, false if not, and
 * null when the service can't be reached (the caller then allows the password).
 */
export async function passwordIsBreached(password: string, fetcher: typeof fetch = fetch): Promise<boolean | null> {
  if (process.env.PASSWORD_BREACH_CHECK === 'disabled') return null
  const digest = createHash('sha1').update(password, 'utf8').digest('hex').toUpperCase()
  const prefix = digest.slice(0, 5)
  const suffix = digest.slice(5)
  try {
    const response = await fetcher(`https://api.pwnedpasswords.com/range/${prefix}`, {
      headers: { 'Add-Padding': 'true', 'User-Agent': 'SmartParishSystem' },
      signal: AbortSignal.timeout(3000),
      cache: 'no-store',
    })
    if (!response.ok) return null
    const body = await response.text()
    return body.split('\n').some(line => {
      const [hashSuffix, count] = line.trim().split(':')
      return hashSuffix === suffix && Number(count) > 0
    })
  } catch {
    return null
  }
}

export const BREACHED_MESSAGE =
  'This password has appeared in a data breach elsewhere, so attackers may try it. Please choose a different one.'
