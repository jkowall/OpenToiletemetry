/**
 * CONTRACT: output of the derive stage. One JSON file (derived/derived.json) that the
 * UI, the flush-script compiler, the MCP server and the OTLP exporter all read.
 * Metric ids are in metric-ids.ts; definitions in docs/METRIC_SPEC.md.
 *
 * Honesty rules (enforced by the registry, relied on by every consumer):
 *  - kind 'measured' : a Throne value, passed through (unit-normalised only).
 *  - kind 'derived'  : arithmetic on measured values. May be trended.
 *  - kind 'modeled'  : depends on assumed constants or literature models. NEVER trended;
 *                      shown per session only, always labelled, always with a lo/hi band.
 *  - A metric whose guard fails is { v: null, reason } and is never guessed.
 *
 * derived.json must be valid JSON: no NaN/Infinity anywhere (use null + reason).
 */
import type { ThroneMetric, ThroneScores, ThroneSession } from './throne.ts'
import { knownSessionType } from './throne.ts'
import type { DatasetSettings, Settings } from './settings.ts'

export type MetricKind = 'measured' | 'derived' | 'modeled'
export type MetricScope = 'void' | 'session' | 'day' | 'lifetime'

/** One registry entry. The registry generates docs/METRICS.md and all UI badges. */
export interface MetricDef {
  /** one of ALL_METRIC_IDS */
  id: string
  label: string
  /**
   * UCUM unit; '1' for dimensionless. Counts carry the annotation of what is counted
   * ('{session}', '{void}', '{evacuation}', '{wad}'); categories carry '{class}' or '{type}'.
   * A consumer shows no display unit for any curly-brace annotation.
   */
  unit: string
  /** default kind; an individual MetricValue may override it (see MetricValue.kind) */
  kind: MetricKind
  scope: MetricScope
  /** 'number' values chart; 'class' values are category strings */
  valueType: 'number' | 'class'
  /** Only numeric 'measured' and 'derived' metrics may be trendable. */
  trendable: boolean
  description: string
  /** Human-readable formula, LaTeX allowed between $...$. */
  formula: string
  /** Throne series or other metric ids this depends on. */
  inputs: string[]
  /** Plain-language condition under which the value is produced. */
  guard: string
  citation?: { text: string; url?: string }
}

export interface MetricValue {
  /** null means unavailable; `reason` is then REQUIRED. */
  v: number | string | null
  /** Range band. lo and hi are always given together, with lo <= hi. */
  lo?: number
  hi?: number
  /** Required when v is null: which guard failed or which input was missing. */
  reason?: string
  /**
   * Effective kind for THIS value when it differs from MetricDef.kind, for metrics with
   * more than one production path (e.g. session.duration is 'measured' from the vendor
   * field but 'derived' when computed as end minus start).
   */
  kind?: MetricKind
  /**
   * Which input produced the value: a Throne series or field name, e.g.
   * 'bathroomHabits.totalSessionTimeS'. On a labelled total it is instead a short prose note
   * on what the total covers (see the round-two clarifications at the end of this file).
   */
  src?: string
}

export type SizeClass = 'small' | 'medium' | 'large'
export type Buoyancy = 'sinking' | 'floating' | 'mixed'

/**
 * One urination event.
 *
 * VOID CONSTRUCTION (normative):
 *  - Let V = the urine.volume rows sorted by (timestamp, original array index).
 *  - |V| >= 1: one VoidRecord per row, index i = position in that order.
 *  - |V| == 0 and (hasUrination, or a documented urine.* row whose value passes its parse
 *    rule and, for a number, is above 0, or an active-time.pee row whose value is above 0):
 *    exactly one VoidRecord with volumeMl null. A zero, empty or invalid row is not
 *    evidence of a void: the API sends active-time.pee = '0' on stool-only visits and on
 *    visits with neither activity. A combined visit (stool and urination) carries colour
 *    and osmolality but no volume, so it still gets its one void. The device never reports
 *    volume or flow when stool is present, so that void's volume reason says so.
 *  - The one-row per-void series (urine.flow.avg, urine.flow.max, osmolality,
 *    active-time.pee) are matched ONE-TO-ONE BY RANK: if a series has exactly |V| rows (or
 *    exactly 1 row when there is exactly 1 void), the k-th row in (timestamp, index) order
 *    belongs to the k-th void. Any other count is ambiguous: that field is null on every
 *    void of the session. A row is never shared between voids. Raw rows stay in rawSeries.
 *  - urine.color.avg is a WITHIN-VOID SERIES (up to about 490 samples strictly inside the
 *    visit), never rank-matched. Rows are assigned BY TIME WINDOW: with one void, the rows
 *    in (startTime, endTime] (all rows when none falls inside); with several, void k takes
 *    [at_k, at_{k+1}) of the volume instants and the last window ends at endTime inclusive.
 *    Unparseable or equal volume instants: the colour is null on every void. Invalid
 *    samples are skipped. colorHex is the MEDOID (the valid sample nearest the per-channel
 *    CIELAB median), a colour the device reported; urine.color.b_star is the b* of the
 *    median itself. Every row stays in rawSeries.
 */
export interface VoidRecord {
  /** stable key: `${sessionId}#v${index}` */
  key: string
  index: number
  /**
   * Timestamp of the void's urine.volume row (per the real-account probe, the void START;
   * often equal to the session start), or null when the void has no usable volume row (a
   * combined visit, or a void built from other urine evidence). A consumer that needs an
   * instant treats null as the session start, without calling it measured timing.
   */
  t: string | null
  volumeMl: number | null
  qAvgMlS: number | null
  qMaxMlS: number | null
  /** active-time.pee converted from microseconds to seconds */
  activeS: number | null
  /** Throne's optical estimate; unit as delivered (believed mOsm/kg, unverified) */
  osmolality: number | null
  /**
   * normalised '#rrggbb' lowercase, or null: the medoid of the void's urine.color.avg
   * samples (VOID CONSTRUCTION), so always one of the colours the device reported
   */
  colorHex: string | null
  /**
   * The PAIR: true when qAvgMlS > 0, qMaxMlS > 0 and qAvgMlS <= qMaxMlS. Gates what needs
   * the peak: the shape factor, the peak exit speed, fit eligibility and the residual.
   */
  flowAvailable: boolean
  /**
   * The AVERAGE alone: true when qAvgMlS > 0 and, when qMaxMlS is present, qAvgMlS <=
   * qMaxMlS. About 18% of real flow voids carry urine.flow.avg without urine.flow.max, so
   * this can be true while flowAvailable is false. Gates what needs only the average: the
   * flow time, the intermittency proxy and the mean exit speed. flowAvailable implies it.
   */
  avgFlowAvailable: boolean
  /**
   * The void's valid urine.color.avg samples (the same window as colorHex, VOID
   * CONSTRUCTION), normalised '#rrggbb' lowercase, in time order, spread evenly down to at
   * most MAX_COLOR_SAMPLES (first and last kept). offsetS is seconds from the void's
   * instant: its urine.volume row (t), else the session start. Empty when the void has no
   * valid colour sample. Optional: a dataset written before the field existed has none.
   * Every raw row stays in rawSeries.
   */
  colorSamples?: ColorSample[]
  /** void-scope metric values keyed by metric id */
  metrics: Record<string, MetricValue>
}

/** One measured colour sample of a void (VoidRecord.colorSamples). */
export interface ColorSample {
  offsetS: number
  /** '#rrggbb' lowercase */
  hex: string
}

/**
 * At most this many colour samples are kept per void (VoidRecord.colorSamples) and per
 * urine event (UrineEvent.colorSamples): enough for the stream colour to follow the
 * series, while a real void (up to about 490 samples) stays small in derived.json.
 */
export const MAX_COLOR_SAMPLES = 64

/**
 * Keep at most `max` items, spread evenly over the list and always keeping the first and
 * the last (index round(k (n - 1) / (max - 1))). Order is preserved; a list that already
 * fits is returned as a copy. Pure and deterministic.
 */
export function decimateEvenly<T>(items: readonly T[], max: number): T[] {
  const n = items.length
  const m = Math.floor(max)
  if (n <= m) return [...items]
  if (m <= 0) return []
  if (m === 1) return [items[0]!]
  const out: T[] = []
  for (let k = 0; k < m; k++) out.push(items[Math.round((k * (n - 1)) / (m - 1))]!)
  return out
}

/**
 * Stool summary for a session. When a stool series repeats within a session, the row
 * with the latest (timestamp, index) wins; all rows stay in rawSeries.
 */
export interface StoolRecord {
  /** scores.bristolStoolScale, else user-input.bss, else bss */
  bristol: number | null
  /**
   * The input that supplied `bristol` (the same field as the stool.bristol MetricValue.src):
   * 'user'   : the latest user-input.bss row, a type the user entered in the app
   * 'device' : the latest bss row, the device's own observation
   * 'score'  : scores.bristolStoolScale, the vendor's scored value (its origin is not published)
   * null     : bristol is null
   */
  bristolSource: 'user' | 'device' | 'score' | null
  buoyancy: Buoyancy | null
  diameter: SizeClass | null
  volume: SizeClass | null
  /** active-time.poo converted to seconds */
  activeS: number | null
  evacuations: number | null
  timeToFirstS: number | null
  /** first to last movement */
  activeEvacuationS: number | null
  wrapUpS: number | null
  tpWads: number | null
  /**
   * The user's entries. A row holding a JSON array string (the API's usual form, often
   * '[]') contributes its non-blank string elements, trimmed, and any other element as
   * JSON text; a blank row contributes nothing; any other row is kept as one raw string
   * (JSON object or free text). An empty array is therefore no entry at all.
   */
  userFeatures: string[]
  userSymptoms: string[]
}

export interface DerivedSession {
  id: string
  /** RFC 3339 UTC */
  start: string
  end: string
  /** local calendar day OF THE START in the dataset timezone, 'YYYY-MM-DD' */
  localDay: string
  /** local clock time of the start as fractional hours, 0 <= h < 24 */
  localHour: number
  /**
   * End minus start in seconds, always from the two timestamps. null when the end time is
   * missing or unusable: a missing duration is never reported as 0. Consumers that sum
   * durations must treat a null as "unknown" and mark the total incomplete, EXCEPT on a
   * record where isPhotoOrManualEntry(type) is true: that record is left out of the sum
   * (it is not a visit with a duration), as the day and lifetime time on the toilet do.
   *
   * CONTRACT CHANGE (2026-12-11, owner decision): also null on every record of a documented
   * non-device type (APP_IMAGE, MANUAL; see isPhotoOrManualEntry), whatever its timestamps
   * say. Such a record carries endTime equal to startTime because the device did not time
   * it, so end minus start is not a duration; before this change it read as 0 s. The
   * session.duration metric is null with NOT_TIMED_BY_DEVICE_REASON on the same records
   * unless the vendor total (totalSessionS) exists. The day and lifetime time on the toilet
   * leave these records out rather than treating them as unknown.
   */
  durationS: number | null
  /** bathroomHabits.totalSessionTimeS (or its series) when the vendor produced it, else null */
  totalSessionS: number | null
  type: string
  hasStool: boolean
  hasUrination: boolean
  tags: string[]
  /** true when the local start time is inside the sleep window */
  night: boolean
  voids: VoidRecord[]
  /**
   * Non-null when hasStool is true or the session carries positive stool input: a valid
   * Bristol type, a valid poo.volume / poo.diameter / poo.buoyancy class, a non-empty user
   * entry, or a stool timing or count (active-time.poo, poo.time-to-first-evacuation, a
   * bathroomHabits field or bathroom-habits series) whose value is above 0. A paper count
   * above 0 (totalTpWads) also keeps the record so the replay keeps the recorded paper
   * events; paper alone is not a stool. A zero row or
   * an empty JSON array does not create it (the API sends active-time.poo = '0' on nearly
   * every device visit). Whether the session COUNTS as a stool is isStoolSession: a record
   * that holds only timing is not a stool, and no consumer draws or counts it as one.
   */
  stool: StoolRecord | null
  scores: ThroneScores
  insights: Record<string, string>
  /** session-scope metric values keyed by metric id */
  metrics: Record<string, MetricValue>
  /**
   * HEURISTIC: `updated` is more than 1 hour after `created`. It says the record changed
   * late (probably a score recompute); it does not say which fields changed.
   */
  lateUpdate: boolean
  updated: string
  /** every raw metric row grouped by series, in original order, for the provenance drawer */
  rawSeries: Record<string, ThroneMetric[]>
}

/**
 * THE stool-presence rule, shared by derive, the script compiler and the UI (re-exported
 * by src/derive/metrics/types.ts and src/ui-core/lib/shape.ts): a session is a stool
 * session when it is flagged hasStool, or carries a Bristol type, or carries positive
 * stool-specific evidence (a valid poo.volume, poo.diameter or poo.buoyancy class).
 * Timing rows, wad counts, free text and values that fail their parse rule are not
 * evidence of a stool, so a StoolRecord that holds only those is not a stool.
 *
 * Tolerant of partial JSON (a missing stool or field reads as absent), because the UI
 * applies it to a dataset read from disk.
 */
export function isStoolSession(s: Pick<DerivedSession, 'hasStool' | 'stool'>): boolean {
  if (s.hasStool === true) return true
  const st = s.stool
  return (
    st !== null &&
    st !== undefined &&
    ((st.bristol !== null && st.bristol !== undefined) ||
      (st.volume !== null && st.volume !== undefined) ||
      (st.diameter !== null && st.diameter !== undefined) ||
      (st.buoyancy !== null && st.buoyancy !== undefined))
  )
}

/**
 * Why session.duration and DerivedSession.durationS are null on a photo or manual entry
 * (contract change 2026-12-11): the device did not time the record, which is not 0 s.
 */
export const NOT_TIMED_BY_DEVICE_REASON = 'not timed by the device (photo or manual entry)'

/**
 * THE rule for a record the device did not time, shared by derive, MCP and the UI: true for
 * a documented non-device type (APP_IMAGE, a photo logged in the app, or MANUAL), matched by
 * knownSessionType (trimmed, upper case). THRONE_DEVICE, an unrecognised value and a
 * missing type are false: an unrecognised type keeps the end-minus-start rule.
 */
export function isPhotoOrManualEntry(type: unknown): boolean {
  const t = knownSessionType(type)
  return t === 'APP_IMAGE' || t === 'MANUAL'
}

export interface DerivedDay {
  /** 'YYYY-MM-DD' local */
  day: string
  sessionCount: number
  voidCount: number
  stoolCount: number
  /** exact predicate in docs/METRIC_SPEC.md ("Coverage") */
  coverageOk: boolean
  /**
   * The day has no sessions and sits in a run of 2 or more consecutive empty days.
   * An observed gap (often travel); never presented as an anomaly, never as proof of absence.
   */
  inGap: boolean
  /** day-scope metric values keyed by metric id */
  metrics: Record<string, MetricValue>
}

/**
 * Rolling robust baseline for one trendable metric on one day.
 * Window: the 28 local days BEFORE `day` (the day itself is excluded).
 * One value per day (the day-scope value, or the daily median of void/session values),
 * so every day weighs the same. `n` is the number of days in the window with a value.
 * median and mad are null when n < 7.
 */
export interface BaselinePoint {
  day: string
  /** that day's own value (null when the day has none) */
  value: number | null
  median: number | null
  mad: number | null
  n: number
}

/**
 * Personal volume-corrected peak flow: OLS of sqrt(Qmax) on sqrt(V) (adapted from Bray et al. 2016: free intercept, no origin
 * observation, project eligibility cutoff) over
 * eligible voids (flowAvailable and volume >= MIN_VALID_VOID_ML).
 * Produced only with n >= MIN_VOIDS_FOR_FIT, all inputs finite and non-zero variance
 * in sqrt(V); otherwise the dataset's qmaxFit is null.
 */
export interface QmaxFit {
  n: number
  b0: number
  b1: number
  /** residual standard deviation in sqrt(mL/s) */
  residualSd: number
  /**
   * (b1*sqrt(300)+b0)^2: the square-root-scale fit squared back to mL/s, which is near the
   * median peak flow at 300 mL and is NOT the arithmetic mean. lo/hi are the 95% confidence
   * interval of the square-root-scale fitted value, both ends squared (not a prediction
   * interval). src says so. v is null with a reason when 300 mL is outside volumeRange.
   */
  qmaxAt300: MetricValue
  /** [min, max] voided volume the fit saw, mL */
  volumeRange: [number, number]
}

/** A local day on which 3 or more sessions carry a late update. Annotate trends with it. */
export interface UpdateEpoch {
  day: string
  sessionsAffected: number
}

export interface DerivedDataset {
  schemaVersion: 1
  generatedAt: string
  /** true when built from synthetic data; every consumer shows a DEMO watermark */
  demo: boolean
  /**
   * Revision of the exclusion list this dataset was built from (lowercase sha256 hex over
   * the sorted excluded ids, src/cli/exclusion-revision.ts; the ids themselves are never
   * written here). Written by the CLI's derive command, not by the pure derive function.
   * Every publication point (OTLP, MCP, serve) refuses the dataset when it differs from
   * the revision of the list in settings at that moment. Absent means "built with no
   * exclusions" (older files, the synthetic demo).
   */
  exclusionRevision?: string
  settings: DatasetSettings
  registry: MetricDef[]
  /** oldest first by (start, id) */
  sessions: DerivedSession[]
  /** every local day from the first to the last session inclusive, including empty days */
  days: DerivedDay[]
  /** keyed by metric id, one point per entry of `days`, only for trendable metrics */
  baselines: Record<string, BaselinePoint[]>
  /** fit over all eligible voids in the dataset; null when not producible */
  qmaxFit: QmaxFit | null
  lifetime: Record<string, MetricValue>
  epochs: UpdateEpoch[]
  coverage: {
    firstDay: string | null
    lastDay: string | null
    daysWithSessions: number
    daysTotal: number
    /** share of voids with flowAvailable (average AND peak), null when there are no voids */
    flowCoverage: number | null
    /**
     * share of voids with avgFlowAvailable (a usable average, with or without a peak),
     * null when there are no voids. Always >= flowCoverage. Absent in files written before
     * the field existed.
     */
    avgFlowCoverage?: number | null
    /**
     * Sessions derive received but left out of the dataset because their start time was
     * unusable. Omitted or all zero when nothing was dropped.
     */
    sessionsDropped?: { implausibleStart: number; unparseableStart: number }
  }
}

/** Entry point implemented by src/derive/index.ts. Pure: no I/O, no clock. */
export type DeriveFn = (
  sessions: ThroneSession[],
  settings: Settings,
  opts: { generatedAt: string; demo: boolean },
) => DerivedDataset

/**
 * CLARIFICATIONS (after wave 1; no type changes):
 *  - VoidRecord.t is the timestamp of the void's urine.volume row exactly as delivered. The
 *    API does not document whether it marks the start or the end of the void; the
 *    real-account probe found the rows at the void START (usually equal to startTime), so
 *    t is set whenever the row exists, even when it equals the session start. Consumers
 *    treat t as the start; when start + duration overruns the session they may still fall
 *    back to reading t as the end. Any
 *    placement that differs from the delivered timestamp, or that had no timestamp at all,
 *    must be labelled as modeled timing (a HUD item), never shown as measured.
 *  - A consumer that meets a MetricKind outside the three contract values treats it as
 *    'modeled' (the most cautious label).
 *  - A session with deletedAt set is dropped from the dataset.
 */

/**
 * CLARIFICATIONS (after the review rounds):
 *  - Timestamps must be RFC 3339 with Z or an explicit offset; anything else is unusable,
 *    whatever the host time zone. Ordering and equality of timestamps use the FULL wire
 *    precision (fractional digits beyond milliseconds included); array order breaks ties
 *    only between genuinely equal instants.
 *  - A session whose start is outside [2015-01-01, generatedAt + 2 days] or unparseable is
 *    dropped and counted in coverage.sessionsDropped.
 *  - Among duplicate ids the version with the greatest `updated` wins (ties by canonical
 *    JSON order), and its deletedAt, when set, suppresses the id.
 *  - Negative volumes, flows, osmolality and durations are not measurements: v is null
 *    with a reason, and they are excluded from every total.
 *  - `baselines` for a void-scope or session-scope metric holds one DAILY MEDIAN per local
 *    day. A daily median is arithmetic on measurements, so consumers present those series
 *    as kind 'derived' and name them "daily median of ..."; only the individual
 *    observations keep the kind 'measured'. Ordinal metrics (the Bristol type) are never
 *    drawn with a continuous median +/- MAD band; show the category range or distribution.
 *  - A day total (volume, time on the toilet) is null with a reason when any contributing
 *    observation is unknown; a partial sum is never presented as the day's total.
 *  - Vendor scores are validated against their documented ranges (gut health 0..100,
 *    bathroom habits 1..4, Bristol 1..7); an out-of-range score is null with a reason, and
 *    every consumer renders the validated value, never the raw wire value.
 */

/**
 * MORE CLARIFICATIONS (round two):
 *  - DerivedSession.end repeats start when the end time is unusable (durationS is null).
 *    durationS is also null on a photo or manual entry (isPhotoOrManualEntry), whose end
 *    is whatever the wire sent (normally the start).
 *  - Timestamps are EMITTED at millisecond precision; array order is authoritative for
 *    sub-millisecond ties (derive sorts with the full wire precision before emitting).
 *  - DerivedSession.scores holds validated values (null when out of the documented range).
 *  - A lifetime total built from incomplete inputs is a labelled subtotal: its `src` says
 *    how many observations contributed ("1250 of 1253 voids have a volume") and every
 *    consumer shows that text next to the number.
 *  - CONTRACT CHANGE (2026-12-11): a day or lifetime time on the toilet that left photo or
 *    manual entries out (isPhotoOrManualEntry) carries a `src` in the same "k of n" style,
 *    "10 of 11 records are visits with a duration; 1 photo or manual entry is left out".
 *    It is not a partial sum (those entries have no duration to add), and `src` is absent
 *    when no entry was left out. Consumers show it next to the number like a subtotal text.
 *  - A day inside an observed gap (no sessions at all) has null day totals with the reason
 *    "no sessions recorded (observed gap)", not 0: no device use is not the same as zero.
 *  - BaselinePoint carries no kind; the provenance of a baseline series comes from
 *    baselineSeriesInfo(def) in src/derive (daily median of a void- or session-scope
 *    metric: derived; a day-scope metric: its registry kind).
 */
