import { describe, expect, it } from 'vitest'
import { M } from '../contracts/metric-ids.ts'
import type { ThroneSession } from '../contracts/throne.ts'
import { isStoolSession } from '../contracts/derived.ts'
import { normaliseSession } from './index.ts'
import {
  realAppImage,
  realCombined,
  realNeither,
  realPeeOnly,
  realStoolNullHabits,
  realStoolOnly,
  realUnknownType,
} from './real-shape.ts'
import { UTC_SETTINGS, collectNumbers, metric, rawSession } from './testing.ts'

const T0 = '2026-12-01T10:00:00Z'
const T1 = '2026-12-01T10:00:30Z'
const T2 = '2026-12-01T10:01:00Z'

function norm(over: Partial<ThroneSession>) {
  const s = normaliseSession(rawSession(over), UTC_SETTINGS)
  expect(s).not.toBeNull()
  return s!
}

describe('void construction', () => {
  it('2 volume rows + 2 flow rows are matched by rank in (timestamp, index) order', () => {
    const s = norm({
      hasUrination: true,
      metrics: [
        // deliberately out of time order in the array
        metric('urine.volume', '200', T2),
        metric('urine.volume', '300', T1),
        metric('urine.flow.max', '22', T2),
        metric('urine.flow.max', '25', T1),
        metric('urine.flow.avg', '11', T2),
        metric('urine.flow.avg', '15', T1),
      ],
    })
    expect(s.voids.map((v) => [v.key, v.volumeMl, v.qAvgMlS, v.qMaxMlS])).toEqual([
      ['sess-test-1#v0', 300, 15, 25],
      ['sess-test-1#v1', 200, 11, 22],
    ])
    expect(s.voids.map((v) => v.t)).toEqual(['2026-12-01T10:00:30.000Z', '2026-12-01T10:01:00.000Z'])
    expect(s.voids.every((v) => v.flowAvailable)).toBe(true)
  })

  it('2 volume rows + 1 flow row: flow is null on both voids, the row is never shared', () => {
    const s = norm({
      hasUrination: true,
      metrics: [
        metric('urine.volume', '300', T1),
        metric('urine.volume', '200', T2),
        metric('urine.flow.avg', '15', T1),
        metric('urine.flow.max', '25', T1),
      ],
    })
    expect(s.voids).toHaveLength(2)
    for (const v of s.voids) {
      expect(v.qAvgMlS).toBeNull()
      expect(v.qMaxMlS).toBeNull()
      expect(v.flowAvailable).toBe(false)
      expect(v.metrics[M.urineFlowAvg]!.reason).toMatch(/1 urine.flow.avg rows for 2 voids/)
    }
    expect(s.rawSeries['urine.flow.avg']).toHaveLength(1)
  })

  it('0 volume rows with hasUrination gives exactly one void with null volume', () => {
    const s = norm({ hasUrination: true, metrics: [metric('urine.flow.avg', '12', T0), metric('urine.flow.max', '20', T0)] })
    expect(s.voids).toHaveLength(1)
    const v = s.voids[0]!
    expect(v.volumeMl).toBeNull()
    expect(v.t).toBeNull()
    expect(v.qAvgMlS).toBe(12)
    expect(v.metrics[M.urineVolume]).toEqual({ v: null, reason: 'urine.volume not present' })
  })

  it('0 volume rows and no urination signal gives no voids', () => {
    expect(norm({ hasUrination: false, metrics: [] }).voids).toEqual([])
    // a positive active-time.pee row is urine evidence
    expect(norm({ hasUrination: false, metrics: [metric('active-time.pee', '1000000')] }).voids).toHaveLength(1)
    // a zero, empty or invalid row is not (F5: the API sends '0' on every device visit)
    expect(norm({ hasUrination: false, metrics: [metric('active-time.pee', '0')] }).voids).toEqual([])
    expect(norm({ hasUrination: false, metrics: [metric('active-time.pee', '')] }).voids).toEqual([])
    expect(norm({ hasUrination: false, metrics: [metric('urine.flow.avg', '0')] }).voids).toEqual([])
    expect(norm({ hasUrination: false, metrics: [metric('urine.color.avg', 'not a colour')] }).voids).toEqual([])
    expect(norm({ hasUrination: false, metrics: [metric('urine.brand-new-series', '5')] }).voids).toEqual([])
    // a valid colour or a positive osmolality is
    expect(norm({ hasUrination: false, metrics: [metric('urine.color.avg', '#e0c060')] }).voids).toHaveLength(1)
    expect(norm({ hasUrination: false, metrics: [metric('urine.osmolality.max-estimate', '500')] }).voids).toHaveLength(1)
  })

  it('t is null when the volume timestamp equals the session start', () => {
    const s = norm({ hasUrination: true, metrics: [metric('urine.volume', '250', T0)] })
    expect(s.voids[0]!.t).toBeNull()
  })
})

describe('stool record', () => {
  it('repeated stool series: the latest (timestamp, index) row wins, all rows kept raw', () => {
    const s = norm({
      hasStool: true,
      metrics: [
        metric('poo.volume', 'large', T2),
        metric('poo.volume', 'small', T1),
        metric('poo.buoyancy', 'sinking', T1),
        metric('poo.buoyancy', 'floating', T1), // same timestamp, later index wins
      ],
    })
    expect(s.stool!.volume).toBe('large')
    expect(s.stool!.buoyancy).toBe('floating')
    expect(s.rawSeries['poo.volume']!.map((r) => r.value)).toEqual(['large', 'small'])
  })

  it('Bristol source: the winning field, never a row that merely shares the value', () => {
    // the score wins; an older user row with the same value must not relabel it as a user entry
    const s = norm({
      hasStool: true,
      scores: { bristolStoolScale: 4 },
      metrics: [metric('bss', '3'), metric('user-input.bss', '4')],
    })
    expect(s.stool!.bristol).toBe(4)
    expect(s.stool!.bristolSource).toBe('score')
    expect(s.metrics[M.stoolBristol]).toEqual({ v: 4, src: 'scores.bristolStoolScale' })
  })

  it('Bristol source: device when the bss row wins', () => {
    const s = norm({ hasStool: true, metrics: [metric('bss', '5')] })
    expect(s.stool!.bristol).toBe(5)
    expect(s.stool!.bristolSource).toBe('device')
    expect(s.metrics[M.stoolBristol]).toEqual({ v: 5, src: 'bss' })
  })

  it('Bristol source: device even when an invalid user row shares nothing with it', () => {
    const s = norm({ hasStool: true, metrics: [metric('bss', '5'), metric('user-input.bss', '9')] })
    expect(s.stool!.bristolSource).toBe('device')
  })

  it('Bristol source: score when only the score has it, null when absent', () => {
    expect(norm({ hasStool: true, scores: { bristolStoolScale: 6 } }).stool!.bristolSource).toBe('score')
    const none = norm({ hasStool: true })
    expect(none.stool!.bristol).toBeNull()
    expect(none.stool!.bristolSource).toBeNull()
    expect(none.metrics[M.stoolBristol]!.reason).toBeTruthy()
  })

  it('user-input.bss beats bss when there is no score; out-of-range types are ignored', () => {
    const s = norm({ hasStool: true, scores: { bristolStoolScale: 9 }, metrics: [metric('bss', '3'), metric('user-input.bss', '2')] })
    expect(s.stool!.bristol).toBe(2)
    expect(s.stool!.bristolSource).toBe('user')
  })

  it('no stool record without stool data', () => {
    expect(norm({ hasUrination: true }).stool).toBeNull()
  })

  it('keeps user text rows untouched', () => {
    const s = norm({
      hasStool: true,
      metrics: [metric('user-input.stool-features', '{"a":1}'), metric('user-input.symptoms', 'free text')],
    })
    expect(s.stool!.userFeatures).toEqual(['{"a":1}'])
    expect(s.stool!.userSymptoms).toEqual(['free text'])
  })

  it('user text rows: a JSON array gives its entries, an empty array or a blank row gives none (F12)', () => {
    const entries = (value: string) =>
      norm({ hasStool: true, metrics: [metric('user-input.stool-features', value)] }).stool!.userFeatures
    expect(entries('[]')).toEqual([])
    expect(entries(' [ ] ')).toEqual([])
    expect(entries('["bloating"]')).toEqual(['bloating'])
    expect(entries('[" ", "x"]')).toEqual(['x'])
    expect(entries('[" a ", 3, null, {"k":1}]')).toEqual(['a', '3', '{"k":1}'])
    expect(entries('')).toEqual([])
    expect(entries('   ')).toEqual([])
    expect(entries('{"a":1}')).toEqual(['{"a":1}'])
    expect(entries('[not json')).toEqual(['[not json'])
    const two = norm({
      hasStool: true,
      metrics: [metric('user-input.symptoms', '[]'), metric('user-input.symptoms', '["cramps","tired"]')],
    })
    expect(two.stool!.userSymptoms).toEqual(['cramps', 'tired'])
    // the raw rows are kept untouched for the provenance drawer
    expect(two.rawSeries['user-input.symptoms']!.map((r) => r.value)).toEqual(['[]', '["cramps","tired"]'])
  })
})

describe('timing sources and session duration', () => {
  it('session.duration uses the vendor total (measured) and records its src', () => {
    const s = norm({ bathroomHabits: { totalSessionTimeS: 95 } })
    expect(s.totalSessionS).toBe(95)
    expect(s.durationS).toBe(120)
    expect(s.metrics[M.sessionDuration]).toEqual({ v: 95, src: 'bathroomHabits.totalSessionTimeS' })
  })

  it('session.duration falls back to the series, then to end minus start with kind derived', () => {
    const series = norm({ metrics: [metric('bathroom-habits.total-session-time-s', '80')] })
    expect(series.metrics[M.sessionDuration]).toEqual({ v: 80, src: 'bathroom-habits.total-session-time-s' })
    const ts = norm({})
    expect(ts.totalSessionS).toBeNull()
    expect(ts.metrics[M.sessionDuration]).toEqual({ v: 120, kind: 'derived', src: 'endTime-startTime' })
  })

  it('an unusable end time gives a null durationS (never 0) and a null duration with reason', () => {
    const s = norm({ endTime: 'garbage' })
    // math-12: this test used to expect durationS 0; a missing duration is unknown, not zero
    expect(s.durationS).toBeNull()
    expect(s.end).toBe(s.start)
    expect(s.metrics[M.sessionDuration]).toEqual({ v: null, reason: 'endTime missing or unparseable' })
  })

  it('precedence: bathroomHabits object, then series; poo.time-to-first-evacuation is never a fallback', () => {
    const all = norm({
      hasStool: true,
      bathroomHabits: { timeToFirstEvacuationS: 10, totalTpWads: '3' },
      metrics: [
        metric('bathroom-habits.time-to-first-evacuation-s', '20'),
        metric('poo.time-to-first-evacuation', '30'),
        metric('bathroom-habits.total-number-tp-wads', '5'),
      ],
    })
    expect(all.metrics[M.stoolTimeToFirst]).toEqual({ v: 10, src: 'bathroomHabits.timeToFirstEvacuationS' })
    expect(all.metrics[M.stoolTpWads]).toEqual({ v: 3, src: 'bathroomHabits.totalTpWads' })
    const series = norm({
      hasStool: true,
      bathroomHabits: { timeToFirstEvacuationS: null, totalTpWads: 'x' },
      metrics: [metric('bathroom-habits.time-to-first-evacuation-s', '20'), metric('poo.time-to-first-evacuation', '30')],
    })
    expect(series.metrics[M.stoolTimeToFirst]).toEqual({ v: 20, src: 'bathroom-habits.time-to-first-evacuation-s' })
    expect(series.metrics[M.stoolTpWads]!.v).toBeNull()
    // W2: this used to fall back to poo.time-to-first-evacuation (30). That series equals
    // the habits value in only about 20% of real visits (F8), so it is not a substitute.
    const poo = norm({ hasStool: true, metrics: [metric('poo.time-to-first-evacuation', '30')] })
    expect(poo.metrics[M.stoolTimeToFirst]!.v).toBeNull()
    expect(poo.metrics[M.stoolTimeToFirst]!.reason).toMatch(/bathroomHabits.timeToFirstEvacuationS not present/)
    expect(poo.metrics[M.stoolTimeToFirst]!.reason).toMatch(/bathroom-habits.time-to-first-evacuation-s not present/)
    expect(poo.stool!.timeToFirstS).toBeNull()
    // the raw row is still kept
    expect(poo.rawSeries['poo.time-to-first-evacuation']).toHaveLength(1)
  })

  it('counts from the bathroomHabits object are integer strings', () => {
    const s = norm({ hasStool: true, bathroomHabits: { numberOfEvacuations: '2', totalTpWads: '1.5' } })
    expect(s.stool!.evacuations).toBe(2)
    expect(s.stool!.tpWads).toBeNull()
  })
})

describe('session fields', () => {
  it('computes local day, hour and night in the settings timezone', () => {
    const s = normaliseSession(
      rawSession({ startTime: '2026-07-01T03:30:00Z' }),
      { ...UTC_SETTINGS, timezone: 'America/New_York' },
    )!
    expect(s.localDay).toBe('2026-06-30')
    expect(s.localHour).toBeCloseTo(23.5, 10)
    expect(s.night).toBe(true)
    const day = normaliseSession(rawSession({ startTime: '2026-07-01T16:00:00Z' }), { ...UTC_SETTINGS, timezone: 'America/New_York' })!
    expect(day.night).toBe(false)
  })

  it('flags late updates as a heuristic (> 1 h after created)', () => {
    expect(norm({ created: T0, updated: '2026-12-01T11:00:01Z' }).lateUpdate).toBe(true)
    expect(norm({ created: T0, updated: '2026-12-01T11:00:00Z' }).lateUpdate).toBe(false)
    expect(norm({ created: 'junk', updated: '2026-12-02T11:00:00Z' }).lateUpdate).toBe(false)
  })

  it('returns null for excluded, deleted and unusable sessions', () => {
    expect(normaliseSession(rawSession({ id: 'skip-me' }), { ...UTC_SETTINGS, excludedSessionIds: ['skip-me'] })).toBeNull()
    expect(normaliseSession(rawSession({ id: '' }), UTC_SETTINGS)).toBeNull()
    expect(normaliseSession(rawSession({ startTime: 'not a time' }), UTC_SETTINGS)).toBeNull()
    expect(normaliseSession(rawSession({ deletedAt: '2026-12-02T00:00:00Z' }), UTC_SETTINGS)).toBeNull()
  })

  it('tolerates garbage without throwing', () => {
    const garbage = rawSession({
      metrics: [
        null,
        42,
        { series: 7, value: '1' },
        { series: 'urine.volume', value: 12, timestamp: 99 },
        { series: 'urine.flow.avg', value: { x: 1 }, timestamp: 'nope' },
        { series: 'brand.new.series', value: '1', timestamp: T0 },
      ] as never,
      scores: { gutHealthScore: 'high', hydrationScore: Number.NaN } as never,
      bathroomHabits: 'nope' as never,
      tags: ['ok', 3] as never,
      insights: { title: 'x', bad: 5 } as never,
      type: 17 as never,
      hasUrination: 'yes' as never,
    })
    const s = normaliseSession(garbage, UTC_SETTINGS)!
    expect(s).not.toBeNull()
    expect(s.tags).toEqual(['ok'])
    expect(s.insights).toEqual({ title: 'x' })
    expect(s.type).toBe('unknown')
    expect(s.hasUrination).toBe(false)
    expect(s.scores).toEqual({ gutHealthScore: null, hydrationScore: null })
    expect(s.voids).toHaveLength(1)
    expect(s.voids[0]!.volumeMl).toBeNull()
    expect(s.rawSeries['urine.volume']![0]!.value).toBe('12')
    expect(s.rawSeries['brand.new.series']).toHaveLength(1)
    expect(s.metrics[M.throneGutHealth]).toEqual({ v: null, reason: 'scores.gutHealthScore is not a number' })
    expect(normaliseSession(null as never, UTC_SETTINGS)).toBeNull()
    expect(normaliseSession('x' as never, UTC_SETTINGS)).toBeNull()
  })

  it('evaluates modeled stool values with bands', () => {
    const s = norm({
      hasStool: true,
      metrics: [metric('bss', '4'), metric('poo.volume', 'medium'), metric('poo.diameter', 'medium'), metric('poo.buoyancy', 'sinking')],
    })
    expect(s.metrics[M.stoolMassBand]).toEqual({ v: 'medium', lo: 80, hi: 180 })
    expect(s.metrics[M.stoolExtrusionSpeed]).toEqual({ v: 2, lo: 1, hi: 3 })
    const len = s.metrics[M.stoolLength]!
    // 120 g / 1.07 g/mL = 112.15 mL; L = 4V / (pi * 2.75^2) = 18.88 cm
    expect(len.v as number).toBeCloseTo(18.88, 2)
    expect(len.lo!).toBeLessThan(len.v as number)
    expect(len.hi!).toBeGreaterThan(len.v as number)
  })

  it('dwell ratio uses active-time.total, else pee + poo, clamped to [0, 1]', () => {
    const total = norm({ bathroomHabits: { totalSessionTimeS: 100 }, metrics: [metric('active-time.total', '40000000')] })
    expect(total.metrics[M.dwellRatio]).toEqual({ v: 0.6, src: 'active-time.total' })
    const sum = norm({
      bathroomHabits: { totalSessionTimeS: 100 },
      metrics: [metric('active-time.pee', '10000000'), metric('active-time.poo', '20000000')],
    })
    expect(sum.metrics[M.dwellRatio]!.v).toBeCloseTo(0.7, 12)
    const over = norm({ bathroomHabits: { totalSessionTimeS: 10 }, metrics: [metric('active-time.total', '40000000')] })
    expect(over.metrics[M.dwellRatio]!.v).toBe(0)
    expect(norm({}).metrics[M.dwellRatio]!.reason).toMatch(/active-time/)
  })
})

describe('presence evidence on real-shaped sessions (F5, F11, F12)', () => {
  const real = (raw: ThroneSession) => {
    const s = normaliseSession(raw, UTC_SETTINGS)
    expect(s).not.toBeNull()
    return s!
  }

  it('a pee-only visit with active-time.poo 0 has no StoolRecord and one void', () => {
    const s = norm({
      hasUrination: true,
      metrics: [
        metric('urine.volume', '250'),
        metric('urine.flow.avg', '12'),
        metric('urine.flow.max', '20'),
        metric('active-time.pee', '18000000'),
        metric('active-time.poo', '0'),
        metric('active-time.total', '18000000'),
      ],
    })
    expect(s.stool).toBeNull()
    expect(isStoolSession(s)).toBe(false)
    expect(s.voids).toHaveLength(1)
    expect(s.voids[0]!.activeS).toBe(18)
    // W1: a 0 from a visit without stool is not a stool observation
    expect(s.metrics[M.stoolActiveTime]).toEqual({ v: null, reason: 'no stool in this session' })
    const r = real(realPeeOnly())
    expect(r.stool).toBeNull()
    expect(r.voids).toHaveLength(1)
    expect(r.metrics[M.stoolActiveTime]!.v).toBeNull()
  })

  it('a visit with neither activity (three zero rows) has no stool and no void', () => {
    const s = real(realNeither())
    expect(s.stool).toBeNull()
    expect(s.voids).toEqual([])
    expect(s.metrics[M.stoolActiveTime]!.v).toBeNull()
    // the zero rows are still kept raw
    expect(Object.keys(s.rawSeries).sort()).toEqual(['active-time.pee', 'active-time.poo', 'active-time.total'])
  })

  it('a stool-only visit with active-time.pee 0 has no void; its active time is the stool time', () => {
    const s = norm({
      hasStool: true,
      bathroomHabits: { totalSessionTimeS: 100 },
      metrics: [metric('active-time.pee', '0'), metric('active-time.poo', '30000000'), metric('bss', '4'), metric('poo.volume', 'medium')],
    })
    expect(s.voids).toEqual([])
    expect(s.stool!.activeS).toBe(30)
    expect(s.metrics[M.stoolActiveTime]).toEqual({ v: 30, src: 'active-time.poo' })
    // no active-time.total: pee (a true 0, no void) + poo; this used to be null with the
    // reason "1 active-time.pee rows for 0 voids: ambiguous, not matched"
    expect(s.metrics[M.dwellRatio]!.v).toBeCloseTo(0.7, 12)
    expect(s.metrics[M.dwellRatio]!.src).toBe('active-time.pee+active-time.poo')
    const r = real(realStoolOnly())
    expect(r.voids).toEqual([])
    expect(isStoolSession(r)).toBe(true)
  })

  it('hasUrination with a zero active-time.pee row and no volume still gives one void', () => {
    const s = norm({ hasUrination: true, metrics: [metric('active-time.pee', '0')] })
    expect(s.voids).toHaveLength(1)
    expect(s.voids[0]!.volumeMl).toBeNull()
    expect(s.voids[0]!.activeS).toBe(0)
  })

  it('a combined visit (colour and osmolality only, F1) gives one void with a null volume', () => {
    const s = real(realCombined())
    expect(s.voids).toHaveLength(1)
    expect(s.voids[0]!.volumeMl).toBeNull()
    expect(s.voids[0]!.osmolality).toBe(610)
    expect(s.voids[0]!.activeS).toBe(18)
    expect(isStoolSession(s)).toBe(true)
    // a combined visit without the hasUrination flag still has its void through its rows
    expect(real(realCombined({ over: { hasUrination: false } })).voids).toHaveLength(1)
  })

  it('a positive stool timing without the flag keeps a StoolRecord that is not a stool', () => {
    const s = norm({ metrics: [metric('active-time.poo', '30000000')] })
    expect(s.stool).not.toBeNull()
    expect(s.stool!.activeS).toBe(30)
    expect(isStoolSession(s)).toBe(false)
    expect(s.metrics[M.stoolActiveTime]).toEqual({ v: null, reason: 'no stool in this session' })
    expect(norm({ metrics: [metric('poo.time-to-first-evacuation', '12')] }).stool).not.toBeNull()
    expect(norm({ bathroomHabits: { numberOfEvacuations: '2' } }).stool).not.toBeNull()
    expect(norm({ metrics: [metric('bathroom-habits.wrapup-time-s', '15')] }).stool).not.toBeNull()
  })

  it('zero, empty or invalid stool inputs do not create a StoolRecord', () => {
    expect(norm({ metrics: [metric('active-time.poo', '0')] }).stool).toBeNull()
    expect(norm({ metrics: [metric('poo.time-to-first-evacuation', '0')] }).stool).toBeNull()
    expect(norm({ metrics: [metric('bathroom-habits.total-number-evacuations', '0')] }).stool).toBeNull()
    expect(norm({ metrics: [metric('poo.volume', 'bogus')] }).stool).toBeNull()
    expect(norm({ metrics: [metric('bss', '9')] }).stool).toBeNull()
    expect(
      norm({ bathroomHabits: { numberOfEvacuations: '0', timeToFirstEvacuationS: 0, activeEvacuationTimeS: null, wrapUpTimeS: null } }).stool,
    ).toBeNull()
    // F12: an empty JSON array is no entry, so no record
    expect(norm({ metrics: [metric('user-input.stool-features', '[]')] }).stool).toBeNull()
    expect(norm({ metrics: [metric('user-input.symptoms', '[]'), metric('user-input.poo-size', '')] }).stool).toBeNull()
    expect(real(realPeeOnly({ userInputs: 'empty' })).stool).toBeNull()
    // a real entry is input
    expect(norm({ metrics: [metric('user-input.stool-features', '["bloating"]')] }).stool!.userFeatures).toEqual(['bloating'])
    // a valid class is, and it makes the session a stool session
    const cls = norm({ metrics: [metric('poo.volume', 'small')] })
    expect(cls.stool!.volume).toBe('small')
    expect(isStoolSession(cls)).toBe(true)
  })

  it('hasStool with all-null bathroomHabits (F7) still has a StoolRecord', () => {
    const s = real(realStoolNullHabits())
    expect(s.stool).not.toBeNull()
    expect(isStoolSession(s)).toBe(true)
    expect(s.stool!.evacuations).toBeNull()
    expect(s.stool!.timeToFirstS).toBeNull()
    expect(s.stool!.userFeatures).toEqual([])
    expect(s.voids).toEqual([])
  })

  it('a stool visit with active-time.poo 0 still reports a measured 0 (the guard is presence, not value)', () => {
    const s = norm({ hasStool: true, metrics: [metric('active-time.poo', '0')] })
    expect(s.stool!.activeS).toBe(0)
    expect(s.metrics[M.stoolActiveTime]).toEqual({ v: 0, src: 'active-time.poo' })
  })

  it('a photo entry and an unknown type normalise without voids or NaN', () => {
    const photo = real(realAppImage())
    expect(photo.voids).toEqual([])
    expect(photo.stool!.bristol).toBe(5)
    expect(photo.durationS).toBe(0)
    const unknown = real(realUnknownType())
    expect(unknown.voids).toEqual([])
    expect(unknown.stool).toBeNull()
    for (const [path, x] of collectNumbers([photo, unknown])) expect(Number.isFinite(x), path).toBe(true)
  })
})
