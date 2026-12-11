/**
 * Pure logic for the Context view: optional weather, wearable and Apple Health data set
 * beside the toilet metrics for EXPLORATORY side-by-side viewing. Nothing here claims or
 * implies cause.
 *
 * Aggregation to local days (documented rule, see aggregationMode and dayOfPoint):
 *  - Every point lands on one local calendar day of the dataset time zone, found with Intl
 *    so a day that is 23 or 25 hours long on a DST change is still one day.
 *  - Instants and levels (temperature, humidity, heart rate, body mass, glucose, scores)
 *    are averaged over the day: the mean of the points that fall in it.
 *  - Durations (unit h, min, s) and counts or amounts (steps, drinks, mL, mg, g, kcal) are
 *    summed over the day. Rates such as {beat}/min and the ms of heart-rate variability
 *    are levels, not durations, and are averaged.
 *  - Which day a point belongs to (dayOfPoint):
 *      sleep (a metric id with a 'sleep' segment) that has an end time: the day it ENDS
 *        on, the morning you woke up;
 *      any other interval (hourly weather, a connector's daily total, a WHOOP cycle): the
 *        day that holds the MIDDLE of the interval. This puts a per-UTC-day weather summary
 *        (00:00Z to 24:00Z) on its own calendar date in every zone from UTC-11 to UTC+11,
 *        where using the start would move it to the previous local day west of Greenwich;
 *      an instant: the day it falls on.
 */
import type { ContextBundle, ContextFile, ContextPoint } from '../../contracts/context.ts'
import type { DerivedDataset, MetricDef } from '../../contracts/derived.ts'
import { M } from '../../contracts/metric-ids.ts'
import { accessHeaders } from './access.ts'
import { fmtNumber } from './format.ts'
import { isExplicitlyUnobserved, numeric } from './shape.ts'

/** Spearman is shown only with at least this many paired days. */
export const MIN_PAIRED_DAYS = 30

export type AggregationMode = 'mean' | 'sum'

// ---------------------------------------------------------------- loading

const isObj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x)

function normPoint(x: unknown): ContextPoint | null {
  if (!isObj(x)) return null
  const { t, tEnd, metric, v, unit } = x
  if (typeof t !== 'string' || Number.isNaN(Date.parse(t))) return null
  if (typeof metric !== 'string' || metric === '') return null
  if (typeof v !== 'number' || !Number.isFinite(v)) return null
  const p: ContextPoint = { t, metric, v, unit: typeof unit === 'string' ? unit : '1' }
  if (typeof tEnd === 'string' && !Number.isNaN(Date.parse(tEnd))) p.tEnd = tEnd
  return p
}

/**
 * Validate a parsed context.json. Returns null (the "no connectors configured" state) for
 * anything that is not a bundle or has no files with points; drops malformed points and
 * files without a source name. Never throws.
 */
export function parseContextBundle(json: unknown): ContextBundle | null {
  if (!isObj(json) || json.schemaVersion !== 1 || !Array.isArray(json.files)) return null
  const files: ContextFile[] = []
  for (const f of json.files as unknown[]) {
    if (!isObj(f) || typeof f.source !== 'string' || f.source === '' || !Array.isArray(f.points)) continue
    const points = (f.points as unknown[]).flatMap((p) => normPoint(p) ?? [])
    if (points.length === 0) continue
    files.push({
      schemaVersion: 1,
      source: f.source,
      fetchedAt: typeof f.fetchedAt === 'string' ? f.fetchedAt : '',
      points,
    })
  }
  return files.length === 0 ? null : { schemaVersion: 1, files }
}

export type ContextLoad = { status: 'ok'; bundle: ContextBundle } | { status: 'none'; reason: string }

/** Fetch ./data/context.json. A 404, a network error, invalid JSON or zero usable files is 'none'. */
export async function loadContext(url = './data/context.json', fetchFn: typeof fetch = fetch): Promise<ContextLoad> {
  let res: Response
  try {
    res = await fetchFn(url, { cache: 'no-store', headers: accessHeaders() })
  } catch {
    return { status: 'none', reason: 'The context file could not be read.' }
  }
  if (res.status === 401) return { status: 'none', reason: 'The context file needs the key for this serve run; open the address that "opentoiletemetry serve" printed.' }
  if (!res.ok) return { status: 'none', reason: res.status === 404 ? 'No context file was found.' : `The context file returned HTTP ${res.status}.` }
  let json: unknown
  try {
    json = await res.json()
  } catch {
    return { status: 'none', reason: 'The context file is not valid JSON.' }
  }
  const bundle = parseContextBundle(json)
  return bundle ? { status: 'ok', bundle } : { status: 'none', reason: 'The context file has no data in it.' }
}

// ---------------------------------------------------------------- local days

const dayFormatters = new Map<string, Intl.DateTimeFormat>()

/** Local calendar day 'YYYY-MM-DD' of an instant in an IANA zone; null for an invalid instant or zone. */
export function localDay(ms: number, timeZone: string): string | null {
  if (!Number.isFinite(ms)) return null
  let f = dayFormatters.get(timeZone)
  if (!f) {
    try {
      f = new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' })
    } catch {
      return null
    }
    dayFormatters.set(timeZone, f)
  }
  let y = ''
  let m = ''
  let d = ''
  for (const part of f.formatToParts(new Date(ms))) {
    if (part.type === 'year') y = part.value
    else if (part.type === 'month') m = part.value
    else if (part.type === 'day') d = part.value
  }
  return y && m && d ? `${y.padStart(4, '0')}-${m}-${d}` : null
}

const TIME_UNITS = new Set(['h', 'min', 's'])
const AMOUNT_UNITS = new Set(['mL', 'mg', 'g', 'kcal'])

/** Sum durations, counts and amounts; average everything else (see the module comment). */
export function aggregationMode(unit: string): AggregationMode {
  if (TIME_UNITS.has(unit) || AMOUNT_UNITS.has(unit)) return 'sum'
  if (unit.startsWith('{') && unit.endsWith('}')) return 'sum'
  return 'mean'
}

const isSleepMetric = (metric: string): boolean => metric.split(/[._]/).includes('sleep')

/** The local day one point belongs to (rule in the module comment). */
export function dayOfPoint(p: ContextPoint, timeZone: string): string | null {
  const start = Date.parse(p.t)
  const end = p.tEnd === undefined ? Number.NaN : Date.parse(p.tEnd)
  if (!Number.isFinite(end) || end <= start) return localDay(start, timeZone)
  if (isSleepMetric(p.metric)) return localDay(end, timeZone)
  return localDay(start + (end - start) / 2, timeZone)
}

/**
 * Readable unit for a context metric: Cel as a degree sign, heart rate as bpm, and no unit
 * for dimensionless values or counts whose label already names them ({step}, {drink}).
 */
export function contextUnitText(unit: string): string {
  if (unit === 'Cel') return '\u00b0C'
  if (unit === '{beat}/min' || unit === '{beats}/min') return 'bpm'
  if (unit === '1' || (unit.startsWith('{') && unit.endsWith('}'))) return ''
  return unit
}

/** Source names the synthetic demo context uses (src/synth/context.ts). */
export const DEMO_SOURCE_PREFIX = 'demo-'

/**
 * Synthetic context must never sit beside real toilet data: with a non-demo dataset, files
 * from demo sources are dropped (the dev server falls back to the demo fixture when no
 * real context exists). Returns the remaining bundle, or null when nothing is left.
 */
export function guardDemoContext(
  bundle: ContextBundle,
  datasetIsDemo: boolean,
): { bundle: ContextBundle | null; droppedSources: string[] } {
  if (datasetIsDemo) return { bundle, droppedSources: [] }
  const keep = bundle.files.filter((f) => !f.source.startsWith(DEMO_SOURCE_PREFIX))
  const droppedSources = bundle.files.filter((f) => !keep.includes(f)).map((f) => f.source)
  return { bundle: keep.length === 0 ? null : { schemaVersion: 1, files: keep }, droppedSources }
}

// ---------------------------------------------------------------- per-metric daily series

export interface ContextMetric {
  id: string
  unit: string
  mode: AggregationMode
  /** connector name(s) that supplied it */
  sources: string[]
  /** local day to aggregated value */
  days: Map<string, number>
  pointCount: number
}

/** Aggregate every metric in the bundle to local days. Sorted by id. */
export function dailyContext(bundle: ContextBundle, timeZone: string): ContextMetric[] {
  interface Acc {
    unit: string
    sources: Set<string>
    byDay: Map<string, { sum: number; n: number }>
    points: number
  }
  const acc = new Map<string, Acc>()
  for (const file of bundle.files) {
    for (const p of file.points) {
      const day = dayOfPoint(p, timeZone)
      if (day === null) continue
      let a = acc.get(p.metric)
      if (!a) {
        a = { unit: p.unit, sources: new Set(), byDay: new Map(), points: 0 }
        acc.set(p.metric, a)
      }
      a.sources.add(file.source)
      a.points++
      const slot = a.byDay.get(day) ?? { sum: 0, n: 0 }
      slot.sum += p.v
      slot.n++
      a.byDay.set(day, slot)
    }
  }
  return [...acc.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([id, a]) => {
      const mode = aggregationMode(a.unit)
      const days = new Map<string, number>()
      for (const [day, s] of a.byDay) days.set(day, mode === 'sum' ? s.sum : s.sum / s.n)
      return { id, unit: a.unit, mode, sources: [...a.sources].sort(), days, pointCount: a.points }
    })
}

// ---------------------------------------------------------------- toilet metric choice

/** Day-scope toilet metrics that may be charted: numeric, trendable, measured or derived. */
export function dayMetricChoices(registry: readonly MetricDef[]): MetricDef[] {
  return registry.filter(
    (d) => d.scope === 'day' && d.trendable && d.valueType === 'number' && (d.kind === 'measured' || d.kind === 'derived'),
  )
}

/** Default toilet metric: urine.day.volume when offered, else the first choice. */
export function defaultDayMetric(choices: readonly MetricDef[]): string {
  return choices.find((d) => d.id === M.dayUrineVolume)?.id ?? choices[0]?.id ?? ''
}

// ---------------------------------------------------------------- alignment and pairing

export interface DayRow {
  day: string
  /** toilet metric value, null when the day has none */
  toilet: number | null
  /** why the toilet value is missing (for example an incomplete day total), when it is */
  toiletReason: string | null
  context: number | null
  coverageOk: boolean
}

/** One row per dataset day, so both stacked charts share the same x domain. */
export function alignDays(ds: Pick<DerivedDataset, 'days'>, toiletId: string, context: ReadonlyMap<string, number> | null): DayRow[] {
  return ds.days.map((d) => {
    const mv = d.metrics[toiletId]
    // an explicitly modeled value is not an observation and never pairs with context
    const unobserved = isExplicitlyUnobserved(mv)
    const toilet = unobserved ? null : numeric(mv)
    const reason = unobserved ? 'modeled value; not an observation' : mv && mv.v === null && typeof mv.reason === 'string' && mv.reason ? mv.reason : 'no value that day'
    return {
      day: d.day,
      toilet,
      toiletReason: toilet === null ? reason : null,
      context: context?.get(d.day) ?? null,
      coverageOk: d.coverageOk,
    }
  })
}

export interface Pairing {
  pairs: { day: string; context: number; toilet: number }[]
  /** days with both values that were left out because coverageOk is false */
  excludedCoverage: number
}

/** Days with both a context value and a toilet value; days without coverage are excluded and counted. */
export function pairDays(rows: readonly DayRow[]): Pairing {
  const pairs: Pairing['pairs'] = []
  let excludedCoverage = 0
  for (const r of rows) {
    if (r.toilet === null || r.context === null) continue
    if (!r.coverageOk) {
      excludedCoverage++
      continue
    }
    pairs.push({ day: r.day, context: r.context, toilet: r.toilet })
  }
  return { pairs, excludedCoverage }
}

// ---------------------------------------------------------------- Spearman

/** Ranks 1..n with ties given the average of the ranks they span. */
export function ranks(xs: readonly number[]): number[] {
  const order = xs.map((v, i) => ({ v, i })).sort((a, b) => a.v - b.v || a.i - b.i)
  const out = new Array<number>(xs.length).fill(0)
  let i = 0
  while (i < order.length) {
    let j = i
    while (j + 1 < order.length && order[j + 1]!.v === order[i]!.v) j++
    const avg = (i + j) / 2 + 1
    for (let k = i; k <= j; k++) out[order[k]!.i] = avg
    i = j + 1
  }
  return out
}

/** Spearman rank correlation (Pearson on average ranks). Null for n < 2 or when either side is constant. */
export function spearman(xs: readonly number[], ys: readonly number[]): number | null {
  const n = Math.min(xs.length, ys.length)
  if (n < 2) return null
  const rx = ranks(xs.slice(0, n))
  const ry = ranks(ys.slice(0, n))
  const mx = rx.reduce((a, b) => a + b, 0) / n
  const my = ry.reduce((a, b) => a + b, 0) / n
  let sxy = 0
  let sxx = 0
  let syy = 0
  for (let i = 0; i < n; i++) {
    const dx = rx[i]! - mx
    const dy = ry[i]! - my
    sxy += dx * dy
    sxx += dx * dx
    syy += dy * dy
  }
  if (sxx === 0 || syy === 0) return null
  return Math.max(-1, Math.min(1, sxy / Math.sqrt(sxx * syy)))
}

export interface CorrelationReadout {
  n: number
  /** the coefficient, present only when n >= MIN_PAIRED_DAYS and defined */
  rho: number | null
  /** text to show: the coefficient and the caveat, or the reason there is none */
  text: string
}

/** The honesty gate: a coefficient only with at least MIN_PAIRED_DAYS paired days. */
export function correlationReadout(pairs: readonly { context: number; toilet: number }[]): CorrelationReadout {
  const n = pairs.length
  if (n < MIN_PAIRED_DAYS) {
    return {
      n,
      rho: null,
      text: `No correlation shown: ${n} paired ${n === 1 ? 'day' : 'days'}, and at least ${MIN_PAIRED_DAYS} are needed for a rank correlation.`,
    }
  }
  const rho = spearman(
    pairs.map((p) => p.context),
    pairs.map((p) => p.toilet),
  )
  if (rho === null) return { n, rho: null, text: `No correlation shown: one of the two series does not vary across these ${n} days.` }
  return {
    n,
    rho,
    text: `Spearman rank correlation ${fmtNumber(rho, 2)}. A rank correlation over ${n} days. It describes this dataset only and does not show cause.`,
  }
}
