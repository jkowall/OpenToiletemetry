/**
 * Deterministic synthetic context for the demo: outdoor temperature, sleep duration and
 * step count. The metric ids and units match what the real connectors emit
 * (src/context/openmeteo, src/context/applehealth), so the dashboard treats demo and real
 * context identically. The values are made up and are NOT tied to the synthetic toilet
 * sessions: any pattern between the two is chance, which is the honest default for a demo.
 */
import { makeRng } from '../contracts/emission.ts'
import type { ContextBundle, ContextFile, ContextPoint } from '../contracts/context.ts'
import { clamp, normal } from './rand.ts'
import { addDays, isoSeconds, localDate, localHour, localToUtcMs, parseYmd, weekdayOf } from './time.ts'

export interface DemoContextOptions {
  seed: number
  /** number of local days to cover, ending on endDate (inclusive) */
  days: number
  /** last local day, 'YYYY-MM-DD' */
  endDate: string
  /** IANA zone the days are local to */
  timezone: string
}

export const DEMO_WEATHER_SOURCE = 'demo-weather'
export const DEMO_WEARABLE_SOURCE = 'demo-wearable'

const HOUR_MS = 3_600_000
const DAY_OF_YEAR_PEAK = 205 // late July: warmest day of a generic temperate year (no real place)
const ANNUAL_MEAN_C = 12
const ANNUAL_AMPLITUDE_C = 9
const DIURNAL_AMPLITUDE_C = 3.4
const DIURNAL_PEAK_HOUR = 15

function dayOfYear(date: string): number {
  const { year, month, day } = parseYmd(date)
  return Math.round((Date.UTC(year, month - 1, day) - Date.UTC(year, 0, 0)) / 86_400_000)
}

const round = (x: number, digits: number): number => {
  const f = 10 ** digits
  return Math.round(x * f) / f
}

function weatherPoints(opts: DemoContextOptions, firstDay: string, rng: ReturnType<typeof makeRng>): ContextPoint[] {
  const points: ContextPoint[] = []
  const start = localToUtcMs(firstDay, 0, opts.timezone)
  const end = localToUtcMs(addDays(opts.endDate, 1), 0, opts.timezone)
  let anomaly = 0
  let lastDay = ''
  for (let ms = start; ms < end; ms += HOUR_MS) {
    const day = localDate(ms, opts.timezone)
    if (day !== lastDay) {
      // day-to-day weather: a slowly decaying anomaly (fronts, sea breeze, cloud)
      anomaly = 0.6 * anomaly + normal(rng, 0, 1.4)
      lastDay = day
    }
    const hour = localHour(ms, opts.timezone)
    const seasonal = ANNUAL_MEAN_C + ANNUAL_AMPLITUDE_C * Math.cos((2 * Math.PI * (dayOfYear(day) - DAY_OF_YEAR_PEAK)) / 365)
    const diurnal = DIURNAL_AMPLITUDE_C * Math.cos((2 * Math.PI * (hour - DIURNAL_PEAK_HOUR)) / 24)
    const t = seasonal + diurnal + anomaly + normal(rng, 0, 0.35)
    points.push({
      t: isoSeconds(ms),
      tEnd: isoSeconds(ms + HOUR_MS),
      metric: 'weather.temperature',
      v: round(clamp(t, 5, 38), 1),
      unit: 'Cel',
    })
  }
  return points
}

function wearablePoints(opts: DemoContextOptions, firstDay: string, rng: ReturnType<typeof makeRng>): ContextPoint[] {
  const points: ContextPoint[] = []
  for (let i = 0; i < opts.days; i++) {
    const day = addDays(firstDay, i)
    const weekend = [0, 6].includes(weekdayOf(day))
    // Sleep ending this local morning (the interval is stored from bedtime to wake).
    const bedtimeH = clamp(normal(rng, weekend ? 23.7 : 22.9, 0.6), 21, 26)
    const sleepH = clamp(normal(rng, weekend ? 7.6 : 7.0, 0.8), 4, 10.5)
    const bedMs = localToUtcMs(addDays(day, -1), Math.round(bedtimeH * 3600), opts.timezone)
    points.push({
      t: isoSeconds(bedMs),
      tEnd: isoSeconds(bedMs + Math.round(sleepH * HOUR_MS)),
      metric: 'body.sleep.duration',
      v: round(sleepH, 2),
      unit: 'h',
    })
    // Steps over the whole local day; the interval is the local day itself.
    const steps = clamp(normal(rng, weekend ? 7600 : 8900, 2600), 1200, 24000)
    const dayStart = localToUtcMs(day, 0, opts.timezone)
    points.push({
      t: isoSeconds(dayStart),
      tEnd: isoSeconds(localToUtcMs(addDays(day, 1), 0, opts.timezone)),
      metric: 'activity.steps',
      v: Math.round(steps),
      unit: '{step}',
    })
  }
  return points
}

/**
 * Generate the demo ContextBundle: two files, "demo-weather" (hourly outdoor temperature)
 * and "demo-wearable" (daily sleep duration and step count). Pure: the same options always
 * give the same bundle. fetchedAt is fixed to the end of the last day.
 */
export function generateDemoContext(opts: DemoContextOptions): ContextBundle {
  const days = Math.max(0, Math.floor(opts.days))
  const o = { ...opts, days }
  const firstDay = addDays(opts.endDate, -(days - 1))
  const fetchedAt = isoSeconds(localToUtcMs(addDays(opts.endDate, 1), 0, opts.timezone))
  // Separate streams per source so changing one never shifts the other.
  const weather: ContextFile = {
    schemaVersion: 1,
    source: DEMO_WEATHER_SOURCE,
    fetchedAt,
    points: days === 0 ? [] : weatherPoints(o, firstDay, makeRng((opts.seed ^ 0x57ea7e1) >>> 0)),
  }
  const wearable: ContextFile = {
    schemaVersion: 1,
    source: DEMO_WEARABLE_SOURCE,
    fetchedAt,
    points: days === 0 ? [] : wearablePoints(o, firstDay, makeRng((opts.seed ^ 0x3ea2ab1e) >>> 0)),
  }
  return { schemaVersion: 1, files: [weather, wearable] }
}
