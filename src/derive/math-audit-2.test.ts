/**
 * Second external math audit (the gate-3 recheck) and the release and honesty reviews.
 * One describe per finding, named after its id, each starting from the reviewer's
 * reproduction. The rules are stated in docs/METRIC_SPEC.md.
 */
import { describe, expect, it } from 'vitest'
import type { DerivedDay, DerivedSession, MetricDef, MetricValue } from '../contracts/derived.ts'
import { M } from '../contracts/metric-ids.ts'
import type { Settings } from '../contracts/settings.ts'
import type { ThroneSession } from '../contracts/throne.ts'
import { buildBaselines, dailyValues, effectiveKind, trendValueOf } from './baselines.ts'
import { awakeInterval, buildDays, isCoverageOk } from './days.ts'
import { RESIDUAL_NOISE_FACTOR, fitQmax, residualNoiseFloor } from './fit.ts'
import { REGISTRY, derive, normaliseSession } from './index.ts'
import { YANG_2017, YANG_HU_2017 } from './metrics/citations.ts'
import { stoolGapsHours } from './metrics/day.ts'
import {
  ELAPSED_UNDERFLOW_REASON,
  compareInstants,
  elapsedSeconds,
  instantDiff,
  instantDiffMs,
  instantGapExceeds,
  parseInstant,
  type Instant,
} from './parse.ts'
import { effectiveSettings } from './settings.ts'
import { isInSleepWindow, sleepInterval } from './sleep.ts'
import { collectNumbers, metric, rawSession, rng, UTC_SETTINGS } from './testing.ts'
import { addDays, inClockWindow, localDayOf, localMinuteOf } from './time.ts'

const OPTS = { generatedAt: '2026-12-09T00:00:00Z', demo: true }
const NY = 'America/New_York'

function norm(over: Partial<ThroneSession>, settings: Settings = UTC_SETTINGS): DerivedSession {
  const s = normaliseSession(rawSession(over), settings)
  if (s === null) throw new Error('session was dropped')
  return s
}

const at = (iso: string): Instant => {
  const i = parseInstant(iso)
  if (i === null) throw new Error(`not a timestamp: ${iso}`)
  return i
}

function voidSession(id: string, startTime: string, extra: Partial<ThroneSession> = {}): ThroneSession {
  return rawSession({
    id,
    startTime,
    endTime: startTime,
    hasUrination: true,
    metrics: [metric('urine.volume', '100', startTime)],
    ...extra,
  })
}

describe('g3r-002: the dwell ratio needs the active time of EVERY void', () => {
  const start = '2026-12-01T10:00:00Z'
  const twoVoids = [
    metric('urine.volume', '100', '2026-12-01T10:00:10Z'),
    metric('urine.volume', '150', '2026-12-01T10:01:00Z'),
  ]

  it('a 120 s visit with two voids and one active-time.pee row has no dwell ratio (it was 0.8333)', () => {
    const s = norm({ startTime: start, hasUrination: true, metrics: [...twoVoids, metric('active-time.pee', '20000000', '2026-12-01T10:00:10Z')] })
    expect(s.voids.map((v) => v.activeS)).toEqual([null, null])
    const mv = s.metrics[M.dwellRatio]!
    expect(mv.v).toBeNull()
    expect(mv.reason).toBe(
      '1 active-time.pee rows for 2 voids: the active time of 1 of the voids is unknown, so the sum is incomplete',
    )
  })

  it('with one row per void the ratio is 1 - (20 + 30) / 120', () => {
    const s = norm({
      startTime: start,
      hasUrination: true,
      metrics: [
        ...twoVoids,
        metric('active-time.pee', '20000000', '2026-12-01T10:00:10Z'),
        metric('active-time.pee', '30000000', '2026-12-01T10:01:00Z'),
      ],
    })
    expect(s.voids.map((v) => v.activeS)).toEqual([20, 30])
    expect(s.metrics[M.dwellRatio]).toEqual({ v: 1 - 50 / 120, src: 'active-time.pee+active-time.poo' })
    expect(1 - 50 / 120).toBeCloseTo(0.5833333333, 10)
  })

  it('more rows than voids cannot be matched either: null, like each void active time', () => {
    const s = norm({
      startTime: start,
      hasUrination: true,
      metrics: [
        ...twoVoids,
        metric('active-time.pee', '20000000', '2026-12-01T10:00:10Z'),
        metric('active-time.pee', '30000000', '2026-12-01T10:01:00Z'),
        metric('active-time.pee', '5000000', '2026-12-01T10:01:30Z'),
      ],
    })
    expect(s.voids.map((v) => v.activeS)).toEqual([null, null])
    expect(s.metrics[M.dwellRatio]).toEqual({ v: null, reason: '3 active-time.pee rows for 2 voids: ambiguous, not matched' })
  })

  it('a valid active-time.total stays authoritative whatever the pee rows look like', () => {
    const s = norm({
      startTime: start,
      hasUrination: true,
      metrics: [...twoVoids, metric('active-time.pee', '20000000'), metric('active-time.total', '60000000')],
    })
    expect(s.metrics[M.dwellRatio]).toEqual({ v: 0.5, src: 'active-time.total' })
  })

  it('invariant over fuzzed visits: a ratio from the pee rows exists only when every void has an active time', () => {
    const r = rng(21)
    let numeric = 0
    let refused = 0
    for (let k = 0; k < 600; k++) {
      const voids = 1 + Math.floor(r() * 3)
      const rows = Math.floor(r() * 5)
      const withVolumes = r() < 0.8
      const stool = r() < 0.3
      const metrics = []
      if (withVolumes) for (let v = 0; v < voids; v++) metrics.push(metric('urine.volume', String(100 + v), `2026-12-01T10:00:${10 + v}Z`))
      for (let p = 0; p < rows; p++) {
        metrics.push(metric('active-time.pee', r() < 0.1 ? 'oops' : String(1_000_000 * (1 + p)), `2026-12-01T10:00:${10 + p}Z`))
      }
      if (stool && r() < 0.7) metrics.push(metric('active-time.poo', '7000000'))
      const s = norm({ startTime: start, hasUrination: true, hasStool: stool, metrics })
      const mv = s.metrics[M.dwellRatio]!
      if (mv.v === null) {
        expect(typeof mv.reason).toBe('string')
        refused++
        continue
      }
      numeric++
      expect(mv.src).toBe('active-time.pee+active-time.poo')
      // every void known to have occurred has its own valid active time ...
      expect(s.voids.length).toBeGreaterThan(0)
      for (const v of s.voids) expect(v.activeS, `visit ${k}`).not.toBeNull()
      // ... a stool has one too, and the ratio is exactly those times against the visit
      if (stool) expect(s.stool?.activeS).not.toBeNull()
      const active = s.voids.reduce((a, v) => a + (v.activeS as number), 0) + (stool ? (s.stool!.activeS as number) : 0)
      expect(mv.v as number).toBeCloseTo(Math.min(1, Math.max(0, 1 - active / 120)), 12)
    }
    expect(numeric).toBeGreaterThan(50)
    expect(refused).toBeGreaterThan(50)
  })
})

describe('g3r-003: coverage gaps are measured on full-precision instants', () => {
  const settings: Settings = { ...UTC_SETTINGS, sleepWindow: { start: '23:00', end: '07:00' } }
  const days = (first: string) =>
    derive(
      [
        voidSession('a', first),
        voidSession('b', '2026-12-01T17:00:00Z'),
        voidSession('c', '2026-12-01T22:00:00Z'),
        voidSession('d', '2026-12-02T12:00:00Z'),
      ],
      settings,
      OPTS,
    )

  it('a first void 6 h and 100 microseconds after waking leaves the day uncovered', () => {
    const ds = days('2026-12-01T13:00:00.000100Z')
    // the emitted start is truncated to the millisecond, which used to make the gap exactly 6 h
    expect(ds.sessions[0]!.start).toBe('2026-12-01T13:00:00.000Z')
    // the volume row sits at the start (F4: it marks the void start), so t is that instant
    expect(ds.sessions[0]!.voids[0]!.t).toBe('2026-12-01T13:00:00.000Z')
    const d = ds.days[0]!
    expect(d.voidCount).toBe(3)
    expect(d.coverageOk).toBe(false)
    expect(d.metrics[M.dayUrineVolume]!.v).toBeNull()
    expect(d.metrics[M.dayUrineVolume]!.reason).toMatch(/coverage/)
  })

  it('exactly 6 h passes, and so does a gap that is 6 h only at full precision', () => {
    const exact = days('2026-12-01T13:00:00Z').days[0]!
    expect(exact.coverageOk).toBe(true)
    expect(exact.metrics[M.dayUrineVolume]).toEqual({ v: 300 })
    // 13:00:00.0001 to 19:00:00.0001 is exactly 6 h; truncated to milliseconds it also is
    const ds = derive(
      [
        voidSession('a', '2026-12-01T08:00:00Z'),
        voidSession('b', '2026-12-01T13:00:00.000100Z'),
        voidSession('c', '2026-12-01T19:00:00.000100Z'),
        voidSession('d', '2026-12-02T12:00:00Z'),
      ],
      settings,
      OPTS,
    )
    expect(ds.days[0]!.coverageOk).toBe(true)
    // one microsecond more on the later void and the gap exceeds 6 h
    const over = derive(
      [
        voidSession('a', '2026-12-01T08:00:00Z'),
        voidSession('b', '2026-12-01T13:00:00.000100Z'),
        voidSession('c', '2026-12-01T19:00:00.000101Z'),
        voidSession('d', '2026-12-02T12:00:00Z'),
      ],
      settings,
      OPTS,
    )
    expect(over.days[0]!.coverageOk).toBe(false)
  })

  it('a void row with its own sub-millisecond timestamp is used at full precision too', () => {
    const ds = derive(
      [
        rawSession({
          id: 'a',
          startTime: '2026-12-01T12:59:00Z',
          endTime: '2026-12-01T13:01:00Z',
          hasUrination: true,
          metrics: [metric('urine.volume', '100', '2026-12-01T13:00:00.0000001Z')],
        }),
        voidSession('b', '2026-12-01T17:00:00Z'),
        voidSession('c', '2026-12-01T22:00:00Z'),
        voidSession('d', '2026-12-02T12:00:00Z'),
      ],
      settings,
      OPTS,
    )
    expect(ds.sessions[0]!.voids[0]!.t).toBe('2026-12-01T13:00:00.000Z')
    expect(ds.days[0]!.coverageOk).toBe(false)
  })

  it('isCoverageOk takes instants at full precision as well as milliseconds', () => {
    const eff = effectiveSettings(settings)
    const ms = (iso: string): number => Date.parse(iso)
    const whole = [ms('2026-12-01T13:00:00Z'), ms('2026-12-01T17:00:00Z'), ms('2026-12-01T22:00:00Z')]
    expect(isCoverageOk('2026-12-01', whole, eff, false)).toBe(true)
    const precise = [at('2026-12-01T13:00:00.000100Z'), at('2026-12-01T17:00:00Z'), at('2026-12-01T22:00:00Z')]
    expect(isCoverageOk('2026-12-01', precise, eff, false)).toBe(false)
    // without the precise instants buildDays can only see the truncated strings
    const ds = days('2026-12-01T13:00:00.000100Z')
    expect(buildDays(ds.sessions, eff)[0]!.coverageOk).toBe(true)
    expect(
      buildDays(ds.sessions, eff, [
        { start: at('2026-12-01T13:00:00.000100Z'), voids: [at('2026-12-01T13:00:00.000100Z')] },
        undefined,
        undefined,
        undefined,
      ])[0]!.coverageOk,
    ).toBe(false)
  })

  it('gaps between stool sessions are exact elapsed times as well', () => {
    const stool = (iso: string, dayIndex: number) => ({ ms: at(iso).ms, at: at(iso), dayIndex, bristol: 4, buoyancy: null, localHour: 10 })
    const never = (): boolean => false
    // 1 h and 1 microsecond apart: 3600000.001 ms, in hours
    const gaps = stoolGapsHours([stool('2026-12-01T10:00:00.000001Z', 0), stool('2026-12-01T11:00:00.000002Z', 0)], never)
    expect(gaps).toEqual([3600000.001 / 3_600_000])
    expect(gaps[0]).not.toBe(1)
    // without the precise instants the millisecond values are used
    expect(stoolGapsHours([{ ms: 0, dayIndex: 0, bristol: null, buoyancy: null, localHour: 0 }, { ms: 5_400_000, dayIndex: 0, bristol: null, buoyancy: null, localHour: 1 }], never)).toEqual([1.5])
  })

  it('the median interval between voids uses the same instants', () => {
    // three voids 1 microsecond apart inside one millisecond: gaps of 1e-6 s each
    const ds = derive(
      [
        voidSession('a', '2026-12-01T10:00:00.000001Z'),
        voidSession('b', '2026-12-01T10:00:00.000002Z'),
        voidSession('c', '2026-12-01T10:00:00.000003Z'),
        voidSession('d', '2026-12-02T12:00:00Z'),
      ],
      settings,
      OPTS,
    )
    const mv = ds.days[0]!.metrics[M.dayMedianInterval]!
    // 1 microsecond is 0.001 ms; in hours that is 0.001 / 3600000
    expect(mv.v).toBe(0.001 / 3_600_000)
    expect(mv.v as number).toBeCloseTo(2.7777777778e-10, 19)
  })
})

describe('g3r-005: an overflowing flow time is unavailable, and so is everything computed from it', () => {
  it('V = 1e308 mL at 1e-10 mL/s: flow time and intermittency are both null with the same reason (it was 0)', () => {
    const s = norm({
      hasUrination: true,
      metrics: [
        metric('urine.volume', '1e308'),
        metric('urine.flow.avg', '1e-10'),
        metric('urine.flow.max', '1'),
        metric('active-time.pee', '20000000'),
      ],
    })
    const v = s.voids[0]!
    expect(v.volumeMl).toBe(1e308)
    const reason = 'flow time is too large to represent (volume / average flow is not a finite number)'
    expect(v.metrics[M.urineFlowTime]).toEqual({ v: null, reason })
    expect(v.metrics[M.urineIntermittency]).toEqual({ v: null, reason })
  })

  it('a positive volume whose flow time converts to zero is not a zero flow time', () => {
    const s = norm({
      hasUrination: true,
      metrics: [
        metric('urine.volume', '1e-320'),
        metric('urine.flow.avg', '1e10'),
        metric('urine.flow.max', '1e10'),
        metric('active-time.pee', '20000000'),
      ],
    })
    const v = s.voids[0]!
    const reason = 'flow time is too small to represent (a nonzero volume / average flow that converts to zero)'
    expect(v.metrics[M.urineFlowTime]).toEqual({ v: null, reason })
    expect(v.metrics[M.urineIntermittency]).toEqual({ v: null, reason })
  })

  it('a shape factor that converts to zero is null with a reason', () => {
    const s = norm({
      hasUrination: true,
      metrics: [metric('urine.volume', '200'), metric('urine.flow.avg', '1e-300'), metric('urine.flow.max', '1e300')],
    })
    const mv = s.voids[0]!.metrics[M.urineShapeFactor]!
    expect(mv.v).toBeNull()
    expect(mv.reason).toMatch(/too small to represent/)
  })

  it('the dwell ratio never turns a non-finite quotient into 0', () => {
    // active 1e300 s against a 1e-300 s visit: the ratio overflows, the clamp is exact
    const s = norm({
      bathroomHabits: { totalSessionTimeS: 1e-300 },
      hasUrination: true,
      metrics: [metric('urine.volume', '200'), metric('active-time.total', '1e306')],
    })
    // active time is far longer than the visit: the documented clamp gives exactly 0
    expect(s.metrics[M.dwellRatio]).toEqual({ v: 0, src: 'active-time.total' })
    for (const [path, n] of collectNumbers(s)) expect(Number.isFinite(n), path).toBe(true)
  })

  it('extreme inputs never produce a clipped 0 or 1 out of a non-finite intermediate', () => {
    const extremes = ['1e308', '1.7e308', '1e-308', '5e-324', '1e-320', '1', '1e300', '1e-300', '250']
    const r = rng(31)
    const pickOne = (): string => extremes[Math.floor(r() * extremes.length)] as string
    for (let k = 0; k < 3000; k++) {
      const [vol, avg, max, active] = [pickOne(), pickOne(), pickOne(), pickOne()]
      const s = norm({
        hasUrination: true,
        metrics: [
          metric('urine.volume', vol),
          metric('urine.flow.avg', avg),
          metric('urine.flow.max', max),
          metric('active-time.pee', active),
        ],
      })
      const v = s.voids[0]!
      const label = `V=${vol} Qavg=${avg} Qmax=${max} active=${active}`
      for (const [path, n] of collectNumbers(s.metrics)) expect(Number.isFinite(n), `${label} ${path}`).toBe(true)
      const flowTime = v.metrics[M.urineFlowTime]!
      const inter = v.metrics[M.urineIntermittency]!
      // no flow time, no intermittency
      if (flowTime.v === null) expect(inter.v, label).toBeNull()
      if (typeof flowTime.v === 'number') {
        expect(flowTime.v, label).toBeGreaterThan(0)
        expect(flowTime.v, label).toBe(Number(vol) / Number(avg))
      }
      if (typeof inter.v === 'number') {
        // recompute from the stored inputs: the proxy is 1 - T_Q / T_active, clipped at 0
        const tq = flowTime.v as number
        const ta = v.activeS as number
        expect(Number.isFinite(tq / ta), label).toBe(true)
        expect(inter.v, label).toBe(Math.max(0, 1 - tq / ta))
      }
    }
  })
})

describe('g3r-006: the residual floor only removes rounding noise', () => {
  const run = (qa: number, qb: number) => {
    const pts = []
    for (let k = 0; k < 21; k++) pts.push({ volumeMl: 200 + 10 * k, qMaxMlS: k % 2 === 1 ? qb : qa })
    const out = fitQmax(pts)
    if (out.fit === null) throw new Error(out.reason)
    return out.fit
  }

  it('peaks alternating 25 and 25.00000001 mL/s keep their residual SD and their band', () => {
    const f = run(25, 25.00000001)
    // sqrt differs by 1e-9; the points sit 5e-10 above and below the line
    expect(f.residualSd).toBeGreaterThan(4e-10)
    expect(f.residualSd).toBeLessThan(6e-10)
    const q = f.qmaxAt300
    expect(q.lo!).toBeLessThan(q.v as number)
    expect(q.hi!).toBeGreaterThan(q.v as number)
    expect(q.v as number).toBeCloseTo(25.000000005, 8)
  })

  it('the decision does not depend on the unit: peaks of 1e-18 and 4e-18 keep a band', () => {
    const f = run(1e-18, 4e-18)
    // sqrt alternates 1e-9 and 2e-9: a residual SD of about 5e-10, half the data scale
    expect(f.residualSd).toBeGreaterThan(4e-10)
    expect(f.qmaxAt300.lo!).toBeLessThan(f.qmaxAt300.v as number)
    expect(f.qmaxAt300.hi!).toBeGreaterThan(f.qmaxAt300.v as number)
    // the same data in other units makes the same decision, scaled
    const scaled = run(1e18, 4e18)
    expect(scaled.residualSd / 1e9).toBeCloseTo(f.residualSd / 1e-9, 9)
  })

  it('differences in the 13th and in the 14th significant digit are still resolved', () => {
    const f = run(25, 25.000000000005)
    // sqrt differs by 5e-13, about 560 times the spacing of doubles near 5
    expect(f.residualSd).toBeGreaterThan(2e-13)
    expect(f.residualSd).toBeLessThan(3e-13)
    // the terms of a residual reach about 5 + 0 + 5 = 10, so the floor is 4 * 2^-52 * 10
    expect(residualNoiseFloor(10)).toBeCloseTo(8.88e-15, 17)
    const g = run(25, 25.0000000000005)
    expect(g.residualSd).toBeGreaterThan(2e-14)
    expect(g.residualSd).toBeLessThan(3e-14)
    expect(g.qmaxAt300.hi!).toBeGreaterThan(g.qmaxAt300.lo!)
  })

  it('a fit through every point is still stored with a residual SD of exactly 0', () => {
    // constant peak flow: every point is on the horizontal line
    expect(run(20, 20).residualSd).toBe(0)
    // only two distinct (V, Qmax) pairs: the line passes through both
    const two = []
    for (let k = 0; k < 21; k++) two.push(k % 2 === 0 ? { volumeMl: 200, qMaxMlS: 16 } : { volumeMl: 400, qMaxMlS: 25 })
    const out = fitQmax(two)
    expect(out.fit!.residualSd).toBe(0)
    expect(out.fit!.qmaxAt300.lo).toBe(out.fit!.qmaxAt300.v)
    // points generated exactly on a line in sqrt space, at several scales
    const r = rng(41)
    for (const scale of [1e-12, 1, 1e12]) {
      for (let round = 0; round < 40; round++) {
        const b0 = (1 + r() * 3) * Math.sqrt(scale)
        const b1 = r() * 0.3 * Math.sqrt(scale)
        // from the minimum of 21 voids to several thousand: the noise must not grow with n
        const n = round % 10 === 0 ? 6000 : 21 + Math.floor(r() * 300)
        const narrow = round % 4 === 1
        const pts = []
        for (let k = 0; k < n; k++) {
          const volumeMl = narrow ? 299.99 + r() * 0.02 : 150 + r() * 400
          pts.push({ volumeMl, qMaxMlS: (b1 * Math.sqrt(volumeMl) + b0) ** 2 })
        }
        pts.push({ volumeMl: 200, qMaxMlS: (b1 * Math.sqrt(200) + b0) ** 2 }, { volumeMl: 400, qMaxMlS: (b1 * Math.sqrt(400) + b0) ** 2 })
        const fit = fitQmax(pts).fit!
        expect(fit.residualSd, `scale ${scale} round ${round} n ${n}`).toBe(0)
      }
    }
  })

  it('the documented floor is 4 epsilon m, whatever the number of voids', () => {
    expect(RESIDUAL_NOISE_FACTOR).toBe(4)
    expect(residualNoiseFloor(10)).toBe(4 * Number.EPSILON * 10)
    expect(Number.EPSILON).toBe(2 ** -52)
  })

  it('an overflowing sum of squares gives no fit instead of a zero slope', () => {
    const pts = []
    for (let k = 0; k < 21; k++) pts.push({ volumeMl: k % 2 === 0 ? 1e-300 : 1.7e308, qMaxMlS: 10 + k })
    const out = fitQmax(pts)
    if (out.fit !== null) {
      for (const [path, n] of collectNumbers(out.fit)) expect(Number.isFinite(n), path).toBe(true)
    } else {
      expect(out.reason.length).toBeGreaterThan(0)
    }
  })
})

describe('g3r-008: a leap second is the instant it denotes', () => {
  it('23:59:60 orders after every reading of second 59, however many nines it carries', () => {
    const leap = at('2016-12-31T23:59:60Z')
    expect(leap).toEqual({ ms: Date.parse('2016-12-31T23:59:59.999Z'), sub: '', leap: true })
    for (const ordinary of ['2016-12-31T23:59:59.999Z', '2016-12-31T23:59:59.9999999999Z', `2016-12-31T23:59:59.${'9'.repeat(400)}Z`]) {
      expect(compareInstants(leap, at(ordinary)), ordinary).toBe(1)
      expect(compareInstants(at(ordinary), leap), ordinary).toBe(-1)
    }
    expect(compareInstants(leap, at('2017-01-01T00:00:00Z'))).toBe(-1)
    // inside the leap second the fraction orders the readings
    expect(compareInstants(at('2016-12-31T23:59:60.2Z'), at('2016-12-31T23:59:60.7Z'))).toBe(-1)
    expect(compareInstants(at('2016-12-31T23:59:60.50Z'), at('2016-12-31T23:59:60.5Z'))).toBe(0)
    expect(compareInstants(at('2016-12-31T23:59:60Z'), at('2017-01-01T05:29:60+05:30'))).toBe(0)
  })

  it('the later Bristol measurement wins: type 6 at :60 against type 2 at :59.9999999999 (it was 2)', () => {
    const rows = [metric('bss', '6', '2016-12-31T23:59:60Z'), metric('bss', '2', '2016-12-31T23:59:59.9999999999Z')]
    for (const metrics of [rows, [...rows].reverse()]) {
      const s = norm({ startTime: '2016-12-31T23:50:00Z', hasStool: true, metrics })
      expect(s.stool!.bristol).toBe(6)
    }
  })

  it('a leap-second timestamp is never rejected: the session is kept and placed in second 59', () => {
    const s = norm({ startTime: '2016-12-31T23:59:60Z', endTime: '2017-01-01T00:00:30Z' })
    expect(s.start).toBe('2016-12-31T23:59:59.999Z')
    expect(s.localDay).toBe('2016-12-31')
    // against an ordinary instant a leap reading counts as the end of second 59
    expect(s.durationS).toBe(30)
  })

  it('elapsed time around a leap second is never negative and follows the order', () => {
    const before = at('2016-12-31T23:59:59.5Z')
    const leapA = at('2016-12-31T23:59:60.2Z')
    const leapB = at('2016-12-31T23:59:60.7Z')
    const after = at('2017-01-01T00:00:00.2Z')
    expect(instantDiff(leapA, before, 1000)).toBe(0.5) // to the end of second 59
    expect(instantDiff(leapB, leapA, 1000)).toBe(0.5) // inside the leap second: the fractions
    expect(instantDiff(after, leapB, 1000)).toBe(0.2) // from the start of the next minute
    const ordered = [before, leapA, leapB, after]
    for (let i = 0; i < ordered.length; i++) {
      for (let j = i; j < ordered.length; j++) {
        expect(instantDiffMs(ordered[j] as Instant, ordered[i] as Instant)).toBeGreaterThanOrEqual(0)
      }
    }
  })
})

describe('g3r-009: an elapsed duration keeps every representable digit', () => {
  it('two timestamps 1e-21 s apart give a duration of 1e-21 s (it was 0)', () => {
    const s = norm({
      startTime: '2026-12-01T00:00:00.000123456789012345678Z',
      endTime: '2026-12-01T00:00:00.000123456789012345679Z',
    })
    expect(s.durationS).toBe(1e-21)
    expect(s.metrics[M.sessionDuration]).toEqual({ v: 1e-21, kind: 'derived', src: 'endTime-startTime' })
  })

  it('the difference is exact and rounded once, whatever the number of digits', () => {
    expect(instantDiffMs(at('2026-12-01T10:00:01.000100Z'), at('2026-12-01T10:00:00.000900Z'))).toBe(999.2)
    expect(instantDiff(at('2026-12-01T10:00:01.000100Z'), at('2026-12-01T10:00:00.000900Z'), 1000)).toBe(0.9992)
    expect(elapsedSeconds(at('2026-12-01T10:02:00.5Z'), at('2026-12-01T10:00:00.25Z'))).toEqual({ value: 120.25 })
    // 1/3 of a second written with 40 digits minus 0: the nearest double to 0.333...
    expect(elapsedSeconds(at(`2026-12-01T10:00:00.${'3'.repeat(40)}Z`), at('2026-12-01T10:00:00Z'))).toEqual({ value: 1 / 3 })
    // digits far below the millisecond on both sides cancel exactly
    const tail = '123456789'.repeat(20)
    expect(elapsedSeconds(at(`2026-12-01T10:00:02.5${tail}Z`), at(`2026-12-01T10:00:00.5${tail}Z`))).toEqual({ value: 2 })
    // offsets are part of the instant
    expect(elapsedSeconds(at('2026-12-01T11:00:00.000001+01:00'), at('2026-12-01T10:00:00Z'))).toEqual({ value: 1e-6 })
    expect(elapsedSeconds(at('2026-12-01T10:00:00Z'), at('2026-12-01T10:00:00.000Z'))).toEqual({ value: 0 })
  })

  it('a positive duration below the smallest double is null with a reason, not a measured zero', () => {
    const zeros = '0'.repeat(330)
    const s = norm({ startTime: '2026-12-01T00:00:00Z', endTime: `2026-12-01T00:00:00.${zeros}1Z` })
    expect(s.durationS).toBeNull()
    expect(s.metrics[M.sessionDuration]!.v).toBeNull()
    expect(s.metrics[M.sessionDuration]!.reason).toContain(ELAPSED_UNDERFLOW_REASON)
    // an end equal to the start stays a true zero
    expect(norm({ startTime: '2026-12-01T00:00:00Z', endTime: '2026-12-01T00:00:00.000Z' }).durationS).toBe(0)
    // the smallest representable duration is kept
    const smallest = norm({ startTime: '2026-12-01T00:00:00Z', endTime: `2026-12-01T00:00:00.${'0'.repeat(323)}5Z` })
    expect(smallest.durationS).toBe(5e-324)
  })

  it('the strict thresholds use the exact difference', () => {
    const hour = 3_600_000
    expect(instantGapExceeds(at('2026-12-01T11:00:00Z'), at('2026-12-01T10:00:00Z'), hour)).toBe(false)
    expect(instantGapExceeds(at('2026-12-01T11:00:00.000001Z'), at('2026-12-01T10:00:00Z'), hour)).toBe(true)
    expect(instantGapExceeds(at('2026-12-01T11:00:00.0005Z'), at('2026-12-01T10:00:00.0005Z'), hour)).toBe(false)
    expect(instantGapExceeds(at('2026-12-01T11:00:00.00050001Z'), at('2026-12-01T10:00:00.0005Z'), hour)).toBe(true)
    expect(instantGapExceeds(at('2026-12-01T11:00:00.0004Z'), at('2026-12-01T10:00:00.0005Z'), hour)).toBe(false)
    const late = (created: string, updated: string): boolean => norm({ created, updated }).lateUpdate
    expect(late('2026-12-01T10:00:00.0005Z', '2026-12-01T11:00:00.0005Z')).toBe(false)
    expect(late('2026-12-01T10:00:00.0005Z', '2026-12-01T11:00:00.00050001Z')).toBe(true)
  })
})

describe('g3r-010: a unit conversion cannot erase a total', () => {
  const tinyVoids = (count: number): ThroneSession[] =>
    Array.from({ length: count }, (_, k) => {
      const t = new Date(Date.parse('2026-12-01T10:00:00Z') + k * 3_600_000).toISOString()
      return rawSession({ id: `s${k}`, startTime: t, hasUrination: true, metrics: [metric('urine.volume', '1e-321', t)] })
    })

  it('ten voids of 1e-321 mL total 1e-323 L (it was 0)', () => {
    const ds = derive(tinyVoids(10), UTC_SETTINGS, OPTS)
    expect(ds.sessions[0]!.voids[0]!.volumeMl).toBe(1e-321)
    // each term alone underflows in the conversion; the sum does not: 1e-320 mL = 1e-323 L
    expect(1e-321 / 1000).toBe(0)
    expect(ds.lifetime[M.lifetimeUrineVolume]).toEqual({ v: 1e-323 })
  })

  it('a total that is not zero but converts to zero is null with a reason', () => {
    const ds = derive(tinyVoids(1), UTC_SETTINGS, OPTS)
    // 1e-321 mL is 1e-324 L, below half of the smallest double
    expect(ds.lifetime[M.lifetimeUrineVolume]).toEqual({
      v: null,
      reason: 'the total is too small to represent (a nonzero total that converts to zero)',
    })
    // no volume at all is still a true zero
    const none = derive([rawSession({ id: 'x' })], UTC_SETTINGS, OPTS)
    expect(none.lifetime[M.lifetimeUrineVolume]).toEqual({ v: 0 })
  })

  it('seconds to hours: 3600 visits of 1e-320 s total 1e-320 h, and two of 1e308 s do not overflow', () => {
    const small = Array.from({ length: 3600 }, (_, k) =>
      rawSession({ id: `d${k}`, startTime: new Date(Date.parse('2026-12-01T00:00:00Z') + k * 1000).toISOString(), bathroomHabits: { totalSessionTimeS: 1e-320 } }),
    )
    // each term alone loses most of its digits in the conversion (1e-320 s is 2024 units
    // of the smallest double, 2024 / 3600 rounds to 1 unit); the sum does not
    expect(1e-320 / 3600).toBe(5e-324)
    expect((1e-320 / 3600) * 3600).toBe(1.7786e-320)
    expect(derive(small, UTC_SETTINGS, OPTS).lifetime[M.lifetimeSeatedTime]).toEqual({ v: 1e-320 })
    const big = [0, 1].map((k) =>
      rawSession({ id: `b${k}`, startTime: `2026-12-01T1${k}:00:00Z`, bathroomHabits: { totalSessionTimeS: 1e308 } }),
    )
    const ds = derive(big, UTC_SETTINGS, OPTS)
    // 2e308 s is not a double; 2e308 / 3600 h is: 1e308 / 1800, one division of exact terms
    expect(1e308 + 1e308).toBe(Number.POSITIVE_INFINITY)
    expect(ds.lifetime[M.lifetimeSeatedTime]).toEqual({ v: 1e308 / 1800 })
    expect((ds.lifetime[M.lifetimeSeatedTime]!.v as number) / 5.555555555555556e304).toBeCloseTo(1, 12)
    // the day total in seconds does not exist as a double: null with a reason, never Infinity
    expect(ds.days[0]!.metrics[M.daySeatedTime]!.v).toBeNull()
    for (const [path, n] of collectNumbers(ds)) expect(Number.isFinite(n), path).toBe(true)
  })

  it('a total beyond the largest number is null with a reason, never Infinity', () => {
    // 1100 voids of 1.7e308 mL are 1.87e311 mL, that is 1.87e308 L: above the largest double
    const metrics = Array.from({ length: 1100 }, (_, k) =>
      metric('urine.volume', '1.7e308', new Date(Date.parse('2026-12-01T10:00:00Z') + k * 1000).toISOString()),
    )
    const ds = derive([rawSession({ id: 'huge', hasUrination: true, metrics })], UTC_SETTINGS, OPTS)
    expect(ds.sessions[0]!.voids).toHaveLength(1100)
    expect(ds.lifetime[M.lifetimeUrineVolume]).toEqual({ v: null, reason: 'the total is not a finite number' })
    // 1000 of them are exactly 1.7e308 L
    const ok = derive([rawSession({ id: 'huge', hasUrination: true, metrics: metrics.slice(0, 1000) })], UTC_SETTINGS, OPTS)
    expect(ok.lifetime[M.lifetimeUrineVolume]).toEqual({ v: 1.7e308 })
    for (const [path, n] of collectNumbers(ds)) expect(Number.isFinite(n), path).toBe(true)
  })

  it('totals are exact sums rounded once: ten volumes of 0.1 mL are 1 mL and 0.001 L', () => {
    const raw = Array.from({ length: 10 }, (_, k) => {
      const t = new Date(Date.parse('2026-12-01T08:00:00Z') + k * 3_600_000).toISOString()
      return rawSession({ id: `t${k}`, startTime: t, hasUrination: true, metrics: [metric('urine.volume', '0.1', t)] })
    })
    raw.push(rawSession({ id: 'next', startTime: '2026-12-02T12:00:00Z' }))
    const ds = derive(raw, UTC_SETTINGS, OPTS)
    let naive = 0
    for (let k = 0; k < 10; k++) naive += 0.1
    expect(naive).toBe(0.9999999999999999)
    expect(ds.days[0]!.coverageOk).toBe(true)
    expect(ds.days[0]!.metrics[M.dayUrineVolume]).toEqual({ v: 1 })
    expect(ds.lifetime[M.lifetimeUrineVolume]).toEqual({ v: 0.001 })
  })
})

describe('g3r-012: a subtotal counts one population, each member once', () => {
  it('one stool visit without wads and one non-stool visit with 3 wads: "0 of 1 stool sessions" (it said 1 of 2)', () => {
    const ds = derive(
      [
        rawSession({ id: 'a', hasStool: true }),
        rawSession({ id: 'b', startTime: '2026-12-01T12:00:00Z', bathroomHabits: { totalTpWads: '3' } }),
      ],
      UTC_SETTINGS,
      OPTS,
    )
    expect(ds.lifetime[M.lifetimeStoolCount]).toEqual({ v: 1 })
    expect(ds.sessions[1]!.metrics[M.stoolTpWads]!.v).toBe(3)
    expect(ds.lifetime[M.lifetimeTpWads]).toEqual({
      v: 3,
      src: '0 of 1 stool sessions have a toilet paper count; the total also includes 1 visit without stool',
    })
  })

  it('every stool session with a count: no subtotal text, whatever other visits carry', () => {
    const ds = derive(
      [
        rawSession({ id: 'a', hasStool: true, bathroomHabits: { totalTpWads: '2' } }),
        rawSession({ id: 'b', startTime: '2026-12-01T12:00:00Z', bathroomHabits: { totalTpWads: '3' } }),
      ],
      UTC_SETTINGS,
      OPTS,
    )
    expect(ds.lifetime[M.lifetimeTpWads]).toEqual({ v: 5 })
  })

  it('stool sessions only: k of n is the plain coverage', () => {
    const ds = derive(
      [
        rawSession({ id: 'a', hasStool: true, bathroomHabits: { totalTpWads: '2' } }),
        rawSession({ id: 'b', startTime: '2026-12-01T12:00:00Z', hasStool: true }),
        rawSession({ id: 'c', startTime: '2026-12-01T13:00:00Z', hasStool: true }),
      ],
      UTC_SETTINGS,
      OPTS,
    )
    expect(ds.lifetime[M.lifetimeTpWads]).toEqual({ v: 2, src: '1 of 3 stool sessions have a toilet paper count' })
  })
})

describe('g3r-015: the night flag and the coverage predicate use one sleep-membership rule', () => {
  const settings = (start: string, end: string, timezone = NY) => effectiveSettings({ ...UTC_SETTINGS, timezone, sleepWindow: { start, end } })
  const iso = (ms: number): string => new Date(ms).toISOString()

  it('New York, 1 November 2026, sleep 23:00 to 01:30: a void at the first 01:45 is night', () => {
    const s = settings('23:00', '01:30')
    // 01:30 occurs twice; the sleep ends at the later one, 06:30Z
    expect(iso(awakeInterval('2026-11-01', s).start)).toBe('2026-11-01T06:30:00.000Z')
    expect(iso(sleepInterval('2026-10-31', s).start)).toBe('2026-11-01T03:00:00.000Z')
    expect(iso(sleepInterval('2026-10-31', s).end)).toBe('2026-11-01T06:30:00.000Z')
    const t = Date.parse('2026-11-01T05:45:00Z') // 01:45 EDT, the first pass through the hour
    expect(localMinuteOf(t, NY)).toBe(105)
    // the wall-clock minute alone says "after 01:30"; the instant is before the sleep end
    expect(inClockWindow(105, s.sleepStartMin, s.sleepEndMin)).toBe(false)
    expect(isInSleepWindow(t, s)).toBe(true)
    // the second 01:45 (EST) is after the sleep end
    expect(isInSleepWindow(Date.parse('2026-11-01T06:45:00Z'), s)).toBe(false)
    expect(isInSleepWindow(Date.parse('2026-11-01T06:29:59.999Z'), s)).toBe(true)
    expect(isInSleepWindow(Date.parse('2026-11-01T06:30:00Z'), s)).toBe(false)
  })

  it('the covered day now reports its night void (it reported zero)', () => {
    const raw = [
      voidSession('a', '2026-11-01T05:45:00Z'),
      voidSession('b', '2026-11-01T11:30:00Z'),
      voidSession('c', '2026-11-01T17:00:00Z'),
      voidSession('d', '2026-11-01T22:30:00Z'),
      voidSession('e', '2026-11-02T03:00:00Z'),
      voidSession('f', '2026-11-02T15:00:00Z'),
    ]
    const ds = derive(raw, { ...UTC_SETTINGS, timezone: NY, sleepWindow: { start: '23:00', end: '01:30' } }, OPTS)
    const a = ds.sessions[0]!
    expect([a.localDay, a.night]).toEqual(['2026-11-01', true])
    const d = ds.days.find((x) => x.day === '2026-11-01')!
    // awake 06:30Z to 04:00Z: gaps of 5 h, 5.5 h, 5.5 h, 4.5 h and 1 h
    expect(d.coverageOk).toBe(true)
    expect(d.voidCount).toBe(5)
    expect(d.metrics[M.dayNightVoidCount]).toEqual({ v: 1 })
  })

  it('a repeated sleep START takes its earlier occurrence, for both', () => {
    const s = settings('01:30', '09:00')
    expect(iso(awakeInterval('2026-10-31', s).end)).toBe('2026-11-01T05:30:00.000Z')
    // 01:15 EST, the second pass: the wall clock reads "before 01:30", but sleep has begun
    const t = Date.parse('2026-11-01T06:15:00Z')
    expect(localMinuteOf(t, NY)).toBe(75)
    expect(isInSleepWindow(t, s)).toBe(true)
    expect(isInSleepWindow(Date.parse('2026-11-01T05:29:00Z'), s)).toBe(false)
  })

  it('on every instant, in every zone and window tried, night is exactly "outside every awake interval"', () => {
    const zones = [NY, 'UTC', 'Europe/London', 'Australia/Lord_Howe', 'Asia/Kolkata', 'America/St_Johns']
    const windows: Array<[string, string]> = [
      ['23:00', '07:00'],
      ['23:00', '01:30'],
      ['01:30', '09:00'],
      ['02:30', '10:00'],
      ['23:00', '02:30'],
      ['10:00', '12:00'],
      ['01:10', '01:50'],
      ['00:00', '06:00'],
      ['22:15', '00:00'],
      ['08:00', '08:00'],
    ]
    // around both 2026 clock changes of the northern and the southern zones, plus plain days
    const spans: Array<[string, string]> = [
      ['2026-03-07', '2026-03-09'],
      ['2026-03-28', '2026-03-30'],
      ['2026-04-04', '2026-04-06'],
      ['2026-10-03', '2026-10-05'],
      ['2026-10-24', '2026-10-26'],
      ['2026-10-31', '2026-11-02'],
      ['2026-06-10', '2026-06-11'],
    ]
    let checked = 0
    let nights = 0
    for (const tz of zones) {
      for (const [start, end] of windows) {
        const s = settings(start, end, tz)
        // the awake interval of a day, computed once per day
        const awakeByDay = new Map<string, { start: number; end: number }>()
        const awakeOf = (d: string): { start: number; end: number } => {
          let iv = awakeByDay.get(d)
          if (iv === undefined) awakeByDay.set(d, (iv = awakeInterval(d, s)))
          return iv
        }
        for (const [from, to] of spans) {
          const t0 = Date.parse(`${from}T00:00:00Z`)
          const t1 = Date.parse(`${to}T23:59:00Z`)
          for (let t = t0; t <= t1; t += 7 * 60_000 + 13_000) {
            const day = localDayOf(t, tz)
            let awake = false
            for (const d of [addDays(day, -1), day, addDays(day, 1)]) {
              const iv = awakeOf(d)
              if (t >= iv.start && t < iv.end) awake = true
            }
            const night = isInSleepWindow(t, s)
            if (start !== end) expect(night, `${tz} ${start}-${end} ${iso(t)}`).toBe(!awake)
            else expect(night).toBe(false)
            checked++
            if (night) nights++
          }
        }
      }
    }
    expect(checked).toBeGreaterThan(50_000)
    expect(nights).toBeGreaterThan(5000)
  })

  it('away from a repeated hour the rule is the wall-clock minute rule', () => {
    const r = rng(51)
    for (const [start, end] of [['23:00', '07:00'], ['10:00', '12:00'], ['23:00', '02:30'], ['02:30', '10:00']] as const) {
      const s = settings(start, end)
      for (let k = 0; k < 4000; k++) {
        // any instant of 2026 except the day of the autumn change
        const t = Date.parse('2026-01-02T00:00:00Z') + Math.floor(r() * 360 * 86_400_000)
        if (localDayOf(t, NY) === '2026-11-01') continue
        expect(isInSleepWindow(t, s), `${start}-${end} ${iso(t)}`).toBe(
          inClockWindow(localMinuteOf(t, NY), s.sleepStartMin, s.sleepEndMin),
        )
      }
    }
  })

  it('a session derived on any instant agrees with the awake interval of its day', () => {
    const base: Settings = { ...UTC_SETTINGS, timezone: NY, sleepWindow: { start: '23:00', end: '01:30' } }
    const s = effectiveSettings(base)
    for (let t = Date.parse('2026-10-31T20:00:00Z'); t < Date.parse('2026-11-02T12:00:00Z'); t += 11 * 60_000) {
      const session = norm({ startTime: iso(t), endTime: iso(t) }, base)
      let awake = false
      for (const d of [addDays(session.localDay, -1), session.localDay, addDays(session.localDay, 1)]) {
        const iv = awakeInterval(d, s)
        if (t >= iv.start && t < iv.end) awake = true
      }
      expect(session.night, iso(t)).toBe(!awake)
    }
  })
})

describe('NUM-05: a value whose own kind is modeled is never trended', () => {
  const def: MetricDef = {
    id: M.dayUrineVolume,
    label: 'Daily voided volume',
    unit: 'mL',
    kind: 'derived',
    scope: 'day',
    valueType: 'number',
    trendable: true,
    description: '',
    formula: '',
    inputs: [],
    guard: '',
  }
  const dayWith = (k: number, mv: MetricValue): DerivedDay => ({
    day: `2026-01-${String(k + 1).padStart(2, '0')}`,
    sessionCount: 1,
    voidCount: 3,
    stoolCount: 0,
    coverageOk: true,
    inGap: false,
    metrics: { [M.dayUrineVolume]: mv },
  })

  it('ten days of { v: 10, kind: modeled }: every baseline value is null and n is 0 (it was 10, n 9)', () => {
    const days = Array.from({ length: 10 }, (_, k) => dayWith(k, { v: 10, kind: 'modeled', lo: 5, hi: 15 }))
    const b = buildBaselines([def], days, [])
    expect(b[M.dayUrineVolume]![9]).toEqual({ day: '2026-01-10', value: null, median: null, mad: null, n: 0 })
    expect(b[M.dayUrineVolume]!.every((p) => p.value === null)).toBe(true)
  })

  it('the same values without the override are trended, and a mixed series skips only the modeled ones', () => {
    const plain = Array.from({ length: 10 }, (_, k) => dayWith(k, { v: 10 }))
    expect(buildBaselines([def], plain, [])[M.dayUrineVolume]![9]).toEqual({ day: '2026-01-10', value: 10, median: 10, mad: 0, n: 9 })
    const mixed = Array.from({ length: 10 }, (_, k) => dayWith(k, k % 2 === 0 ? { v: 10 } : { v: 99, kind: 'modeled', lo: 90, hi: 110 }))
    const points = buildBaselines([def], mixed, [])[M.dayUrineVolume]!
    expect(points.map((p) => p.value)).toEqual([10, null, 10, null, 10, null, 10, null, 10, null])
    expect(points[9]!.n).toBe(5)
    expect(points[9]!.median).toBeNull() // fewer than 7 days with a trendable value
  })

  it('daily medians of session and void values skip modeled values as well', () => {
    const day = dayWith(0, { v: 1 })
    const session = (id: string, mv: MetricValue, voidMv: MetricValue): DerivedSession =>
      ({ ...norm({ id }), localDay: day.day, metrics: { [M.sessionDuration]: mv }, voids: [{ metrics: { [M.urineVolume]: voidMv } }] }) as unknown as DerivedSession
    const sessions = new Map([
      [day.day, [session('a', { v: 100 }, { v: 200 }), session('b', { v: 900, kind: 'modeled', lo: 1, hi: 2 }, { v: 800, kind: 'modeled', lo: 1, hi: 2 })]],
    ])
    expect(dailyValues({ id: M.sessionDuration, scope: 'session', kind: 'measured' }, [day], sessions)).toEqual([100])
    expect(dailyValues({ id: M.urineVolume, scope: 'void', kind: 'measured' }, [day], sessions)).toEqual([200])
    // a caller that does not pass the registry kind still gets the per-value rule
    expect(dailyValues({ id: M.sessionDuration, scope: 'session' }, [day], sessions)).toEqual([100])
  })

  it('effectiveKind and trendValueOf: the value kind wins, an unknown kind is modeled', () => {
    expect(effectiveKind({ kind: 'measured' }, { kind: 'derived' })).toBe('derived')
    expect(effectiveKind({ kind: 'measured' }, {})).toBe('measured')
    expect(effectiveKind({ kind: 'derived' }, { kind: 'modeled' })).toBe('modeled')
    expect(effectiveKind({ kind: 'estimated' }, {})).toBe('modeled')
    expect(effectiveKind(undefined, undefined)).toBe('modeled')
    expect(trendValueOf({ kind: 'derived' }, { v: 3 })).toBe(3)
    expect(trendValueOf({ kind: 'derived' }, { v: 3, kind: 'modeled', lo: 1, hi: 5 })).toBeNull()
    expect(trendValueOf({ kind: 'modeled' }, { v: 3, lo: 1, hi: 5 })).toBeNull()
    expect(trendValueOf({ kind: 'measured' }, { v: 3, kind: 'derived' })).toBe(3)
    expect(trendValueOf({ kind: 'measured' }, { v: null, reason: 'x' })).toBeNull()
    expect(trendValueOf({ kind: 'measured' }, undefined)).toBeNull()
  })

  it('a registry-modeled metric gets no baseline series even when flagged trendable by mistake', () => {
    const wrong: MetricDef = { ...def, kind: 'modeled' }
    const days = Array.from({ length: 10 }, (_, k) => dayWith(k, { v: 10, lo: 5, hi: 15 }))
    expect(buildBaselines([wrong], days, [])).toEqual({})
  })
})

describe('HON-09: the extrusion-speed source is cited as "Yang et al. 2017"', () => {
  it('the author list is Yang, LaMarca, Kaminski, Chu, Hu: Hu is last, so no "Yang, Hu et al."', () => {
    expect(YANG_2017.text).toBe('Yang et al. 2017, Soft Matter, doi:10.1039/C6SM02795D (extrusion speed)')
    expect(YANG_2017.url).toBe('https://doi.org/10.1039/C6SM02795D')
    expect(YANG_HU_2017).toBe(YANG_2017)
    const def = REGISTRY.find((d) => d.id === M.stoolExtrusionSpeed)!
    expect(def.citation).toEqual(YANG_2017)
    for (const d of REGISTRY) {
      expect(`${d.description} ${d.citation?.text ?? ''}`, d.id).not.toMatch(/Yang, Hu/)
    }
  })
})
