/**
 * Registry plumbing. A metric is one MetricEntry: its public definition (MetricDef, which
 * generates docs and UI badges) and its evaluator live side by side, so the documented
 * formula and the computation cannot drift apart.
 */
import type {
  Buoyancy,
  DerivedSession,
  MetricDef,
  MetricValue,
  QmaxFit,
  SizeClass,
  VoidRecord,
} from '../../contracts/derived.ts'
import { M } from '../../contracts/metric-ids.ts'
import type { Lab } from '../color.ts'
import type { Instant } from '../parse.ts'
import type { Fact } from '../values.ts'

export interface MetricEntry<I> {
  readonly def: MetricDef
  readonly evaluate: (input: I) => MetricValue
  /**
   * True when the value depends on other sessions (history or the personal fit).
   * normaliseSession evaluates it without context (null with a reason); derive
   * re-evaluates it once the whole dataset is known.
   */
  readonly needsDataset: boolean
}

/**
 * What a trend or baseline series of a void- or session-scope metric holds: one DAILY
 * MEDIAN per local day (see baselines.ts). A daily median is arithmetic on the day's
 * observations, so the series is 'derived' whatever the kind of the single observation.
 * defineMetric appends the matching sentence to the description of every such entry, so
 * the registry itself (and the generated docs) say it; consumers can look for the phrase
 * 'daily median of this value'.
 */
export const DAILY_MEDIAN_NOTE_MEASURED =
  'Trends and baselines use the daily median of this value, which is derived; only the single observations are measured.'
export const DAILY_MEDIAN_NOTE_DERIVED =
  'Trends and baselines use the daily median of this value, which is derived like the value itself.'

/** The sentence defineMetric appends, or null when the entry has no daily-median series. */
export function dailyMedianNote(def: Pick<MetricDef, 'scope' | 'trendable' | 'kind'>): string | null {
  if (!def.trendable || (def.scope !== 'void' && def.scope !== 'session')) return null
  return def.kind === 'measured' ? DAILY_MEDIAN_NOTE_MEASURED : DAILY_MEDIAN_NOTE_DERIVED
}

export function defineMetric<I>(
  def: MetricDef,
  evaluate: (input: I) => MetricValue,
  opts: { needsDataset?: boolean } = {},
): MetricEntry<I> {
  const note = dailyMedianNote(def)
  const full = note === null ? def : { ...def, description: `${def.description} ${note}` }
  return { def: full, evaluate, needsDataset: opts.needsDataset ?? false }
}

/**
 * THE stool-presence rule, used by every count, history and rolling metric. It lives in
 * the contract (src/contracts/derived.ts) so that derive, the script compiler and the UI
 * share one copy; re-exported here for the derive modules.
 */
export { isStoolSession } from '../../contracts/derived.ts'

/**
 * THE rule for a record the device did not time (APP_IMAGE, MANUAL) and the reason its
 * duration is null; both live in the contract, re-exported here for the derive modules.
 */
export { isPhotoOrManualEntry, NOT_TIMED_BY_DEVICE_REASON } from '../../contracts/derived.ts'

/** What the count metrics list as their inputs for the stool-presence rule. */
export const STOOL_PRESENCE_INPUTS: readonly string[] = [
  'hasStool',
  M.stoolBristol,
  M.stoolVolumeClass,
  M.stoolDiameterClass,
  M.stoolBuoyancy,
]

/** The same rule in words, for registry guards and descriptions. */
export const STOOL_PRESENCE_TEXT =
  'a stool session is one flagged hasStool, or with a Bristol type, or with a valid stool volume, diameter or buoyancy class'


export const NEEDS_DATASET_REASON = 'needs dataset context; computed by derive'

/**
 * The missing reason of a void's volume in a session flagged hasStool. Real-account probe
 * F1: the device reports urine.volume and urine.flow.* only on pee-only visits, never when
 * the visit also has stool. This is systematic device behaviour, not a failed measurement.
 */
export const VOLUME_NOT_REPORTED_WITH_STOOL =
  'urine.volume not present: the device does not report volume when stool is present'

// ---------------------------------------------------------------- void scope

/** Per-field facts for one void, including why a field is null. */
export interface VoidFacts {
  volumeMl: Fact<number>
  qAvgMlS: Fact<number>
  qMaxMlS: Fact<number>
  activeS: Fact<number>
  osmolality: Fact<number>
  /** the medoid of the void's urine.color.avg samples: a colour the device reported */
  colorHex: Fact<string>
  /**
   * the per-channel CIELAB median of the same samples (derived); its src states how many
   * samples were summarised, how many were valid and how many fell outside the void window
   */
  colorLab: Fact<Lab>
}

export interface VoidInput {
  record: Omit<VoidRecord, 'metrics'>
  facts: VoidFacts
  bodyMassKg: number
  /** undefined: not known yet (standalone normalisation); null: the dataset has no fit */
  fit: QmaxFit | null | undefined
  /** why the dataset fit is null, when it is */
  fitReason?: string
}

// ---------------------------------------------------------------- session scope

export interface SessionFacts {
  totalSessionS: Fact<number>
  /**
   * end minus start; null when the end time is missing or before the start, and on a photo
   * or manual entry (isPhotoOrManualEntry), which the device did not time
   */
  timestampDurationS: Fact<number>
  gutHealth: Fact<number>
  hydration: Fact<number>
  bathroomHabits: Fact<number>
  bristol: Fact<number>
  buoyancy: Fact<Buoyancy>
  diameter: Fact<SizeClass>
  volume: Fact<SizeClass>
  timeToFirstS: Fact<number>
  activeEvacuationS: Fact<number>
  wrapUpS: Fact<number>
  evacuations: Fact<number>
  tpWads: Fact<number>
  activePooS: Fact<number>
  /** active-time.total (latest row) */
  activeTotalS: Fact<number>
  /**
   * sum of the voids' active times (one active-time.pee row per void); null with a reason
   * when a row is invalid or the rows do not match the voids one-to-one
   */
  activePeeSumS: Fact<number>
}

/** Prior values from the same person, assembled by derive. */
export interface SessionHistory {
  /** time to first evacuation of stool sessions in the 28 days before this one */
  priorTimeToFirst: number[]
  /** tp wads of stool sessions in the same Bristol group in the 90 days before this one */
  priorWadsSameGroup: number[]
}

export interface SessionInput {
  /** the session as normalised; `metrics` may be partially filled */
  session: DerivedSession
  facts: SessionFacts
  /** undefined in standalone normalisation */
  history: SessionHistory | undefined
}

// ---------------------------------------------------------------- day scope

export interface DayVoid {
  record: VoidRecord
  /**
   * The void's session is flagged hasStool. The device reports no volume or flow there
   * (F1), so a missing volume has a known, systematic cause.
   */
  stoolSession: boolean
  /** instant of the void: its own timestamp, else the session start (whole milliseconds) */
  ms: number
  /** the same instant at full wire precision; gaps and intervals are measured on it when present */
  at?: Instant
  night: boolean
}

export interface WindowStool {
  ms: number
  /** the session start at full wire precision, when known */
  at?: Instant
  dayIndex: number
  bristol: number | null
  buoyancy: Buoyancy | null
  localHour: number
}

export interface EligibleVoid {
  volumeMl: number
  qMaxMlS: number
}

export interface DayInput {
  day: string
  dayIndex: number
  sessions: DerivedSession[]
  voids: DayVoid[]
  coverageOk: boolean
  /**
   * The day has no sessions and sits in a run of 2 or more empty days (DerivedDay.inGap).
   * Its day totals and counts are null with OBSERVED_GAP, not 0.
   */
  inGap: boolean
  /** stool sessions in the trailing 28 local days ending on this day, oldest first */
  stoolWindow: WindowStool[]
  /** true when an inGap day lies strictly between the two day indices */
  gapBetween: (fromDayIndex: number, toDayIndex: number) => boolean
  /** eligible voids in the trailing 90 local days ending on this day */
  qmaxWindow: EligibleVoid[]
}

// ---------------------------------------------------------------- lifetime scope

export interface LifetimeInput {
  sessions: DerivedSession[]
}
