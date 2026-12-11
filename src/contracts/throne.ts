/**
 * CONTRACT: Throne Personal API v1.0 wire types.
 * Source: https://api.thronescience.com/personal/v1/docs (OpenAPI 3.0.3, read 2026-12-09).
 *
 * Everything optional/nullable here really can be missing: the API omits scores,
 * insights and metrics that were not produced. Parsers must tolerate unknown keys,
 * unknown series and unknown enum values (the API is days old and will grow).
 */

export const THRONE_API_ORIGIN = 'https://api.thronescience.com'
export const THRONE_API_PREFIX = '/personal/v1'

/** Known values today. Treat any other string as an unknown type, never throw. */
export type ThroneSessionType = 'THRONE_DEVICE' | 'APP_IMAGE' | 'MANUAL'

/**
 * The session types the API documents, as they arrive on the wire (upper case). The
 * real-account probe also met an undocumented value: any other string is an unknown
 * type, which a consumer reports as such and never echoes (it may be free text).
 */
export const KNOWN_SESSION_TYPES: readonly ThroneSessionType[] = ['THRONE_DEVICE', 'APP_IMAGE', 'MANUAL']

/**
 * The documented session type a raw value names, compared after trimming and upper-casing,
 * else null. The one classifier every consumer (replay HUD, OTLP, MCP) uses, so a padded or
 * lower-case value is never a device visit in one place and 'other' in another.
 */
export function knownSessionType(type: unknown): ThroneSessionType | null {
  if (typeof type !== 'string') return null
  const t = type.trim().toUpperCase()
  return (KNOWN_SESSION_TYPES as readonly string[]).includes(t) ? (t as ThroneSessionType) : null
}

export interface ThroneMe {
  id: string
  firstName?: string
  lastName?: string
  created?: string
}

export interface ThroneScores {
  /** 1 poor .. 4 excellent */
  bathroomHabitsScore?: number | null
  /** 1..7. The user's own entry takes precedence over the device estimate. */
  bristolStoolScale?: number | null
  /** 0..100 */
  gutHealthScore?: number | null
  /** Higher is better hydrated. Scale undocumented. */
  hydrationScore?: number | null
}

export interface ThroneSessionSummary {
  id: string
  /**
   * Owner of the record. Sync stores a session only when this is a string equal to the
   * account id from /me: a detail whose userId is missing or not a string is an invalid
   * response, never a session of unknown ownership.
   */
  userId: string
  /** RFC 3339, UTC */
  startTime: string
  endTime: string
  created: string
  /** Changes when Throne recomputes scores. Present on list and detail responses. */
  updated: string
  status: string
  type: ThroneSessionType | string
  hasStool: boolean
  hasUrination: boolean
  scores?: ThroneScores
}

/** One measurement. `value` is ALWAYS a string; numbers are decimal strings. */
export interface ThroneMetric {
  series: string
  timestamp: string
  value: string
}

export interface ThroneBathroomHabits {
  /** seconds, first bowel movement to last */
  activeEvacuationTimeS?: number | null
  /** whole number sent as a string (int64) */
  numberOfEvacuations?: string | null
  score?: number | null
  /** seconds from visit start to first bowel movement */
  timeToFirstEvacuationS?: number | null
  totalSessionTimeS?: number | null
  /** whole number sent as a string (int64) */
  totalTpWads?: string | null
  /** seconds after the last bowel movement until the visit ended */
  wrapUpTimeS?: number | null
}

export interface ThroneSession extends ThroneSessionSummary {
  tags?: string[]
  bathroomHabits?: ThroneBathroomHabits
  /** keyed: title, subtitle, gut_health, bathroom_habits, hydration, flow_rate */
  insights?: Record<string, string>
  metrics?: ThroneMetric[]
  deletedAt?: string | null
}

export interface ThroneSessionList {
  sessions?: ThroneSessionSummary[]
  /** empty or absent on the last page */
  nextPageToken?: string
}

export interface ThroneErrorBody {
  error?: { code?: string; message?: string }
}

/**
 * Documented metric series. Rows per session, as seen on the real account (probe F3):
 * urine.color.avg is a within-void series of up to about 490 '#rrggbb' samples strictly
 * inside (startTime, endTime]; every other series has one row at startTime (bss and
 * gut-health.score occasionally a second one inside the visit). The API does not document
 * this, so all code must still handle 0, 1 or many rows per series.
 *
 * Units: active-time.* are MICROSECONDS; bathroom-habits.*-s are SECONDS.
 */
export const THRONE_SERIES = {
  gutHealthScore: 'gut-health.score',
  hydration: 'hydration',
  bss: 'bss',
  userBss: 'user-input.bss',
  pooTimeToFirst: 'poo.time-to-first-evacuation',
  pooBuoyancy: 'poo.buoyancy',
  pooDiameter: 'poo.diameter',
  pooVolume: 'poo.volume',
  urineVolume: 'urine.volume',
  urineFlowAvg: 'urine.flow.avg',
  urineFlowMax: 'urine.flow.max',
  urineOsmolality: 'urine.osmolality.max-estimate',
  urineColor: 'urine.color.avg',
  userPooSize: 'user-input.poo-size',
  userStoolFeatures: 'user-input.stool-features',
  userSymptoms: 'user-input.symptoms',
  activeTimePee: 'active-time.pee',
  activeTimePoo: 'active-time.poo',
  activeTimeTotal: 'active-time.total',
  habitsScore: 'bathroom-habits.score',
  habitsTotalSessionTime: 'bathroom-habits.total-session-time-s',
  habitsTimeToFirst: 'bathroom-habits.time-to-first-evacuation-s',
  habitsEvacuations: 'bathroom-habits.total-number-evacuations',
  habitsActiveEvacuation: 'bathroom-habits.active-evacuation-time-s',
  habitsWrapUp: 'bathroom-habits.wrapup-time-s',
  habitsTpWads: 'bathroom-habits.total-number-tp-wads',
} as const

export const DOCUMENTED_SERIES: readonly string[] = Object.values(THRONE_SERIES)

/**
 * How each consumed series is parsed. Anything that fails its rule becomes null in the
 * normalised record (the raw row is still kept in DerivedSession.rawSeries).
 *
 *  decimal : trimmed string matching DECIMAL_RE and finite. '' is null, never 0.
 *  count   : trimmed string matching /^\d+$/ and <= Number.MAX_SAFE_INTEGER.
 *  micros  : decimal, MICROSECONDS, divide by 1e6 for seconds. Negative is null.
 *  seconds : decimal, SECONDS. Negative is null.
 *  class   : lowercase trimmed token (see METRIC_SPEC for accepted values).
 *  hex     : colour, see METRIC_SPEC.
 *  text    : the API sends JSON array strings (usually '[]'). An array gives its non-blank
 *            string elements; '[]' and a blank row give no entry; anything else is kept as
 *            one raw entry. The raw row is always kept.
 *
 * Source precedence for timing quantities: the `bathroomHabits` object, then the
 * matching `bathroom-habits.*` series. `poo.time-to-first-evacuation` is NOT a fallback for
 * the time to first movement: on the real account it equals the habits value in only about
 * 20% of the visits that carry both.
 */
export type SeriesParse = 'decimal' | 'count' | 'micros' | 'seconds' | 'class' | 'hex' | 'text'

export const DECIMAL_RE = /^-?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/

export const SERIES_PARSE: Readonly<Record<string, SeriesParse>> = {
  'gut-health.score': 'decimal',
  hydration: 'decimal',
  bss: 'count',
  'user-input.bss': 'count',
  'poo.time-to-first-evacuation': 'seconds',
  'poo.buoyancy': 'class',
  'poo.diameter': 'class',
  'poo.volume': 'class',
  'urine.volume': 'decimal',
  'urine.flow.avg': 'decimal',
  'urine.flow.max': 'decimal',
  'urine.osmolality.max-estimate': 'decimal',
  'urine.color.avg': 'hex',
  'user-input.poo-size': 'text',
  'user-input.stool-features': 'text',
  'user-input.symptoms': 'text',
  'active-time.pee': 'micros',
  'active-time.poo': 'micros',
  'active-time.total': 'micros',
  'bathroom-habits.score': 'decimal',
  'bathroom-habits.total-session-time-s': 'seconds',
  'bathroom-habits.time-to-first-evacuation-s': 'seconds',
  'bathroom-habits.total-number-evacuations': 'count',
  'bathroom-habits.active-evacuation-time-s': 'seconds',
  'bathroom-habits.wrapup-time-s': 'seconds',
  'bathroom-habits.total-number-tp-wads': 'count',
}

/**
 * Token detection and redaction. Deliberately functions, not an exported /g regex:
 * a shared global regex is stateful (lastIndex) and `.test()` would miss every second
 * match. Never log a match.
 */
/**
 * `thr_pat_` followed by any run of characters that are not whitespace and not a quote.
 * Deliberately wider than the documented token alphabet: a token is a secret whatever
 * characters it turns out to contain, so the tail must never survive redaction. The
 * marker itself is matched first, which makes redaction idempotent.
 */
const TOKEN_REDACT_SOURCE = 'thr_pat_(?:\\[REDACTED\\]|[^\\s"\'`]+)'
const TOKEN_DETECT_SOURCE = 'thr_pat_(?!\\[REDACTED\\])[^\\s"\'`]+'

export const REDACTED_THRONE_TOKEN = 'thr_pat_[REDACTED]'

export function containsThroneToken(text: string): boolean {
  return new RegExp(TOKEN_DETECT_SOURCE).test(text)
}

export function redactThroneTokens(text: string): string {
  return text.replace(new RegExp(TOKEN_REDACT_SOURCE, 'g'), REDACTED_THRONE_TOKEN)
}
