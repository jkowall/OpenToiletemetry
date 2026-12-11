/**
 * Day-one questions about the wire format, answered with counts only: one line each with
 * the counts and a one-line interpretation. No value, id or time is ever printed.
 */
import { SERIES_PARSE, THRONE_SERIES } from '../../contracts/throne.ts'
import { asString, parseTimestamp, toNumber } from '../access.ts'
import type { ProbeContext } from '../context.ts'
import { K_MIN_SESSIONS } from '../kanon.ts'
import { SMALL_SESSIONS, fewSessions, rowCount } from '../stats.ts'
import { ranked, rowsOf } from '../model.ts'
import type { SessionView } from '../model.ts'

const S = THRONE_SERIES
/** Session times are whole seconds on the wire today, so a fit is judged with 1 s slack. */
const SLACK_MS = 1000
const SESSION_TIME_FIELDS = ['startTime', 'endTime', 'created', 'updated', 'deletedAt'] as const

// ---------------------------------------------------------------- (f) void timestamp: start or end

export interface VoidPlacement {
  onlyStart: number
  onlyEnd: number
  both: number
  neither: number
  /**
   * voids that could not be checked (no usable timestamp, a zone-less one included; no
   * active time; unequal row counts; no session window)
   */
  unchecked: number
  /** sessions with at least one void that could not be checked */
  uncheckedSessions: number
  /** sessions that contributed at least one checked void */
  sessions: number
}

interface Interval {
  a: number
  b: number
}

function overlaps(x: Interval, y: Interval): boolean {
  return x.a < y.b - SLACK_MS && y.a < x.b - SLACK_MS
}

/** Does every interval fit inside the session window and clear its neighbours? */
function fits(intervals: readonly Interval[], k: number, start: number, end: number): boolean {
  const own = intervals[k]
  if (own === undefined) return false
  if (own.a < start - SLACK_MS || own.b > end + SLACK_MS) return false
  const prev = intervals[k - 1]
  const next = intervals[k + 1]
  return !(prev !== undefined && overlaps(prev, own)) && !(next !== undefined && overlaps(own, next))
}

/**
 * Reads each void's row timestamp t with its active time d (active-time.pee, matched by
 * rank as in the contract) both ways: as the START, the void is [t, t + d]; as the END,
 * [t - d, t]. A reading fits when the interval lies inside the session window and does
 * not overlap the neighbouring voids read the same way.
 */
export function voidPlacement(sessions: readonly SessionView[]): VoidPlacement {
  const out: VoidPlacement = { onlyStart: 0, onlyEnd: 0, both: 0, neither: 0, unchecked: 0, uncheckedSessions: 0, sessions: 0 }
  for (const session of sessions) {
    const volume = ranked(rowsOf(session, S.urineVolume))
    if (volume.length === 0) continue
    const active = ranked(rowsOf(session, S.activeTimePee))
    const start = session.startMs
    const end = session.endMs
    if (active.length !== volume.length || start === null || end === null || end < start) {
      out.unchecked += volume.length
      out.uncheckedSessions += 1
      continue
    }
    const voids = volume.map((row, k) => {
      const micros = toNumber(active[k]?.value)
      return row.tsMs === null || micros === null || micros < 0 ? null : { t: row.tsMs, d: micros / 1000 }
    })
    if (voids.some((v) => v === null)) {
      out.unchecked += volume.length
      out.uncheckedSessions += 1
      continue
    }
    const known = voids as { t: number; d: number }[]
    const asStart = known.map((v) => ({ a: v.t, b: v.t + v.d }))
    const asEnd = known.map((v) => ({ a: v.t - v.d, b: v.t }))
    for (let k = 0; k < known.length; k += 1) {
      const s = fits(asStart, k, start, end)
      const e = fits(asEnd, k, start, end)
      if (s && e) out.both += 1
      else if (s) out.onlyStart += 1
      else if (e) out.onlyEnd += 1
      else out.neither += 1
    }
    out.sessions += 1
  }
  return out
}

function placementLine(sessions: readonly SessionView[]): string {
  const p = voidPlacement(sessions)
  const checked = p.onlyStart + p.onlyEnd + p.both + p.neither
  const q = '**(f) Does a void row\'s timestamp mark the START or the END of the void?**'
  // Void counts are per-visit counts: printed only when 5 or more sessions contribute.
  const unchecked = `voids that could not be checked: ${rowCount(p.unchecked, p.uncheckedSessions)}, in ${p.uncheckedSessions} sessions`
  if (checked === 0) {
    return `${q} Not answerable from this data: no void has a readable timestamp with a zone, a matching \`active-time.pee\` row and a readable session window (${unchecked}).`
  }
  if (p.sessions < K_MIN_SESSIONS) {
    return `${q} Voids could be checked in ${p.sessions} sessions; the number of voids and the breakdown are ${SMALL_SESSIONS} (${unchecked}).`
  }
  let reading: string
  if (p.onlyStart > 0 && p.onlyEnd === 0) reading = 'every void that fits only one reading fits as the START: timestamps most likely mark the start.'
  else if (p.onlyEnd > 0 && p.onlyStart === 0) reading = 'every void that fits only one reading fits as the END: timestamps most likely mark the end.'
  else if (p.onlyStart > 0 && p.onlyEnd > 0) reading = `the evidence points both ways (${p.onlyStart > p.onlyEnd ? 'more often start' : p.onlyEnd > p.onlyStart ? 'more often end' : 'evenly split'}); treat the timestamp as unknown placement.`
  else if (p.both > 0) reading = 'every checked void fits both readings, so the data cannot tell start from end yet.'
  else reading = 'no void fits either reading: the row timestamp is probably a session-level time, not the void\'s own.'
  return `${q} Of ${checked} voids in ${p.sessions} sessions: fit only as start ${p.onlyStart}, only as end ${p.onlyEnd}, both ${p.both}, neither ${p.neither} (${unchecked}). Interpretation: ${reading}`
}

// ---------------------------------------------------------------- timestamps: precision and zone

export interface TimestampCensus {
  readable: number
  subMs: number
  zoneless: number
  /** sessions with at least one metric row: the gate for the metric-row counts */
  rowSessions: number
  /** the same three, for session fields and for metric rows separately */
  sessionReadable: number
  sessionSubMs: number
  sessionZoneless: number
}

export function timestampCensus(sessions: readonly SessionView[]): TimestampCensus {
  const c: TimestampCensus = { readable: 0, subMs: 0, zoneless: 0, rowSessions: 0, sessionReadable: 0, sessionSubMs: 0, sessionZoneless: 0 }
  const take = (raw: unknown, sessionField: boolean): void => {
    const t = parseTimestamp(raw)
    if (t === null) return
    c.readable += 1
    if (t.fractionDigits > 3) c.subMs += 1
    if (t.zone === 'none') c.zoneless += 1
    if (sessionField) {
      c.sessionReadable += 1
      if (t.fractionDigits > 3) c.sessionSubMs += 1
      if (t.zone === 'none') c.sessionZoneless += 1
    }
  }
  for (const session of sessions) {
    for (const field of SESSION_TIME_FIELDS) take(session.body[field], true)
    for (const row of session.rows) take(row.timestamp, false)
    if (session.rows.length > 0) c.rowSessions += 1
  }
  return c
}

/**
 * On fewer than 5 sessions with metric rows, metric-row counts are per-visit counts, so
 * the line gives session fields only. Null when the full split may be printed.
 */
function fieldsOnly(c: TimestampCensus, what: string, sessionHits: number): string | null {
  if (!fewSessions(c.rowSessions)) return null
  return `${what}: in session fields ${sessionHits} of ${c.sessionReadable}; in metric rows ${SMALL_SESSIONS}.`
}

function subMsLine(c: TimestampCensus): string {
  const q = '**(g) Do timestamps carry sub-millisecond digits?**'
  if (c.readable === 0) return `${q} Not answerable: no readable timestamp.`
  const meaning =
    c.subMs > 0
      ? 'yes: ordering and equality must use the full wire precision, as the contract requires.'
      : 'no: millisecond precision loses nothing on this account.'
  const few = fieldsOnly(c, 'Timestamps with more than 3 fractional digits', c.sessionSubMs)
  if (few !== null) return `${q} ${few} Interpretation: ${meaning}`
  return `${q} ${c.subMs} of ${c.readable} readable timestamps have more than 3 fractional digits (session fields ${c.sessionSubMs} of ${c.sessionReadable}, metric rows ${c.subMs - c.sessionSubMs} of ${c.readable - c.sessionReadable}). Interpretation: ${meaning}`
}

function zonelessLine(c: TimestampCensus): string {
  const q = '**(k) Do zone-less timestamps occur (no Z and no offset)?**'
  if (c.readable === 0) return `${q} Not answerable: no readable timestamp.`
  const meaning =
    c.zoneless > 0
      ? 'yes: the contract treats a zone-less timestamp as unusable, so those sessions or rows are dropped or unplaced, and this report excludes them from every placement and ordering statistic.'
      : 'no: every readable timestamp carries Z or an explicit offset.'
  const few = fieldsOnly(c, 'Zone-less timestamps', c.sessionZoneless)
  if (few !== null) return `${q} ${few} Interpretation: ${meaning}`
  return `${q} ${c.zoneless} of ${c.readable} readable timestamps (session fields ${c.sessionZoneless} of ${c.sessionReadable}, metric rows ${c.zoneless - c.sessionZoneless} of ${c.readable - c.sessionReadable}). Interpretation: ${meaning}`
}

// ---------------------------------------------------------------- (h) list summaries and `updated`

function summaryUpdatedLine(ctx: ProbeContext): string {
  const q = '**(h) Do list summaries carry `updated`?**'
  const index = ctx.model.index
  if (index === null) return `${q} Not answerable: no raw index was supplied.`
  const summaries = index.entries.filter((e) => e.summary !== null)
  if (summaries.length === 0) return `${q} Not answerable: the raw index holds no list summary.`
  const carrying = summaries.filter((e) => {
    const u = asString(e.summary?.['updated'])
    return u !== null && u !== ''
  }).length
  const meaning =
    carrying === summaries.length
      ? 'yes: a changed session can be detected from the list alone.'
      : carrying === 0
        ? 'no: the list cannot show which sessions changed, so details must be refetched to see recomputed scores.'
        : 'only sometimes: sessions without it must be refetched to see changes.'
  return `${q} ${carrying} of ${summaries.length} list summaries. Interpretation: ${meaning}`
}

// ---------------------------------------------------------------- (i) vendor scores outside their range

interface ScoreSource {
  label: string
  lo: number
  hi: number
  read: (session: SessionView) => unknown[]
}

const SCORE_SOURCES: readonly ScoreSource[] = [
  { label: 'scores.gutHealthScore', lo: 0, hi: 100, read: (s) => [s.scores?.['gutHealthScore']] },
  { label: 'scores.bathroomHabitsScore', lo: 1, hi: 4, read: (s) => [s.scores?.['bathroomHabitsScore']] },
  { label: 'scores.bristolStoolScale', lo: 1, hi: 7, read: (s) => [s.scores?.['bristolStoolScale']] },
  { label: 'bathroomHabits.score', lo: 1, hi: 4, read: (s) => [s.habits?.['score']] },
  { label: S.gutHealthScore, lo: 0, hi: 100, read: (s) => rowsOf(s, S.gutHealthScore).map((r) => r.value) },
  { label: S.habitsScore, lo: 1, hi: 4, read: (s) => rowsOf(s, S.habitsScore).map((r) => r.value) },
  { label: S.bss, lo: 1, hi: 7, read: (s) => rowsOf(s, S.bss).map((r) => r.value) },
  { label: S.userBss, lo: 1, hi: 7, read: (s) => rowsOf(s, S.userBss).map((r) => r.value) },
]

export interface ScoreRange {
  label: string
  numeric: number
  outside: number
  /** sessions with at least one numeric value from this source */
  sessions: number
}

export function scoresOutOfRange(sessions: readonly SessionView[]): ScoreRange[] {
  return SCORE_SOURCES.map((src) => {
    let numeric = 0
    let outside = 0
    let carrying = 0
    for (const session of sessions) {
      let any = false
      for (const raw of src.read(session)) {
        const n = toNumber(raw)
        if (n === null) continue
        numeric += 1
        any = true
        if (n < src.lo || n > src.hi) outside += 1
      }
      if (any) carrying += 1
    }
    return { label: src.label, numeric, outside, sessions: carrying }
  })
}

function scoreRangeLine(sessions: readonly SessionView[]): string {
  const q = '**(i) Does any vendor score fall outside its documented range** (gut health 0 to 100, bathroom habits 1 to 4, Bristol 1 to 7)?'
  const rows = scoresOutOfRange(sessions).filter((r) => r.numeric > 0)
  if (rows.length === 0) return `${q} Not answerable: no numeric score value.`
  // A source on fewer than 5 sessions is only named: "1 of 1" would say whether one
  // visit's score was in range. Totals and the interpretation use the shown sources
  // only, so the withheld counts cannot be recovered by subtraction.
  const shown = rows.filter((r) => !fewSessions(r.sessions))
  const few = rows.filter((r) => fewSessions(r.sessions)).map((r) => `\`${r.label}\``)
  const fewText = few.length === 0 ? '' : ` Carried by fewer than ${K_MIN_SESSIONS} sessions, counts ${SMALL_SESSIONS}: ${few.join(', ')}.`
  if (shown.length === 0) return `${q} No score source is carried by ${K_MIN_SESSIONS} or more sessions.${fewText}`
  const numeric = shown.reduce((n, r) => n + r.numeric, 0)
  const outside = shown.reduce((n, r) => n + r.outside, 0)
  const detail = shown.map((r) => `\`${r.label}\` ${r.outside} of ${r.numeric}`).join(', ')
  const meaning =
    outside > 0
      ? 'yes: out-of-range scores occur and are shown as unavailable, never as delivered.'
      : 'no: every numeric score counted here is inside its documented range.'
  return `${q} ${outside} of ${numeric} numeric values (${detail}).${fewText} Interpretation: ${meaning}`
}

// ---------------------------------------------------------------- (j) counts sent as JSON numbers

const COUNT_FIELDS = ['numberOfEvacuations', 'totalTpWads'] as const

export function countsAsNumbers(sessions: readonly SessionView[]): {
  fieldsNumber: number
  fieldsTotal: number
  rowsNumber: number
  rowsTotal: number
  anyRowNumber: number
  anyRowTotal: number
} {
  const out = { fieldsNumber: 0, fieldsTotal: 0, rowsNumber: 0, rowsTotal: 0, anyRowNumber: 0, anyRowTotal: 0 }
  for (const session of sessions) {
    for (const field of COUNT_FIELDS) {
      const v = session.habits?.[field]
      if (v === undefined || v === null) continue
      out.fieldsTotal += 1
      if (typeof v === 'number') out.fieldsNumber += 1
    }
    for (const row of session.rows) {
      if (row.value === undefined || row.value === null) continue
      out.anyRowTotal += 1
      if (typeof row.value === 'number') out.anyRowNumber += 1
      if (Object.hasOwn(SERIES_PARSE, row.series) && SERIES_PARSE[row.series] === 'count') {
        out.rowsTotal += 1
        if (typeof row.value === 'number') out.rowsNumber += 1
      }
    }
  }
  return out
}

function countsLine(sessions: readonly SessionView[]): string {
  const q = '**(j) Does any count arrive as a JSON number instead of a string?**'
  const c = countsAsNumbers(sessions)
  const withRows = sessions.filter((s) => s.rows.length > 0).length
  if (c.fieldsTotal + c.anyRowTotal === 0) return `${q} Not answerable: no count field or metric row value.`
  const numbers = c.fieldsNumber + c.rowsNumber
  const meaning =
    numbers > 0 || c.anyRowNumber > 0
      ? 'yes: the strict string rules make those values unavailable; the parser may need to accept numbers.'
      : 'no: counts and metric values arrive as strings, as documented.'
  const rowsPart = fewSessions(withRows)
    ? `metric rows: ${SMALL_SESSIONS}`
    : `count series rows: ${c.rowsNumber} of ${c.rowsTotal}; any metric row value: ${c.anyRowNumber} of ${c.anyRowTotal}`
  return `${q} \`bathroomHabits\` count fields: ${c.fieldsNumber} of ${c.fieldsTotal}; ${rowsPart}. Interpretation: ${meaning}`
}

/** The wire-format answers, (f) to (k). */
export function wireFormatAnswers(ctx: ProbeContext): string[] {
  const { sessions } = ctx.model
  const census = timestampCensus(sessions)
  return [
    placementLine(sessions),
    '',
    subMsLine(census),
    '',
    summaryUpdatedLine(ctx),
    '',
    scoreRangeLine(sessions),
    '',
    countsLine(sessions),
    '',
    zonelessLine(census),
  ]
}
