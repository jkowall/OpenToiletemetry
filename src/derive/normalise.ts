/**
 * Raw Throne session to DerivedSession. Tolerates garbage: wrong types, missing fields,
 * unknown series and unparseable timestamps never throw; they become nulls with reasons.
 * See docs/METRIC_SPEC.md, "Normalisation".
 */
import type {
  ColorSample,
  DerivedSession,
  MetricValue,
  StoolRecord,
  VoidRecord,
} from '../contracts/derived.ts'
import {
  MAX_COLOR_SAMPLES,
  NOT_TIMED_BY_DEVICE_REASON,
  decimateEvenly,
  isPhotoOrManualEntry,
} from '../contracts/derived.ts'
import type { Settings } from '../contracts/settings.ts'
import {
  THRONE_SERIES as S,
  type ThroneMetric,
  type ThroneScores,
  type ThroneSession,
} from '../contracts/throne.ts'
import { hexToLab, summariseLab, type Lab } from './color.ts'
import { SESSION_METRICS } from './metrics/session.ts'
import { VOLUME_NOT_REPORTED_WITH_STOOL, type SessionFacts, type SessionInput, type VoidFacts, type VoidInput } from './metrics/types.ts'
import { VOID_METRICS } from './metrics/void.ts'
import {
  asBristol,
  compareInstants,
  elapsedSeconds,
  finiteNumber,
  habitCount,
  habitSeconds,
  instantGapExceeds,
  isRecord,
  normaliseHex,
  parseBuoyancy,
  parseInstant,
  parseNumericSeriesWithReason,
  parseSizeClass,
  type Instant,
} from './parse.ts'
import { ExactSum } from './exact.ts'
import { effectiveSettings, type EffectiveSettings } from './settings.ts'
import { isInSleepWindow } from './sleep.ts'
import { localDayOf, localHourOf } from './time.ts'
import { absent, fact, missing, type Fact } from './values.ts'

const LATE_UPDATE_MS = 3_600_000

/** Where rows with an unparseable timestamp sort: before every real instant. */
const UNTIMED: Instant = { ms: Number.NEGATIVE_INFINITY, sub: '' }

interface Row {
  series: string
  timestamp: string
  value: unknown
  /** the row's instant at full wire precision; UNTIMED when unparseable so it sorts first */
  at: Instant
  index: number
}

/**
 * Rows in (timestamp, original index) order. Timestamps are compared at full wire
 * precision, so the array index decides only between genuinely equal instants.
 */
function byTimeThenIndex(a: Row, b: Row): number {
  return compareInstants(a.at, b.at) || a.index - b.index
}

function rawValueString(v: unknown): string {
  if (typeof v === 'string') return v
  if (v === undefined) return ''
  return JSON.stringify(v) ?? ''
}

/** Rows grouped by series, sorted by (timestamp, index), plus the provenance copy. */
class SeriesTable {
  readonly bySeries = new Map<string, Row[]>()
  /**
   * Null-prototype record: series names come from the API, so a series called
   * 'constructor', 'toString' or '__proto__' must become an ordinary own key.
   */
  readonly rawSeries: Record<string, ThroneMetric[]> = Object.create(null) as Record<string, ThroneMetric[]>

  constructor(metrics: unknown) {
    if (!Array.isArray(metrics)) return
    metrics.forEach((m: unknown, index) => {
      if (!isRecord(m) || typeof m.series !== 'string') return
      const timestamp = typeof m.timestamp === 'string' ? m.timestamp : ''
      const row: Row = {
        series: m.series,
        timestamp,
        value: m.value,
        at: parseInstant(timestamp) ?? UNTIMED,
        index,
      }
      const list = this.bySeries.get(row.series)
      if (list === undefined) this.bySeries.set(row.series, [row])
      else list.push(row)
      const raw = { series: row.series, timestamp, value: rawValueString(m.value) }
      const rawList = Object.hasOwn(this.rawSeries, row.series) ? this.rawSeries[row.series] : undefined
      if (rawList === undefined) this.rawSeries[row.series] = [raw]
      else rawList.push(raw)
    })
    for (const list of this.bySeries.values()) list.sort(byTimeThenIndex)
  }

  rows(series: string): Row[] {
    return this.bySeries.get(series) ?? []
  }

  has(series: string): boolean {
    return this.bySeries.has(series)
  }

  /** The latest row of a series wins; its parsed numeric value or a reason. */
  latestNumber(series: string): Fact<number> {
    const rows = this.rows(series)
    const last = rows[rows.length - 1]
    if (last === undefined) return absent(`${series} not present`)
    return numericFact(series, last.value)
  }

  latestRaw(series: string): Row | undefined {
    const rows = this.rows(series)
    return rows[rows.length - 1]
  }
}

/** A parsed numeric series value as a fact, with the parse failure as its reason. */
function numericFact(series: string, raw: unknown): Fact<number> {
  const p = parseNumericSeriesWithReason(series, raw)
  return p.value === null ? missing(`${series} ${p.reason}`) : fact(p.value, series)
}

/** First candidate with a value wins; otherwise the first candidate's reason. */
function firstOf<T>(...candidates: Fact<T>[]): Fact<T> {
  for (const c of candidates) if (c.value !== null) return c
  const reasons = candidates.map((c) => c.reason).filter((r): r is string => r !== undefined)
  return missing(reasons.join('; ') || 'not present')
}

function habitFact(
  habits: Record<string, unknown> | undefined,
  field: string,
  parse: (raw: unknown) => number | null,
): Fact<number> {
  const raw = habits?.[field]
  const src = `bathroomHabits.${field}`
  if (raw === undefined || raw === null) return missing(`${src} not present`)
  const v = parse(raw)
  return v === null ? missing(`${src} value is not valid`) : fact(v, src)
}

type ScoreKey = keyof ThroneScores

/**
 * Documented range of each vendor score (contracts/throne.ts, ThroneScores). The
 * hydration score has no documented scale, so any finite number passes.
 */
export const SCORE_RANGES: Readonly<Record<ScoreKey, { lo: number; hi: number; integer: boolean } | null>> = {
  gutHealthScore: { lo: 0, hi: 100, integer: false },
  bathroomHabitsScore: { lo: 1, hi: 4, integer: false },
  bristolStoolScale: { lo: 1, hi: 7, integer: true },
  hydrationScore: null,
}

const SCORE_KEYS = ['bathroomHabitsScore', 'bristolStoolScale', 'gutHealthScore', 'hydrationScore'] as const

/** One score: a finite JSON number inside its documented range, or the reason it is not. */
function validateScore(scores: Record<string, unknown>, key: ScoreKey): Fact<number> {
  const raw = scores[key]
  const src = `scores.${key}`
  if (raw === undefined || raw === null) return missing(`${src} not present`)
  const v = finiteNumber(raw)
  if (v === null) return missing(`${src} is not a number`)
  const range = SCORE_RANGES[key]
  if (range === null) return fact(v, src)
  if (v < range.lo || v > range.hi) {
    return missing(`${src} is outside the documented range ${range.lo} to ${range.hi}`)
  }
  if (range.integer && !Number.isInteger(v)) {
    return missing(`${src} is not a whole number ${range.lo} to ${range.hi}`)
  }
  return fact(v === 0 ? 0 : v, src)
}

/**
 * Vendor scores, validated ONCE. `scores` is what the dataset stores (DerivedSession.scores,
 * the score card): the validated value, or null when the wire value was unusable, so no
 * consumer can render a number outside its documented scale. `facts` carry the reason
 * and feed the score metrics, so the card and the metric can never disagree.
 */
function validateScores(raw: unknown): { scores: ThroneScores; facts: Record<ScoreKey, Fact<number>> } {
  const rec = isRecord(raw) ? raw : {}
  const scores: ThroneScores = {}
  const facts = {} as Record<ScoreKey, Fact<number>>
  for (const key of SCORE_KEYS) {
    const f = validateScore(rec, key)
    facts[key] = f
    if (Object.hasOwn(rec, key)) scores[key] = f.value
  }
  return { scores, facts }
}

/** Null-prototype copy of the string-valued entries (keys come from the API). */
function stringRecord(raw: unknown): Record<string, string> {
  const out = Object.create(null) as Record<string, string>
  if (!isRecord(raw)) return out
  for (const [k, v] of Object.entries(raw)) if (typeof v === 'string') out[k] = v
  return out
}

function classFact<T extends string>(
  table: SeriesTable,
  series: string,
  parse: (raw: unknown) => T | null,
): Fact<T> {
  const last = table.latestRaw(series)
  if (last === undefined) return missing(`${series} not present`)
  const v = parse(last.value)
  return v === null ? missing(`${series} value is not a recognised class`) : fact(v, series)
}

/**
 * The chosen Bristol type: the validated numeric score, else the latest `user-input.bss`
 * row, else the latest `bss` row. Series rows follow the count rule (a string of digits);
 * a JSON number is accepted on the numeric score field only.
 */
function bristolFact(table: SeriesTable, fromScore: Fact<number>): Fact<number> {
  const fromSeries = (series: string): Fact<number> => {
    const last = table.latestRaw(series)
    if (last === undefined) return missing(`${series} not present`)
    const v = asBristol(last.value)
    return v === null ? missing(`${series} is not a type 1 to 7`) : fact(v, series)
  }
  return firstOf(fromScore, fromSeries(S.userBss), fromSeries(S.bss))
}

/**
 * Which input supplied the chosen Bristol type, read from the winning fact itself (never
 * inferred by matching values: an older user row can share the value of a vendor score).
 */
function bristolSource(chosen: Fact<number>): StoolRecord['bristolSource'] {
  if (chosen.value === null) return null
  if (chosen.src === S.userBss) return 'user'
  if (chosen.src === S.bss) return 'device'
  return 'score'
}

/**
 * Stool timing and count series. A row of one of these is evidence of a stool only when
 * its parsed value is above 0: the API sends active-time.poo = '0' on nearly every device
 * visit, stool or not (real-account probe, F5).
 */
const STOOL_TIMING_SERIES: readonly string[] = [
  S.activeTimePoo,
  S.pooTimeToFirst,
  S.habitsTimeToFirst,
  S.habitsEvacuations,
  S.habitsActiveEvacuation,
  S.habitsWrapUp,
]

/** The bathroomHabits fields that are stool timing or counts, with their parse rule. */
const STOOL_TIMING_HABITS: ReadonlyArray<readonly [string, (raw: unknown) => number | null]> = [
  ['timeToFirstEvacuationS', habitSeconds],
  ['activeEvacuationTimeS', habitSeconds],
  ['wrapUpTimeS', habitSeconds],
  ['numberOfEvacuations', habitCount],
]

/** The user's own stool entries (text rule); evidence only when they hold an entry. */
const STOOL_TEXT_SERIES: readonly string[] = [S.userStoolFeatures, S.userSymptoms, S.userPooSize]

/** A parsed number above 0: the only timing or count value that is evidence of an activity. */
function isPositive(f: Fact<number>): boolean {
  return f.value !== null && f.value > 0
}

/** Some row of a numeric series parses to a value above 0. */
function anyPositiveRow(table: SeriesTable, series: string): boolean {
  return table.rows(series).some((r) => isPositive(numericFact(series, r.value)))
}

/**
 * Positive evidence of urination in a session's rows (VOID CONSTRUCTION): a documented
 * urine.* row whose value passes its parse rule (a valid colour, or a number above 0), or
 * an active-time.pee row above 0. A zero, empty or invalid row is not evidence: the API
 * sends active-time.pee = '0' on stool-only visits and on visits with neither activity
 * (F5, F11). Unknown urine.* series have no parse rule and are not evidence.
 */
function hasUrineEvidence(table: SeriesTable): boolean {
  for (const [series, rows] of table.bySeries) {
    if (series === S.urineColor) {
      if (rows.some((r) => normaliseHex(r.value) !== null)) return true
    } else if (series.startsWith('urine.') || series === S.activeTimePee) {
      if (rows.some((r) => isPositive(numericFact(series, r.value)))) return true
    }
  }
  return false
}

/** One void as built from the rows: its record, its facts and its instant at full precision. */
interface BuiltVoid {
  record: Omit<VoidRecord, 'metrics'>
  facts: VoidFacts
  /** the instant of the urine.volume row; the session start when there is no usable row */
  at: Instant
}

/**
 * Per-void series matched one-to-one by rank with the urine.volume rows. urine.color.avg
 * is NOT one of them: it is a within-void series of samples (F3), assigned to voids by
 * time window (voidColours).
 */
const PER_VOID = {
  qAvgMlS: S.urineFlowAvg,
  qMaxMlS: S.urineFlowMax,
  activeS: S.activeTimePee,
  osmolality: S.urineOsmolality,
} as const

/** The colour facts of one void. */
interface VoidColour {
  hex: Fact<string>
  lab: Fact<Lab>
  /** the valid samples the summary was taken from, in (timestamp, index) order */
  samples: { at: Instant; hex: string }[]
}

function colourMissing(reason: string, isAbsent = false): VoidColour {
  return isAbsent
    ? { hex: absent(reason), lab: absent(reason), samples: [] }
    : { hex: missing(reason), lab: missing(reason), samples: [] }
}

/**
 * VoidRecord.colorSamples (O5): the valid samples with a usable instant, as seconds from
 * the void's instant (millisecond precision), spread evenly down to MAX_COLOR_SAMPLES.
 */
function colourSamplesFrom(samples: readonly { at: Instant; hex: string }[], voidAt: Instant): ColorSample[] {
  if (!Number.isFinite(voidAt.ms)) return []
  const timed = samples
    .filter((x) => Number.isFinite(x.at.ms))
    .map((x) => ({ offsetS: Math.round(x.at.ms - voidAt.ms) / 1000, hex: x.hex }))
  return decimateEvenly(timed, MAX_COLOR_SAMPLES)
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? '' : 's'}`
}

/**
 * Summarise the colour samples of one void: every row is parsed with normaliseHex and the
 * invalid ones are skipped. The void colour (hex) is the medoid, the sample nearest the
 * per-channel CIELAB median, so it is a colour the device reported; `lab` is the median
 * itself. Null only when no sample is valid. `windowNote` says how many rows fell outside
 * the void window, for the provenance ('' when none did).
 */
function summariseColour(rows: readonly Row[], windowNote: string): VoidColour {
  const series = S.urineColor
  const valid: { hex: string; lab: Lab; at: Instant }[] = []
  for (const r of rows) {
    const hex = normaliseHex(r.value)
    const lab = hex === null ? null : hexToLab(hex)
    if (hex !== null && lab !== null) valid.push({ hex, lab, at: r.at })
  }
  const summary = summariseLab(valid.map((v) => v.lab))
  if (summary === null) return colourMissing(`${series}: 0 valid of ${plural(rows.length, 'sample')}`)
  const counts =
    valid.length === rows.length ? plural(rows.length, 'sample') : `${valid.length} valid of ${plural(rows.length, 'sample')}`
  const window = windowNote === '' ? '' : `; ${windowNote}`
  return {
    hex: fact(valid[summary.medoid]!.hex, `${series} (medoid of ${counts}${window})`),
    lab: fact(summary.median, `${series} (CIELAB median of ${counts}${window})`),
    samples: valid.map((v) => ({ at: v.at, hex: v.hex })),
  }
}

/**
 * Assign the urine.color.avg samples to the voids by TIME WINDOW, never by rank
 * (VOID CONSTRUCTION). Rows are in (timestamp, index) order.
 *  - one void: every row in (start, end]. When none falls inside, every row is used and
 *    the count is recorded in the provenance.
 *  - several voids: void k takes the rows in [at_k, at_{k+1}) of the urine.volume
 *    instants; the last window runs to the end, inclusive. Rows outside every window are
 *    ignored. When a volume instant is unparseable or two are equal, the rows cannot be
 *    split and the colour is null on every void.
 * An unusable end leaves the last window open.
 */
function voidColours(
  table: SeriesTable,
  count: number,
  volumeRows: readonly Row[],
  start: Instant,
  end: Instant | null,
): VoidColour[] {
  const series = S.urineColor
  const rows = table.rows(series)
  if (rows.length === 0) return Array.from({ length: count }, () => colourMissing(`${series} not present`, true))
  const beforeEnd = (r: Row) => end === null || compareInstants(r.at, end) <= 0

  if (count === 1) {
    const inside = rows.filter((r) => Number.isFinite(r.at.ms) && compareInstants(r.at, start) > 0 && beforeEnd(r))
    if (inside.length === 0) return [summariseColour(rows, `none inside the visit window, so the ${plural(rows.length, 'row')} outside it ${rows.length === 1 ? 'was' : 'were'} used`)]
    const out = rows.length - inside.length
    return [summariseColour(inside, out === 0 ? '' : `${plural(out, 'row')} outside the visit window ignored`)]
  }

  const instants = volumeRows.map((r) => r.at)
  const splittable =
    instants.every((at) => Number.isFinite(at.ms)) &&
    instants.every((at, k) => k === 0 || compareInstants(instants[k - 1]!, at) < 0)
  if (!splittable) {
    return Array.from({ length: count }, () =>
      colourMissing(`${series} rows cannot be split between voids (the urine.volume instants are missing or equal)`),
    )
  }
  const windows: Row[][] = instants.map(() => [])
  let outside = 0
  for (const r of rows) {
    let k = -1
    if (Number.isFinite(r.at.ms) && beforeEnd(r)) {
      for (let j = instants.length - 1; j >= 0; j--) {
        if (compareInstants(r.at, instants[j]!) >= 0) {
          k = j
          break
        }
      }
    }
    if (k < 0) outside++
    else windows[k]!.push(r)
  }
  const note = outside === 0 ? '' : `${plural(outside, 'row')} outside every void window ignored`
  return windows.map((w) =>
    w.length === 0 ? colourMissing(`no ${series} rows in this void window`) : summariseColour(w, note),
  )
}

function buildVoidFacts(
  table: SeriesTable,
  sessionId: string,
  start: Instant,
  end: Instant | null,
  hasUrination: boolean,
  hasStool: boolean,
): BuiltVoid[] {
  const volumeRows = table.rows(S.urineVolume)
  const count = volumeRows.length > 0 ? volumeRows.length : hasUrination || hasUrineEvidence(table) ? 1 : 0
  if (count === 0) return []

  const matchedRow = (series: string, k: number): Row | Fact<never> => {
    const rows = table.rows(series)
    if (rows.length === 0) return missing<never>(`${series} not present`)
    if (rows.length !== count) {
      return missing<never>(`${rows.length} ${series} rows for ${count} voids: ambiguous, not matched`)
    }
    return rows[k] as Row
  }
  const isRow = (x: Row | Fact<never>): x is Row => 'index' in x
  const numeric = (series: string, k: number): Fact<number> => {
    const r = matchedRow(series, k)
    return isRow(r) ? numericFact(series, r.value) : r
  }
  const colours = voidColours(table, count, volumeRows, start, end)

  const out: BuiltVoid[] = []
  for (let k = 0; k < count; k++) {
    const volRow = volumeRows[k]
    let volume: Fact<number>
    let t: string | null = null
    let at = start
    if (volRow === undefined) {
      // F1: the device reports volume and flow only on pee-only visits, never when the
      // visit also has stool, so a combined visit's void says so instead of looking broken
      volume = missing(hasStool ? VOLUME_NOT_REPORTED_WITH_STOOL : `${S.urineVolume} not present`)
    } else {
      volume = numericFact(S.urineVolume, volRow.value)
      // F4: the row marks the void START, usually at startTime itself. t is set whenever
      // the row has a usable instant, even one equal to the session start, so "row at the
      // start" (measured timing) and "no row" (no timing) stay distinct. The emitted
      // string keeps the fixed millisecond form every other timestamp in the dataset has;
      // `at` keeps the full wire precision.
      if (Number.isFinite(volRow.at.ms)) {
        t = new Date(volRow.at.ms).toISOString()
        at = volRow.at
      }
    }
    const facts: VoidFacts = {
      volumeMl: volume,
      qAvgMlS: numeric(PER_VOID.qAvgMlS, k),
      qMaxMlS: numeric(PER_VOID.qMaxMlS, k),
      activeS: numeric(PER_VOID.activeS, k),
      osmolality: numeric(PER_VOID.osmolality, k),
      colorHex: colours[k]!.hex,
      colorLab: colours[k]!.lab,
    }
    const qAvg = facts.qAvgMlS.value
    const qMax = facts.qMaxMlS.value
    out.push({
      record: {
        key: `${sessionId}#v${k}`,
        index: k,
        t,
        volumeMl: facts.volumeMl.value,
        qAvgMlS: qAvg,
        qMaxMlS: qMax,
        activeS: facts.activeS.value,
        osmolality: facts.osmolality.value,
        colorHex: facts.colorHex.value,
        colorSamples: colourSamplesFrom(colours[k]!.samples, at),
        flowAvailable: qAvg !== null && qMax !== null && qAvg > 0 && qMax > 0 && qAvg <= qMax,
        // F2: about 18% of real flow voids carry urine.flow.avg without urine.flow.max; the
        // average is still a measurement, unless a present peak contradicts it
        avgFlowAvailable: qAvg !== null && qAvg > 0 && (qMax === null || qAvg <= qMax),
      },
      facts,
      at,
    })
  }
  return out
}

/** Evaluate a list of entries into a keyed metrics record, in registry order. */
export function evaluateAll<I>(
  entries: ReadonlyArray<{ def: { id: string }; evaluate: (i: I) => MetricValue }>,
  input: I,
): Record<string, MetricValue> {
  const out: Record<string, MetricValue> = {}
  for (const e of entries) out[e.def.id] = e.evaluate(input)
  return out
}

/** Internal result: the session plus the facts derive needs for context metrics. */
export interface NormalisedSession {
  session: DerivedSession
  facts: SessionFacts
  voidInputs: VoidInput[]
  startMs: number
  /** the start at full wire precision (startMs plus the digits below the millisecond) */
  start: Instant
  /**
   * The instant of each void at full wire precision, aligned with session.voids: the
   * urine.volume row, else the session start. The day builder measures coverage gaps and
   * void intervals on these, not on the millisecond strings the dataset emits.
   */
  voidInstants: Instant[]
  updatedMs: number | null
}

/** Why a raw record did not become a session. */
export type DropReason = 'not-a-session' | 'excluded' | 'deleted' | 'unparseable-start'

export type NormaliseOutcome =
  | { session: NormalisedSession; dropped?: undefined }
  | { session: null; dropped: DropReason }

/**
 * true when `updated` is more than one hour after `created`, compared at full wire
 * precision: exactly one hour is not late, one hour and a microsecond is.
 */
function isLateUpdate(created: Instant | null, updated: Instant | null): boolean {
  if (created === null || updated === null) return false
  return instantGapExceeds(updated, created, LATE_UPDATE_MS)
}

/**
 * Normalise one raw session with already-effective settings, or say why it was left out:
 * not a record with an id, excluded, deleted, or an unparseable startTime.
 */
export function normaliseOutcome(raw: unknown, settings: EffectiveSettings): NormaliseOutcome {
  if (!isRecord(raw)) return { session: null, dropped: 'not-a-session' }
  const id = raw.id
  if (typeof id !== 'string' || id === '') return { session: null, dropped: 'not-a-session' }
  if (settings.excludedSessionIds.includes(id)) return { session: null, dropped: 'excluded' }
  if (typeof raw.deletedAt === 'string' && raw.deletedAt !== '') return { session: null, dropped: 'deleted' }
  const start = parseInstant(raw.startTime)
  if (start === null) return { session: null, dropped: 'unparseable-start' }
  const startMs = start.ms

  const tz = settings.timezone
  const end = parseInstant(raw.endTime)
  const endUsable = end !== null && compareInstants(end, start) >= 0
  const created = parseInstant(raw.created)
  const updated = parseInstant(raw.updated)
  const updatedMs = updated === null ? null : updated.ms

  const table = new SeriesTable(raw.metrics)
  const habits = isRecord(raw.bathroomHabits) ? raw.bathroomHabits : undefined
  const { scores, facts: scoreFacts } = validateScores(raw.scores)
  const hasStool = raw.hasStool === true
  const hasUrination = raw.hasUrination === true

  // the exact difference of the two timestamps, converted to seconds and rounded once
  const elapsed = end !== null && endUsable ? elapsedSeconds(end, start) : null
  // A photo or manual entry was not timed by the device: its endTime repeats the start
  // (F9), so end minus start is not a duration and is never read as 0 s (owner decision
  // 2026-12-11). Checked first, so the reason is the same whatever the end time holds.
  const timestampDurationS: Fact<number> = isPhotoOrManualEntry(raw.type)
    ? missing(NOT_TIMED_BY_DEVICE_REASON)
    : end === null
      ? missing('endTime missing or unparseable')
      : elapsed === null
        ? missing('endTime is before startTime')
        : elapsed.value === null
          ? missing(`endTime minus startTime: ${elapsed.reason}`)
          : fact(elapsed.value, 'endTime-startTime')

  // voids first: the urination active time of the visit is the sum over its voids
  const voidFacts = buildVoidFacts(table, id, start, endUsable ? end : null, hasUrination, hasStool)

  const facts: SessionFacts = {
    totalSessionS: firstOf(
      habitFact(habits, 'totalSessionTimeS', habitSeconds),
      table.latestNumber(S.habitsTotalSessionTime),
    ),
    timestampDurationS,
    gutHealth: scoreFacts.gutHealthScore,
    hydration: scoreFacts.hydrationScore,
    bathroomHabits: scoreFacts.bathroomHabitsScore,
    bristol: bristolFact(table, scoreFacts.bristolStoolScale),
    buoyancy: classFact(table, S.pooBuoyancy, parseBuoyancy),
    diameter: classFact(table, S.pooDiameter, parseSizeClass),
    volume: classFact(table, S.pooVolume, parseSizeClass),
    // poo.time-to-first-evacuation is NOT a fallback: it equals the habits value in only
    // about 20% of the visits that carry both (real-account probe, F8)
    timeToFirstS: firstOf(
      habitFact(habits, 'timeToFirstEvacuationS', habitSeconds),
      table.latestNumber(S.habitsTimeToFirst),
    ),
    activeEvacuationS: firstOf(
      habitFact(habits, 'activeEvacuationTimeS', habitSeconds),
      table.latestNumber(S.habitsActiveEvacuation),
    ),
    wrapUpS: firstOf(habitFact(habits, 'wrapUpTimeS', habitSeconds), table.latestNumber(S.habitsWrapUp)),
    evacuations: firstOf(
      habitFact(habits, 'numberOfEvacuations', habitCount),
      table.latestNumber(S.habitsEvacuations),
    ),
    tpWads: firstOf(habitFact(habits, 'totalTpWads', habitCount), table.latestNumber(S.habitsTpWads)),
    activePooS: table.latestNumber(S.activeTimePoo),
    activeTotalS: table.latestNumber(S.activeTimeTotal),
    activePeeSumS: peeActiveSum(table, voidFacts.length),
  }

  // The StoolRecord exists when the session carries POSITIVE stool input (contract): the
  // flag, a valid Bristol type or class, a user entry, or a timing or count above 0. A zero
  // row or an empty JSON array is not input. Whether the session COUNTS as a stool is
  // decided by the single presence rule, isStoolSession; a record that holds only timing
  // is not a stool. A positive paper count also keeps the record, so the replay and HUD
  // keep the recorded paper events, but it is not stool evidence (isStoolSession ignores it).
  const userFeatures = textRows(table, S.userStoolFeatures)
  const userSymptoms = textRows(table, S.userSymptoms)
  const hasStoolData =
    hasStool ||
    facts.bristol.value !== null ||
    facts.volume.value !== null ||
    facts.diameter.value !== null ||
    facts.buoyancy.value !== null ||
    STOOL_TEXT_SERIES.some((s) => textRows(table, s).length > 0) ||
    STOOL_TIMING_SERIES.some((s) => anyPositiveRow(table, s)) ||
    STOOL_TIMING_HABITS.some(([field, parse]) => isPositive(habitFact(habits, field, parse))) ||
    isPositive(facts.tpWads)

  const stool: StoolRecord | null = hasStoolData
    ? {
        bristol: facts.bristol.value,
        bristolSource: bristolSource(facts.bristol),
        buoyancy: facts.buoyancy.value,
        diameter: facts.diameter.value,
        volume: facts.volume.value,
        activeS: facts.activePooS.value,
        evacuations: facts.evacuations.value,
        timeToFirstS: facts.timeToFirstS.value,
        activeEvacuationS: facts.activeEvacuationS.value,
        wrapUpS: facts.wrapUpS.value,
        tpWads: facts.tpWads.value,
        userFeatures,
        userSymptoms,
      }
    : null

  const localHour = localHourOf(startMs, tz)
  // THE sleep-membership rule (sleep.ts), the same one the awake interval of the coverage
  // predicate is built from, so the two can never disagree about an instant
  const night = isInSleepWindow(startMs, settings)

  const voidInputs: VoidInput[] = voidFacts.map((v) => ({
    record: v.record,
    facts: v.facts,
    bodyMassKg: settings.bodyMassKg,
    fit: undefined,
  }))
  const voids: VoidRecord[] = voidInputs.map((vi) => ({
    ...vi.record,
    metrics: evaluateAll(VOID_METRICS, vi),
  }))

  const startIso = new Date(startMs).toISOString()
  const session: DerivedSession = {
    id,
    start: startIso,
    // an unusable end repeats the start; durationS (null) is what says the end is unknown.
    // A photo or manual entry keeps its usable end but has no durationS (not timed).
    end: endUsable ? new Date(end.ms).toISOString() : startIso,
    localDay: localDayOf(startMs, tz),
    localHour,
    durationS: timestampDurationS.value,
    totalSessionS: facts.totalSessionS.value,
    type: typeof raw.type === 'string' ? raw.type : 'unknown',
    hasStool,
    hasUrination,
    tags: Array.isArray(raw.tags) ? raw.tags.filter((t): t is string => typeof t === 'string') : [],
    night,
    voids,
    stool,
    scores,
    insights: stringRecord(raw.insights),
    metrics: {},
    lateUpdate: isLateUpdate(created, updated),
    updated: updatedMs !== null ? new Date(updatedMs).toISOString() : typeof raw.updated === 'string' ? raw.updated : '',
    rawSeries: table.rawSeries,
  }
  const input: SessionInput = { session, facts, history: undefined }
  session.metrics = evaluateAll(SESSION_METRICS, input)
  return {
    session: { session, facts, voidInputs, startMs, start, voidInstants: voidFacts.map((v) => v.at), updatedMs },
  }
}

/**
 * Normalise one raw session with already-effective settings. Returns null for sessions
 * that are excluded, deleted, or unusable (no id or an unparseable startTime).
 */
export function normaliseWithFacts(raw: unknown, settings: EffectiveSettings): NormalisedSession | null {
  return normaliseOutcome(raw, settings).session
}

/**
 * Urination active time of the visit: the sum of the voids' active times, for the dwell
 * ratio. It exists only when EVERY void has its own valid `active-time.pee` row, which is
 * exactly when the rows match the voids one-to-one by rank (VOID CONSTRUCTION):
 *  - every row must be valid: a sum that skipped an invalid row would be incomplete;
 *  - the number of rows must equal the number of voids. With fewer rows the active time
 *    of a void is unknown (it would count as 0); with more rows the rows cannot be matched
 *    to the voids, and each void's own active time is null for the same reason.
 * The valid rows are added exactly and the sum is rounded once.
 */
function peeActiveSum(table: SeriesTable, voidCount: number): Fact<number> {
  const series = S.activeTimePee
  const rows = table.rows(series)
  if (rows.length === 0) return absent(`${series} not present`)
  const sum = new ExactSum()
  let invalid = 0
  for (const r of rows) {
    const v = parseNumericSeriesWithReason(series, r.value).value
    if (v === null) invalid++
    else sum.add(v)
  }
  if (invalid > 0) return missing(`${invalid} of ${rows.length} ${series} rows are not valid, so their sum is incomplete`)
  // no void and only zero rows: the device reported no urination time, which is a true 0
  // (F5 zero rows on stool-only visits), not rows that cannot be matched
  if (voidCount === 0 && sum.value === 0) return fact(0, series)
  if (rows.length !== voidCount) {
    return missing(
      rows.length < voidCount
        ? `${rows.length} ${series} rows for ${voidCount} voids: the active time of ${voidCount - rows.length} of the voids is unknown, so the sum is incomplete`
        : `${rows.length} ${series} rows for ${voidCount} voids: ambiguous, not matched`,
    )
  }
  const total = sum.value
  if (!Number.isFinite(total)) return missing(`the sum of the ${series} rows is not a finite number`)
  return fact(total, series)
}

/**
 * The entries of one text row. The API sends user-input.* as JSON array strings, usually
 * '[]' (F12): an array gives its non-blank string elements (trimmed) and any other non-null
 * element as JSON text, so an empty array is no entry. A blank row is no entry. Anything
 * else (a JSON object, free text, malformed JSON) is kept as one raw entry.
 */
function textEntries(value: string): string[] {
  const t = value.trim()
  if (t === '') return []
  if (t.startsWith('[')) {
    try {
      const parsed: unknown = JSON.parse(t)
      if (Array.isArray(parsed)) {
        return parsed.flatMap((x: unknown) => {
          if (typeof x === 'string') return x.trim() === '' ? [] : [x.trim()]
          if (x === null || x === undefined) return []
          return [JSON.stringify(x)]
        })
      }
    } catch {
      // not JSON: kept as one raw entry below
    }
  }
  return [value]
}

function textRows(table: SeriesTable, series: string): string[] {
  const raw = Object.hasOwn(table.rawSeries, series) ? table.rawSeries[series] : undefined
  return raw === undefined ? [] : raw.flatMap((r) => textEntries(r.value))
}

/**
 * Public entry point: normalise one raw session. Context-dependent metrics (the personal
 * fit residual, robust z, wipe index) are null with a reason here; derive fills them.
 * Returns null for excluded, deleted or unusable (no id / unparseable startTime) sessions.
 */
export function normaliseSession(raw: ThroneSession, settings: Settings): DerivedSession | null {
  return normaliseWithFacts(raw, effectiveSettings(settings))?.session ?? null
}
