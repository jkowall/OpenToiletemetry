/**
 * Parsing of Throne values. Series values are always strings on the wire; anything that
 * fails its rule (see SERIES_PARSE in contracts/throne.ts) is null, never 0 and never a throw.
 */
import { DECIMAL_RE, SERIES_PARSE, type SeriesParse } from '../contracts/throne.ts'
import type { Buoyancy, SizeClass } from '../contracts/derived.ts'
import { ratioToNumber } from './exact.ts'

export type Parsed<T> = { value: T; reason?: undefined } | { value: null; reason: string }

/** Reason for a nonzero number that the conversion to a double (or to the unit) turns into 0. */
export const UNDERFLOW_REASON = 'value is too small to represent (a nonzero number that converts to zero)'
const NOT_VALID_REASON = 'value is not valid'
const NEGATIVE_REASON = 'value is negative'

/**
 * Trimmed decimal string to a finite number, or the reason it is not one. '' and anything
 * malformed is null. A nonzero significand that converts to zero (underflow, for example
 * '1e-400' or '-1e-400') is null as well: only a written zero is a zero.
 */
export function parseDecimalWithReason(raw: unknown): Parsed<number> {
  if (typeof raw !== 'string') return { value: null, reason: NOT_VALID_REASON }
  const s = raw.trim()
  if (s === '' || !DECIMAL_RE.test(s)) return { value: null, reason: NOT_VALID_REASON }
  const n = Number(s)
  if (!Number.isFinite(n)) return { value: null, reason: NOT_VALID_REASON }
  if (n === 0) {
    const significand = s.split(/[eE]/)[0] ?? ''
    if (/[1-9]/.test(significand)) return { value: null, reason: UNDERFLOW_REASON }
    return { value: 0 }
  }
  return { value: n }
}

/** Trimmed decimal string to a finite number. '' and anything malformed is null. */
export function parseDecimal(raw: unknown): number | null {
  return parseDecimalWithReason(raw).value
}

/** Non-negative safe integer from a string of digits. */
export function parseCount(raw: unknown): number | null {
  if (typeof raw !== 'string') return null
  const s = raw.trim()
  if (!/^\d+$/.test(s)) return null
  const n = Number(s)
  return Number.isSafeInteger(n) ? n : null
}

function parseSecondsWithReason(raw: unknown): Parsed<number> {
  const p = parseDecimalWithReason(raw)
  if (p.value === null) return p
  return p.value < 0 ? { value: null, reason: NEGATIVE_REASON } : p
}

function parseMicrosWithReason(raw: unknown): Parsed<number> {
  const p = parseSecondsWithReason(raw)
  if (p.value === null) return p
  const s = p.value / 1e6
  // a positive duration must not vanish in the unit conversion
  if (p.value > 0 && s === 0) return { value: null, reason: UNDERFLOW_REASON }
  return { value: s }
}

/** Seconds: a non-negative decimal. */
export function parseSeconds(raw: unknown): number | null {
  return parseSecondsWithReason(raw).value
}

/**
 * Microseconds converted to seconds: a non-negative decimal divided by 1e6. A positive
 * value that underflows to 0 in the division is null, never a measured zero.
 */
export function parseMicros(raw: unknown): number | null {
  return parseMicrosWithReason(raw).value
}

/** Lowercase trimmed token, or null when empty or not a string. */
export function parseClassToken(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const s = raw.trim().toLowerCase()
  return s === '' ? null : s
}

/**
 * Colour per docs/METRIC_SPEC.md: accepts '#rrggbb', 'rrggbb' and '#rgb' in any case and
 * returns lowercase '#rrggbb'. Anything else (including a bare 'rgb' without '#') is null.
 */
export function normaliseHex(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const m = /^(?:#?([0-9a-fA-F]{6})|#([0-9a-fA-F]{3}))$/.exec(raw.trim())
  if (m === null) return null
  if (m[1] !== undefined) return `#${m[1].toLowerCase()}`
  const h = (m[2] as string).toLowerCase()
  return `#${h[0]}${h[0]}${h[1]}${h[1]}${h[2]}${h[2]}`
}

// Lookup tables keyed by API tokens are Maps, so tokens such as 'constructor' or
// '__proto__' can never resolve to an inherited Object.prototype member.
const SIZE_MAP: ReadonlyMap<string, SizeClass> = new Map(Object.entries({
  small: 'small',
  s: 'small',
  sm: 'small',
  medium: 'medium',
  m: 'medium',
  med: 'medium',
  large: 'large',
  l: 'large',
  lg: 'large',
} satisfies Record<string, SizeClass>))

const BUOYANCY_MAP: ReadonlyMap<string, Buoyancy> = new Map(Object.entries({
  sinking: 'sinking',
  sink: 'sinking',
  sinks: 'sinking',
  floating: 'floating',
  float: 'floating',
  floats: 'floating',
  mixed: 'mixed',
  mix: 'mixed',
} satisfies Record<string, Buoyancy>))

export function parseSizeClass(raw: unknown): SizeClass | null {
  const t = parseClassToken(raw)
  return t === null ? null : (SIZE_MAP.get(t) ?? null)
}

export function parseBuoyancy(raw: unknown): Buoyancy | null {
  const t = parseClassToken(raw)
  return t === null ? null : (BUOYANCY_MAP.get(t) ?? null)
}

/**
 * Bristol type from a SERIES row (`bss`, `user-input.bss`): a count string for an integer
 * 1..7. Series values are strings on the wire, so a JSON number here is a wire-type
 * violation and is null, like any other value that fails its parse rule.
 */
export function asBristol(raw: unknown): number | null {
  const n = parseCount(raw)
  return n !== null && n >= 1 && n <= 7 ? n : null
}

/** Bristol type from the numeric score field (`scores.bristolStoolScale`): a JSON integer 1..7. */
export function scoreBristol(raw: unknown): number | null {
  return typeof raw === 'number' && Number.isInteger(raw) && raw >= 1 && raw <= 7 ? raw : null
}

/**
 * Decimal series that are physical quantities and so cannot be negative. A negative
 * value is not a measurement: it is null with the reason 'value is negative'.
 */
export const NON_NEGATIVE_SERIES: ReadonlySet<string> = new Set([
  'urine.volume',
  'urine.flow.avg',
  'urine.flow.max',
  'urine.osmolality.max-estimate',
])

/** The parse rule of a series, or undefined for unknown series (own keys only). */
export function seriesRule(series: string): SeriesParse | undefined {
  return Object.hasOwn(SERIES_PARSE, series) ? SERIES_PARSE[series] : undefined
}

/**
 * Parse a numeric series value by its documented rule, with the reason when it fails:
 * 'not a numeric series', 'value is negative', 'value is not valid' or UNDERFLOW_REASON.
 */
export function parseNumericSeriesWithReason(series: string, raw: unknown): Parsed<number> {
  switch (seriesRule(series)) {
    case 'decimal': {
      const p = parseDecimalWithReason(raw)
      if (p.value !== null && p.value < 0 && NON_NEGATIVE_SERIES.has(series)) {
        return { value: null, reason: NEGATIVE_REASON }
      }
      return p
    }
    case 'count': {
      const v = parseCount(raw)
      return v === null ? { value: null, reason: NOT_VALID_REASON } : { value: v }
    }
    case 'micros':
      return parseMicrosWithReason(raw)
    case 'seconds':
      return parseSecondsWithReason(raw)
    default:
      return { value: null, reason: 'not a numeric series' }
  }
}

/**
 * Parse a numeric series value by its documented rule. Returns null for unknown
 * series, non-numeric rules, malformed values and negative physical quantities.
 */
export function parseNumericSeries(series: string, raw: unknown): number | null {
  return parseNumericSeriesWithReason(series, raw).value
}

/** Seconds from the bathroomHabits object: a JSON number (documented) or a decimal string. */
export function habitSeconds(raw: unknown): number | null {
  if (typeof raw === 'number') return Number.isFinite(raw) && raw >= 0 ? raw : null
  return parseSeconds(raw)
}

/**
 * Count from the bathroomHabits object: an integer string, the documented wire type and
 * the same rule as a count series. A JSON number is a wire-type violation and is null, so
 * it can never displace a valid count from the matching series.
 */
export function habitCount(raw: unknown): number | null {
  return parseCount(raw)
}

/** A finite JSON number, else null. */
export function finiteNumber(raw: unknown): number | null {
  return typeof raw === 'number' && Number.isFinite(raw) ? raw : null
}

export function isRecord(raw: unknown): raw is Record<string, unknown> {
  return typeof raw === 'object' && raw !== null && !Array.isArray(raw)
}

/**
 * RFC 3339 date-time with an explicit zone: YYYY-MM-DDTHH:MM:SS[.frac](Z|+hh:mm|-hh:mm).
 * 'T' and 'Z' may be lowercase (RFC 3339 section 5.6). Nothing else is accepted: no
 * zone-less forms (they would depend on the host time zone), no date-only forms, no
 * legacy Date.parse formats.
 */
const RFC3339_RE =
  /^(\d{4})-(\d{2})-(\d{2})[Tt](\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?(?:([Zz])|([+-])(\d{2}):(\d{2}))$/

const DAYS_IN_MONTH = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31] as const

function isLeapYear(y: number): boolean {
  return (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0
}

/**
 * An instant at full wire precision. `ms` is the whole millisecond (floor) and `sub` holds
 * the fractional digits beyond the millisecond with trailing zeros removed ('' when there
 * are none), so two instants are equal exactly when all parts are equal, however many
 * digits the wire carried and whatever offset it was written with.
 *
 * A leap second (`:60`) has no place on the millisecond scale, so it is kept explicitly:
 * `leap` is true, `ms` is the LAST millisecond of second :59 (which is what calendar
 * placement and emitted timestamps use), and `sub` holds every fractional digit of the
 * leap second itself (trailing zeros removed). It orders after every ordinary reading of
 * second :59, however many nines that reading carries, and before the next minute.
 */
export interface Instant {
  ms: number
  sub: string
  leap?: true
}

/**
 * The instant of an RFC 3339 timestamp, or a reason. Computed with integer calendar
 * arithmetic, so the result never depends on the process time zone or locale. No
 * fractional digit is dropped: digits beyond milliseconds go to `sub`. A leap second
 * (:60) is accepted and kept as the instant it denotes: after every reading of second
 * :59, ordered by its own fraction, before the next minute (see Instant).
 */
export function parseInstantWithReason(raw: unknown): Parsed<Instant> {
  if (typeof raw !== 'string') return { value: null, reason: 'timestamp is not a string' }
  const s = raw.trim()
  if (s === '') return { value: null, reason: 'timestamp is empty' }
  const m = RFC3339_RE.exec(s)
  if (m === null) {
    return { value: null, reason: 'timestamp is not RFC 3339 with an explicit offset or Z' }
  }
  const year = Number(m[1])
  const month = Number(m[2])
  const day = Number(m[3])
  const hour = Number(m[4])
  const minute = Number(m[5])
  const second = Number(m[6])
  const frac = m[7] ?? ''
  if (month < 1 || month > 12) return { value: null, reason: 'timestamp month is out of range' }
  const dim = month === 2 && isLeapYear(year) ? 29 : (DAYS_IN_MONTH[month - 1] as number)
  if (day < 1 || day > dim) return { value: null, reason: 'timestamp day is out of range' }
  if (hour > 23 || minute > 59 || second > 60) {
    return { value: null, reason: 'timestamp time of day is out of range' }
  }
  let offsetMin = 0
  if (m[8] === undefined) {
    const oh = Number(m[10])
    const om = Number(m[11])
    if (oh > 23 || om > 59) return { value: null, reason: 'timestamp offset is out of range' }
    offsetMin = (m[9] === '-' ? -1 : 1) * (oh * 60 + om)
  }
  const leap = second === 60
  const ms = leap ? 999 : Number(frac.slice(0, 3).padEnd(3, '0'))
  const sub = (leap ? frac : frac.slice(3)).replace(/0+$/, '')
  const sec = leap ? 59 : second
  const d = new Date(0)
  // setUTCFullYear avoids the Date.UTC remap of years 0..99 to 1900..1999
  d.setUTCFullYear(year, month - 1, day)
  d.setUTCHours(hour, minute, sec, ms)
  const out = d.getTime() - offsetMin * 60_000
  if (!Number.isFinite(out)) return { value: null, reason: 'timestamp is out of range' }
  return { value: leap ? { ms: out, sub, leap: true } : { ms: out, sub } }
}

/** The instant of an RFC 3339 timestamp at full wire precision, or null. */
export function parseInstant(raw: unknown): Instant | null {
  return parseInstantWithReason(raw).value
}

/**
 * Order of two instants at full precision: negative, zero or positive. Within one
 * millisecond an ordinary reading comes before a leap-second reading; two readings of the
 * same kind are ordered by their digit strings, which carry no trailing zeros, so their
 * lexicographic order is their numeric order.
 */
export function compareInstants(a: Instant, b: Instant): number {
  if (a.ms !== b.ms) return a.ms < b.ms ? -1 : 1
  const la = a.leap === true
  if (la !== (b.leap === true)) return la ? 1 : -1
  return a.sub < b.sub ? -1 : a.sub > b.sub ? 1 : 0
}

/**
 * a minus b as an exact fraction of a millisecond, `num / den`, or null when either
 * instant is not finite. The digit strings are aligned and subtracted as integers, so no
 * digit is lost however many the wire carried.
 *
 * Elapsed time around a leap second: the millisecond scale has no room for the 61st
 * second, so against an ordinary instant a leap-second reading counts as the END of
 * second :59 (the start of the next minute); two readings inside the same leap second
 * differ by the difference of their fractions. The result is never negative for
 * a >= b in the order of compareInstants.
 */
function diffFraction(a: Instant, b: Instant): { num: bigint; den: bigint } | null {
  if (!Number.isFinite(a.ms) || !Number.isFinite(b.ms)) return null
  const la = a.leap === true
  const lb = b.leap === true
  if (!la && !lb && a.sub === '' && b.sub === '' && Number.isSafeInteger(a.ms) && Number.isSafeInteger(b.ms)) {
    return { num: BigInt(a.ms) - BigInt(b.ms), den: 1n }
  }
  // each side as whole milliseconds plus a digit string worth `unit` milliseconds
  const bothLeap = la && lb
  const part = (i: Instant, leap: boolean): { whole: number; digits: string; unit: bigint } =>
    !leap
      ? { whole: i.ms, digits: i.sub, unit: 1n }
      : bothLeap
        ? { whole: i.ms, digits: i.sub, unit: 1000n }
        : { whole: i.ms + 1, digits: '', unit: 1n }
  const pa = part(a, la)
  const pb = part(b, lb)
  if (!Number.isSafeInteger(pa.whole) || !Number.isSafeInteger(pb.whole)) {
    // a caller passed fractional milliseconds as a number: no digits to align
    return { num: BigInt(Math.round((pa.whole - pb.whole) * 1e6)), den: 1_000_000n }
  }
  const len = Math.max(pa.digits.length, pb.digits.length)
  const den = 10n ** BigInt(len)
  const side = (p: { whole: number; digits: string; unit: bigint }): bigint =>
    BigInt(p.whole) * den + p.unit * BigInt(p.digits.padEnd(len, '0') || '0')
  return { num: side(pa) - side(pb), den }
}

/**
 * (a minus b) / perMs: the elapsed time in the unit that is `perMs` milliseconds long
 * (1 for milliseconds, 1000 for seconds, 3600000 for hours), rounded once from the exact
 * difference. NaN when either instant is not finite.
 */
export function instantDiff(a: Instant, b: Instant, perMs = 1): number {
  const f = diffFraction(a, b)
  if (f === null || !Number.isSafeInteger(perMs) || perMs <= 0) return Number.NaN
  return ratioToNumber(f.num, f.den * BigInt(perMs))
}

/** a minus b in milliseconds, including the digits below the millisecond (rounded once). */
export function instantDiffMs(a: Instant, b: Instant): number {
  return instantDiff(a, b, 1)
}

/** Reason for a positive elapsed time that is below the smallest representable number. */
export const ELAPSED_UNDERFLOW_REASON =
  'the elapsed time is too small to represent (a nonzero duration that converts to zero)'

/**
 * `later` minus `earlier` in seconds, rounded once from the exact difference, or the
 * reason it is not a number: a difference that is not zero but converts to zero is not a
 * measured zero.
 */
export function elapsedSeconds(later: Instant, earlier: Instant): Parsed<number> {
  const f = diffFraction(later, earlier)
  if (f === null) return { value: null, reason: 'timestamp is out of range' }
  const s = ratioToNumber(f.num, f.den * 1000n)
  if (!Number.isFinite(s)) return { value: null, reason: 'the elapsed time is not a finite number' }
  if (s === 0 && f.num !== 0n) return { value: null, reason: ELAPSED_UNDERFLOW_REASON }
  return { value: s }
}

/**
 * true when `later` minus `earlier` is strictly more than `limitMs`, decided on the exact
 * difference: exactly the limit is not more, the limit and a microsecond is.
 */
export function instantGapExceeds(later: Instant, earlier: Instant, limitMs: number): boolean {
  if (later.leap !== true && earlier.leap !== true && later.sub === '' && earlier.sub === '') {
    return later.ms - earlier.ms > limitMs
  }
  const f = diffFraction(later, earlier)
  if (f === null || !Number.isSafeInteger(limitMs)) return later.ms - earlier.ms > limitMs
  return f.num > BigInt(limitMs) * f.den
}

/**
 * Milliseconds since epoch for an RFC 3339 timestamp, or a reason (see
 * parseInstantWithReason). Digits beyond milliseconds are dropped here: use this for
 * calendar placement and windows, and parseInstant wherever two timestamps are ordered or
 * tested for equality.
 */
export function parseTimeWithReason(raw: unknown): Parsed<number> {
  const p = parseInstantWithReason(raw)
  return p.value === null ? p : { value: p.value.ms }
}

/** Milliseconds since epoch for an RFC 3339 timestamp, or null (see parseTimeWithReason). */
export function parseTime(raw: unknown): number | null {
  return parseTimeWithReason(raw).value
}
