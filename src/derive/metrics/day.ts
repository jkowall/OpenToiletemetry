/** Day-scope metrics (DerivedDay.metrics). See docs/METRIC_SPEC.md, "Day scope". */
import { M } from '../../contracts/metric-ids.ts'
import { MIN_VOIDS_FOR_FIT, MIN_VALID_VOID_ML } from '../../contracts/models.ts'
import { THRONE_SERIES as S } from '../../contracts/throne.ts'
import type { DerivedSession, MetricDef, MetricValue } from '../../contracts/derived.ts'
import { ExactSum, TOTAL_UNDERFLOW_REASON } from '../exact.ts'
import { FIT_ADAPTATION_TEXT, MIN_RELATIVE_SPREAD_TEXT, fitQmax } from '../fit.ts'
import { compareInstants, instantDiff, type Instant } from '../parse.ts'
import { entropyBits, mean, median, sampleSd } from '../stats.ts'
import { none, num, numberOf } from '../values.ts'
import { BRAY_2016 } from './citations.ts'
import { OSMOLALITY_UNIT_HEDGE } from './void.ts'
import {
  STOOL_PRESENCE_INPUTS,
  STOOL_PRESENCE_TEXT,
  VOLUME_NOT_REPORTED_WITH_STOOL,
  defineMetric,
  isPhotoOrManualEntry,
  isStoolSession,
  type DayInput,
  type MetricEntry,
  type WindowStool,
} from './types.ts'

export const ROLLING_WINDOW_DAYS = 28
export const QMAX_WINDOW_DAYS = 90
export const MIN_STOOLS_ROLLING = 10
export const MIN_GAPS_INTERVAL_CV = 8
export const MIN_VOIDS_INTERVAL = 3

const NOT_COVERED =
  'coverage not OK for this day (needs 3+ voids with no awake gap over 6 h; the last day is never complete)'

const DAY_DEF = { scope: 'day', valueType: 'number', trendable: true, kind: 'derived' } as const

/**
 * Reason for every day total and count on a day inside an observed gap (DerivedDay.inGap):
 * no device use is not the same as zero use, so the value is null, never 0.
 */
export const OBSERVED_GAP = 'no sessions recorded (observed gap)'

/** The day-scope totals and counts that are null with OBSERVED_GAP on an inGap day. */
export const DAY_TOTAL_IDS: readonly string[] = [
  M.daySessionCount,
  M.daySeatedTime,
  M.dayUrineVolume,
  M.dayVoidCount,
  M.dayNightVoidCount,
  M.dayStoolCount,
]

/** A day total or count: null with OBSERVED_GAP on an inGap day, else `evaluate`. */
function dayTotal(def: MetricDef, evaluate: (i: DayInput) => MetricValue): MetricEntry<DayInput> {
  return defineMetric<DayInput>(def, (i) => (i.inGap ? none(OBSERVED_GAP) : evaluate(i)))
}

function voidVolumes(i: DayInput): number[] {
  const out: number[] = []
  for (const v of i.voids) if (v.record.volumeMl !== null) out.push(v.record.volumeMl)
  return out
}

/**
 * Why the day has no volume total, split by cause (F1): voids in sessions with stool whose
 * volume row is absent, where the device reports no volume, versus any other void without a
 * volume (missing in a session without stool, or a supplied row that was invalid or
 * negative, wherever it is: a rejected reading is never called a device omission), e.g. "2 of 5 voids are in sessions with stool (the device reports no volume
 * there); 1 of 5 voids have no volume".
 */
function missingVolumeReason(i: DayInput): string {
  const m = i.voids.length
  let withStool = 0
  let other = 0
  for (const v of i.voids) {
    if (v.record.volumeMl !== null) continue
    // only an ABSENT row in a stool session is the systematic omission; derive gives that
    // void exactly this reason, and a supplied but rejected row keeps its parse reason
    if (v.stoolSession && v.record.metrics?.[M.urineVolume]?.reason === VOLUME_NOT_REPORTED_WITH_STOOL) withStool++
    else other++
  }
  const parts: string[] = []
  if (withStool > 0) {
    const where = withStool === 1 ? 'is in a session' : 'are in sessions'
    parts.push(`${withStool} of ${m} voids ${where} with stool (the device reports no volume there)`)
  }
  if (other > 0) parts.push(`${other} of ${m} voids have no volume`)
  return parts.join('; ')
}

function medianOver(values: number[], what: string): MetricValue {
  return values.length === 0 ? none(`no ${what} this day`) : num(median(values), `no ${what} this day`)
}

/**
 * Bristol types of the CLASSIFIED stools in the rolling window (stools with a Bristol
 * type), or the reason there are too few. The three rolling Bristol metrics need at least
 * MIN_STOOLS_ROLLING classified stools; an unclassified stool counts neither toward the
 * minimum nor in the denominator.
 */
function classifiedTypes(i: DayInput): { types: number[] } | { reason: string } {
  const types = i.stoolWindow.map((s) => s.bristol).filter((b): b is number => b !== null)
  if (types.length < MIN_STOOLS_ROLLING) {
    return {
      reason: `fewer than ${MIN_STOOLS_ROLLING} classified stools (stools with a Bristol type) in ${ROLLING_WINDOW_DAYS} days (n=${types.length} of ${i.stoolWindow.length} stools)`,
    }
  }
  return { types }
}

/** Rolling-window share among classified stools. */
function bristolShare(i: DayInput, pick: (b: number) => boolean): MetricValue {
  const c = classifiedTypes(i)
  if ('reason' in c) return none(c.reason)
  return num(c.types.filter(pick).length / c.types.length, 'share not computable')
}

const CLASSIFIED_GUARD = `at least ${MIN_STOOLS_ROLLING} classified stools (stools with a Bristol type) in the window; stools without a type are left out of the minimum and of the denominator`

function rollingDef(
  id: string,
  label: string,
  unit: string,
  description: string,
  formula: string,
  inputs: string[],
  guard: string,
): MetricDef {
  return { ...DAY_DEF, id, label, unit, description, formula, inputs, guard }
}

const MS_PER_H = 3_600_000

/** later minus earlier in hours, from the exact difference of the two instants, rounded once. */
function hoursBetween(later: Instant, earlier: Instant): number {
  return instantDiff(later, earlier, MS_PER_H)
}

/**
 * A sum of finite terms as a day total: the terms are added exactly and the result is
 * rounded once. A total that overflows, or that is not zero but converts to zero, is null
 * with a reason, never Infinity and never 0.
 */
function exactTotal(terms: Iterable<number>): MetricValue {
  const sum = new ExactSum()
  for (const t of terms) sum.add(t)
  const v = sum.value
  if (v === 0 && sum.isNonZero) return none(TOTAL_UNDERFLOW_REASON)
  return num(v, 'not computable')
}

/**
 * The durations of the timed visits among `sessions`: a photo or manual entry whose
 * session.duration is null (NOT_TIMED_BY_DEVICE_REASON) is not a visit with a duration and
 * is left out (`untimed`), never counted as 0 s and never as an unknown duration. Every
 * other session is a visit; one whose duration is null is `unknown`. Shared with the
 * lifetime total.
 */
export function timedTotal(sessions: readonly Pick<DerivedSession, 'type' | 'metrics'>[]): {
  known: number[]
  visits: number
  unknown: number
  untimed: number
} {
  const known: number[] = []
  let unknown = 0
  let untimed = 0
  for (const s of sessions) {
    const d = numberOf(s.metrics[M.sessionDuration])
    if (d !== null) known.push(d)
    else if (isPhotoOrManualEntry(s.type)) untimed++
    else unknown++
  }
  return { known, visits: known.length + unknown, unknown, untimed }
}

/** The registry text, shared with the lifetime total. */
export const UNTIMED_LEFT_OUT_TEXT =
  'Photo and manual entries (record type APP_IMAGE or MANUAL) were not timed by the device, so they are left out: they are not visits with a duration, and they are never counted as 0 s.'

function entries(n: number): string {
  return `${n} photo or manual ${n === 1 ? 'entry' : 'entries'}`
}

/** '; 2 photo or manual entries left out (not timed by the device)', or '' for none. */
export function untimedNote(untimed: number): string {
  return untimed > 0 ? `; ${entries(untimed)} left out (not timed by the device)` : ''
}

/**
 * The `src` of a time total that left photo or manual entries out, in the "k of n" style of
 * a lifetime subtotal (k contributed of n records), e.g. "1405 of 1416 records are visits
 * with a duration; 11 photo or manual entries are left out".
 */
export function untimedSrc(visits: number, untimed: number): string {
  const verb = untimed === 1 ? 'is' : 'are'
  return `${visits} of ${visits + untimed} records are visits with a duration; ${entries(untimed)} ${verb} left out`
}

/** Gaps in hours between consecutive stool sessions, dropping gaps that span an inGap run. */
export function stoolGapsHours(stools: readonly WindowStool[], gapBetween: DayInput['gapBetween']): number[] {
  const out: number[] = []
  for (let k = 1; k < stools.length; k++) {
    const a = stools[k - 1] as WindowStool
    const b = stools[k] as WindowStool
    if (gapBetween(a.dayIndex, b.dayIndex)) continue
    out.push(hoursBetween(b.at ?? { ms: b.ms, sub: '' }, a.at ?? { ms: a.ms, sub: '' }))
  }
  return out
}

export const DAY_METRICS: readonly MetricEntry<DayInput>[] = [
  dayTotal(
    {
      ...DAY_DEF,
      id: M.daySessionCount,
      label: 'Sessions',
      unit: '{session}',
      description: 'Number of recorded visits that started on this local day.',
      formula: 'count of sessions that day',
      inputs: ['sessions'],
      guard: 'not inside an observed gap',
    },
    (i) => num(i.sessions.length, 'not computable'),
  ),
  dayTotal(
    {
      ...DAY_DEF,
      id: M.daySeatedTime,
      label: 'Time on the toilet',
      unit: 's',
      description:
        `Sum of session durations that day. ${UNTIMED_LEFT_OUT_TEXT} Unavailable when any other visit of the day has an unknown duration: a partial sum is never shown as the day total. A day whose only records are photo or manual entries is unavailable, not 0. A single day without visits is a true 0; a day inside an observed gap (2 or more empty days in a row) is unavailable, because no recorded use is not zero use.`,
      formula: 'sum of `session.duration` over the sessions of the day, leaving out photo and manual entries that have no duration',
      inputs: [M.sessionDuration, 'type'],
      guard:
        'not inside an observed gap; every session of the day that is not an untimed photo or manual entry has a known duration, and at least one does when the day has records (0 for a single day without sessions)',
    },
    (i) => {
      const t = timedTotal(i.sessions)
      if (t.unknown > 0) {
        return none(`${t.unknown} of ${t.visits} sessions have no known duration${untimedNote(t.untimed)}`)
      }
      if (t.visits === 0 && t.untimed > 0) {
        return none(`no visits timed by the device this day${untimedNote(t.untimed)}`)
      }
      const total = exactTotal(t.known)
      return total.v !== null && t.untimed > 0 ? { ...total, src: untimedSrc(t.visits, t.untimed) } : total
    },
  ),
  dayTotal(
    {
      ...DAY_DEF,
      id: M.dayUrineVolume,
      label: 'Daily voided volume',
      unit: 'mL',
      description:
        'Sum of device-captured void volumes. Only shown on days with good coverage, and only when every void of the day has a volume: a partial sum is never shown as the day total. The device reports no volume for urination in a visit that also has stool, so a day with such a visit has no total, and the reason says so.',
      formula: 'sum of void volumes (device-captured)',
      inputs: [M.urineVolume],
      guard: 'not inside an observed gap; coverageOk and every void of the day has a volume',
    },
    (i) => {
      if (!i.coverageOk) return none(NOT_COVERED)
      const vols = voidVolumes(i)
      const unknown = i.voids.length - vols.length
      if (unknown > 0) return none(missingVolumeReason(i))
      if (vols.length === 0) return none('no void volumes this day')
      return exactTotal(vols)
    },
  ),
  dayTotal(
    {
      ...DAY_DEF,
      id: M.dayVoidCount,
      label: 'Voids',
      unit: '{void}',
      description: 'Number of voids recorded that day. Only shown on days with good coverage.',
      formula: 'count of voids that day',
      inputs: [M.urineVolume],
      guard: 'not inside an observed gap; coverageOk',
    },
    (i) => (i.coverageOk ? num(i.voids.length, 'not computable') : none(NOT_COVERED)),
  ),
  defineMetric<DayInput>(
    {
      ...DAY_DEF,
      id: M.dayMaxVoid,
      label: 'Largest void',
      unit: 'mL',
      description: 'Largest single void volume that day, among the voids that have a volume.',
      formula: 'max void volume',
      inputs: [M.urineVolume],
      guard: 'at least 1 void with volume',
    },
    (i) => {
      const vols = voidVolumes(i)
      if (vols.length === 0) return none('no void volumes this day')
      // a loop, not Math.max(...vols): spreading a huge array overflows the call stack
      let max = Number.NEGATIVE_INFINITY
      for (const v of vols) if (v > max) max = v
      return num(max, 'not computable')
    },
  ),
  defineMetric<DayInput>(
    {
      ...DAY_DEF,
      id: M.dayMedianVoid,
      label: 'Median void',
      unit: 'mL',
      description: 'Median void volume that day, among the voids that have a volume.',
      formula: 'median void volume',
      inputs: [M.urineVolume],
      guard: 'at least 1 void with volume',
    },
    (i) => medianOver(voidVolumes(i), 'void volumes'),
  ),
  dayTotal(
    {
      ...DAY_DEF,
      id: M.dayNightVoidCount,
      label: 'Night voids',
      unit: '{void}',
      description: 'Voids from sessions that started inside the configured sleep window.',
      formula: 'count of voids with `night` true',
      inputs: [M.urineVolume, 'settings.sleepWindow'],
      guard: 'not inside an observed gap; coverageOk',
    },
    (i) => (i.coverageOk ? num(i.voids.filter((v) => v.night).length, 'not computable') : none(NOT_COVERED)),
  ),
  defineMetric<DayInput>(
    {
      ...DAY_DEF,
      id: M.dayMedianInterval,
      label: 'Median time between voids',
      unit: 'h',
      description: 'Median gap between consecutive voids that day.',
      formula: 'median gap between consecutive voids that day',
      inputs: [M.urineVolume],
      guard: `at least ${MIN_VOIDS_INTERVAL} voids`,
    },
    (i) => {
      if (i.voids.length < MIN_VOIDS_INTERVAL) {
        return none(`fewer than ${MIN_VOIDS_INTERVAL} voids this day (n=${i.voids.length})`)
      }
      // full-precision instants: two voids inside one millisecond still have their true gap
      const times = i.voids.map((v): Instant => v.at ?? { ms: v.ms, sub: '' }).sort(compareInstants)
      const gaps: number[] = []
      for (let k = 1; k < times.length; k++) gaps.push(hoursBetween(times[k] as Instant, times[k - 1] as Instant))
      return num(median(gaps), 'not computable')
    },
  ),
  defineMetric<DayInput>(
    {
      ...DAY_DEF,
      id: M.dayOsmolalityMedian,
      label: 'Median osmolality estimate',
      unit: 'mosm/kg',
      description: `Median of the device osmolality estimate over the day voids. ${OSMOLALITY_UNIT_HEDGE}`,
      formula: 'median over voids',
      inputs: [M.urineOsmolality],
      guard: 'at least 1 value',
    },
    (i) =>
      medianOver(
        i.voids.map((v) => v.record.osmolality).filter((x): x is number => x !== null),
        'osmolality values',
      ),
  ),
  defineMetric<DayInput>(
    {
      ...DAY_DEF,
      id: M.dayColorBStarMedian,
      label: 'Median colour yellowness (b*)',
      unit: '1',
      description:
        'Median CIELAB b* of the day voids. Each void b* is itself read from the CIELAB median of that void urine.color.avg samples, so this is a median of per-void medians.',
      formula: 'median over voids',
      inputs: [M.urineColorBStar],
      guard: 'at least 1 value',
    },
    (i) => {
      const values: number[] = []
      for (const v of i.voids) {
        const b = numberOf(v.record.metrics[M.urineColorBStar])
        if (b !== null) values.push(b)
      }
      return medianOver(values, 'colour values')
    },
  ),
  defineMetric<DayInput>(
    {
      ...DAY_DEF,
      id: M.dayQmaxAt300,
      label: 'Personal peak flow at 300 mL',
      unit: 'mL/s',
      description: `Your volume-corrected peak flow: the personal fit over the trailing ${QMAX_WINDOW_DAYS} days evaluated at 300 mL. The fit is made on the square-root scale and squared back to mL/s, so the value is near the typical (median) peak flow at 300 mL, not the mean; the band is the 95% confidence interval of the square-root-scale fitted value, squared (not an interval for the mean in mL/s). The fit is adapted from Bray et al.: ${FIT_ADAPTATION_TEXT}.`,
      formula: `$(b_1\\sqrt{300} + b_0)^2$ from OLS of $\\sqrt{Q_{max}}$ on $\\sqrt{V}$ (free intercept) over eligible voids in the trailing ${QMAX_WINDOW_DAYS} local days (inclusive)`,
      inputs: [S.urineVolume, S.urineFlowMax, M.urineFitEligible],
      guard: `at least ${MIN_VOIDS_FOR_FIT} eligible voids (flow and at least ${MIN_VALID_VOID_ML} mL) in the window; a resolvable volume spread (relative spread of sqrt(V) above ${MIN_RELATIVE_SPREAD_TEXT}); 300 mL inside the window volume range; and a positive fitted sqrt(Qmax) at 300 mL`,
      citation: BRAY_2016,
    },
    (i) => {
      const out = fitQmax(i.qmaxWindow)
      return out.fit === null ? none(out.reason) : out.fit.qmaxAt300
    },
  ),
  dayTotal(
    {
      ...DAY_DEF,
      id: M.dayStoolCount,
      label: 'Stool sessions',
      unit: '{session}',
      description: `Number of visits with stool that day: ${STOOL_PRESENCE_TEXT}.`,
      formula: 'count of stool sessions that day',
      inputs: [...STOOL_PRESENCE_INPUTS],
      guard: 'not inside an observed gap',
    },
    (i) => num(i.sessions.filter(isStoolSession).length, 'not computable'),
  ),
  defineMetric<DayInput>(
    rollingDef(
      M.rollingBristolEntropy,
      'Bristol variety',
      'bit',
      `Shannon entropy of the Bristol types of the classified stools over the trailing ${ROLLING_WINDOW_DAYS} days: 0 means always the same type.`,
      '$H = -\\sum_k p_k \\log_2 p_k$, $p_k$ = stools of type $k$ divided by the number of classified stools',
      [M.stoolBristol],
      CLASSIFIED_GUARD,
    ),
    (i) => {
      const c = classifiedTypes(i)
      if ('reason' in c) return none(c.reason)
      const counts = new Map<number, number>()
      for (const t of c.types) counts.set(t, (counts.get(t) ?? 0) + 1)
      return num(entropyBits(counts.values()), 'not computable')
    },
  ),
  defineMetric<DayInput>(
    rollingDef(
      M.rollingShareHard,
      'Share of types 1 to 2',
      '1',
      `Share of Bristol types 1 to 2 among the classified stools of the trailing ${ROLLING_WINDOW_DAYS} days.`,
      'stools of type 1 or 2 divided by the number of classified stools',
      [M.stoolBristol],
      CLASSIFIED_GUARD,
    ),
    (i) => bristolShare(i, (b) => b <= 2),
  ),
  defineMetric<DayInput>(
    rollingDef(
      M.rollingShareLoose,
      'Share of types 6 to 7',
      '1',
      `Share of Bristol types 6 to 7 among the classified stools of the trailing ${ROLLING_WINDOW_DAYS} days.`,
      'stools of type 6 or 7 divided by the number of classified stools',
      [M.stoolBristol],
      CLASSIFIED_GUARD,
    ),
    (i) => bristolShare(i, (b) => b >= 6),
  ),
  defineMetric<DayInput>(
    rollingDef(
      M.rollingIntervalCv,
      'Stool timing regularity (CV)',
      '1',
      `Coefficient of variation of the gaps between consecutive stool sessions over the trailing ${ROLLING_WINDOW_DAYS} days. Lower is more regular.`,
      'SD / mean of gaps between consecutive stool sessions (sample SD)',
      [...STOOL_PRESENCE_INPUTS],
      `at least ${MIN_GAPS_INTERVAL_CV} gaps; gaps spanning an inGap run are dropped`,
    ),
    (i) => {
      const gaps = stoolGapsHours(i.stoolWindow, i.gapBetween)
      if (gaps.length < MIN_GAPS_INTERVAL_CV) {
        return none(`fewer than ${MIN_GAPS_INTERVAL_CV} usable gaps between stool sessions (n=${gaps.length})`)
      }
      const m = mean(gaps)
      const sd = sampleSd(gaps)
      if (m === null || sd === null || !(m > 0)) return none('mean gap is zero')
      return num(sd / m, 'not computable')
    },
  ),
  defineMetric<DayInput>(
    rollingDef(
      M.rollingHourEntropy,
      'Stool time-of-day variety',
      'bit',
      `Shannon entropy of the local hour of stool sessions (24 bins) over the trailing ${ROLLING_WINDOW_DAYS} days.`,
      '$H$ of the 24-bin local hour histogram',
      [...STOOL_PRESENCE_INPUTS, 'localHour'],
      `at least ${MIN_STOOLS_ROLLING} stools in the window (every stool session counts, classified or not)`,
    ),
    (i) => {
      if (i.stoolWindow.length < MIN_STOOLS_ROLLING) {
        return none(`fewer than ${MIN_STOOLS_ROLLING} stools in ${ROLLING_WINDOW_DAYS} days (n=${i.stoolWindow.length})`)
      }
      const bins = new Array<number>(24).fill(0)
      for (const s of i.stoolWindow) {
        const h = Math.min(23, Math.max(0, Math.floor(s.localHour)))
        bins[h] = (bins[h] ?? 0) + 1
      }
      return num(entropyBits(bins), 'not computable')
    },
  ),
  defineMetric<DayInput>(
    rollingDef(
      M.rollingFloaterRate,
      'Floating share',
      '1',
      `Share of stools reported floating or mixed, among the stools with a buoyancy class, over the trailing ${ROLLING_WINDOW_DAYS} days.`,
      'stools floating or mixed divided by the number of stools with a buoyancy class',
      [M.stoolBuoyancy],
      `at least ${MIN_STOOLS_ROLLING} stools with a buoyancy class in the window; stools without one are left out of the minimum and of the denominator`,
    ),
    (i) => {
      const known = i.stoolWindow.filter((s) => s.buoyancy !== null)
      if (known.length < MIN_STOOLS_ROLLING) {
        return none(`fewer than ${MIN_STOOLS_ROLLING} stools with buoyancy in ${ROLLING_WINDOW_DAYS} days (n=${known.length})`)
      }
      return num(known.filter((s) => s.buoyancy !== 'sinking').length / known.length, 'not computable')
    },
  ),
]
