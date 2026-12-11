/**
 * k-anonymity style suppression for the probe report.
 *
 * The report must be safe to paste into a public issue, also for an account with a
 * handful of sessions. Three rules, applied by every section:
 *
 *  1. A categorical value (session type, status, tag, stool class value) is named only
 *     when it occurs in at least K_MIN_SESSIONS sessions AND it is either on the short
 *     allowlist of values documented for that field or has the shape of a machine enum
 *     token (UPPER_SNAKE_CASE, as in THRONE_DEVICE). Everything else is folded into
 *     "N other distinct values".
 *  2. Quartiles, ranges (magnitude buckets, calendar spans) and ratio summaries are
 *     printed only when they summarise at least MIN_SUMMARY_N values; below that the
 *     report prints the count only. With fewer values the individual values can be
 *     solved for from the summary.
 *  3. A JSON key name inside an undocumented series is printed only when it looks like
 *     a schema identifier and occurs in at least K_MIN_SESSIONS sessions; otherwise it
 *     is only counted.
 */
import type { Guard } from './redact.ts'
import { EMPTY, MISSING, NON_STRING_SERIES, WITHHELD_VALUE } from './redact.ts'

export const K_MIN_SESSIONS = 5
export const MIN_SUMMARY_N = 8

/** Label used in the model for a categorical value that may not be named. */
export const OTHER_VALUE = '(other value)'

/** Documented session types (ThroneSessionType in src/contracts/throne.ts), lowercased. */
export const DOCUMENTED_SESSION_TYPES: ReadonlySet<string> = new Set(['throne_device', 'app_image', 'manual'])

const ENUM_TOKEN_RE = /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*$/
const MAX_ENUM_LENGTH = 32
const MAX_ENUM_DIGITS = 2

/** True for machine enum tokens such as THRONE_DEVICE; never for an ordinary word. */
export function enumLike(raw: string): boolean {
  const text = raw.trim()
  if (text.length > MAX_ENUM_LENGTH || !ENUM_TOKEN_RE.test(text)) return false
  let digits = 0
  for (const ch of text) if (ch >= '0' && ch <= '9') digits += 1
  return digits <= MAX_ENUM_DIGITS
}

/** camelCase or snake_case identifier, the shape of a key in a published schema. */
const SCHEMA_KEY_RE = /^[a-z][a-z0-9]*(?:[A-Z][a-z0-9]*)*(?:_[a-z0-9]+)*$/
const MAX_SCHEMA_KEY_LENGTH = 40

export function schemaKeyLike(raw: string): boolean {
  if (raw.length > MAX_SCHEMA_KEY_LENGTH || !SCHEMA_KEY_RE.test(raw)) return false
  let digits = 0
  for (const ch of raw) if (ch >= '0' && ch <= '9') digits += 1
  return digits <= MAX_ENUM_DIGITS
}

export interface CategoryTally {
  /** sessions in which the value occurs */
  sessions: number
  /** every spelling seen had the shape of an enum token */
  enumLike: boolean
}

/** Collects categorical values per session. Values are keyed by their trimmed lowercase form. */
export class CategoryCounter {
  readonly tallies = new Map<string, CategoryTally>()

  /** Adds the values of one session; repeats within the session count once. */
  addSession(values: Iterable<unknown>): void {
    const seen = new Map<string, boolean>()
    for (const value of values) {
      if (typeof value !== 'string') continue
      const token = value.trim().toLowerCase()
      if (token === '') continue
      seen.set(token, (seen.get(token) ?? true) && enumLike(value))
    }
    for (const [token, isEnum] of seen) {
      const tally = this.tallies.get(token)
      if (tally === undefined) this.tallies.set(token, { sessions: 1, enumLike: isEnum })
      else {
        tally.sessions += 1
        tally.enumLike = tally.enumLike && isEnum
      }
    }
  }
}

export interface CategoryPolicy {
  /** The printable label of a value: the guard's label, MISSING, EMPTY or OTHER_VALUE. */
  label(raw: unknown): string
  /** Distinct non-empty values that are folded into OTHER_VALUE. */
  otherDistinct: number
  /** Labels that may be named. */
  named: ReadonlySet<string>
}

/**
 * Decides, once per field, which of its values may be named. `nameEnums` false names
 * only allowlisted values; with an empty allowlist the field's values are never named.
 */
export function categoryPolicy(
  counter: CategoryCounter,
  allow: ReadonlySet<string>,
  guard: Guard,
  nameEnums = true,
): CategoryPolicy {
  const decided = new Map<string, string>()
  const named = new Set<string>()
  let otherDistinct = 0
  for (const [token, tally] of counter.tallies) {
    const nameable = tally.sessions >= K_MIN_SESSIONS && (allow.has(token) || (nameEnums && tally.enumLike))
    const guarded = nameable ? guard.category(token) : WITHHELD_VALUE
    if (nameable && guarded !== WITHHELD_VALUE && guarded !== MISSING && guarded !== EMPTY) {
      decided.set(token, guarded)
      named.add(guarded)
    } else {
      decided.set(token, OTHER_VALUE)
      otherDistinct += 1
    }
  }
  return {
    label(raw) {
      if (typeof raw !== 'string') return MISSING
      const token = raw.trim().toLowerCase()
      if (token === '') return EMPTY
      return decided.get(token) ?? OTHER_VALUE
    },
    otherDistinct,
    named,
  }
}

export function otherValuesLabel(n: number): string {
  return `(${n} other distinct ${n === 1 ? 'value' : 'values'})`
}

/** "withheld, n values (fewer than 8)" style text for a suppressed summary. */
export function tooFew(n: number, what: string): string {
  return `withheld: ${n} ${what}, fewer than ${MIN_SUMMARY_N}`
}

/**
 * The shape of a series name in the published schema: lowercase words joined by '.', '-'
 * or '_' (urine.flow.avg, bathroom-habits.wrapup-time-s), with at most 2 digits.
 */
const SERIES_NAME_RE = /^[a-z][a-z0-9_]*(?:[.-][a-z0-9_]+)*$/
const MAX_SERIES_NAME_LENGTH = 64

export function seriesNameLike(raw: string): boolean {
  if (raw.length > MAX_SERIES_NAME_LENGTH || !SERIES_NAME_RE.test(raw)) return false
  let digits = 0
  for (const ch of raw) if (ch >= '0' && ch <= '9') digits += 1
  return digits <= MAX_ENUM_DIGITS
}

/**
 * Which names in one namespace (top-level keys, insight keys, bathroomHabits keys, score
 * keys, metric row keys, series names) may be printed. A documented name always may. An
 * undocumented name may only when it occurs in at least K_MIN_SESSIONS sessions, has the
 * shape of a schema identifier and passes the guard; anything else is only counted.
 */
export interface NamePolicy {
  /** the printable label, or null when the name may not be printed */
  label(raw: string): string | null
  /** distinct names that may not be printed */
  hidden: number
}

export function namePolicy(
  sessionsPerName: ReadonlyMap<string, number>,
  documented: ReadonlySet<string>,
  shape: (raw: string) => boolean,
  guard: Guard,
): NamePolicy {
  const decided = new Map<string, string | null>()
  let hidden = 0
  for (const [raw, sessions] of sessionsPerName) {
    if (raw === NON_STRING_SERIES) {
      decided.set(raw, raw)
      continue
    }
    const ok = documented.has(raw) || (sessions >= K_MIN_SESSIONS && shape(raw))
    const label = ok ? guard.name(raw) : null
    const printable = label !== null && !label.startsWith('(')
    decided.set(raw, printable ? label : null)
    if (!printable) hidden += 1
  }
  return {
    label: (raw) => (decided.has(raw) ? (decided.get(raw) ?? null) : documented.has(raw) ? guard.name(raw) : null),
    hidden,
  }
}

/** "N undocumented keys ... are counted, not named" line for a table that hides some rows. */
export function hiddenNamesLine(n: number, what: string): string {
  return `Undocumented ${what} counted but not named: ${n} (fewer than ${K_MIN_SESSIONS} sessions, or not shaped like a schema identifier).`
}

/** The fixed text that replaces a statistic computed from fewer than K_MIN_SESSIONS sessions. */
export const SMALL_N = `n < ${K_MIN_SESSIONS}: not shown`
