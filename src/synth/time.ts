/**
 * Pure calendar and time-zone helpers for the synthetic generator.
 * Everything takes explicit inputs; nothing reads the clock.
 */

const formatters = new Map<string, Intl.DateTimeFormat>()

function formatter(timeZone: string): Intl.DateTimeFormat {
  let f = formatters.get(timeZone)
  if (!f) {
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

export interface LocalParts {
  year: number
  month: number
  day: number
  hour: number
  minute: number
  second: number
}

/** Wall-clock parts of a UTC instant in a zone (DST handled by Intl). */
export function localParts(utcMs: number, timeZone: string): LocalParts {
  const out: LocalParts = { year: 0, month: 0, day: 0, hour: 0, minute: 0, second: 0 }
  for (const p of formatter(timeZone).formatToParts(new Date(utcMs))) {
    if (p.type === 'year') out.year = Number(p.value)
    else if (p.type === 'month') out.month = Number(p.value)
    else if (p.type === 'day') out.day = Number(p.value)
    else if (p.type === 'hour') out.hour = Number(p.value) % 24
    else if (p.type === 'minute') out.minute = Number(p.value)
    else if (p.type === 'second') out.second = Number(p.value)
  }
  return out
}

/** Local wall clock minus UTC, in ms, at a UTC instant. */
export function tzOffsetMs(utcMs: number, timeZone: string): number {
  const p = localParts(utcMs, timeZone)
  const wall = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second)
  return wall - Math.floor(utcMs / 1000) * 1000
}

/** UTC instant of a local calendar day plus `secondsOfDay` seconds of wall-clock time. */
export function localToUtcMs(date: string, secondsOfDay: number, timeZone: string): number {
  const { year, month, day } = parseYmd(date)
  const naive = Date.UTC(year, month - 1, day) + Math.round(secondsOfDay) * 1000
  let guess = naive - tzOffsetMs(naive, timeZone)
  guess = naive - tzOffsetMs(guess, timeZone)
  return guess
}

/** Local calendar day ('YYYY-MM-DD') of a UTC instant. */
export function localDate(utcMs: number, timeZone: string): string {
  const p = localParts(utcMs, timeZone)
  return ymd(p.year, p.month, p.day)
}

/** Local hour of day as a fraction (13.5 is 13:30). */
export function localHour(utcMs: number, timeZone: string): number {
  const p = localParts(utcMs, timeZone)
  return p.hour + p.minute / 60 + p.second / 3600
}

const YMD_RE = /^(\d{4})-(\d{2})-(\d{2})$/

export function parseYmd(date: string): { year: number; month: number; day: number } {
  const m = YMD_RE.exec(date)
  if (!m) throw new Error(`Invalid date '${date}', expected YYYY-MM-DD`)
  const year = Number(m[1])
  const month = Number(m[2])
  const day = Number(m[3])
  const check = new Date(Date.UTC(year, month - 1, day))
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) {
    throw new Error(`Invalid calendar date '${date}'`)
  }
  return { year, month, day }
}

function pad(n: number, w = 2): string {
  return String(n).padStart(w, '0')
}

export function ymd(year: number, month: number, day: number): string {
  return `${pad(year, 4)}-${pad(month)}-${pad(day)}`
}

export function addDays(date: string, delta: number): string {
  const { year, month, day } = parseYmd(date)
  const d = new Date(Date.UTC(year, month - 1, day + delta))
  return ymd(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate())
}

/** 0 = Sunday .. 6 = Saturday for a calendar date. */
export function weekdayOf(date: string): number {
  const { year, month, day } = parseYmd(date)
  return new Date(Date.UTC(year, month - 1, day)).getUTCDay()
}

/** RFC 3339 UTC with a Z suffix, whole seconds. */
export function isoSeconds(utcMs: number): string {
  return new Date(Math.round(utcMs / 1000) * 1000).toISOString().replace('.000Z', 'Z')
}

/** Fractional-second digits of a wire timestamp. The real API sends 0, 3 or 6. */
export type WireDigits = 0 | 3 | 6

/**
 * RFC 3339 UTC with a Z suffix and 0, 3 or 6 fractional digits, the way the real API writes
 * timestamps. `utcMs` is a whole number of milliseconds; with 6 digits, `micros` (0 to 999)
 * fills the three digits below the millisecond. With 0 digits the fraction is dropped, so the
 * caller passes a whole second there.
 */
export function isoWire(utcMs: number, digits: WireDigits, micros = 0): string {
  const iso = new Date(Math.floor(utcMs)).toISOString() // YYYY-MM-DDTHH:MM:SS.mmmZ
  const base = iso.slice(0, 19)
  if (digits === 0) return `${base}Z`
  const milli = iso.slice(20, 23)
  if (digits === 3) return `${base}.${milli}Z`
  return `${base}.${milli}${String(Math.max(0, Math.min(999, Math.floor(micros)))).padStart(3, '0')}Z`
}
