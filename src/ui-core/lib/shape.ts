/**
 * Data shaping: turns a DerivedDataset into the flat rows the views and charts consume.
 * Pure functions only. Every function tolerates missing or null fields (the dataset is
 * produced by another stage and the API is young).
 */
import type {
  DerivedDataset,
  DerivedDay,
  DerivedSession,
  MetricDef,
  MetricKind,
  MetricValue,
  VoidRecord,
} from '../../contracts/derived.ts'
import { isStoolSession } from '../../contracts/derived.ts'
import { M } from '../../contracts/metric-ids.ts'
import { MIN_VALID_VOID_ML } from '../../contracts/models.ts'
import { asKind, effectiveKind, fmtHour, localClock, parseDay } from './format.ts'
import { median } from './stats.ts'

export type SessionKind = 'urine' | 'stool' | 'both' | 'other'

/**
 * The kind of a session for the timeline (dot colour and label). The same rule as the
 * session header (web/views/session/records.ts sessionType): stool is isStoolSession, so
 * a Bristol type or a stool class counts without the hasStool flag and a timing-only
 * record does not; urine is the hasUrination flag or at least one void, so a void built
 * from positive urine rows without the flag is a urine session.
 */
export function sessionKind(s: Pick<DerivedSession, 'hasStool' | 'hasUrination' | 'stool' | 'voids'>): SessionKind {
  const stool = isStoolSession(s)
  // tolerant of partial JSON read from disk, like isStoolSession
  const urine = s.hasUrination === true || (Array.isArray(s.voids) && s.voids.length > 0)
  if (stool && urine) return 'both'
  if (stool) return 'stool'
  if (urine) return 'urine'
  return 'other'
}

export function registryIndex(registry: readonly MetricDef[]): Map<string, MetricDef> {
  return new Map(registry.map((d) => [d.id, d]))
}

export function numeric(mv: MetricValue | undefined): number | null {
  return mv && typeof mv.v === 'number' && Number.isFinite(mv.v) ? mv.v : null
}

/**
 * THE observation rule for trends, ranges and distributions: a finite number whose
 * effective kind (the value's own override, else the registry default) is 'measured' or
 * 'derived'. A value that is explicitly modeled, or whose kind is unknown, is never an
 * observation. Same rule as the MCP server's ordinal observations (isTrendableKind of
 * effectiveKind). A value with no kind anywhere (unknown id, no override) is not counted.
 */
export function observedNumber(def: Pick<MetricDef, 'kind'> | undefined, mv: MetricValue | undefined): number | null {
  const x = numeric(mv)
  if (x === null) return null
  const raw: unknown = mv?.kind ?? def?.kind
  return raw === 'measured' || raw === 'derived' ? x : null
}

/**
 * True when a value states its own kind and that kind is not 'measured' or 'derived' (an
 * explicit modeled override, or an unknown kind). For callers without the registry entry.
 */
export function isExplicitlyUnobserved(mv: MetricValue | undefined): boolean {
  if (mv === undefined || mv === null) return false
  const k: unknown = mv.kind
  return k !== undefined && k !== null && k !== 'measured' && k !== 'derived'
}

/**
 * THE stool-presence rule: the one copy in the contract (src/contracts/derived.ts), which
 * derive and the script compiler use too. A session is a stool session when it is flagged
 * hasStool, or carries a Bristol type, or a stool volume, diameter or buoyancy class. A
 * StoolRecord that exists only to hold timing rows, wad counts or free text is NOT a stool:
 * every UI stool count uses this.
 */
export { isStoolSession }

/** First dotted segment: 'urine.day.volume' -> 'urine'. */
export function metricPrefix(id: string): string {
  const i = id.indexOf('.')
  return i < 0 ? id : id.slice(0, i)
}

export interface MetricGroup {
  prefix: string
  metrics: MetricDef[]
}

/** Metrics that may be trended: numeric, trendable, never modeled. Grouped by id prefix. */
export function trendableGroups(registry: readonly MetricDef[]): MetricGroup[] {
  const groups = new Map<string, MetricDef[]>()
  for (const d of registry) {
    // allow-list the kinds: an unknown future kind is never trended
    if (!d.trendable || (d.kind !== 'measured' && d.kind !== 'derived') || d.valueType !== 'number') continue
    const p = metricPrefix(d.id)
    const list = groups.get(p) ?? []
    list.push(d)
    groups.set(p, list)
  }
  return [...groups.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([prefix, metrics]) => ({ prefix, metrics: metrics.sort((a, b) => a.id.localeCompare(b.id)) }))
}

export const PREFIX_LABEL: Record<string, string> = {
  urine: 'Urine',
  stool: 'Stool',
  toilet: 'Toilet time',
  session: 'Session',
  throne: 'Throne scores',
}

export interface TrendPoint {
  day: string
  date: Date
  value: number | null
  /** why the day has no value, when it has none */
  reason: string | null
  median: number | null
  mad: number | null
  /**
   * The band: median -/+ k scaled MADs for a continuous metric; for an ordinal metric (the
   * Bristol type) the observed category range of the individual observations in the same
   * 28-day window. null when the baseline is not yet available.
   */
  lo: number | null
  hi: number | null
  n: number
  /**
   * Ordinal metrics only: counts per category (index 0 is the lowest category) of the
   * observations in the 28 days before the day; null when the window holds none.
   */
  counts?: number[] | null
}

/** MAD to a standard-deviation-like scale for roughly normal data. */
export const MAD_SCALE = 1.4826

/** Category scales of ordinal metrics. A continuous median -/+ MAD band is never drawn for them. */
export const ORDINAL_SCALES: Readonly<Record<string, readonly [number, number]>> = { [M.stoolBristol]: [1, 7] }

/** True for an ordinal metric (category numbers such as the Bristol type). */
export function isOrdinal(def: Pick<MetricDef, 'id' | 'unit'> | undefined): boolean {
  return def !== undefined && (def.unit === '{type}' || Object.hasOwn(ORDINAL_SCALES, def.id))
}

/** How a trend of one metric is presented: its title, its provenance and the meaning of its band. */
export interface TrendView {
  /** the series is one DAILY MEDIAN of void- or session-scope observations */
  dailyMedian: boolean
  ordinal: boolean
  /** "Daily median of Bristol type", or the metric label for a day-scope metric */
  title: string
  /** provenance of the plotted series: 'derived' for a daily median, else the registry kind */
  kind: MetricKind
  /** label of the plotted line */
  seriesLabel: string
  /** label of the band */
  bandLabel: string
  /** one sentence saying what the series is and where the provenance of the observations stays */
  caption: string
}

const PROPER_NOUNS = new Set(['Bristol', 'Throne'])

export function trendView(def: Pick<MetricDef, 'id' | 'label' | 'unit' | 'kind' | 'scope'>): TrendView {
  const dailyMedian = def.scope === 'void' || def.scope === 'session'
  const ordinal = isOrdinal(def)
  // lower-case the first letter of a common noun ("Session duration"), keep proper nouns ("Bristol type")
  const first = def.label.split(/\s/)[0] ?? ''
  const proper = PROPER_NOUNS.has(first) || /^[A-Z0-9]{2,}/.test(first)
  const lower = def.label.length === 0 ? def.id : proper ? def.label : def.label.charAt(0).toLowerCase() + def.label.slice(1)
  const title = dailyMedian ? `Daily median of ${lower}` : def.label
  const obsKind = asKind(def.kind)
  const caption = dailyMedian
    ? `Each point is the median of that day's individual ${def.scope === 'void' ? 'voids' : 'sessions'}, which is arithmetic on the observations, so the series is derived. The individual observations keep their own provenance (${obsKind}) on the session pages.`
    : `Each point is that day's own value (${obsKind}).`
  const bandLabel = ordinal
    ? 'Observed range of types in the 28 days before (lowest to highest)'
    : 'Personal band: median plus or minus 2 scaled MADs'
  return {
    dailyMedian,
    ordinal,
    title,
    kind: dailyMedian ? 'derived' : obsKind,
    seriesLabel: dailyMedian ? 'Daily median' : 'Daily value',
    bandLabel,
    caption,
  }
}

const DAY_MS = 86_400_000

/**
 * Individual observations of a void- or session-scope metric per local day (the session's
 * day, the same assignment the daily medians use). Ordinal values outside the scale or not
 * whole numbers are left out.
 */
function observationsByDay(ds: DerivedDataset, def: MetricDef): Map<string, number[]> {
  const scale = ORDINAL_SCALES[def.id]
  const keep = (x: number | null): x is number =>
    x !== null && (!isOrdinal(def) || (Number.isInteger(x) && (scale === undefined || (x >= scale[0] && x <= scale[1]))))
  const out = new Map<string, number[]>()
  const push = (day: string, x: number | null): void => {
    if (!keep(x)) return
    const list = out.get(day) ?? []
    list.push(x)
    out.set(day, list)
  }
  for (const s of ds.sessions) {
    if (def.scope === 'session') push(s.localDay, observedNumber(def, s.metrics[def.id]))
    else if (def.scope === 'void') for (const v of s.voids) push(s.localDay, observedNumber(def, v.metrics[def.id]))
  }
  return out
}

/** Days in the trailing window of the ordinal range and the category distribution. */
export const ORDINAL_WINDOW_DAYS = 28

/**
 * Per day, the category distribution of the individual observations in the 28 local days
 * before it (the same window as the baseline): `counts[i]` is the number of observations
 * of category scale[0] + i, and lo / hi are the lowest and highest observed categories.
 * Only in-scale whole numbers are counted, so the range stays inside the scale. Days whose
 * window holds no observation are absent. Ordinal: counts and a range, never a mean.
 */
export function ordinalWindows(
  ds: DerivedDataset,
  def: MetricDef,
  days: readonly string[],
): Map<string, { lo: number; hi: number; counts: number[] }> {
  const scale = ORDINAL_SCALES[def.id] ?? [1, 7]
  const width = scale[1] - scale[0] + 1
  const obs = observationsByDay(ds, def)
  const byIndex = new Map<number, number[]>()
  for (const [day, xs] of obs) {
    const d = parseDay(day)
    if (d) byIndex.set(Math.round(d.getTime() / DAY_MS), xs)
  }
  const out = new Map<string, { lo: number; hi: number; counts: number[] }>()
  for (const day of days) {
    const d = parseDay(day)
    if (!d) continue
    const i = Math.round(d.getTime() / DAY_MS)
    const counts = new Array<number>(width).fill(0)
    let lo = Number.POSITIVE_INFINITY
    let hi = Number.NEGATIVE_INFINITY
    for (let k = i - ORDINAL_WINDOW_DAYS; k < i; k++) {
      for (const x of byIndex.get(k) ?? []) {
        const c = x - scale[0]
        if (c < 0 || c >= width) continue
        counts[c] = (counts[c] ?? 0) + 1
        if (x < lo) lo = x
        if (x > hi) hi = x
      }
    }
    if (lo <= hi) out.set(day, { lo, hi, counts })
  }
  return out
}

/** "1: 0, 2: 3, ..." for a category distribution starting at `first`. */
export function countsText(counts: readonly number[], first = 1): string {
  return counts.map((n, i) => `${first + i}: ${n}`).join(', ')
}

/**
 * Lines shown under a lifetime card: the value's own `src` (a subtotal says how many
 * observations it covers, contract round two), and for the voided volume that it is what
 * the device captured. Every card that has a `src` shows it.
 */
export function lifetimeNotes(id: string, mv: MetricValue | undefined): string[] {
  const out: string[] = []
  if (id === M.lifetimeUrineVolume) out.push('Device-captured volume, not an estimate of everything voided.')
  if (mv && typeof mv.src === 'string' && mv.src.trim() !== '') out.push(`${mv.src.trim()}.`.replace(/\.\.$/, '.'))
  return out
}

/** Why a day has no value in a trend. */
function missingReason(ds: DerivedDataset, def: MetricDef | undefined, id: string, day: string): string {
  const d = ds.days.find((x) => x.day === day)
  const own = d?.metrics[id]
  if (own && own.v === null && typeof own.reason === 'string' && own.reason) return own.reason
  if (d?.inGap) return 'no sessions that day (observed gap)'
  if (d && d.sessionCount === 0) return 'no sessions that day'
  if (def && (def.scope === 'void' || def.scope === 'session')) return 'no observation of this metric that day'
  return 'no value that day'
}

/**
 * Daily series for one trendable metric from the dataset baselines, with the personal band
 * median -/+ k * 1.4826 * MAD (k defaults to 2). Falls back to day-scope values when the
 * baseline entry is absent. For an ordinal metric (the Bristol type) the band is the observed
 * category range instead: a continuous band would run off the 1..7 scale.
 */
export function trendSeries(ds: DerivedDataset, id: string, k = 2): TrendPoint[] {
  const def = ds.registry.find((d) => d.id === id)
  const ordinal = isOrdinal(def)
  const base = ds.baselines[id]
  const withReason = (day: string, value: number | null): string | null => (value === null ? missingReason(ds, def, id, day) : null)
  if (base && base.length > 0) {
    const ranges = ordinal && def ? ordinalWindows(ds, def, base.map((b) => b.day)) : null
    return base.flatMap((b) => {
      const date = parseDay(b.day)
      if (!date) return []
      const value = typeof b.value === 'number' && Number.isFinite(b.value) ? b.value : null
      let lo: number | null = null
      let hi: number | null = null
      if (ranges) {
        const r = b.median !== null ? ranges.get(b.day) : undefined
        if (r) {
          lo = r.lo
          hi = r.hi
        }
      } else if (b.median !== null && b.mad !== null) {
        const spread = k * MAD_SCALE * b.mad
        lo = b.median - spread
        hi = b.median + spread
      }
      const point: TrendPoint = { day: b.day, date, value, reason: withReason(b.day, value), median: b.median, mad: b.mad, lo, hi, n: b.n }
      if (ranges) point.counts = ranges.get(b.day)?.counts ?? null
      return [point]
    })
  }
  return ds.days.flatMap((d) => {
    const date = parseDay(d.day)
    if (!date) return []
    const value = observedNumber(def, d.metrics[id])
    return [{ day: d.day, date, value, reason: withReason(d.day, value), median: null, mad: null, lo: null, hi: null, n: 0 }]
  })
}

/** One-line text alternative for a trend chart. */
export function trendSummary(points: readonly TrendPoint[], label: string, unitText: string): string {
  const withValue = points.filter((p) => p.value !== null)
  if (withValue.length === 0) return `${label}: no daily values in this dataset.`
  const last = withValue[withValue.length - 1] as TrendPoint
  const vals = withValue.map((p) => p.value as number)
  const min = Math.min(...vals)
  const max = Math.max(...vals)
  const u = unitText ? ` ${unitText}` : ''
  const base = last.median !== null ? `; the 28-day personal median before then was ${round(last.median)}${u}` : ''
  return `${label}: ${withValue.length} days with values, ranging ${round(min)} to ${round(max)}${u}. Latest ${round(last.value as number)}${u} on ${last.day}${base}.`
}

function round(v: number): string {
  return String(Math.round(v * 100) / 100)
}

// ---------------------------------------------------------------- voids

export interface VoidRow {
  session: DerivedSession
  v: VoidRecord
  day: string
  /** local hour of this void, fractional */
  hour: number
  /** ISO time of this void (urine.volume row time, else session start) */
  when: string
}

/**
 * Local fractional hour of a void, formatted directly from its own timestamp (v.t, else the
 * session start) in the dataset time zone. Never computed by adding elapsed time to a
 * wall-clock hour, which is wrong across a DST change. Without a usable zone (older callers)
 * it falls back to the session's start hour plus the elapsed time.
 */
export function voidHour(
  session: Pick<DerivedSession, 'start' | 'localHour'>,
  v: Pick<VoidRecord, 't'>,
  timeZone?: string,
): number {
  if (timeZone !== undefined) {
    const own = localClock(v.t ?? session.start, timeZone)
    if (own) return own.hour
    if (v.t) {
      const fromStart = localClock(session.start, timeZone)
      if (fromStart) return fromStart.hour
    }
  }
  if (!v.t) return session.localHour
  const dt = (Date.parse(v.t) - Date.parse(session.start)) / 3_600_000
  if (!Number.isFinite(dt)) return session.localHour
  return (((session.localHour + dt) % 24) + 24) % 24
}

export function flatVoids(ds: DerivedDataset): VoidRow[] {
  const out: VoidRow[] = []
  for (const session of ds.sessions) {
    for (const v of session.voids) {
      out.push({ session, v, day: session.localDay, hour: voidHour(session, v, ds.settings?.timezone), when: v.t ?? session.start })
    }
  }
  return out
}

export interface FlowPoint {
  v: number
  q: number
  avg: number | null
  eligible: boolean
  sessionId: string
  key: string
}

/** Peak flow vs volume per void, only voids with usable flow. */
export function flowPoints(ds: DerivedDataset): FlowPoint[] {
  return flatVoids(ds).flatMap(({ v, session }) =>
    v.flowAvailable && v.volumeMl !== null && v.qMaxMlS !== null
      ? [
          {
            v: v.volumeMl,
            q: v.qMaxMlS,
            avg: v.qAvgMlS,
            eligible: v.volumeMl >= MIN_VALID_VOID_ML,
            sessionId: session.id,
            key: v.key,
          },
        ]
      : [],
  )
}

export function shapeFactors(ds: DerivedDataset): number[] {
  const out: number[] = []
  const def = ds.registry.find((d) => d.id === M.urineShapeFactor)
  for (const { v } of flatVoids(ds)) {
    if (!v.flowAvailable) continue
    const s = observedNumber(def, v.metrics[M.urineShapeFactor])
    if (s !== null) out.push(s)
  }
  return out
}

export interface SwatchPoint {
  key: string
  sessionId: string
  hex: string
  when: string
  day: string
  hour: number
  volumeMl: number | null
  osmolality: number | null
}

/** The contract's normalised colour form. Anything else is not painted. */
const HEX_RE = /^#[0-9a-f]{6}$/

/** Voids with a recorded colour, in time order (the data is already sorted by session start). */
export function colorRibbon(ds: DerivedDataset): SwatchPoint[] {
  return flatVoids(ds)
    .filter((r) => r.v.colorHex !== null && HEX_RE.test(r.v.colorHex))
    .sort((a, b) => Date.parse(a.when) - Date.parse(b.when) || a.v.key.localeCompare(b.v.key))
    .map((r) => ({
      key: r.v.key,
      sessionId: r.session.id,
      hex: r.v.colorHex as string,
      when: r.when,
      day: r.day,
      hour: r.hour,
      volumeMl: r.v.volumeMl,
      osmolality: r.v.osmolality,
    }))
}

export interface SwatchGroup {
  /** unique within the result, safe as a keyed-each key */
  key: string
  day: string
  swatches: SwatchPoint[]
}

/**
 * Consecutive swatches of the same local day, in ribbon order. A day can appear in two groups
 * if a void timestamp crosses into the next session's time; keys stay unique regardless.
 */
export function groupSwatchesByDay(ribbon: readonly SwatchPoint[]): SwatchGroup[] {
  const out: SwatchGroup[] = []
  for (const sw of ribbon) {
    const last = out[out.length - 1]
    if (last && last.day === sw.day) last.swatches.push(sw)
    else out.push({ key: `${sw.day}#${out.length}`, day: sw.day, swatches: [sw] })
  }
  return out
}

export interface OsmPoint {
  hour: number
  osmolality: number
  day: string
  sessionId: string
}

export function osmolalityByHour(ds: DerivedDataset): OsmPoint[] {
  return flatVoids(ds).flatMap((r) =>
    r.v.osmolality !== null && Number.isFinite(r.v.osmolality)
      ? [{ hour: r.hour, osmolality: r.v.osmolality, day: r.day, sessionId: r.session.id }]
      : [],
  )
}

// ---------------------------------------------------------------- timeline

export interface TimelineDot {
  day: string
  hour: number
  kind: SessionKind
  sessionId: string
  label: string
}

export function timelineDots(ds: DerivedDataset, days: ReadonlySet<string>): TimelineDot[] {
  return ds.sessions
    .filter((s) => days.has(s.localDay))
    .map((s) => ({
      day: s.localDay,
      hour: s.localHour,
      kind: sessionKind(s),
      sessionId: s.id,
      label: `${sessionKind(s)} session, ${s.voids.length} void${s.voids.length === 1 ? '' : 's'}`,
    }))
}

export function lastDays(ds: DerivedDataset, n: number | null): DerivedDay[] {
  return n === null ? ds.days : ds.days.slice(-n)
}

// ---------------------------------------------------------------- stool

/** Sessions that count as a stool under the single presence rule (isStoolSession). */
export function stoolSessions(ds: DerivedDataset): DerivedSession[] {
  return ds.sessions.filter(isStoolSession)
}

export interface CalendarCell {
  day: string
  /** Monday-based week index from the first day's week */
  week: number
  /** 0 = Monday .. 6 = Sunday */
  weekday: number
  /** Bristol type of the last stool of the day, or null */
  bristol: number | null
  count: number
}

/** Calendar cells for every day in the dataset; Bristol shown is the day's last stool. */
export function bristolCalendar(ds: DerivedDataset): CalendarCell[] {
  const first = ds.days[0] ? parseDay(ds.days[0].day) : null
  if (!first) return []
  const firstWeekday = (first.getUTCDay() + 6) % 7
  const startMs = first.getTime() - firstWeekday * 86_400_000
  const byDay = new Map<string, { bristol: number | null; count: number }>()
  for (const s of ds.sessions) {
    if (!s.stool || !isStoolSession(s)) continue
    const cur = byDay.get(s.localDay) ?? { bristol: null, count: 0 }
    cur.count += 1
    if (s.stool.bristol !== null) cur.bristol = s.stool.bristol
    byDay.set(s.localDay, cur)
  }
  return ds.days.flatMap((d) => {
    const date = parseDay(d.day)
    if (!date) return []
    const offset = Math.round((date.getTime() - startMs) / 86_400_000)
    const e = byDay.get(d.day)
    return [{ day: d.day, week: Math.floor(offset / 7), weekday: offset % 7, bristol: e?.bristol ?? null, count: e?.count ?? 0 }]
  })
}

/** Counts of stool sessions by local start hour, 24 bins. */
export function stoolHourCounts(ds: DerivedDataset): { hour: number; count: number }[] {
  const counts = new Array<number>(24).fill(0)
  for (const s of stoolSessions(ds)) {
    const h = Math.min(23, Math.max(0, Math.floor(s.localHour)))
    counts[h] = (counts[h] ?? 0) + 1
  }
  return counts.map((count, hour) => ({ hour, count }))
}

export type TimingPhase = 'Time to first' | 'Active evacuation' | 'Wrap-up'
export const TIMING_PHASES: readonly TimingPhase[] = ['Time to first', 'Active evacuation', 'Wrap-up']

export interface TimingSegment {
  sessionId: string
  label: string
  phase: TimingPhase
  seconds: number
}

/** Stacked timing segments for the last `limit` stool sessions that have any timing. */
export function stoolTimingSegments(ds: DerivedDataset, limit = 30): TimingSegment[] {
  const rows = stoolSessions(ds)
    .filter((s) => s.stool && (s.stool.timeToFirstS !== null || s.stool.activeEvacuationS !== null || s.stool.wrapUpS !== null))
    .slice(-limit)
  // The label is the bar's y key, so it must be unique per session: two stools in the same
  // hour would otherwise stack into one bar and double its length.
  const seen = new Map<string, number>()
  return rows.flatMap((s) => {
    const st = s.stool
    if (!st) return []
    const base = `${s.localDay} ${fmtHour(s.localHour)}`
    const n = (seen.get(base) ?? 0) + 1
    seen.set(base, n)
    const label = n === 1 ? base : `${base} (${n})`
    const parts: [TimingPhase, number | null][] = [
      ['Time to first', st.timeToFirstS],
      ['Active evacuation', st.activeEvacuationS],
      ['Wrap-up', st.wrapUpS],
    ]
    return parts.flatMap(([phase, seconds]) => (seconds === null ? [] : [{ sessionId: s.id, label, phase, seconds }]))
  })
}

export interface WadPoint {
  bristol: number
  wads: number
}

export function wadsVsBristol(ds: DerivedDataset): WadPoint[] {
  return stoolSessions(ds).flatMap((s) =>
    s.stool && s.stool.bristol !== null && s.stool.tpWads !== null ? [{ bristol: s.stool.bristol, wads: s.stool.tpWads }] : [],
  )
}

// ---------------------------------------------------------------- session detail

export interface MetricRow {
  id: string
  def: MetricDef | undefined
  mv: MetricValue
  kind: MetricKind
  /** null for session scope, else the void index */
  voidIndex: number | null
}

/** Every metric value of a session (session scope and per void), grouped by effective kind. */
export function groupSessionMetrics(
  session: DerivedSession,
  defs: ReadonlyMap<string, MetricDef>,
): Record<MetricKind, MetricRow[]> {
  const out: Record<MetricKind, MetricRow[]> = { measured: [], derived: [], modeled: [] }
  const push = (id: string, mv: MetricValue, voidIndex: number | null): void => {
    const def = defs.get(id)
    out[effectiveKind(def, mv)].push({ id, def, mv, kind: effectiveKind(def, mv), voidIndex })
  }
  for (const [id, mv] of Object.entries(session.metrics)) push(id, mv, null)
  for (const v of session.voids) for (const [id, mv] of Object.entries(v.metrics)) push(id, mv, v.index)
  for (const k of Object.keys(out) as MetricKind[]) {
    out[k].sort((a, b) => a.id.localeCompare(b.id) || (a.voidIndex ?? -1) - (b.voidIndex ?? -1))
  }
  return out
}

/**
 * Raw rows behind a metric value. Inputs are resolved through the registry: an input that
 * is itself a metric (urine.flow.time, urine.active_time) is replaced by that metric's own
 * inputs, transitively, until the ids are raw series. Every id met on the way that is a
 * rawSeries key of the session is returned, in the order met, with the value's own source
 * field (MetricValue.src, which may join several fields with '+') first. Without a registry
 * only the metric's direct inputs are read. The rows are the session's: rawSeries is not
 * split by void, so for a multi-void session they cover every void.
 */
export function rawRowsForMetric(
  session: DerivedSession,
  def: MetricDef | undefined,
  mv: MetricValue | undefined,
  registry?: ReadonlyMap<string, MetricDef> | readonly MetricDef[],
): { series: string; rows: DerivedSession['rawSeries'][string] }[] {
  const defs: ReadonlyMap<string, MetricDef> =
    registry === undefined ? new Map() : registry instanceof Map ? registry : registryIndex(registry as readonly MetricDef[])
  const raw = session.rawSeries ?? {}
  const wanted: string[] = []
  const seen = new Set<string>()
  const visit = (id: string): void => {
    const key = id.trim()
    if (key === '' || seen.has(key)) return
    seen.add(key)
    if (Object.hasOwn(raw, key)) wanted.push(key)
    const inner = defs.get(key)
    for (const i of inner?.inputs ?? []) visit(i)
  }
  if (typeof mv?.src === 'string') for (const part of mv.src.split('+')) visit(part)
  for (const i of def?.inputs ?? []) visit(i)
  return wanted.flatMap((series) => {
    const rows = raw[series]
    return rows && rows.length > 0 ? [{ series, rows }] : []
  })
}

// ---------------------------------------------------------------- glossary

export function filterRegistry(registry: readonly MetricDef[], query: string): MetricDef[] {
  const q = query.trim().toLowerCase()
  const sorted = [...registry].sort((a, b) => a.id.localeCompare(b.id))
  if (q === '') return sorted
  const terms = q.split(/\s+/)
  return sorted.filter((d) => {
    const hay = `${d.id} ${d.label} ${d.unit} ${d.kind} ${d.scope} ${d.description} ${d.formula} ${d.guard} ${d.citation?.text ?? ''}`.toLowerCase()
    return terms.every((t) => hay.includes(t))
  })
}

/** Median of a day-scope metric over the given days, for coverage-style summaries. */
export function medianOfDays(days: readonly DerivedDay[], id: string): number | null {
  return median(days.map((d) => (isExplicitlyUnobserved(d.metrics[id]) ? null : numeric(d.metrics[id]))))
}

/**
 * Overview text for sessions derive left out (coverage.sessionsDropped), or null when none
 * were dropped or the field is absent.
 */
export function droppedSessionsText(cov: Pick<DerivedDataset['coverage'], 'sessionsDropped'>): string | null {
  const d = cov.sessionsDropped
  if (!d) return null
  const count = (x: unknown): number => (typeof x === 'number' && Number.isFinite(x) && x > 0 ? Math.floor(x) : 0)
  const implausible = count(d.implausibleStart)
  const unparseable = count(d.unparseableStart)
  const total = implausible + unparseable
  if (total === 0) return null
  const why: string[] = []
  if (unparseable > 0) why.push(`${unparseable} with a start time that could not be read`)
  if (implausible > 0) why.push(`${implausible} with a start time outside the plausible range (before 2015 or in the future)`)
  return `${total} ${total === 1 ? 'session was' : 'sessions were'} left out: ${why.join('; ')}.`
}
