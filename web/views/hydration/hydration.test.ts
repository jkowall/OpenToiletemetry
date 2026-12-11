import { describe, expect, it } from 'vitest'
import type { DerivedDay } from '../../../src/contracts/derived.ts'
import { M } from '../../../src/contracts/metric-ids.ts'
import { validateDataset } from '#source/ui-core/lib/data.ts'
import { blockMedians, colourSamples, countSeries, dailySignal, opticalReadings, signals } from './hydration.ts'

const day = (date: string, covered: boolean, gap = false): DerivedDay => ({
  day: date, coverageOk: covered, inGap: gap, sessionCount: 1, voidCount: 7, stoolCount: 0,
  metrics: { [M.dayVoidCount]: {v: 7}, [M.dayNightVoidCount]: {v: 2}, [M.dayUrineVolume]: {v: 215} },
})
function dataset() {
  const days = [day('2026-06-01', true), day('2026-06-02', false), day('2026-06-03', false, true)]
  const ids = [M.dayUrineVolume, M.dayVoidCount, M.dayNightVoidCount]
  return validateDataset({schemaVersion: 1, settings: {timezone: 'UTC'}, sessions: [], days,
    registry: ids.map(id => ({id, kind: 'derived', scope: 'day', trendable: true})),
    baselines: { [M.dayUrineVolume]: days.map(d => ({ day: d.day, value: 215, median: 200, mad: 8, n: 11 })) }})
}

describe('hydration coverage', () => {
  it('a cached baseline value cannot fill missing volume on incomplete or gap days', () => {
    const ds = dataset()
    ds.days[1]!.metrics[M.dayUrineVolume] = {v: null, reason: 'One void has no volume.'}
    const points = dailySignal(ds, signals[0])
    expect(points.map(p => p.value)).toEqual([215, null, null])
    expect(points[1]?.reason).toBe('One void has no volume.')
    expect(points[2]?.reason).toMatch(/observed gap/i)
    expect(points[2]?.median).toBeNull()
  })
  it('splits recorded counts only with complete and internally consistent inputs', () => {
    const ds = dataset()
    expect(countSeries(ds, ds.days).map(d => [d.total, d.awake, d.night])).toEqual([[7,5,2],[null,null,null],[null,null,null]])
    ds.days[0]!.metrics[M.dayNightVoidCount] = {v: 10}
    expect(countSeries(ds, ds.days)[0]).toMatchObject({total: 7, awake: null, night: null})
    ds.days[0]!.metrics[M.dayNightVoidCount] = {v: 0}
    expect(countSeries(ds, ds.days)[0]).toMatchObject({awake: 7, night: 0})
  })
  it('rejects explicit modeled daily totals, even if copied into the saved baseline', () => {
    const ds = dataset()
    ds.days[0]!.metrics[M.dayUrineVolume] = { v: 215, kind: 'modeled', lo: 200, hi: 230 }
    expect(dailySignal(ds, signals[0])[0]?.value).toBeNull()
  })
  it('respects void overrides for the optical series and keeps missing colours out of the ribbon', () => {
    const ds = validateDataset({...dataset(), sessions: [{id: 'fixture', start: '2026-06-01T08:00:00Z', localDay: '2026-06-01',
      voids: [
        { osmolality: 102, colorHex: '#aaabbb' },
        { osmolality: 220, colorHex: null, metrics: {[M.urineOsmolality]: {v: 220, kind: 'modeled'}} },
        { osmolality: 300, metrics: {[M.urineOsmolality]: {v: null, reason: 'Ambiguous inputs.'}} },
      ]}]})
    const visible = new Set(['2026-06-01'])
    const readings = opticalReadings(ds, visible)
    expect(readings.map(r => r.value)).toEqual([102,null,null])
    expect(readings[2]?.reason).toBe('Ambiguous inputs.')
    expect(blockMedians(readings).filter(b => b.n)).toEqual([{ start: 6, end: 9, label: '06:00 to 09:00', n: 1, value: 102 }])
    expect(colourSamples(ds, visible).map(r => r.hex)).toEqual(['#aaabbb'])
  })
})
