/**
 * Local calendar maths. All wall-clock conversion goes through Intl.DateTimeFormat for
 * the configured IANA zone, so DST is handled by the platform's tz database, never by
 * fixed offsets. Formatters are cached per zone.
 *
 * Local days are 'YYYY-MM-DD' strings; day arithmetic on them is pure calendar
 * arithmetic (done in UTC, where every day has 24 hours).
 */

const formatters = new Map<string, Intl.DateTimeFormat>()

function formatterFor(timeZone: string): Intl.DateTimeFormat {
  let f = formatters.get(timeZone)
  if (f === undefined) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    })
    formatters.set(timeZone, f)
  }
  return f
}

export function isValidTimeZone(tz: unknown): tz is string {
  if (typeof tz !== 'string' || tz === '') return false
  try {
    formatterFor(tz)
    return true
  } catch {
    return false
  }
}

export interface LocalParts {
  year: number
  month: number
  day: number
  hour: number
  minute: number
  second: number
}

/** Wall-clock parts of an instant in a zone (zone must be valid). */
export function localParts(ms: number, timeZone: string): LocalParts {
  const out: LocalParts = { year: 1970, month: 1, day: 1, hour: 0, minute: 0, second: 0 }
  for (const p of formatterFor(timeZone).formatToParts(ms)) {
    switch (p.type) {
      case 'year':
        out.year = Number(p.value)
        break
      case 'month':
        out.month = Number(p.value)
        break
      case 'day':
        out.day = Number(p.value)
        break
      case 'hour':
        out.hour = Number(p.value) % 24
        break
      case 'minute':
        out.minute = Number(p.value)
        break
      case 'second':
        out.second = Number(p.value)
        break
    }
  }
  return out
}

function pad(n: number, w = 2): string {
  return String(n).padStart(w, '0')
}

export function formatDay(year: number, month: number, day: number): string {
  return `${pad(year, 4)}-${pad(month)}-${pad(day)}`
}

/** 'YYYY-MM-DD' of an instant in a zone. */
export function localDayOf(ms: number, timeZone: string): string {
  const p = localParts(ms, timeZone)
  return formatDay(p.year, p.month, p.day)
}

/** Local clock time as fractional hours, 0 <= h < 24. */
export function localHourOf(ms: number, timeZone: string): number {
  const p = localParts(ms, timeZone)
  const subSecond = (((ms % 1000) + 1000) % 1000) / 1000
  return p.hour + p.minute / 60 + (p.second + subSecond) / 3600
}

/** Local minute of day (0..1439) of an instant, from integer clock parts. */
export function localMinuteOf(ms: number, timeZone: string): number {
  const p = localParts(ms, timeZone)
  return p.hour * 60 + p.minute
}

/** UTC midnight of a 'YYYY-MM-DD' day. setUTCFullYear keeps years 0..99 literal (Date.UTC maps them to 19xx). */
function dayToUtcMs(day: string): number {
  const [y, m, d] = day.split('-').map(Number)
  const dt = new Date(0)
  dt.setUTCFullYear(y ?? 1970, (m ?? 1) - 1, d ?? 1)
  return dt.getTime()
}

/** Calendar arithmetic on a local day. */
export function addDays(day: string, n: number): string {
  const dt = new Date(dayToUtcMs(day) + n * 86_400_000)
  return formatDay(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate())
}

/** Whole days from a to b (b - a). */
export function dayDiff(a: string, b: string): number {
  return Math.round((dayToUtcMs(b) - dayToUtcMs(a)) / 86_400_000)
}

/** Offset of the zone from UTC at an instant, in ms (local minus UTC). */
function zoneOffsetMs(ms: number, timeZone: string): number {
  const p = localParts(ms, timeZone)
  const dt = new Date(0)
  dt.setUTCFullYear(p.year, p.month - 1, p.day)
  dt.setUTCHours(p.hour, p.minute, p.second, 0)
  return dt.getTime() - Math.floor(ms / 1000) * 1000
}

const DAY_MS = 86_400_000

/**
 * The instant at which the wall clock in `timeZone` reads `minutes` past midnight on
 * `day`, with the same disambiguation as Temporal's 'compatible' option:
 *  - a wall time that exists once maps to that instant;
 *  - a repeated wall time (fall-back overlap) maps to the EARLIER of its two instants;
 *  - a skipped wall time (spring-forward gap) is shifted FORWARD by the length of the
 *    gap, i.e. read with the offset in force before the jump. In America/New_York on
 *    2026-03-08, 02:00 maps to 03:00 EDT, 02:15 to 03:15 EDT and 02:30 to 03:30 EDT.
 * Assumes at most one offset change within a day either side of the wall time.
 */
export function zonedTimeToUtc(day: string, minutes: number, timeZone: string): number {
  const w = resolveWallTime(day, minutes, timeZone)
  if (w.kind === 'unique') return w.t
  if (w.kind === 'repeated') return w.first
  // the wall time does not exist (gap): read it with the offset in force before the jump
  return w.shifted
}

/**
 * How a wall-clock time on a local day maps to instants:
 *  - 'unique'  : the wall time occurs once, at `t`;
 *  - 'repeated': it occurs twice (fall-back overlap), at `first` and again at `second`;
 *  - 'skipped' : it never occurs (spring-forward gap). `transition` is the instant of the
 *    clock change itself: the first instant at which the wall clock reads a time later
 *    than the skipped one. `shifted` is the Temporal 'compatible' reading (the wall time
 *    taken with the offset in force before the jump), which lies after the transition.
 * Assumes at most one offset change within a day either side of the wall time.
 */
export type WallTime =
  | { kind: 'unique'; t: number }
  | { kind: 'repeated'; first: number; second: number }
  | { kind: 'skipped'; transition: number; shifted: number }

export function resolveWallTime(day: string, minutes: number, timeZone: string): WallTime {
  const wall = dayToUtcMs(day) + minutes * 60_000
  const offBefore = zoneOffsetMs(wall - DAY_MS, timeZone)
  const offAfter = zoneOffsetMs(wall + DAY_MS, timeZone)
  const tBefore = wall - offBefore
  const tAfter = wall - offAfter
  const okBefore = zoneOffsetMs(tBefore, timeZone) === offBefore
  const okAfter = zoneOffsetMs(tAfter, timeZone) === offAfter
  if (okBefore && okAfter) {
    if (tBefore === tAfter) return { kind: 'unique', t: tBefore }
    return { kind: 'repeated', first: Math.min(tBefore, tAfter), second: Math.max(tBefore, tAfter) }
  }
  if (okBefore) return { kind: 'unique', t: tBefore }
  if (okAfter) return { kind: 'unique', t: tAfter }
  // Gap. Read with the new offset the wall time lands before the jump, read with the old
  // offset it lands after it: the jump is the first instant between the two readings at
  // which the offset is no longer the old one. Offsets are whole seconds, so bisect on
  // seconds.
  let lo = Math.min(tBefore, tAfter)
  let hi = Math.max(tBefore, tAfter)
  const offLo = zoneOffsetMs(lo, timeZone)
  while (hi - lo > 1000) {
    const mid = lo + Math.floor((hi - lo) / 2000) * 1000
    if (zoneOffsetMs(mid, timeZone) === offLo) lo = mid
    else hi = mid
  }
  return { kind: 'skipped', transition: hi, shifted: tBefore }
}

/** 'HH:MM' to minutes after midnight, or null. */
export function parseClock(raw: unknown): number | null {
  if (typeof raw !== 'string') return null
  const m = /^(\d{1,2}):(\d{2})$/.exec(raw.trim())
  if (m === null) return null
  const h = Number(m[1])
  const min = Number(m[2])
  if (h > 23 || min > 59) return null
  return h * 60 + min
}

/** Whether a local minute-of-day lies in [start, end), wrapping past midnight when start > end. */
export function inClockWindow(minuteOfDay: number, startMin: number, endMin: number): boolean {
  if (startMin === endMin) return false
  if (startMin < endMin) return minuteOfDay >= startMin && minuteOfDay < endMin
  return minuteOfDay >= startMin || minuteOfDay < endMin
}
