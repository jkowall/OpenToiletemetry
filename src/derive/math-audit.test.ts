/**
 * Regression tests for the external math audit, findings math-01 to math-29. Each block
 * names its finding and uses the reproduction given in the audit. math-16, math-18 and
 * math-19 live in the UI and the MCP server; the part derive owns for them (what the
 * registry says about ordinal trends and about the personal fit) is covered here.
 */
import { describe, expect, it } from 'vitest'
import type { DerivedDataset, DerivedSession } from '../contracts/derived.ts'
import { M } from '../contracts/metric-ids.ts'
import type { Settings } from '../contracts/settings.ts'
import type { ThroneMetric, ThroneSession } from '../contracts/throne.ts'
import { isCoverageOk } from './days.ts'
import { fitQmax } from './fit.ts'
import { REGISTRY, derive, normaliseSession } from './index.ts'
import { normaliseHex, parseDecimal, parseMicros, parseSeconds } from './parse.ts'
import { effectiveSettings } from './settings.ts'
import { CompensatedSum, median } from './stats.ts'
import { UTC_SETTINGS, collectNumbers, metric, rawSession } from './testing.ts'

const OPTS = { generatedAt: '2026-12-08T23:59:59Z', demo: true }
const NY = 'America/New_York'

function norm(over: Partial<ThroneSession>, settings: Settings = UTC_SETTINGS): DerivedSession {
  const s = normaliseSession(rawSession(over), settings)
  if (s === null) throw new Error('session unexpectedly dropped')
  return s
}

/** A row whose value is NOT a string (a wire-type violation the parser must refuse). */
function badRow(series: string, value: unknown, timestamp = '2026-12-01T10:00:00Z'): ThroneMetric {
  return { series, timestamp, value } as unknown as ThroneMetric
}

function def(id: string) {
  const d = REGISTRY.find((x) => x.id === id)
  if (d === undefined) throw new Error(`no registry entry ${id}`)
  return d
}

/** One urination session with a single void. */
function voidSession(id: string, startTime: string, volume: string | null, extra: Partial<ThroneSession> = {}): ThroneSession {
  return rawSession({
    id,
    startTime,
    hasUrination: true,
    metrics: volume === null ? [] : [metric('urine.volume', volume, startTime)],
    ...extra,
  })
}

function finiteEverywhere(ds: DerivedDataset): void {
  for (const [path, n] of collectNumbers(ds)) expect(Number.isFinite(n), path).toBe(true)
}

describe('math-01: timestamps are ordered and compared at full wire precision', () => {
  it('latest-wins: type 6 at .000900 beats type 2 at .000100 whatever the array order', () => {
    const a = metric('bss', '6', '2026-12-01T10:00:00.000900Z')
    const b = metric('bss', '2', '2026-12-01T10:00:00.000100Z')
    expect(norm({ hasStool: true, metrics: [a, b] }).stool!.bristol).toBe(6)
    expect(norm({ hasStool: true, metrics: [b, a] }).stool!.bristol).toBe(6)
  })

  it('rank matching: oppositely ordered volume and flow rows inside one millisecond pair correctly', () => {
    const s = norm({
      hasUrination: true,
      metrics: [
        metric('urine.volume', '100', '2026-12-01T10:00:05.000900Z'),
        metric('urine.volume', '300', '2026-12-01T10:00:05.000100Z'),
        metric('urine.flow.max', '30', '2026-12-01T10:00:05.000100Z'),
        metric('urine.flow.max', '10', '2026-12-01T10:00:05.000900Z'),
        metric('urine.flow.avg', '15', '2026-12-01T10:00:05.000100Z'),
        metric('urine.flow.avg', '5', '2026-12-01T10:00:05.000900Z'),
      ],
    })
    expect(s.voids.map((v) => [v.volumeMl, v.qAvgMlS, v.qMaxMlS])).toEqual([
      [300, 15, 30],
      [100, 5, 10],
    ])
  })

  it('array order breaks ties only between genuinely equal instants (trailing zeros and offsets included)', () => {
    const s = norm({
      hasStool: true,
      metrics: [
        metric('bss', '3', '2026-12-01T10:00:00.1Z'),
        metric('bss', '5', '2026-12-01T11:00:00.100000+01:00'),
      ],
    })
    expect(s.stool!.bristol).toBe(5)
  })

  it('VoidRecord.t is set from the volume row whether or not it differs from the start below the millisecond', () => {
    const s = norm({
      startTime: '2026-12-01T10:00:00.000100Z',
      hasUrination: true,
      metrics: [metric('urine.volume', '200', '2026-12-01T10:00:00.000900Z')],
    })
    expect(s.voids[0]!.t).not.toBeNull()
    const same = norm({
      startTime: '2026-12-01T10:00:00.000100Z',
      hasUrination: true,
      metrics: [metric('urine.volume', '200', '2026-12-01T10:00:00.0001000Z')],
    })
    // F4: a row at the start is the void start, so it is timed too (it was null before)
    expect(same.voids[0]!.t).toBe('2026-12-01T10:00:00.000Z')
  })

  it('session revisions: the greater `updated` wins below the millisecond, in either order', () => {
    const newer = rawSession({ id: 'dup', updated: '2026-12-01T12:00:00.000900Z', hasStool: false })
    const older = rawSession({ id: 'dup', updated: '2026-12-01T12:00:00.000100Z', hasStool: true })
    for (const input of [[newer, older], [older, newer]]) {
      const ds = derive(input, UTC_SETTINGS, OPTS)
      expect(ds.sessions).toHaveLength(1)
      expect(ds.sessions[0]!.hasStool).toBe(false)
    }
    // a tombstone that is newer by a fraction of a millisecond suppresses the id
    const tomb = rawSession({ id: 'dup', updated: '2026-12-01T12:00:00.000950Z', deletedAt: '2026-12-01T12:00:00Z' })
    expect(derive([newer, tomb], UTC_SETTINGS, OPTS).sessions).toHaveLength(0)
    expect(derive([tomb, newer], UTC_SETTINGS, OPTS).sessions).toHaveLength(0)
  })

  it('the one-hour late-update threshold is strict at full precision', () => {
    const late = norm({ created: '2026-12-01T10:00:00.000100Z', updated: '2026-12-01T11:00:00.000900Z' })
    expect(late.lateUpdate).toBe(true)
    const exact = norm({ created: '2026-12-01T10:00:00.000100Z', updated: '2026-12-01T11:00:00.000100Z' })
    expect(exact.lateUpdate).toBe(false)
    const under = norm({ created: '2026-12-01T10:00:00.000900Z', updated: '2026-12-01T11:00:00.000100Z' })
    expect(under.lateUpdate).toBe(false)
  })

  it('sessions are ordered by full-precision start, then id', () => {
    const ds = derive(
      [
        rawSession({ id: 'a', startTime: '2026-12-01T10:00:00.000900Z' }),
        rawSession({ id: 'b', startTime: '2026-12-01T10:00:00.000100Z' }),
        rawSession({ id: 'c', startTime: '2026-12-01T10:00:00.0009Z' }),
      ],
      UTC_SETTINGS,
      OPTS,
    )
    expect(ds.sessions.map((s) => s.id)).toEqual(['b', 'a', 'c'])
  })

  it('the duration uses both timestamps at full precision', () => {
    // 0.9 ms after the second to 0.1 ms after the next second: 999.2 ms
    const s = norm({ startTime: '2026-12-01T10:00:00.000900Z', endTime: '2026-12-01T10:00:01.000100Z' })
    expect(s.durationS).toBeCloseTo(0.9992, 12)
    expect(s.metrics[M.sessionDuration]!.v).toBeCloseTo(0.9992, 12)
    // without digits below the millisecond the value is the plain millisecond difference
    expect(norm({ startTime: '2026-12-01T10:00:00.250Z', endTime: '2026-12-01T10:02:00.5Z' }).durationS).toBe(120.25)
    const before = norm({ startTime: '2026-12-01T10:00:00.000900Z', endTime: '2026-12-01T10:00:00.000100Z' })
    expect(before.durationS).toBeNull()
  })
})

describe('math-02: daily medians of void and session metrics are marked as derived', () => {
  it('every trendable void- or session-scope entry says its trend is a derived daily median', () => {
    const scoped = REGISTRY.filter((d) => (d.scope === 'void' || d.scope === 'session') && d.trendable)
    expect(scoped.length).toBeGreaterThan(10)
    for (const d of scoped) expect(d.description, d.id).toMatch(/daily median of this value.*derived/)
    for (const d of REGISTRY.filter((x) => !scoped.includes(x))) {
      expect(d.description, d.id).not.toMatch(/daily median of this value/)
    }
  })

  it('two Bristol measurements 4 and 3 on one day give a 3.5 that the registry calls derived, not a type', () => {
    const ds = derive(
      [
        rawSession({ id: 'a', startTime: '2026-06-30T08:00:00Z', hasStool: true, metrics: [metric('bss', '4')] }),
        rawSession({ id: 'b', startTime: '2026-06-30T18:00:00Z', hasStool: true, metrics: [metric('bss', '3')] }),
      ],
      UTC_SETTINGS,
      OPTS,
    )
    expect(ds.baselines[M.stoolBristol]![0]!.value).toBe(3.5)
    for (const s of ds.sessions) expect(Number.isInteger(s.metrics[M.stoolBristol]!.v)).toBe(true)
    const bristol = ds.registry.find((d) => d.id === M.stoolBristol)!
    expect(bristol.kind).toBe('measured')
    expect(bristol.description).toMatch(/ordinal/i)
    expect(bristol.description).toMatch(/daily median of this value.*derived/)
  })
})

describe('math-03: counts and Bristol series are string-only', () => {
  it('a numeric user-input.bss row does not displace a valid bss string', () => {
    const s = norm({ hasStool: true, metrics: [badRow('user-input.bss', 2), metric('bss', '4')] })
    expect(s.stool!.bristol).toBe(4)
    expect(s.stool!.bristolSource).toBe('device')
    expect(s.metrics[M.stoolBristol]).toEqual({ v: 4, src: 'bss' })
  })

  it('a numeric totalTpWads in bathroomHabits does not displace the series count', () => {
    const s = norm({
      hasStool: true,
      bathroomHabits: { totalTpWads: 4, numberOfEvacuations: 3 } as unknown as ThroneSession['bathroomHabits'],
      metrics: [
        metric('bathroom-habits.total-number-tp-wads', '7'),
        metric('bathroom-habits.total-number-evacuations', '2'),
      ],
    })
    expect(s.metrics[M.stoolTpWads]).toEqual({ v: 7, src: 'bathroom-habits.total-number-tp-wads' })
    expect(s.metrics[M.stoolEvacuations]).toEqual({ v: 2, src: 'bathroom-habits.total-number-evacuations' })
  })

  it('a numeric Bristol is accepted on the numeric score field only; a string score is refused', () => {
    expect(norm({ hasStool: true, scores: { bristolStoolScale: 5 } }).stool!.bristol).toBe(5)
    const str = norm({
      hasStool: true,
      scores: { bristolStoolScale: '5' } as unknown as ThroneSession['scores'],
      metrics: [metric('bss', '3')],
    })
    expect(str.stool!.bristol).toBe(3)
    expect(str.scores.bristolStoolScale).toBeNull()
  })

  it('bristolSource follows the same string rule', () => {
    const s = norm({
      hasStool: true,
      scores: { bristolStoolScale: 2 },
      metrics: [badRow('user-input.bss', 2), badRow('bss', 2)],
    })
    expect(s.stool!.bristol).toBe(2)
    expect(s.stool!.bristolSource).toBe('score')
  })
})

describe('math-04: vendor scores are validated once against their documented ranges', () => {
  it('a Bristol score of 8 is never stored; the metric falls back to the device row', () => {
    const s = norm({ hasStool: true, scores: { bristolStoolScale: 8 }, metrics: [metric('bss', '4')] })
    expect(s.metrics[M.stoolBristol]!.v).toBe(4)
    expect(s.scores.bristolStoolScale).toBeNull()
    expect(s.stool!.bristol).toBe(4)
    expect(JSON.stringify(s.scores)).not.toContain('8')
  })

  it('gut health 125 and bathroom habits 5 are null with a reason; hydration is unrestricted', () => {
    const s = norm({ scores: { gutHealthScore: 125, bathroomHabitsScore: 5, hydrationScore: 1e6 } })
    expect(s.scores).toEqual({ gutHealthScore: null, bathroomHabitsScore: null, hydrationScore: 1e6 })
    expect(s.metrics[M.throneGutHealth]!.v).toBeNull()
    expect(s.metrics[M.throneGutHealth]!.reason).toMatch(/outside the documented range 0 to 100/)
    expect(s.metrics[M.throneBathroomHabits]!.v).toBeNull()
    expect(s.metrics[M.throneBathroomHabits]!.reason).toMatch(/outside the documented range 1 to 4/)
    expect(s.metrics[M.throneHydration]).toEqual({ v: 1e6, src: 'scores.hydrationScore' })
  })

  it('boundary values pass; just outside fails; the stored score always equals the metric', () => {
    const cases: Array<[Record<string, number>, string, string, number | null]> = [
      [{ gutHealthScore: 0 }, 'gutHealthScore', M.throneGutHealth, 0],
      [{ gutHealthScore: 100 }, 'gutHealthScore', M.throneGutHealth, 100],
      [{ gutHealthScore: -0.5 }, 'gutHealthScore', M.throneGutHealth, null],
      [{ gutHealthScore: 100.5 }, 'gutHealthScore', M.throneGutHealth, null],
      [{ bathroomHabitsScore: 1 }, 'bathroomHabitsScore', M.throneBathroomHabits, 1],
      [{ bathroomHabitsScore: 4 }, 'bathroomHabitsScore', M.throneBathroomHabits, 4],
      [{ bathroomHabitsScore: 0 }, 'bathroomHabitsScore', M.throneBathroomHabits, null],
      [{ bathroomHabitsScore: 4.5 }, 'bathroomHabitsScore', M.throneBathroomHabits, null],
      [{ bristolStoolScale: 1 }, 'bristolStoolScale', M.stoolBristol, 1],
      [{ bristolStoolScale: 7 }, 'bristolStoolScale', M.stoolBristol, 7],
      [{ bristolStoolScale: 0 }, 'bristolStoolScale', M.stoolBristol, null],
      [{ bristolStoolScale: 3.5 }, 'bristolStoolScale', M.stoolBristol, null],
      [{ hydrationScore: -3 }, 'hydrationScore', M.throneHydration, -3],
    ]
    for (const [scores, key, id, expected] of cases) {
      const s = norm({ hasStool: true, scores })
      expect((s.scores as Record<string, unknown>)[key], JSON.stringify(scores)).toBe(expected)
      expect(s.metrics[id]!.v, JSON.stringify(scores)).toBe(expected)
      if (expected === null) expect(s.metrics[id]!.reason, JSON.stringify(scores)).toBeTruthy()
    }
  })
})

describe('math-05: a nonzero value that converts to zero is not a measured zero', () => {
  it('active-time.pee "-1e-400" and "1e-320" are null with a reason', () => {
    for (const raw of ['-1e-400', '1e-320', '1e-400']) {
      const s = norm({ hasUrination: true, metrics: [metric('urine.volume', '200'), metric('active-time.pee', raw)] })
      expect(s.voids[0]!.activeS, raw).toBeNull()
      const mv = s.voids[0]!.metrics[M.urineActiveTime]!
      expect(mv.v, raw).toBeNull()
      expect(mv.reason, raw).toMatch(/too small to represent/)
    }
    expect(parseDecimal('-1e-400')).toBeNull()
    expect(parseDecimal('1e-400')).toBeNull()
    expect(parseSeconds('1e-400')).toBeNull()
    expect(parseMicros('1e-320')).toBeNull()
  })

  it('a genuine zero stays zero, in every spelling', () => {
    for (const raw of ['0', '0.0', '-0', '0e5', '0.000e-400', '.0']) {
      expect(parseDecimal(raw), raw).toBe(0)
      expect(Object.is(parseDecimal(raw), -0), raw).toBe(false)
      expect(parseMicros(raw), raw).toBe(0)
    }
    const s = norm({ hasUrination: true, metrics: [metric('urine.volume', '200'), metric('active-time.pee', '0')] })
    expect(s.voids[0]!.metrics[M.urineActiveTime]).toEqual({ v: 0, src: 'active-time.pee' })
    // the smallest value that survives the conversion is kept
    expect(parseMicros('1e-300')).toBe(1e-306)
  })

  it('a volume that underflows is null and stays out of the totals', () => {
    const s = norm({ hasUrination: true, metrics: [metric('urine.volume', '4e-400')] })
    expect(s.voids[0]!.volumeMl).toBeNull()
    expect(s.voids[0]!.metrics[M.urineVolume]!.reason).toMatch(/too small to represent/)
  })
})

describe('math-06: a later deletion suppresses the id (round 1 derive-05)', () => {
  it('a live record then a later revision with deletedAt gives zero sessions', () => {
    const live = rawSession({ id: 'x', updated: '2026-12-01T10:00:00Z', hasUrination: true, metrics: [metric('urine.volume', '300')] })
    const gone = { ...live, updated: '2026-12-01T12:00:00Z', deletedAt: '2026-12-01T12:00:00Z' }
    for (const input of [[live, gone], [gone, live]]) {
      const ds = derive(input, UTC_SETTINGS, OPTS)
      expect(ds.sessions).toHaveLength(0)
      expect(ds.lifetime[M.lifetimeUrineVolume]!.v).toBe(0)
      expect(ds.qmaxFit).toBeNull()
    }
  })
})

describe('math-07: the awake-gap test sees next-morning voids of a daytime sleeper', () => {
  const settings: Settings = { ...UTC_SETTINGS, sleepWindow: { start: '10:00', end: '12:00' } }
  const sessions = [
    voidSession('a', '2026-01-01T13:00:00Z', '250'),
    voidSession('b', '2026-01-01T18:00:00Z', '250'),
    voidSession('c', '2026-01-01T23:00:00Z', '250'),
    voidSession('d', '2026-01-02T04:00:00Z', '250'),
    voidSession('e', '2026-01-02T09:00:00Z', '250'),
    voidSession('z', '2026-01-04T13:00:00Z', '250'),
  ]

  it('Jan 1 is covered: three voids on the day and awake gaps of 1, 5, 5, 5, 5, 1 h', () => {
    const ds = derive(sessions, settings, OPTS)
    const jan1 = ds.days[0]!
    expect(jan1.day).toBe('2026-01-01')
    expect(jan1.voidCount).toBe(3)
    expect(jan1.coverageOk).toBe(true)
    expect(jan1.metrics[M.dayUrineVolume]).toEqual({ v: 750 })
    // Jan 2 has only two voids of its own: the minimum-count rule stays on the assigned day
    expect(ds.days[1]!.voidCount).toBe(2)
    expect(ds.days[1]!.coverageOk).toBe(false)
  })

  it('without the next-morning voids the 11 h gap to the next sleep fails the day', () => {
    const ds = derive(sessions.filter((s) => s.id !== 'd' && s.id !== 'e'), settings, OPTS)
    expect(ds.days[0]!.coverageOk).toBe(false)
  })

  it('isCoverageOk: the optional fifth argument supplies instants for the gap test only', () => {
    const eff = effectiveSettings(settings)
    const day = ['2026-01-01T13:00:00Z', '2026-01-01T18:00:00Z', '2026-01-01T23:00:00Z'].map((x) => Date.parse(x))
    const all = [...day, Date.parse('2026-01-02T04:00:00Z'), Date.parse('2026-01-02T09:00:00Z')]
    expect(isCoverageOk('2026-01-01', day, eff, false)).toBe(false)
    expect(isCoverageOk('2026-01-01', day, eff, false, all)).toBe(true)
    // two voids on the day stay below the minimum however many the interval holds
    expect(isCoverageOk('2026-01-01', day.slice(0, 2), eff, false, all)).toBe(false)
  })
})

describe('math-08: a sleep-window boundary inside a DST gap resolves to the transition instant', () => {
  const settings: Settings = { ...UTC_SETTINGS, timezone: NY, sleepWindow: { start: '23:00', end: '02:30' } }
  const local = (hhmm: string): string => `2026-03-08T${hhmm}:00-04:00`

  it('New York 2026-03-08, sleep 23:00 to 02:30: voids at 09:15, 15:00, 21:00 are not covered', () => {
    const ds = derive(
      [
        voidSession('a', local('09:15'), '250'),
        voidSession('b', local('15:00'), '250'),
        voidSession('c', local('21:00'), '250'),
        voidSession('z', '2026-03-10T15:00:00-04:00', '250'),
      ],
      settings,
      OPTS,
    )
    const d = ds.days[0]!
    expect(d.day).toBe('2026-03-08')
    expect(d.voidCount).toBe(3)
    // awake from the jump (03:00 EDT): the first gap is 6 h 15 min
    expect(d.coverageOk).toBe(false)
  })

  it('a first void exactly 6 h after the jump is covered, and the night flag agrees with the boundary', () => {
    const ds = derive(
      [
        voidSession('a', local('09:00'), '250'),
        voidSession('b', local('15:00'), '250'),
        voidSession('c', local('21:00'), '250'),
        voidSession('n', local('03:00'), '250'),
        voidSession('z', '2026-03-10T15:00:00-04:00', '250'),
      ],
      settings,
      OPTS,
    )
    expect(ds.days[0]!.coverageOk).toBe(true)
    // 03:00 EDT is the first instant after the jump: outside [23:00, 02:30), so not night
    expect(ds.sessions.find((s) => s.id === 'n')!.night).toBe(false)
  })
})

describe('math-09: an exact sleep-window end is exclusive (round 1 derive-06)', () => {
  it('UTC, sleep 23:00 to 08:10: a session at exactly 08:10:00 is not night', () => {
    const settings: Settings = { ...UTC_SETTINGS, sleepWindow: { start: '23:00', end: '08:10' } }
    expect(norm({ startTime: '2026-12-01T08:10:00Z' }, settings).night).toBe(false)
    expect(norm({ startTime: '2026-12-01T08:09:59.999Z' }, settings).night).toBe(true)
  })
})

describe('math-10: the dwell ratio never substitutes zero for an activity that occurred', () => {
  const start = '2026-12-01T10:00:00Z'
  const end = '2026-12-01T10:01:40Z'

  it('100 s combined visit, 20 s of pee activity, no poo activity, no total: null with a reason', () => {
    const s = norm({
      startTime: start,
      endTime: end,
      hasStool: true,
      hasUrination: true,
      metrics: [metric('urine.volume', '200'), metric('active-time.pee', '20000000')],
    })
    const mv = s.metrics[M.dwellRatio]!
    expect(mv.v).toBeNull()
    expect(mv.reason).toMatch(/active-time\.poo/)
  })

  it('zero is used only for an activity that did not occur', () => {
    const peeOnly = norm({
      startTime: start,
      endTime: end,
      hasUrination: true,
      metrics: [metric('urine.volume', '200'), metric('active-time.pee', '20000000')],
    })
    expect(peeOnly.metrics[M.dwellRatio]).toEqual({ v: 0.8, src: 'active-time.pee+active-time.poo' })
    const pooOnly = norm({ startTime: start, endTime: end, hasStool: true, metrics: [metric('active-time.poo', '25000000')] })
    expect(pooOnly.metrics[M.dwellRatio]).toEqual({ v: 0.75, src: 'active-time.pee+active-time.poo' })
    const both = norm({
      startTime: start,
      endTime: end,
      hasStool: true,
      hasUrination: true,
      metrics: [metric('urine.volume', '200'), metric('active-time.pee', '20000000'), metric('active-time.poo', '30000000')],
    })
    expect(both.metrics[M.dwellRatio]).toEqual({ v: 0.5, src: 'active-time.pee+active-time.poo' })
  })

  it('urination without any active-time.pee row leaves the ratio unavailable', () => {
    const s = norm({
      startTime: start,
      endTime: end,
      hasStool: true,
      hasUrination: true,
      metrics: [metric('urine.volume', '200'), metric('active-time.poo', '30000000')],
    })
    expect(s.metrics[M.dwellRatio]!.v).toBeNull()
    expect(s.metrics[M.dwellRatio]!.reason).toMatch(/active-time\.pee/)
  })

  it('a pee sum that would skip an invalid row is incomplete and therefore unavailable', () => {
    const s = norm({
      startTime: start,
      endTime: end,
      hasUrination: true,
      metrics: [
        metric('urine.volume', '200', '2026-12-01T10:00:10Z'),
        metric('urine.volume', '150', '2026-12-01T10:00:50Z'),
        metric('active-time.pee', '20000000', '2026-12-01T10:00:10Z'),
        metric('active-time.pee', 'oops', '2026-12-01T10:00:50Z'),
      ],
    })
    expect(s.metrics[M.dwellRatio]!.v).toBeNull()
    expect(s.metrics[M.dwellRatio]!.reason).toMatch(/1 of 2 active-time\.pee rows/)
  })

  it('active-time.total, when valid, is used on its own', () => {
    const s = norm({
      startTime: start,
      endTime: end,
      hasStool: true,
      hasUrination: true,
      metrics: [metric('urine.volume', '200'), metric('active-time.total', '40000000')],
    })
    expect(s.metrics[M.dwellRatio]).toEqual({ v: 0.6, src: 'active-time.total' })
  })
})

describe('math-11: a day total is null when a contributing observation is unknown', () => {
  const day = '2026-12-01'
  const covered = (volumes: Array<string | null>): ThroneSession[] => [
    ...volumes.map((v, k) => voidSession(`v${k}`, `${day}T${String(8 + 3 * k).padStart(2, '0')}:00:00Z`, v)),
    voidSession('z', '2026-12-03T12:00:00Z', '100'),
  ]

  it('one of five voids without a volume: the day volume is null with the count, coverage stays true', () => {
    const ds = derive(covered(['250', '300', null, '200', '150']), UTC_SETTINGS, OPTS)
    const d = ds.days[0]!
    expect(d.coverageOk).toBe(true)
    expect(d.voidCount).toBe(5)
    expect(d.metrics[M.dayUrineVolume]).toEqual({ v: null, reason: '1 of 5 voids have no volume' })
    // counts and order statistics over the known volumes are unaffected
    expect(d.metrics[M.dayVoidCount]).toEqual({ v: 5 })
    expect(d.metrics[M.dayMaxVoid]).toEqual({ v: 300 })
  })

  it('a volume that fails its parse rule counts as unknown', () => {
    const ds = derive(covered(['250', '-5', 'abc', '200', '150']), UTC_SETTINGS, OPTS)
    expect(ds.days[0]!.metrics[M.dayUrineVolume]).toEqual({ v: null, reason: '2 of 5 voids have no volume' })
  })

  it('all volumes known: the total is the plain sum', () => {
    const ds = derive(covered(['250', '300', '0', '200', '150']), UTC_SETTINGS, OPTS)
    expect(ds.days[0]!.metrics[M.dayUrineVolume]).toEqual({ v: 900 })
  })

  it('the lifetime volume stays a sum over captured volumes and says how many voids contributed', () => {
    const ds = derive(covered(['250', '300', null, '200', '150']), UTC_SETTINGS, OPTS)
    const mv = ds.lifetime[M.lifetimeUrineVolume]!
    expect(mv.v).toBeCloseTo(1, 12)
    expect(mv.src).toBe('5 of 6 voids have a volume')
  })
})

describe('math-12: a missing duration is never a zero', () => {
  it('no vendor duration and no usable end: durationS, the day total and the lifetime total are all null', () => {
    for (const endTime of ['garbage', '', '2026-12-01T09:59:59Z']) {
      const ds = derive(
        [
          rawSession({ id: 'ok', startTime: '2026-12-01T08:00:00Z' }),
          rawSession({ id: 'bad', startTime: '2026-12-01T10:00:00Z', endTime }),
        ],
        UTC_SETTINGS,
        OPTS,
      )
      const bad = ds.sessions.find((s) => s.id === 'bad')!
      expect(bad.durationS, endTime).toBeNull()
      expect(bad.metrics[M.sessionDuration]!.v, endTime).toBeNull()
      expect(bad.metrics[M.sessionDuration]!.reason, endTime).toBeTruthy()
      expect(ds.days[0]!.metrics[M.daySeatedTime], endTime).toEqual({
        v: null,
        reason: '1 of 2 sessions have no known duration',
      })
      expect(ds.lifetime[M.lifetimeSeatedTime], endTime).toEqual({
        v: null,
        reason: '1 of 2 sessions have no known duration',
      })
      expect(JSON.parse(JSON.stringify(ds)), endTime).toEqual(ds)
    }
  })

  it('a vendor total makes the visit duration known even when the end time is unusable', () => {
    const ds = derive(
      [rawSession({ id: 'v', endTime: 'garbage', bathroomHabits: { totalSessionTimeS: 90 } })],
      UTC_SETTINGS,
      OPTS,
    )
    expect(ds.sessions[0]!.durationS).toBeNull()
    expect(ds.sessions[0]!.metrics[M.sessionDuration]!.v).toBe(90)
    expect(ds.days[0]!.metrics[M.daySeatedTime]).toEqual({ v: 90 })
    expect(ds.lifetime[M.lifetimeSeatedTime]).toEqual({ v: 0.025 })
  })

  it('an empty day is a true zero', () => {
    const ds = derive(
      [rawSession({ id: 'a', startTime: '2026-12-01T08:00:00Z' }), rawSession({ id: 'b', startTime: '2026-12-03T08:00:00Z' })],
      UTC_SETTINGS,
      OPTS,
    )
    expect(ds.days[1]!.sessionCount).toBe(0)
    expect(ds.days[1]!.metrics[M.daySeatedTime]).toEqual({ v: 0 })
    expect(ds.days[0]!.metrics[M.daySeatedTime]).toEqual({ v: 120 })
  })

  it('a zero-length visit (end equals start) is a measured zero, not a missing value', () => {
    const s = norm({ startTime: '2026-12-01T10:00:00Z', endTime: '2026-12-01T10:00:00Z' })
    expect(s.durationS).toBe(0)
  })
})

describe('math-13: one stool-presence rule everywhere', () => {
  const evidence = (id: string, startTime: string, buoyancy = 'floating'): ThroneSession =>
    rawSession({
      id,
      startTime,
      hasStool: false,
      metrics: [
        metric('poo.volume', 'medium', startTime),
        metric('poo.diameter', 'medium', startTime),
        metric('poo.buoyancy', buoyancy, startTime),
      ],
    })

  it('stool-specific evidence without the flag or a Bristol type counts as a stool', () => {
    const ds = derive([evidence('a', '2026-12-01T10:00:00Z', 'sinking')], UTC_SETTINGS, OPTS)
    const s = ds.sessions[0]!
    expect(s.hasStool).toBe(false)
    expect(s.stool!.bristol).toBeNull()
    // release-M1: an unclassified stool may be loose, so no length is modeled for it
    expect(s.metrics[M.stoolLength]).toEqual({ v: null, reason: 'not modeled without a Bristol type (needs type 1 to 5)' })
    expect(ds.days[0]!.stoolCount).toBe(1)
    expect(ds.days[0]!.metrics[M.dayStoolCount]).toEqual({ v: 1 })
    expect(ds.lifetime[M.lifetimeStoolCount]).toEqual({ v: 1 })
  })

  it('ten such floating stools give a floater rate of 1', () => {
    const sessions = Array.from({ length: 10 }, (_, k) =>
      evidence(`s${k}`, `2026-12-${String(k + 1).padStart(2, '0')}T10:00:00Z`),
    )
    const ds = derive(sessions, UTC_SETTINGS, { ...OPTS, generatedAt: '2026-12-20T00:00:00Z' })
    expect(ds.days[9]!.metrics[M.rollingFloaterRate]).toEqual({ v: 1 })
    expect(ds.days[9]!.metrics[M.rollingHourEntropy]).toEqual({ v: 0 })
    expect(ds.lifetime[M.lifetimeStoolCount]).toEqual({ v: 10 })
  })

  it('each single piece of evidence is enough; timing rows and unrecognised classes are not', () => {
    for (const row of [metric('poo.volume', 'small'), metric('poo.diameter', 'L'), metric('poo.buoyancy', 'mixed')]) {
      const ds = derive([rawSession({ id: 'a', metrics: [row] })], UTC_SETTINGS, OPTS)
      expect(ds.lifetime[M.lifetimeStoolCount], row.series).toEqual({ v: 1 })
    }
    for (const row of [
      metric('poo.volume', 'huge'),
      metric('poo.buoyancy', 'hover'),
      metric('active-time.poo', '5000000'),
      metric('bathroom-habits.total-number-tp-wads', '3'),
      metric('bss', '9'),
    ]) {
      const ds = derive([rawSession({ id: 'a', metrics: [row] })], UTC_SETTINGS, OPTS)
      expect(ds.lifetime[M.lifetimeStoolCount], row.series).toEqual({ v: 0 })
      expect(ds.days[0]!.stoolCount, row.series).toBe(0)
    }
  })

  it('histories use the same rule: evidence-only stools feed the time-to-first z', () => {
    const sessions: ThroneSession[] = []
    for (let k = 0; k < 9; k++) {
      const startTime = `2026-12-${String(k + 1).padStart(2, '0')}T10:00:00Z`
      sessions.push(
        rawSession({
          id: `s${k}`,
          startTime,
          hasStool: false,
          bathroomHabits: { timeToFirstEvacuationS: 30 + 10 * k },
          metrics: [metric('poo.buoyancy', 'sinking', startTime)],
        }),
      )
    }
    const ds = derive(sessions, UTC_SETTINGS, OPTS)
    expect(typeof ds.sessions[8]!.metrics[M.stoolTimeToFirstZ]!.v).toBe('number')
  })
})

describe('math-14: the 5% intermittency boundary is scale-aware', () => {
  const voidWith = (volume: string, qavg: string, qmax: string, activeMicros: string): DerivedSession =>
    norm({
      hasUrination: true,
      metrics: [
        metric('urine.volume', volume),
        metric('urine.flow.avg', qavg),
        metric('urine.flow.max', qmax),
        metric('active-time.pee', activeMicros),
      ],
    })

  it('V=210, Qavg=10, Qmax=20, active 20 s: flow time 21 s sits on the boundary and clips to 0', () => {
    const v = voidWith('210', '10', '20', '20000000').voids[0]!
    expect(v.metrics[M.urineFlowTime]!.v).toBe(21)
    expect(v.metrics[M.urineIntermittency]!.v).toBe(0)
  })

  it('the boundary holds at other scales, and a value clearly past it is still null', () => {
    // flow time exactly 1.05 x active at very different magnitudes
    for (const [vol, qavg, active] of [
      ['2.1', '10', '200000'],
      ['21000', '10', '2000000000'],
      ['0.63', '3', '200000'],
      ['7.35', '7', '1000000'],
    ] as const) {
      const v = voidWith(vol, qavg, '50', active).voids[0]!
      expect(v.metrics[M.urineIntermittency]!.v, `${vol}/${qavg} vs ${active}`).toBe(0)
    }
    const past = voidWith('210.1', '10', '20', '20000000').voids[0]!
    expect(past.metrics[M.urineIntermittency]).toEqual({ v: null, reason: 'flow time exceeds active time' })
  })

  it('the registry calls it an intermittency proxy and explains a clipped zero', () => {
    const d = def(M.urineIntermittency)
    expect(d.label).toMatch(/intermittency proxy/i)
    expect(d.description).toMatch(/proxy/)
    expect(d.description).toMatch(/clipped to 0/)
    expect(d.description).not.toMatch(/0 means continuous flow/)
  })
})

describe('math-15: a perfect fit gives no residual z (round 1 derive-07)', () => {
  it('21 voids at 200, 210, ..., 400 mL with Qavg 10 and Qmax 20: the fit holds, every z is null', () => {
    const sessions = Array.from({ length: 21 }, (_, k) => {
      const t = `2026-11-${String(k + 1).padStart(2, '0')}T10:00:00Z`
      return rawSession({
        id: `v${k}`,
        startTime: t,
        hasUrination: true,
        metrics: [
          metric('urine.volume', String(200 + 10 * k), t),
          metric('urine.flow.avg', '10', t),
          metric('urine.flow.max', '20', t),
        ],
      })
    })
    const ds = derive(sessions, UTC_SETTINGS, OPTS)
    expect(ds.qmaxFit).not.toBeNull()
    expect(ds.qmaxFit!.residualSd).toBe(0)
    expect(ds.qmaxFit!.qmaxAt300.v).toBeCloseTo(20, 9)
    for (const s of ds.sessions) {
      const z = s.voids[0]!.metrics[M.urineQmaxResidualZ]!
      expect(z.v).toBeNull()
      expect(z.reason).toMatch(/residual SD is zero/)
    }
  })
})

describe('math-17: rolling Bristol metrics need ten CLASSIFIED stools', () => {
  const stoolDay = (k: number, bss: string | null): ThroneSession => {
    const t = `2026-12-${String(k + 1).padStart(2, '0')}T10:00:00Z`
    return rawSession({ id: `s${k}`, startTime: t, hasStool: true, metrics: bss === null ? [] : [metric('bss', bss, t)] })
  }
  const opts = { ...OPTS, generatedAt: '2026-12-20T00:00:00Z' }

  it('nine type 2 and one unclassified: entropy and both shares are null, with the classified count', () => {
    const ds = derive(Array.from({ length: 10 }, (_, k) => stoolDay(k, k === 4 ? null : '2')), UTC_SETTINGS, opts)
    const last = ds.days[9]!
    for (const id of [M.rollingBristolEntropy, M.rollingShareHard, M.rollingShareLoose]) {
      expect(last.metrics[id]!.v, id).toBeNull()
      expect(last.metrics[id]!.reason, id).toMatch(/fewer than 10 classified stools.*n=9 of 10 stools/)
    }
    // the time-of-day metric counts every stool, classified or not
    expect(last.metrics[M.rollingHourEntropy]).toEqual({ v: 0 })
  })

  it('ten classified and one unclassified: the denominator is the classified stools', () => {
    const sessions = Array.from({ length: 11 }, (_, k) => stoolDay(k, k === 10 ? null : k < 4 ? '2' : k < 7 ? '4' : '6'))
    const last = derive(sessions, UTC_SETTINGS, opts).days[10]!
    expect(last.metrics[M.rollingShareHard]).toEqual({ v: 0.4 })
    expect(last.metrics[M.rollingShareLoose]).toEqual({ v: 0.3 })
    const h = -(0.4 * Math.log2(0.4) + 0.3 * Math.log2(0.3) + 0.3 * Math.log2(0.3))
    expect(last.metrics[M.rollingBristolEntropy]!.v).toBeCloseTo(h, 12)
  })

  it('the registry states the minimum population and the denominator', () => {
    for (const id of [M.rollingBristolEntropy, M.rollingShareHard, M.rollingShareLoose]) {
      const d = def(id)
      expect(d.guard, id).toMatch(/at least 10 classified stools/)
      expect(d.description + d.formula, id).toMatch(/classified stools/)
    }
    expect(def(M.rollingShareHard).formula).toMatch(/divided by the number of classified stools/)
  })
})

describe('math-20: a bare three-character colour is not a colour (round 1 derive-10)', () => {
  it('"bad" is null with a reason, never #bbaadd', () => {
    expect(normaliseHex('bad')).toBeNull()
    const s = norm({ hasUrination: true, metrics: [metric('urine.volume', '200'), metric('urine.color.avg', 'bad')] })
    expect(s.voids[0]!.colorHex).toBeNull()
    expect(s.voids[0]!.metrics[M.urineColorBStar]!.v).toBeNull()
    expect(s.voids[0]!.metrics[M.urineColorBStar]!.reason).toBeTruthy()
  })
})

describe('math-21: class lookups never consult inherited properties (round 1 derive-02)', () => {
  it('tokens named like Object.prototype members are null and nothing throws', () => {
    for (const token of ['constructor', 'toString', 'valueOf', 'hasOwnProperty', '__proto__']) {
      const s = norm({
        hasStool: true,
        metrics: [metric('poo.volume', token), metric('poo.diameter', token), metric('poo.buoyancy', token)],
      })
      expect(s.stool!.volume, token).toBeNull()
      expect(s.stool!.diameter, token).toBeNull()
      expect(s.stool!.buoyancy, token).toBeNull()
      expect(s.metrics[M.stoolMassBand]!.v, token).toBeNull()
      expect(s.metrics[M.stoolMassBand]!.reason, token).toBeTruthy()
      expect(s.metrics[M.stoolLength]!.v, token).toBeNull()
    }
  })
})

describe('math-22: the minimum volume spread of the fit has its own reason', () => {
  it('21 volumes 299.99990 + i x 0.00001 mL are refused as an unresolvable design', () => {
    const points = Array.from({ length: 21 }, (_, i) => ({ volumeMl: 299.9999 + i * 0.00001, qMaxMlS: 25 }))
    const out = fitQmax(points)
    expect(out.fit).toBeNull()
    expect(out.reason).toMatch(/volume spread.*too small to resolve/)
    expect(out.reason).not.toBe('no variance in sqrt(volume) among eligible voids')
  })

  it('a spread just above the documented minimum is fitted', () => {
    // relative SD of sqrt(V) about 2.6e-6: above the 1e-6 minimum
    const points = Array.from({ length: 21 }, (_, i) => ({ volumeMl: 300 + (i - 10) * 0.0003, qMaxMlS: 25 }))
    const out = fitQmax(points)
    expect(out.fit).not.toBeNull()
    expect(out.fit!.qmaxAt300.v).toBeCloseTo(25, 9)
  })

  it('the registry documents the guard', () => {
    expect(def(M.dayQmaxAt300).guard).toMatch(/relative spread of sqrt\(V\) above 1e-6/)
  })
})

describe('math-23: a non-positive fitted response at 300 mL has its own reason', () => {
  it('(300,1) once, (400,1) ten times and (500,25) ten times: null, not the square of a negative number', () => {
    const points = [
      { volumeMl: 300, qMaxMlS: 1 },
      ...Array.from({ length: 10 }, () => ({ volumeMl: 400, qMaxMlS: 1 })),
      ...Array.from({ length: 10 }, () => ({ volumeMl: 500, qMaxMlS: 25 })),
    ]
    const out = fitQmax(points)
    expect(out.fit).not.toBeNull()
    const yHat = out.fit!.b1 * Math.sqrt(300) + out.fit!.b0
    expect(yHat).toBeCloseTo(-1.8651, 3)
    expect(out.fit!.qmaxAt300.v).toBeNull()
    expect(out.fit!.qmaxAt300.reason).toMatch(/fitted sqrt\(Qmax\) at 300 mL is not positive/)
  })

  it('the registry documents the guard', () => {
    expect(def(M.dayQmaxAt300).guard).toMatch(/positive fitted sqrt\(Qmax\) at 300 mL/)
  })
})

describe('math-24: the fit is described as adapted from Bray et al., not as their method', () => {
  it('every entry that cites Bray says how the project fit differs', () => {
    const cited = REGISTRY.filter((d) => d.citation?.text.includes('Bray'))
    expect(cited.map((d) => d.id).sort()).toEqual(
      [M.urineFitEligible, M.urineQmaxResidualZ, M.dayQmaxAt300].sort(),
    )
    for (const d of cited) {
      expect(d.citation!.text, d.id).toMatch(/adapted/i)
      expect(d.citation!.text, d.id).toMatch(/free intercept/)
      expect(d.citation!.text, d.id).toMatch(/no origin observation/)
      expect(d.citation!.text, d.id).toMatch(/150 mL/)
      expect(d.description, d.id).toMatch(/adapted from Bray/)
    }
  })

  it('the adaptation is real: adding an origin observation changes the estimate', () => {
    const points = Array.from({ length: 21 }, (_, k) => ({ volumeMl: 200 + 10 * k, qMaxMlS: 25 }))
    expect(fitQmax(points).fit!.qmaxAt300.v).toBeCloseTo(25, 9)
    // the same transformed regression with one observation at (0, 0), by hand
    const xs = [0, ...points.map((p) => Math.sqrt(p.volumeMl))]
    const ys = [0, ...points.map((p) => Math.sqrt(p.qMaxMlS))]
    const mx = xs.reduce((a, b) => a + b, 0) / xs.length
    const my = ys.reduce((a, b) => a + b, 0) / ys.length
    let sxx = 0
    let sxy = 0
    xs.forEach((x, k) => {
      sxx += (x - mx) ** 2
      sxy += (x - mx) * (ys[k]! - my)
    })
    const b1 = sxy / sxx
    const withOrigin = (b1 * Math.sqrt(300) + (my - b1 * mx)) ** 2
    expect(withOrigin).toBeCloseTo(24.7865, 3)
  })
})

describe('math-25: the ICS citation names the paper its DOI resolves to', () => {
  it('flow time and average flow cite Abrams et al. 2002 with DOI 10.1002/nau.10052', () => {
    for (const id of [M.urineFlowAvg, M.urineFlowTime]) {
      const c = def(id).citation!
      expect(c.url, id).toBe('https://doi.org/10.1002/nau.10052')
      expect(c.text, id).toMatch(/Abrams et al\. 2002/)
      expect(c.text, id).toMatch(/standardisation of terminology of lower urinary tract function/)
      expect(c.text, id).toMatch(/10\.1002\/nau\.10052/)
      expect(c.text, id).not.toMatch(/Sch[aä]fer|Good Urodynamic Practices/)
    }
    // no entry pairs one paper's name with another paper's DOI
    for (const d of REGISTRY) {
      const m = /doi:(10\.\S+?)[\s)]/.exec(d.citation?.text ?? '')
      if (m !== null && d.citation?.url?.includes('doi.org')) expect(d.citation.url, d.id).toBe(`https://doi.org/${m[1]}`)
    }
  })
})

describe('math-26: the median midpoint cannot overflow', () => {
  it('median([-1e308, 1e308]) is 0', () => {
    expect(median([-1e308, 1e308])).toBe(0)
    expect(median([-Number.MAX_VALUE, Number.MAX_VALUE])).toBe(0)
    expect(median([1e308, 1.5e308])).toBe(1.25e308)
    expect(median([-1.5e308, -1e308])).toBe(-1.25e308)
    expect(median([1, 2])).toBe(1.5)
    expect(median([-3, 4])).toBe(0.5)
    expect(median([3, 4])).toBe(3.5)
    expect(median([2, 2])).toBe(2)
  })
})

describe('math-27: an accumulated count that is not exactly representable is null', () => {
  const wads = (id: string, startTime: string, n: string): ThroneSession =>
    rawSession({ id, startTime, hasStool: true, bathroomHabits: { totalTpWads: n } })

  it('wads 9007199254740991 + 2: null with a reason, never 9007199254740992', () => {
    const ds = derive(
      [wads('a', '2026-12-01T10:00:00Z', '9007199254740991'), wads('b', '2026-12-01T12:00:00Z', '2')],
      UTC_SETTINGS,
      OPTS,
    )
    const mv = ds.lifetime[M.lifetimeTpWads]!
    expect(mv.v).toBeNull()
    expect(mv.reason).toMatch(/exceeds the largest exactly representable integer/)
  })

  it('a sum that lands exactly on the limit is kept', () => {
    const ds = derive(
      [wads('a', '2026-12-01T10:00:00Z', '9007199254740990'), wads('b', '2026-12-01T12:00:00Z', '1')],
      UTC_SETTINGS,
      OPTS,
    )
    expect(ds.lifetime[M.lifetimeTpWads]!.v).toBe(Number.MAX_SAFE_INTEGER)
  })
})

describe('math-28: lifetime totals accumulate in the target unit', () => {
  it('two volumes of 1e308 mL total 2e305 L', () => {
    const ds = derive(
      [voidSession('a', '2026-12-01T10:00:00Z', '1e308'), voidSession('b', '2026-12-01T12:00:00Z', '1e308')],
      UTC_SETTINGS,
      OPTS,
    )
    expect(ds.lifetime[M.lifetimeUrineVolume]!.v).toBe(2e305)
    finiteEverywhere(ds)
  })

  it('two durations of 1e308 s total 2e308 / 3600 h', () => {
    const big = (id: string, startTime: string): ThroneSession =>
      rawSession({ id, startTime, bathroomHabits: { totalSessionTimeS: 1e308 } })
    const ds = derive([big('a', '2026-12-01T10:00:00Z'), big('b', '2026-12-01T12:00:00Z')], UTC_SETTINGS, OPTS)
    expect(ds.lifetime[M.lifetimeSeatedTime]!.v).toBeCloseTo((1e308 / 3600) * 2, -290)
    expect(ds.lifetime[M.lifetimeSeatedTime]!.v).toBeGreaterThan(5.5e304)
    // the day total is in seconds, where the sum is not representable: null with a reason
    expect(ds.days[0]!.metrics[M.daySeatedTime]!.v).toBeNull()
    expect(ds.days[0]!.metrics[M.daySeatedTime]!.reason).toBeTruthy()
    finiteEverywhere(ds)
  })
})

describe('math-28: compensated summation keeps lifetime totals exact to the last place', () => {
  it('adds 0.1 ten thousand times to exactly 1000', () => {
    const s = new CompensatedSum()
    let naive = 0
    for (let k = 0; k < 10_000; k++) {
      s.add(0.1)
      naive += 0.1
    }
    expect(s.value).toBe(1000)
    expect(naive).not.toBe(1000)
  })

  it('recovers small terms next to a large one, and an unrepresentable total is not finite', () => {
    const s = new CompensatedSum()
    for (const x of [1e16, 1, 1, 1, 1, -1e16]) s.add(x)
    expect(s.value).toBe(4)
    const big = new CompensatedSum()
    big.add(1.5e308)
    big.add(1.5e308)
    expect(Number.isFinite(big.value)).toBe(false)
  })
})

describe('math-29: non-finite settings never reach the dataset (round 1 derive-08)', () => {
  it('bodyMassKg Infinity and dropHeightCm NaN fall back to the defaults', () => {
    const ds = derive(
      [rawSession()],
      { ...UTC_SETTINGS, bodyMassKg: Number.POSITIVE_INFINITY, dropHeightCm: Number.NaN },
      OPTS,
    )
    expect(ds.settings.bodyMassKg).toBe(80)
    expect(ds.settings.dropHeightCm).toBe(15)
    expect(JSON.parse(JSON.stringify(ds.settings))).toEqual(ds.settings)
  })
})

describe('coverage.sessionsDropped counts sessions left out for an unusable start', () => {
  it('counts implausible and unparseable starts separately, once per id', () => {
    const ds = derive(
      [
        rawSession({ id: 'ok' }),
        rawSession({ id: 'old', startTime: '2001-01-01T00:00:00Z' }),
        rawSession({ id: 'future', startTime: '2099-01-01T00:00:00Z' }),
        rawSession({ id: 'zoneless', startTime: '2026-12-01T10:00:00' }),
        rawSession({ id: 'garbage', startTime: 'yesterday' }),
        rawSession({ id: 'garbage', startTime: 'yesterday', updated: '2026-11-30T00:00:00Z' }),
        rawSession({ id: 'missing', startTime: undefined as unknown as string }),
        rawSession({ id: 'deleted', startTime: 'yesterday', deletedAt: '2026-12-01T00:00:00Z' }),
        rawSession({ id: 'excluded', startTime: 'yesterday' }),
      ],
      { ...UTC_SETTINGS, excludedSessionIds: ['excluded'] },
      OPTS,
    )
    expect(ds.sessions.map((s) => s.id)).toEqual(['ok'])
    expect(ds.coverage.sessionsDropped).toEqual({ implausibleStart: 2, unparseableStart: 3 })
  })

  it('is omitted when nothing was dropped', () => {
    const ds = derive([rawSession({ id: 'ok' })], UTC_SETTINGS, OPTS)
    expect('sessionsDropped' in ds.coverage).toBe(false)
  })
})
