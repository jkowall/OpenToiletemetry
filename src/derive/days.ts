/**
 * Day table: every local day from the first to the last session, coverage, observed
 * gaps and the day-scope metrics. See docs/METRIC_SPEC.md, "Day scope" and "Coverage".
 */
import type { DerivedDay, DerivedSession } from '../contracts/derived.ts'
import { DAY_METRICS, QMAX_WINDOW_DAYS, ROLLING_WINDOW_DAYS } from './metrics/day.ts'
import {
  isStoolSession,
  type DayInput,
  type DayVoid,
  type EligibleVoid,
  type WindowStool,
} from './metrics/types.ts'
import { isFitEligible } from './metrics/void.ts'
import { evaluateAll } from './normalise.ts'
import { compareInstants, instantGapExceeds, type Instant } from './parse.ts'
import type { EffectiveSettings } from './settings.ts'
import { awakeInterval as awakeIntervalOf, type SleepSettings } from './sleep.ts'
import { addDays, dayDiff } from './time.ts'

/** Longest allowed gap inside the awake window for a covered day. */
export const MAX_AWAKE_GAP_MS = 6 * 3_600_000
export const MIN_VOIDS_FOR_COVERAGE = 3

/**
 * The awake interval of a local day: from the sleep-window end on that day to the next
 * sleep-window start (the same day when the window wraps midnight, otherwise the next
 * day, so a daytime sleeper's interval runs through the night into the next morning).
 *
 * It is defined in sleep.ts from the same boundary rule as the `night` flag
 * (isInSleepWindow), so the interval [start, end) never contains an instant that flag
 * calls night:
 *  - a boundary that exists once is that instant;
 *  - a boundary inside a spring-forward gap resolves to the clock change itself (at that
 *    instant the wall clock jumps past the boundary). In America/New_York on 2026-03-08
 *    a sleep end of 02:30 is 03:00 EDT, not 03:30;
 *  - a sleep END that occurs twice (fall-back) is its later occurrence, a sleep START that
 *    occurs twice is its earlier one: the repeated hour counts as sleep, for the night
 *    flag as well.
 */
export function awakeInterval(day: string, settings: SleepSettings): { start: number; end: number } {
  return awakeIntervalOf(day, settings)
}

/** A void instant as the coverage predicate takes it: milliseconds, or full precision. */
export type VoidInstant = number | Instant

function asInstant(t: VoidInstant): Instant {
  return typeof t === 'number' ? { ms: t, sub: '' } : t
}

/**
 * Exact coverage predicate, in two independent parts:
 *  1. COUNT: at least 3 voids are assigned to the local day (`voidMs`, the voids of the
 *     sessions that started that day).
 *  2. GAPS: every gap in [awake start, void instants inside the awake interval in order,
 *     awake end] is 6 h or less. This part looks at void instants across the WHOLE awake
 *     interval (`intervalVoidMs`, normally every void of the dataset), including the
 *     part that falls on the next calendar day before the next sleep window, whichever
 *     local day those voids are assigned to. When `intervalVoidMs` is omitted the day's
 *     own voids are used.
 * Instants may be given as milliseconds or at full wire precision (Instant); the gaps are
 * compared exactly, so a gap of 6 h and 100 microseconds fails. A void is inside the
 * awake interval when it is at or after its start and before its end, which is the same
 * as "not inside the sleep window" (sleep.ts).
 * The final day of the dataset is never covered.
 */
export function isCoverageOk(
  day: string,
  voidMs: readonly VoidInstant[],
  settings: SleepSettings,
  isLastDay: boolean,
  intervalVoidMs: readonly VoidInstant[] = voidMs,
): boolean {
  if (isLastDay || voidMs.length < MIN_VOIDS_FOR_COVERAGE) return false
  const { start, end } = awakeInterval(day, settings)
  const inside: Instant[] = []
  for (const raw of intervalVoidMs) {
    const t = asInstant(raw)
    if (t.ms >= start && t.ms < end) inside.push(t)
  }
  inside.sort(compareInstants)
  return gapsWithinLimit(start, end, inside)
}

/** The gap part of coverage: `inside` holds the void instants in [start, end), ascending. */
function gapsWithinLimit(start: number, end: number, inside: readonly Instant[]): boolean {
  let prev: Instant = { ms: start, sub: '' }
  for (const t of inside) {
    if (instantGapExceeds(t, prev, MAX_AWAKE_GAP_MS)) return false
    prev = t
  }
  return !instantGapExceeds({ ms: end, sub: '' }, prev, MAX_AWAKE_GAP_MS)
}

/** Index of the first instant whose millisecond is >= x in an ascending array. */
function lowerBound(sorted: readonly Instant[], x: number): number {
  let lo = 0
  let hi = sorted.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if ((sorted[mid] as Instant).ms < x) lo = mid + 1
    else hi = mid
  }
  return lo
}

/** inGap flags: an empty day inside a run of 2 or more consecutive empty days. */
export function gapFlags(empty: readonly boolean[]): boolean[] {
  const out = empty.map(() => false)
  let k = 0
  while (k < empty.length) {
    if (!empty[k]) {
      k++
      continue
    }
    let end = k
    while (end + 1 < empty.length && empty[end + 1]) end++
    if (end - k + 1 >= 2) for (let j = k; j <= end; j++) out[j] = true
    k = end + 1
  }
  return out
}

/** The instants of one session at full wire precision, as normalisation knows them. */
export interface SessionInstants {
  start: Instant
  /** one per void, aligned with DerivedSession.voids */
  voids: readonly Instant[]
}

/**
 * Build the day list. `sessions` must be sorted by (start, id). `precise`, aligned with
 * `sessions`, carries the instants at full wire precision; coverage gaps, void intervals
 * and stool gaps are measured on them. Without it the emitted strings are used, which
 * are truncated to the millisecond (derive always passes the precise instants).
 */
export function buildDays(
  sessions: readonly DerivedSession[],
  settings: EffectiveSettings,
  precise?: ReadonlyArray<SessionInstants | undefined>,
): DerivedDay[] {
  if (sessions.length === 0) return []
  const first = (sessions[0] as DerivedSession).localDay
  let last = first
  for (const s of sessions) if (s.localDay > last) last = s.localDay
  const total = dayDiff(first, last) + 1

  const dayNames: string[] = []
  for (let k = 0; k < total; k++) dayNames.push(addDays(first, k))

  const sessionsByDay: DerivedSession[][] = dayNames.map(() => [])
  const voidsByDay: DayVoid[][] = dayNames.map(() => [])
  const stools: WindowStool[] = []
  const eligible: Array<EligibleVoid & { dayIndex: number }> = []

  sessions.forEach((s, k) => {
    const idx = dayDiff(first, s.localDay)
    const bucket = sessionsByDay[idx]
    if (bucket === undefined) return
    bucket.push(s)
    const exact = precise?.[k]
    const startAt: Instant = exact?.start ?? { ms: Date.parse(s.start), sub: '' }
    const startMs = startAt.ms
    s.voids.forEach((v, j) => {
      let at = exact?.voids[j]
      if (at === undefined) {
        const t = v.t === null ? Number.NaN : Date.parse(v.t)
        at = Number.isFinite(t) ? { ms: t, sub: '' } : startAt
      }
      ;(voidsByDay[idx] as DayVoid[]).push({ record: v, stoolSession: s.hasStool, ms: at.ms, at, night: s.night })
      if (isFitEligible(v) && v.volumeMl !== null && v.qMaxMlS !== null) {
        eligible.push({ volumeMl: v.volumeMl, qMaxMlS: v.qMaxMlS, dayIndex: idx })
      }
    })
    if (isStoolSession(s)) {
      stools.push({
        ms: startMs,
        at: startAt,
        dayIndex: idx,
        bristol: s.stool?.bristol ?? null,
        buoyancy: s.stool?.buoyancy ?? null,
        localHour: s.localHour,
      })
    }
  })

  // every void instant of the dataset at full precision, ascending, for the awake-gap
  // part of coverage
  const allVoids: Instant[] = []
  for (const list of voidsByDay) for (const v of list) allVoids.push(v.at ?? { ms: v.ms, sub: '' })
  allVoids.sort(compareInstants)

  const inGap = gapFlags(sessionsByDay.map((list) => list.length === 0))
  // gapPrefix[k] = number of inGap days among days[0 .. k-1]
  const gapPrefix = [0]
  for (let k = 0; k < total; k++) gapPrefix.push((gapPrefix[k] as number) + (inGap[k] ? 1 : 0))
  const gapBetween = (a: number, b: number): boolean =>
    b - a > 1 && (gapPrefix[b] as number) - (gapPrefix[a + 1] as number) > 0

  const days: DerivedDay[] = []
  let stoolLo = 0
  let stoolHi = 0
  let fitLo = 0
  let fitHi = 0
  for (let k = 0; k < total; k++) {
    while (stoolHi < stools.length && (stools[stoolHi] as WindowStool).dayIndex <= k) stoolHi++
    while (stoolLo < stoolHi && (stools[stoolLo] as WindowStool).dayIndex <= k - ROLLING_WINDOW_DAYS) stoolLo++
    while (fitHi < eligible.length && (eligible[fitHi] as { dayIndex: number }).dayIndex <= k) fitHi++
    while (fitLo < fitHi && (eligible[fitLo] as { dayIndex: number }).dayIndex <= k - QMAX_WINDOW_DAYS) fitLo++

    const day = dayNames[k] as string
    const daySessions = sessionsByDay[k] as DerivedSession[]
    const dayVoids = voidsByDay[k] as DayVoid[]
    const isLastDay = k === total - 1
    let coverageOk = false
    if (!isLastDay && dayVoids.length >= MIN_VOIDS_FOR_COVERAGE) {
      // same predicate as isCoverageOk: the count is the day's own voids, the gap test
      // sees every void instant of the dataset inside this day's awake interval
      const { start, end } = awakeInterval(day, settings)
      const from = lowerBound(allVoids, start)
      let to = from
      while (to < allVoids.length && (allVoids[to] as Instant).ms < end) to++
      coverageOk = gapsWithinLimit(start, end, allVoids.slice(from, to))
    }
    const input: DayInput = {
      day,
      dayIndex: k,
      sessions: daySessions,
      voids: dayVoids,
      coverageOk,
      inGap: inGap[k] as boolean,
      stoolWindow: stools.slice(stoolLo, stoolHi),
      gapBetween,
      qmaxWindow: eligible.slice(fitLo, fitHi),
    }
    days.push({
      day,
      sessionCount: daySessions.length,
      voidCount: dayVoids.length,
      stoolCount: daySessions.filter(isStoolSession).length,
      coverageOk,
      inGap: inGap[k] as boolean,
      metrics: evaluateAll(DAY_METRICS, input),
    })
  }
  return days
}
