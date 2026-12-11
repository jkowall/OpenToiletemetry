/**
 * Apple Health date handling. Export timestamps look like
 * '2024-03-09 23:15:42 -0500': local wall time plus the numeric offset in force at the
 * source. We keep both the UTC instant and the local calendar day ("source day").
 */

export interface AppleDate {
  /** UTC instant in milliseconds */
  ms: number
  /** RFC 3339 UTC with second precision, e.g. '2024-03-10T04:15:42Z' */
  iso: string
  /** local calendar day at the source, 'YYYY-MM-DD' */
  localDay: string
  /** offset east of UTC in minutes (-300 for '-0500') */
  offsetMin: number
}

const APPLE_DATE = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2}) ([+-])(\d{2})(\d{2})$/

/** Format epoch milliseconds as RFC 3339 UTC without fractional seconds. */
export function toRfc3339(ms: number): string {
  return new Date(ms).toISOString().replace('.000Z', 'Z')
}

/** Parse an Apple Health timestamp. Returns null for anything malformed or out of range. */
export function parseAppleDate(input: string | undefined): AppleDate | null {
  if (typeof input !== 'string') return null
  const m = APPLE_DATE.exec(input.trim())
  if (!m) return null
  const [year, month, day, hour, minute, second, oh, om] = [m[1], m[2], m[3], m[4], m[5], m[6], m[8], m[9]].map(Number) as [
    number, number, number, number, number, number, number, number,
  ]
  if (month < 1 || month > 12 || day < 1 || hour > 23 || minute > 59 || second > 59 || om > 59 || oh > 23) return null
  const wall = Date.UTC(year, month - 1, day, hour, minute, second)
  // Reject impossible calendar days such as 02-30, which Date.UTC silently rolls over.
  if (new Date(wall).getUTCDate() !== day) return null
  const offsetMin = (m[7] === '-' ? -1 : 1) * (oh * 60 + om)
  const ms = wall - offsetMin * 60_000
  return { ms, iso: toRfc3339(ms), localDay: `${m[1]}-${m[2]}-${m[3]}`, offsetMin }
}

/** UTC instant of local midnight for a source day at a given offset. */
export function localMidnightMs(localDay: string, offsetMin: number): number {
  const [y, mo, d] = localDay.split('-').map(Number) as [number, number, number]
  return Date.UTC(y, mo - 1, d) - offsetMin * 60_000
}

export const DAY_MS = 86_400_000
