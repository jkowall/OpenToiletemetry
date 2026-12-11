/** Lifetime totals (DerivedDataset.lifetime). See docs/METRIC_SPEC.md, "Lifetime". */
import { M } from '../../contracts/metric-ids.ts'
import { ExactSum, TOTAL_UNDERFLOW_REASON } from '../exact.ts'
import { none, num, numberOf } from '../values.ts'
import { ROSE_2015 } from './citations.ts'
import { UNTIMED_LEFT_OUT_TEXT, timedTotal, untimedNote, untimedSrc } from './day.ts'
import {
  STOOL_PRESENCE_INPUTS,
  STOOL_PRESENCE_TEXT,
  defineMetric,
  isStoolSession,
  type LifetimeInput,
  type MetricEntry,
} from './types.ts'

const LIFE_DEF = { scope: 'lifetime', valueType: 'number', trendable: false, kind: 'derived' } as const

/**
 * Totals are exact: the terms are added exactly in their own unit (ExactSum), and the
 * conversion to the output unit (litres, hours, metres) and the rounding happen ONCE, at
 * the end. So a total that is representable in the output unit is never lost to an
 * overflow of an intermediate sum (1e308 mL + 1e308 mL = 2e305 L), and no term is lost to
 * an underflow of its own conversion (ten voids of 1e-321 mL total 1e-323 L).
 */
const ML_PER_L = 1000
const S_PER_H = 3600
const CM_PER_M = 100

/**
 * The exact sum divided by the unit factor. A total that is not zero but converts to zero
 * is unavailable, like every other underflow; so is one beyond the largest number.
 */
function converted(sum: ExactSum, factor: number): { value: number } | { reason: string } {
  const v = sum.dividedBy(factor)
  if (!Number.isFinite(v)) return { reason: 'the total is not a finite number' }
  if (v === 0 && sum.isNonZero) return { reason: TOTAL_UNDERFLOW_REASON }
  return { value: v }
}

/**
 * The `src` of a lifetime total built from incomplete inputs (contract: a labelled
 * subtotal, "1250 of 1253 voids have a volume"); nothing when every input contributed.
 * `known` members of ONE named population of `total` members contributed. `known` can
 * never exceed `total`: both count the same population, each member once.
 */
function subtotal(known: number, total: number, what: string): { src?: string } {
  return known >= total ? {} : { src: `${known} of ${total} ${what}` }
}

export const LIFETIME_METRICS: readonly MetricEntry<LifetimeInput>[] = [
  defineMetric<LifetimeInput>(
    {
      ...LIFE_DEF,
      id: M.lifetimeUrineVolume,
      label: 'Total captured void volume',
      unit: 'L',
      description:
        'Sum of every device-captured void volume, in litres. Voids without a volume contribute nothing; when there are any, the value says how many voids it covers. It is a running total of what the device captured, not an estimate of everything voided.',
      formula: '(sum of the void volumes) / 1000, over the voids that have a volume',
      inputs: [M.urineVolume],
      guard: 'always (0 when no void has a volume)',
    },
    (i) => {
      const millilitres = new ExactSum()
      let known = 0
      let total = 0
      for (const s of i.sessions) {
        for (const v of s.voids) {
          total++
          if (v.volumeMl === null) continue
          known++
          millilitres.add(v.volumeMl)
        }
      }
      const litres = converted(millilitres, ML_PER_L)
      if ('reason' in litres) return none(litres.reason)
      return num(litres.value, 'not computable', subtotal(known, total, 'voids have a volume'))
    },
  ),
  defineMetric<LifetimeInput>(
    {
      ...LIFE_DEF,
      id: M.lifetimeVoidCount,
      label: 'Total voids',
      unit: '{void}',
      description: 'Number of voids recorded.',
      formula: 'count of voids',
      inputs: [M.urineVolume],
      guard: 'always',
    },
    (i) => num(i.sessions.reduce((n, s) => n + s.voids.length, 0), 'not computable'),
  ),
  defineMetric<LifetimeInput>(
    {
      ...LIFE_DEF,
      id: M.lifetimeStoolCount,
      label: 'Total stool sessions',
      unit: '{session}',
      description: `Number of visits with stool: ${STOOL_PRESENCE_TEXT}.`,
      formula: 'count of stool sessions',
      inputs: [...STOOL_PRESENCE_INPUTS],
      guard: 'always',
    },
    (i) => num(i.sessions.filter(isStoolSession).length, 'not computable'),
  ),
  defineMetric<LifetimeInput>(
    {
      ...LIFE_DEF,
      id: M.lifetimeTpWads,
      label: 'Total toilet paper uses',
      unit: '{wad}',
      description:
        'Sum of the toilet paper wads the device recorded, over every visit that has a count. Stool sessions without a count contribute nothing; when there are any, the value says how many of the stool sessions have a count (a subtotal).',
      formula: 'sum of `stool.tp_wads` over the sessions that have a count',
      inputs: [M.stoolTpWads],
      guard: 'the sum is an exactly representable integer (at most 9007199254740991)',
    },
    (i) => {
      let sum = 0
      // coverage is counted over ONE population, the stool sessions, each once: a count on
      // a visit without stool adds to the sum but is not a stool session with a count
      let stoolSessions = 0
      let stoolSessionsWithCount = 0
      let otherVisitsWithCount = 0
      for (const s of i.sessions) {
        const n = numberOf(s.metrics[M.stoolTpWads])
        if (isStoolSession(s)) {
          stoolSessions++
          if (n !== null) stoolSessionsWithCount++
        } else if (n !== null) {
          otherVisitsWithCount++
        }
        if (n === null) continue
        sum += n
        // two safe integers whose sum is safe add exactly; past that the double is a guess
        if (!Number.isSafeInteger(sum)) {
          return none('the total exceeds the largest exactly representable integer (9007199254740991)')
        }
      }
      const label = subtotal(stoolSessionsWithCount, stoolSessions, 'stool sessions have a toilet paper count')
      // a subtotal that also holds counts from visits without stool says so, so that
      // "0 of 1 stool sessions" next to a total of 3 is not a contradiction
      if (label.src !== undefined && otherVisitsWithCount > 0) {
        label.src += `; the total also includes ${otherVisitsWithCount} ${otherVisitsWithCount === 1 ? 'visit' : 'visits'} without stool`
      }
      return num(sum, 'not computable', label)
    },
  ),
  defineMetric<LifetimeInput>(
    {
      ...LIFE_DEF,
      id: M.lifetimeSeatedTime,
      label: 'Total time on the toilet',
      unit: 'h',
      description: `Sum of session durations, in hours. ${UNTIMED_LEFT_OUT_TEXT} When there are any, the value says how many records it left out. Unavailable when any other visit has an unknown duration: a partial sum is never shown as the total.`,
      formula: '(sum of `session.duration`) / 3600, leaving out photo and manual entries that have no duration',
      inputs: [M.sessionDuration, 'type'],
      guard:
        'every session that is not an untimed photo or manual entry has a known duration, and at least one does when there are records (0 when there are no sessions)',
    },
    (i) => {
      const t = timedTotal(i.sessions)
      if (t.unknown > 0) {
        return none(`${t.unknown} of ${t.visits} sessions have no known duration${untimedNote(t.untimed)}`)
      }
      if (t.visits === 0 && t.untimed > 0) return none(`no visits timed by the device${untimedNote(t.untimed)}`)
      const seconds = new ExactSum()
      for (const d of t.known) seconds.add(d)
      const hours = converted(seconds, S_PER_H)
      if ('reason' in hours) return none(hours.reason)
      return num(hours.value, 'not computable', t.untimed > 0 ? { src: untimedSrc(t.visits, t.untimed) } : {})
    },
  ),
  defineMetric<LifetimeInput>(
    {
      ...LIFE_DEF,
      kind: 'modeled',
      id: M.lifetimeStoolLength,
      label: 'Total stool length (modeled, just for fun)',
      unit: 'm',
      description:
        'A joke statistic: the modeled stool lengths laid end to end. Built entirely from assumed constants; not a measurement. Only stool sessions with a known Bristol type 1 to 5 and a volume and diameter class contribute; loose stool (Bristol 6 to 7), unclassified stool and sessions without size classes contribute nothing; when there are any, the value says how many sessions it covers (a subtotal).',
      formula: '(sum of `stool.length` mid) / 100; band from the sums of lo and hi',
      inputs: [M.stoolLength],
      guard: 'at least 1 session with a modeled stool length',
      citation: ROSE_2015,
    },
    (i) => {
      const mid = new ExactSum()
      const lo = new ExactSum()
      const hi = new ExactSum()
      let n = 0
      // one population for the coverage text: the stool sessions, each counted once
      let stoolSessions = 0
      let stoolSessionsWithLength = 0
      for (const s of i.sessions) {
        const mv = s.metrics[M.stoolLength]
        const v = numberOf(mv)
        const has = v !== null && mv?.lo !== undefined && mv.hi !== undefined
        if (isStoolSession(s)) {
          stoolSessions++
          if (has) stoolSessionsWithLength++
        }
        // (a modeled length needs a volume class, which makes the visit a stool session)
        if (v === null || mv?.lo === undefined || mv.hi === undefined) continue
        mid.add(v)
        lo.add(mv.lo)
        hi.add(mv.hi)
        n++
      }
      if (n === 0) return none('no session has a modeled stool length (needs a Bristol type 1 to 5 and a volume and diameter class)')
      const m = converted(mid, CM_PER_M)
      const l = converted(lo, CM_PER_M)
      const h = converted(hi, CM_PER_M)
      if ('reason' in m) return none(m.reason)
      if ('reason' in l) return none(l.reason)
      if ('reason' in h) return none(h.reason)
      return num(m.value, 'not computable', {
        lo: l.value,
        hi: h.value,
        ...subtotal(stoolSessionsWithLength, stoolSessions, 'stool sessions have a modeled stool length'),
      })
    },
  ),
]
