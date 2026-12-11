import { describe, expect, it } from 'vitest'
import type { DerivedDay } from '../contracts/derived.ts'
import { M } from '../contracts/metric-ids.ts'
import { baselineSeries } from './baselines.ts'
import { derive } from './index.ts'
import { UTC_SETTINGS, rawSession } from './testing.ts'
import { addDays } from './time.ts'

function days(n: number): DerivedDay[] {
  return Array.from({ length: n }, (_, k) => ({
    day: addDays('2026-01-01', k),
    sessionCount: 1,
    voidCount: 0,
    stoolCount: 0,
    coverageOk: false,
    inGap: false,
    metrics: {},
  }))
}

describe('baselines', () => {
  it('excludes the day itself and needs n >= 7', () => {
    const d = days(10)
    const values = [1, 2, 3, 4, 5, 6, 100, 7, null, 9]
    const b = baselineSeries(d, values)
    expect(b[0]).toEqual({ day: '2026-01-01', value: 1, median: null, mad: null, n: 0 })
    // day 6 (value 100): window is days 0..5 -> n = 6, not enough
    expect(b[6]).toEqual({ day: '2026-01-07', value: 100, median: null, mad: null, n: 6 })
    // day 7: window days 0..6 = [1..6, 100] -> median 4, MAD = median |x-4| = [3,2,1,0,1,2,96] -> 2
    expect(b[7]).toEqual({ day: '2026-01-08', value: 7, median: 4, mad: 2, n: 7 })
    // day 9: day 8 has no value, so n stays 8
    expect(b[9]!.n).toBe(8)
    expect(b[8]!.value).toBeNull()
  })

  it('uses only the 28 days before the day', () => {
    const d = days(40)
    const values = d.map((_, k) => (k < 5 ? 1000 : k))
    const b = baselineSeries(d, values)
    // day 33: window is days 5..32, so the early 1000s are gone
    expect(b[33]!.n).toBe(28)
    expect(b[33]!.median).toBe(18.5)
  })

  it('builds one point per day for every trendable metric and none for others', () => {
    const sessions = Array.from({ length: 12 }, (_, k) =>
      rawSession({
        id: `s${k}`,
        startTime: `${addDays('2026-02-01', k)}T12:00:00Z`,
        bathroomHabits: { totalSessionTimeS: 60 + k },
      }),
    )
    const ds = derive(sessions, UTC_SETTINGS, { generatedAt: 'x', demo: false })
    const trendable = ds.registry.filter((r) => r.trendable).map((r) => r.id)
    expect(Object.keys(ds.baselines)).toEqual(trendable)
    expect(ds.baselines[M.urineExitVelocityPeak]).toBeUndefined()
    const dur = ds.baselines[M.sessionDuration]!
    expect(dur).toHaveLength(12)
    expect(dur[7]).toEqual({ day: '2026-02-08', value: 67, median: 63, mad: 2, n: 7 })
  })
})
