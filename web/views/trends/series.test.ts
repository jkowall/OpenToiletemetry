import { describe, expect, it } from 'vitest'
import { validateDataset } from '#source/ui-core/lib/data.ts'
import { dailyPoints, dayReading, trendNumber, visibleDays } from './series.ts'

function example() {
  const dates = Array.from({ length: 30 }, (_, i) => '2026-10-' + String(i + 1).padStart(2, '0'))
  return validateDataset({
    schemaVersion: 1, sessions: [], epochs: [{ day: dates[4], sessionsAffected: 3 }],
    registry: [{ id: 'urine.day.volume', kind: 'derived', scope: 'day', trendable: true, unit: 'mL' }],
    days: dates.map(day => ({ day, coverageOk: true, metrics: { 'urine.day.volume': { v: 530 } } })),
    baselines: { 'urine.day.volume': dates.map((day, i) => ({ day, value: 530, n: i, median: i >= 7 ? 530 : null, mad: i >= 7 ? 5 : null })) },
  })
}

describe('daily trend presentation', () => {
  it('rounds daily and rolling mL medians while preserving recorded totals and flow precision', () => {
    expect(trendNumber(1826.9, 'mL', true)).toBe('1,827')
    expect(trendNumber(1826.9, 'mL', false)).toBe('1,826.9')
    expect(trendNumber(12.55, 'mL/s', true)).toBe('12.55')
  })
  it('preserves missing reasons and rejects a stale day total and the cached baseline that used it', () => {
    const ds = example()
    ds.days[0]!.metrics['urine.day.volume'] = { v: null, reason: 'One void has no volume.' }
    const rows = dailyPoints(ds, ds.registry[0]!)
    expect(dayReading(rows[0]!, 'mL')).toBe('One void has no volume.')
    expect(rows[1]!.baselineReason).toMatch(/revised/)
    expect(rows[4]!.lateUpdates).toBe(3)
    expect(rows[28]!.median).toBeNull()
    expect(rows[29]!.median).toBe(530)
    expect(visibleDays(rows, '28').at(0)?.day).toBe('2026-10-03')
  })

  it('withholds legacy gap zeros and unknown or modeled per-value kinds', () => {
    const ds = example()
    ds.days[0]!.inGap = true
    ds.days[0]!.metrics['urine.day.volume'] = { v: 0 }
    ds.days[1]!.metrics['urine.day.volume'] = { v: 700, kind: 'modeled' }
    const unknown = validateDataset({ ...ds, days: ds.days.map((day, i) => i !== 2 ? day : {
      ...day, metrics: { 'urine.day.volume': { v: 890, kind: 'unclassified' } },
    }) })
    const rows = dailyPoints(unknown, unknown.registry[0]!)
    expect(rows[2]?.value).toBeNull()
    expect(rows[0]?.reason).toMatch(/observed gap/)
    expect(rows[1]?.value).toBeNull()
    expect(rows[1]?.reason).toMatch(/modeled/i)
    expect(dailyPoints(ds, { ...ds.registry[0]!, kind: 'modeled' })).toEqual([])
  })

  it('recovers an uncached daily median and Bristol counts from eligible observations', () => {
    const ds = example()
    const def = { ...ds.registry[0]!, id: 'stool.bristol', scope: 'session', kind: 'measured', unit: '{type}' } as const
    const data = validateDataset({
      ...ds, registry: [def], baselines: {},
      sessions: [1, 3, 4, 7].map((v, i) => ({
        id: String(i), localDay: '2026-10-01', metrics: { [def.id]: { v, kind: i === 0 ? 'modeled' : 'measured' } },
      })),
    })
    data.sessions.push({ ...data.sessions[0]!, id: 'missing', localDay: '2026-10-02', metrics: {
      [def.id]: { v: null, reason: 'No stool classification was supplied.' },
    } })
    const points = dailyPoints(data, def)
    expect(points[0]).toMatchObject({ value: 4, kind: 'derived', median: null, windowDays: null })
    expect(points[1]).toMatchObject({ value: null, reason: 'No stool classification was supplied.',
      counts: [0, 0, 1, 1, 0, 0, 1], lo: 3, hi: 7 })
  })

  it('recovers an uncached void median without an override', () => {
    const ds = example()
    const def = { ...ds.registry[0]!, id: 'urine.volume', scope: 'void', kind: 'measured' } as const
    const data = validateDataset({ ...ds, registry: [def], baselines: {}, sessions: [
      { id: 'void-session', localDay: '2026-10-01', voids: [200, 400].map(v => ({ metrics: { [def.id]: { v } } })) },
    ] })
    expect(dailyPoints(data, def)[0]).toMatchObject({ value: 300, kind: 'derived' })
  })

  it('keeps the observed ordinal window during warm-up, with no continuous band or median', () => {
    const ds = example()
    const def = { ...ds.registry[0]!, id: 'stool.bristol', scope: 'session', kind: 'measured', unit: '{type}' } as const
    const data = validateDataset({
      ...ds, registry: [def],
      sessions: [{ id: 'fixture', localDay: '2026-10-01', metrics: { 'stool.bristol': { v: 5 } } }],
      baselines: { [def.id]: ds.days.map((d, i) => ({ day: d.day, value: i === 0 ? 5 : null, median: null, mad: null, n: i ? 1 : 0 })) },
    })
    const points = dailyPoints(data, def)
    expect(points[0]?.kind).toBe('derived')
    expect(points[1]).toMatchObject({ lo: 5, hi: 5, median: null, counts: [0, 0, 0, 0, 1, 0, 0] })
    expect(points.at(-1)).toMatchObject({ lo: null, hi: null, counts: null })
  })
})

it('withholds a stale daily median when every source observation was explicitly withheld', () => {
  const id = 'session.duration'
  const ds = validateDataset({
    schemaVersion: 1, registry: [{ id, kind: 'measured', scope: 'session', trendable: true }],
    sessions: [{ id: 'example', localDay: '2026-10-01', metrics: { [id]: { v: null, reason: 'End time unusable.' } } }],
    days: [{ day: '2026-10-01' }],
    baselines: { [id]: [{ day: '2026-10-01', value: 430, median: null, mad: null, n: 0 }] },
  })
  const point = dailyPoints(ds, ds.registry[0]!)[0]!
  expect(point.value).toBeNull()
  expect(point.reason).toContain('End time unusable.')
})
