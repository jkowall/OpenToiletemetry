/**
 * Open-Meteo weather connector (opt-in context data, see src/contracts/context.ts).
 *
 * Reads  <dataDir>/context/openmeteo/config.json
 * Writes <dataDir>/context/openmeteo/data.json (ContextFile, atomic, mode 0600)
 *
 * Allowed hosts: archive-api.open-meteo.com and api.open-meteo.com only. No API key
 * is used (Open-Meteo free tier, non-commercial use). Weather values are reanalysis
 * or model output for the grid cell near the configured location; they are context
 * for exploratory comparison, not measurements taken at the user's home.
 *
 * Time zones: hourly points are always stored in UTC. Without a time zone the requests use
 * UTC days and no daily summary is written (dailySummary() then describes UTC days). With
 * a time zone (config "timezone", or the run option, which wins) the requests ask
 * Open-Meteo for that zone's calendar days with unix timestamps, and the file also holds
 * daily summaries for each complete local day, labelled from local midnight to the next.
 */
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { ConnectorResult, ConnectorRunOptions, ContextFile, ContextPoint } from '../../contracts/context.ts'
import { assertConnectorDir, ensureConnectorDir, writePrivateFileAtomic } from '../private-fs.ts'

export const SOURCE = 'openmeteo'
export const ARCHIVE_HOST = 'archive-api.open-meteo.com'
export const FORECAST_HOST = 'api.open-meteo.com'
const ALLOWED_HOSTS: ReadonlySet<string> = new Set([ARCHIVE_HOST, FORECAST_HOST])

/** The ERA5 archive lags real time by several days; newer days come from the forecast API. */
export const ARCHIVE_LAG_DAYS = 6
/** Maximum past_days accepted by the forecast API. */
export const FORECAST_MAX_PAST_DAYS = 92

export interface OpenMeteoConfig {
  latitude: number
  longitude: number
  /** YYYY-MM-DD, UTC */
  startDate: string
  /** YYYY-MM-DD, UTC; defaults to today */
  endDate?: string
  /**
   * IANA time zone, for example America/New_York. When set, startDate and endDate are
   * calendar days in this zone and daily summaries are written for it.
   */
  timezone?: string
}

export interface OpenMeteoRunOptions extends ConnectorRunOptions {
  /** IANA time zone; overrides the config's timezone (the CLI passes the dataset timezone) */
  timezone?: string
}

/** True for a time zone name Intl accepts. */
export function isValidTimeZone(tz: unknown): tz is string {
  if (typeof tz !== 'string' || tz.trim() === '') return false
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz })
    return true
  } catch {
    return false
  }
}

const formatters = new Map<string, Intl.DateTimeFormat>()
function formatter(tz: string): Intl.DateTimeFormat {
  let f = formatters.get(tz)
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    })
    formatters.set(tz, f)
  }
  return f
}

/** Local wall-clock time of `ms` in `tz`, expressed as if it were UTC. */
function wallClockMs(ms: number, tz: string): number {
  const parts: Record<string, number> = {}
  for (const p of formatter(tz).formatToParts(new Date(ms))) if (p.type !== 'literal') parts[p.type] = Number(p.value)
  return Date.UTC(parts.year ?? 1970, (parts.month ?? 1) - 1, parts.day ?? 1, parts.hour ?? 0, parts.minute ?? 0, parts.second ?? 0)
}

/** The local calendar day of an instant in `tz`, YYYY-MM-DD. */
export function localDay(ms: number, tz: string): string {
  return new Date(wallClockMs(ms, tz)).toISOString().slice(0, 10)
}

/** The UTC instant of local midnight starting `day` in `tz`. */
export function localMidnightMs(day: string, tz: string): number {
  const wall = Date.parse(`${day}T00:00:00Z`)
  let t = wall - (wallClockMs(wall, tz) - wall)
  // A second pass corrects for an offset change between the guess and the answer (DST).
  t = wall - (wallClockMs(t, tz) - t)
  return t
}

const HOURLY_VARS = [
  ['temperature_2m', 'weather.temperature', 'Cel'],
  ['apparent_temperature', 'weather.apparent_temperature', 'Cel'],
  ['relative_humidity_2m', 'weather.humidity', '%'],
  ['dew_point_2m', 'weather.dew_point', 'Cel'],
] as const

const HOUR_MS = 3_600_000
const DAY_MS = 86_400_000
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/

/**
 * Privacy: coordinates are rounded to 2 decimals (about 1 km) before they leave the
 * machine, so the exact home location is never sent to the weather service.
 */
export function roundCoordinate(value: number): number {
  return Math.round(value * 100) / 100
}

export function configPath(dataDir: string): string {
  return join(dataDir, 'context', SOURCE, 'config.json')
}

export function dataPath(dataDir: string): string {
  return join(dataDir, 'context', SOURCE, 'data.json')
}

function parseDate(value: unknown, field: string): string {
  // Round-trip check: Date.parse silently rolls 2025-02-30 over to March 2, so a regex plus
  // Date.parse alone would accept impossible calendar dates.
  const ms = typeof value === 'string' && DATE_RE.test(value) ? Date.parse(`${value}T00:00:00Z`) : Number.NaN
  if (typeof value !== 'string' || Number.isNaN(ms) || new Date(ms).toISOString().slice(0, 10) !== value) {
    throw new Error(`openmeteo config: "${field}" must be a date formatted YYYY-MM-DD`)
  }
  return value
}

export function parseConfig(raw: unknown): OpenMeteoConfig {
  if (typeof raw !== 'object' || raw === null) throw new Error('openmeteo config: expected a JSON object')
  const c = raw as Record<string, unknown>
  const lat = c.latitude
  const lon = c.longitude
  if (typeof lat !== 'number' || !Number.isFinite(lat) || lat < -90 || lat > 90) {
    throw new Error('openmeteo config: "latitude" must be a number between -90 and 90')
  }
  if (typeof lon !== 'number' || !Number.isFinite(lon) || lon < -180 || lon > 180) {
    throw new Error('openmeteo config: "longitude" must be a number between -180 and 180')
  }
  const cfg: OpenMeteoConfig = { latitude: lat, longitude: lon, startDate: parseDate(c.startDate, 'startDate') }
  if (c.endDate !== undefined) {
    cfg.endDate = parseDate(c.endDate, 'endDate')
    if (cfg.endDate < cfg.startDate) throw new Error('openmeteo config: "endDate" must not be before "startDate"')
  }
  if (c.timezone !== undefined) {
    if (!isValidTimeZone(c.timezone)) {
      throw new Error('openmeteo config: "timezone" must be an IANA time zone name such as America/New_York')
    }
    cfg.timezone = c.timezone
  }
  return cfg
}

async function loadConfig(dataDir: string): Promise<OpenMeteoConfig> {
  const path = configPath(dataDir)
  let text: string
  try {
    text = await readFile(path, 'utf8')
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new Error(
        `Open-Meteo is not configured. Create ${path} containing, for example:\n` +
          `{ "latitude": 51.48, "longitude": -0.01, "startDate": "2025-01-01" }\n` +
          `("endDate" is optional. Coordinates are rounded to 2 decimals before being sent.)`,
      )
    }
    throw err
  }
  let json: unknown
  try {
    json = JSON.parse(text)
  } catch {
    throw new Error(`openmeteo config: ${path} is not valid JSON`)
  }
  return parseConfig(json)
}

const isoDate = (ms: number): string => new Date(ms).toISOString().slice(0, 10)
const dayMs = (date: string): number => Date.parse(`${date}T00:00:00Z`)

export interface FetchPlan {
  archive?: { start: string; end: string }
  forecast?: { pastDays: number; start: string; end: string }
}

/**
 * Split [start, end] (UTC dates) between the archive and the forecast API's past_days.
 * Pure: `today` is passed in. Days up to today - ARCHIVE_LAG_DAYS come from the archive.
 */
export function planRequests(start: string, end: string, today: string): { plan: FetchPlan; warnings: string[] } {
  const warnings: string[] = []
  const plan: FetchPlan = {}
  const clampedEnd = end > today ? today : end
  if (clampedEnd < start) return { plan, warnings: ['openmeteo: date range is empty after clamping to today'] }
  const archiveEnd = isoDate(dayMs(today) - ARCHIVE_LAG_DAYS * DAY_MS)
  if (start <= archiveEnd) plan.archive = { start, end: clampedEnd < archiveEnd ? clampedEnd : archiveEnd }
  if (clampedEnd > archiveEnd) {
    let fStart = start > archiveEnd ? start : isoDate(dayMs(archiveEnd) + DAY_MS)
    let pastDays = Math.round((dayMs(today) - dayMs(fStart)) / DAY_MS)
    if (pastDays > FORECAST_MAX_PAST_DAYS) {
      pastDays = FORECAST_MAX_PAST_DAYS
      fStart = isoDate(dayMs(today) - pastDays * DAY_MS)
      warnings.push(`openmeteo: forecast API only provides ${FORECAST_MAX_PAST_DAYS} past days; range was shortened`)
    }
    plan.forecast = { pastDays, start: fStart, end: clampedEnd }
  }
  return { plan, warnings }
}

/**
 * Without a zone the request uses GMT and times come back as UTC wall clock. With a zone,
 * Open-Meteo reads start_date/end_date/past_days as that zone's days and, with
 * timeformat=unixtime, returns unambiguous epoch seconds, so the hourly points stay UTC.
 */
function zoneParams(timezone: string | undefined): Record<string, string> {
  return timezone === undefined ? { timezone: 'GMT' } : { timezone, timeformat: 'unixtime' }
}

export function buildArchiveUrl(lat: number, lon: number, start: string, end: string, timezone?: string): string {
  const q = new URLSearchParams({
    latitude: String(roundCoordinate(lat)),
    longitude: String(roundCoordinate(lon)),
    start_date: start,
    end_date: end,
    hourly: HOURLY_VARS.map((v) => v[0]).join(','),
    ...zoneParams(timezone),
  })
  return `https://${ARCHIVE_HOST}/v1/archive?${q}`
}

export function buildForecastUrl(lat: number, lon: number, pastDays: number, timezone?: string): string {
  const q = new URLSearchParams({
    latitude: String(roundCoordinate(lat)),
    longitude: String(roundCoordinate(lon)),
    hourly: HOURLY_VARS.map((v) => v[0]).join(','),
    past_days: String(pastDays),
    forecast_days: '1',
    ...zoneParams(timezone),
  })
  return `https://${FORECAST_HOST}/v1/forecast?${q}`
}

/**
 * Parse an Open-Meteo hourly block: times like "2025-01-01T13:00" (timezone=GMT), with an
 * explicit offset, or unix seconds (timeformat=unixtime). Points are UTC. Never throws.
 */
export function parseHourly(body: unknown): ContextPoint[] {
  const hourly = (body as { hourly?: Record<string, unknown> } | null)?.hourly
  const times = hourly?.time
  if (!hourly || !Array.isArray(times)) return []
  const points: ContextPoint[] = []
  for (const [key, metric, unit] of HOURLY_VARS) {
    const series = hourly[key]
    if (!Array.isArray(series)) continue
    times.forEach((time: unknown, i: number) => {
      const v = series[i]
      if (typeof v !== 'number' || !Number.isFinite(v)) return
      let ms: number
      if (typeof time === 'number' && Number.isFinite(time)) ms = time * 1000
      else if (typeof time === 'string') {
        // timezone=GMT yields local-less times like "2025-01-01T13:00"; accept explicit offsets too.
        ms = Date.parse(/(Z|[+-]\d{2}:?\d{2})$/.test(time) ? time : `${time}Z`)
      } else return
      if (Number.isNaN(ms) || Math.abs(ms) > 8.64e15) return
      points.push({ t: new Date(ms).toISOString(), tEnd: new Date(ms + HOUR_MS).toISOString(), metric, v, unit })
    })
  }
  return points
}

/**
 * The only network path in this module. Refuses anything but HTTPS to the two allowed
 * hosts, and refuses redirects so a response can never bounce the request elsewhere.
 */
export async function fetchJson(fetchFn: typeof fetch, url: string): Promise<unknown> {
  const parsed = new URL(url)
  if (parsed.protocol !== 'https:' || !ALLOWED_HOSTS.has(parsed.hostname)) {
    throw new Error(`openmeteo: refusing to call ${parsed.protocol}//${parsed.hostname}`)
  }
  const host = parsed.hostname
  const res = await fetchFn(url, { headers: { accept: 'application/json' }, redirect: 'error' })
  if (!res.ok) {
    // Open-Meteo reports errors as HTTP 400 with { "error": true, "reason": "..." }.
    let reason = ''
    try {
      const body = (await res.json()) as { reason?: unknown } | null
      if (typeof body?.reason === 'string') reason = `: ${body.reason.slice(0, 200)}`
    } catch {
      // body was not JSON; the status code alone is reported
    }
    throw new Error(`openmeteo: ${host} responded with HTTP ${res.status}${reason}`)
  }
  try {
    return await res.json()
  } catch {
    throw new Error(`openmeteo: ${host} returned a body that is not valid JSON`)
  }
}

/** Atomic, fsynced, mode 0600 whatever the umask or an earlier file (see private-fs.ts). */
async function writeAtomic(path: string, content: string, beforeRename: () => Promise<void>): Promise<void> {
  await writePrivateFileAtomic(path, content, { beforeRename })
}

export async function run(opts: OpenMeteoRunOptions): Promise<ConnectorResult> {
  const log = opts.log ?? (() => {})
  const fetchFn = opts.fetch ?? globalThis.fetch
  const now = (opts.now ?? (() => new Date()))()
  // Checked before the config is read or anything is fetched: context/openmeteo must be a
  // real directory inside the data directory, never a symbolic link (release-S6).
  const dir = await ensureConnectorDir(opts.dataDir, SOURCE)
  const cfg = await loadConfig(opts.dataDir)
  if (opts.timezone !== undefined && !isValidTimeZone(opts.timezone)) {
    throw new Error('openmeteo: the timezone option must be an IANA time zone name such as America/New_York')
  }
  const tz = opts.timezone ?? cfg.timezone
  // Calendar days are the zone's when one is known, else UTC.
  const dayStartMs = (date: string): number => (tz === undefined ? dayMs(date) : localMidnightMs(date, tz))
  const today = tz === undefined ? now.toISOString().slice(0, 10) : localDay(now.getTime(), tz)
  const end = cfg.endDate ?? today
  const warnings: string[] = []

  const lat = roundCoordinate(cfg.latitude)
  const lon = roundCoordinate(cfg.longitude)
  warnings.push(`openmeteo: coordinates rounded to 2 decimals (${lat}, ${lon}) before sending, for privacy`)

  const { plan, warnings: planWarnings } = planRequests(cfg.startDate, end, today)
  warnings.push(...planWarnings)

  const points: ContextPoint[] = []
  if (plan.archive) {
    log(`openmeteo: archive ${plan.archive.start}..${plan.archive.end}`)
    points.push(...parseHourly(await fetchJson(fetchFn, buildArchiveUrl(lat, lon, plan.archive.start, plan.archive.end, tz))))
  }
  if (plan.forecast) {
    log(`openmeteo: forecast past_days=${plan.forecast.pastDays}`)
    const fromMs = dayStartMs(plan.forecast.start)
    const toMs = Math.min(dayStartMs(isoDate(dayMs(plan.forecast.end) + DAY_MS)), now.getTime())
    // The forecast response includes the rest of today; keep only hours already elapsed.
    for (const p of parseHourly(await fetchJson(fetchFn, buildForecastUrl(lat, lon, plan.forecast.pastDays, tz)))) {
      const ms = Date.parse(p.t)
      if (ms >= fromMs && ms < toMs) points.push(p)
    }
  }

  const startMs = dayStartMs(cfg.startDate)
  const unique = new Map<string, ContextPoint>()
  for (const p of points) if (Date.parse(p.t) >= startMs) unique.set(`${p.metric}|${p.t}`, p)
  const hourly = [...unique.values()]
  if (tz !== undefined) {
    const daily = dailySummary(hourly, tz)
    hourly.push(...daily)
    log(`openmeteo: ${daily.length} daily summaries for complete days in ${tz}`)
  }
  const sorted = hourly.sort((a, b) => a.t.localeCompare(b.t) || a.metric.localeCompare(b.metric))

  const file: ContextFile = { schemaVersion: 1, source: SOURCE, fetchedAt: now.toISOString(), points: sorted }
  await ensureConnectorDir(opts.dataDir, SOURCE)
  await writeAtomic(join(dir, 'data.json'), JSON.stringify(file), () => assertConnectorDir(opts.dataDir, SOURCE, dir))

  const first = sorted[0]
  const last = sorted[sorted.length - 1]
  return {
    source: SOURCE,
    points: sorted.length,
    range: first && last ? [first.t, last.t] : null,
    warnings,
  }
}

const DAILY: ReadonlyArray<{ from: string; metric: string; agg: 'max' | 'min' | 'mean'; unit: string }> = [
  { from: 'weather.apparent_temperature', metric: 'weather.day.apparent_temperature.max', agg: 'max', unit: 'Cel' },
  { from: 'weather.temperature', metric: 'weather.day.temperature.max', agg: 'max', unit: 'Cel' },
  { from: 'weather.temperature', metric: 'weather.day.temperature.min', agg: 'min', unit: 'Cel' },
  { from: 'weather.humidity', metric: 'weather.day.humidity.mean', agg: 'mean', unit: '%' },
]

/**
 * Daily summaries of hourly points. Pure.
 *
 * Without `timeZone`: per UTC day, each result spanning the whole UTC day (any number of
 * hours). With `timeZone`: per calendar day in that zone, labelled from local midnight to
 * the next local midnight (23 or 25 hours across a DST change), and only for days whose
 * every hour is present, so a partial first or last day is never summarised.
 */
export function dailySummary(points: readonly ContextPoint[], timeZone?: string): ContextPoint[] {
  const tz = timeZone !== undefined && isValidTimeZone(timeZone) ? timeZone : undefined
  const bounds = (day: string): [number, number] => {
    if (tz === undefined) return [dayMs(day), dayMs(day) + DAY_MS]
    return [localMidnightMs(day, tz), localMidnightMs(isoDate(dayMs(day) + DAY_MS), tz)]
  }
  const out: ContextPoint[] = []
  for (const spec of DAILY) {
    const byDay = new Map<string, Map<number, number>>()
    for (const p of points) {
      if (p.metric !== spec.from || !Number.isFinite(p.v) || typeof p.t !== 'string') continue
      const ms = Date.parse(p.t)
      if (Number.isNaN(ms)) continue
      const day = tz === undefined ? p.t.slice(0, 10) : localDay(ms, tz)
      if (!DATE_RE.test(day) || Number.isNaN(dayMs(day))) continue
      const hours = byDay.get(day) ?? new Map<number, number>()
      hours.set(tz === undefined ? hours.size : ms, p.v)
      byDay.set(day, hours)
    }
    for (const [day, hours] of byDay) {
      const [startMs, endMs] = bounds(day)
      if (tz !== undefined && hours.size < Math.round((endMs - startMs) / HOUR_MS)) continue
      const vs = [...hours.values()]
      const v =
        spec.agg === 'max' ? Math.max(...vs) : spec.agg === 'min' ? Math.min(...vs) : vs.reduce((a, b) => a + b, 0) / vs.length
      out.push({
        t: new Date(startMs).toISOString(),
        tEnd: new Date(endMs).toISOString(),
        metric: spec.metric,
        v: spec.agg === 'mean' ? Math.round(v * 10) / 10 : v,
        unit: spec.unit,
      })
    }
  }
  return out.sort((a, b) => a.t.localeCompare(b.t) || a.metric.localeCompare(b.metric))
}
