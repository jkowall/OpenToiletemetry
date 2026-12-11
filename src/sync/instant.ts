/**
 * RFC 3339 instants at full precision (invariant I5 in store.ts).
 *
 * Date.parse keeps milliseconds only, so "00:00:00Z" and "00:00:00.0001Z" become the same
 * number and a raw-string tiebreak then puts the later instant first ('.' sorts before
 * 'Z'). Here an instant is whole seconds since the epoch plus the fractional digits as
 * written, and two instants are compared on fractions padded to the same width.
 */

export interface Instant {
  /** whole seconds since 1970-01-01T00:00:00Z (may be negative) */
  seconds: number
  /** fractional digits as written, without trailing zeros ('' for a whole second) */
  fraction: string
}

const RFC3339_RE =
  /^(\d{4})-(\d{2})-(\d{2})[Tt ](\d{2}):(\d{2}):(\d{2})(?:[.,](\d+))?(?:([Zz])|([+-])(\d{2}):?(\d{2}))$/

const BARE_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/

function stripTrailingZeros(digits: string): string {
  let end = digits.length
  while (end > 0 && digits.charCodeAt(end - 1) === 0x30) end--
  return digits.slice(0, end)
}

/**
 * Parse an RFC 3339 timestamp (which always carries Z or a numeric offset), or a bare
 * date YYYY-MM-DD as midnight UTC. Null for anything else, including a date-time without
 * a zone: the result never depends on the host's time zone.
 */
export function parseInstant(value: unknown): Instant | null {
  if (typeof value !== 'string') return null
  const m = RFC3339_RE.exec(value.trim())
  if (m !== null) {
    const year = Number(m[1])
    const month = Number(m[2])
    const day = Number(m[3])
    const hour = Number(m[4])
    const minute = Number(m[5])
    const second = Number(m[6])
    // A leap second (60) is accepted and counts as the first second of the next minute.
    if (month >= 1 && month <= 12 && day >= 1 && hour <= 23 && minute <= 59 && second <= 60) {
      const d = new Date(0)
      d.setUTCFullYear(year, month - 1, day)
      // The calendar day must exist (no 31st of February rolling over into March).
      if (d.getUTCMonth() === month - 1 && d.getUTCDate() === day) {
        d.setUTCHours(hour, minute, second, 0)
        let seconds = Math.round(d.getTime() / 1000)
        if (m[9] !== undefined) {
          const offset = Number(m[10]) * 3600 + Number(m[11]) * 60
          seconds += m[9] === '-' ? offset : -offset
        }
        if (Number.isFinite(seconds)) return { seconds, fraction: stripTrailingZeros(m[7] ?? '') }
      }
    }
    return null
  }
  // A bare calendar date names no time of day and no zone; it is read as midnight UTC, the
  // same on every host. Nothing else is accepted: a date-time without a zone (or any
  // other text the runtime might parse) would be read in the HOST's time zone, so the
  // same value would name different instants on different machines (release-S9).
  const date = BARE_DATE_RE.exec(value.trim())
  if (date !== null) {
    const year = Number(date[1])
    const month = Number(date[2])
    const day = Number(date[3])
    const d = new Date(0)
    d.setUTCFullYear(year, month - 1, day)
    if (month >= 1 && month <= 12 && d.getUTCMonth() === month - 1 && d.getUTCDate() === day) {
      return { seconds: Math.round(d.getTime() / 1000), fraction: '' }
    }
  }
  return null
}

/** Order two instants: negative when `a` is earlier, 0 when they are the same instant. */
export function compareInstants(a: Instant, b: Instant): number {
  if (a.seconds !== b.seconds) return a.seconds < b.seconds ? -1 : 1
  const width = Math.max(a.fraction.length, b.fraction.length)
  const fa = a.fraction.padEnd(width, '0')
  const fb = b.fraction.padEnd(width, '0')
  return fa < fb ? -1 : fa > fb ? 1 : 0
}

/**
 * Order two timestamps as instants. A value that does not parse sorts after every valid
 * one; two that do not parse compare as equal (the caller breaks the tie).
 */
export function compareTimestamps(a: unknown, b: unknown): number {
  const ia = parseInstant(a)
  const ib = parseInstant(b)
  if (ia === null || ib === null) return ia === ib ? 0 : ia === null ? 1 : -1
  return compareInstants(ia, ib)
}

/** True when both values are the same string, or both parse to the same instant. */
export function sameInstant(a: unknown, b: unknown): boolean {
  if (typeof a !== 'string' || typeof b !== 'string') return false
  if (a === b) return true
  const ia = parseInstant(a)
  const ib = parseInstant(b)
  return ia !== null && ib !== null && compareInstants(ia, ib) === 0
}
