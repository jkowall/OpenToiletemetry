import { curveGridFor, peakMatches } from '../../script/index.ts'
import { describe, expect, it } from 'vitest'
import type { DerivedDataset, DerivedSession, VoidRecord } from '../../contracts/derived.ts'
import {
  CHART_SAMPLES,
  flowModel,
  flowVoids,
  isReconstructable,
  multiplesData,
  parseVoidParam,
  pickerList,
  PICKER_SIZE,
  pickVoid,
  voidParam,
} from './flowcurve.ts'
import type { FlowVoid } from './flowcurve.ts'

function mkVoid(i: number, over: Partial<VoidRecord> = {}): VoidRecord {
  return {
    key: `s#v${i}`,
    index: i,
    t: null,
    volumeMl: 300,
    qAvgMlS: 10,
    qMaxMlS: 20,
    activeS: 30,
    osmolality: null,
    colorHex: null,
    flowAvailable: true,
    metrics: {},
    ...over,
  } as VoidRecord
}

function mkSession(id: string, day: string, hour: number, voids: VoidRecord[]): DerivedSession {
  return { id, localDay: day, localHour: hour, voids } as unknown as DerivedSession
}

function mkDs(sessions: DerivedSession[]): DerivedDataset {
  return { sessions } as unknown as DerivedDataset
}

describe('flowVoids', () => {
  it('keeps only reconstructable voids, newest first', () => {
    const ds = mkDs([
      mkSession('a', '2026-12-01', 8, [mkVoid(0)]),
      mkSession('b', '2026-12-03', 9, [mkVoid(0), mkVoid(1, { flowAvailable: false }), mkVoid(2, { qMaxMlS: null })]),
      mkSession('c', '2026-12-02', 22.5, [mkVoid(0, { volumeMl: 0 }), mkVoid(1)]),
    ])
    const list = flowVoids(ds)
    expect(list.map((v) => voidParam(v))).toEqual(['b:0', 'c:1', 'a:0'])
  })

  it('orders by the void timestamp when there is one', () => {
    const ds = mkDs([
      mkSession('a', '2026-12-01', 8, [mkVoid(0, { t: '2026-12-01T13:00:00Z' }), mkVoid(1, { t: '2026-12-01T13:05:00Z' })]),
    ])
    expect(flowVoids(ds).map((v) => v.index)).toEqual([1, 0])
  })

  it('treats non-positive and non-finite numbers as not reconstructable', () => {
    expect(isReconstructable(mkVoid(0))).toBe(true)
    expect(isReconstructable(mkVoid(0, { qAvgMlS: 0 }))).toBe(false)
    expect(isReconstructable(mkVoid(0, { volumeMl: Number.NaN }))).toBe(false)
    expect(isReconstructable(mkVoid(0, { flowAvailable: false }))).toBe(false)
  })

  it('returns an empty list for an empty dataset', () => {
    expect(flowVoids(mkDs([]))).toEqual([])
  })
})

describe('void route parameter', () => {
  it('round trips and splits on the last colon', () => {
    expect(parseVoidParam('SE-1:2')).toEqual({ sessionId: 'SE-1', index: 2 })
    expect(parseVoidParam('a:b:3')).toEqual({ sessionId: 'a:b', index: 3 })
  })
  it('rejects malformed input without throwing', () => {
    for (const bad of [undefined, '', 'abc', ':1', 'a:', 'a:x', 'a:-1', 'a:1.5']) expect(parseVoidParam(bad)).toBeNull()
  })
  it('picks the named void, else the most recent', () => {
    const ds = mkDs([mkSession('a', '2026-12-01', 8, [mkVoid(0)]), mkSession('b', '2026-12-03', 9, [mkVoid(0)])])
    const list = flowVoids(ds)
    expect(pickVoid(list, 'a:0')?.sessionId).toBe('a')
    expect(pickVoid(list, 'zzz:0')?.sessionId).toBe('b')
    expect(pickVoid(list, undefined)?.sessionId).toBe('b')
    expect(pickVoid([], 'a:0')).toBeNull()
  })
  it('limits the picker to the last 20 and adds an older selection', () => {
    const sessions = Array.from({ length: 30 }, (_, i) => mkSession(`s${i}`, `2026-11-${String(i + 1).padStart(2, '0')}`, 8, [mkVoid(0)]))
    const list = flowVoids(mkDs(sessions))
    expect(pickerList(list, list[0] ?? null)).toHaveLength(PICKER_SIZE)
    const old = list[25] as FlowVoid
    const withOld = pickerList(list, old)
    expect(withOld).toHaveLength(PICKER_SIZE + 1)
    expect(withOld[0]).toBe(old)
  })
})

describe('flowModel', () => {
  const v: FlowVoid = { key: 'k', sessionId: 's', index: 0, t: null, day: '2026-12-01', hour: 8, volumeMl: 300, qAvgMlS: 10, qMaxMlS: 20, activeS: 28 }

  it('integrates to the measured volume and peaks at the measured peak', () => {
    const m = flowModel(v)
    expect(m).not.toBeNull()
    expect(m!.durationS).toBeCloseTo(30, 9)
    expect(m!.areaMl).toBeCloseTo(300, 4)
    expect(m!.curvePeakMlS).toBeGreaterThan(19)
    expect(m!.curvePeakMlS).toBeLessThan(20.5)
    expect(m!.shapeFactor).toBeCloseTo(0.5, 9)
    expect(m!.shapeClamped).toBe(false)
  })

  it('has an envelope that brackets the central curve and zero endpoints', () => {
    const m = flowModel(v)!
    for (const r of m.rows) {
      expect(r.lo).toBeLessThanOrEqual(r.q + 1e-9)
      expect(r.hi).toBeGreaterThanOrEqual(r.q - 1e-9)
    }
    expect(m.rows[0]!.q).toBe(0)
    expect(m.rows[m.rows.length - 1]!.q).toBe(0)
    expect(m.rows[m.rows.length - 1]!.s).toBeCloseTo(1, 12)
    expect(m.envelopeMaxMlS).toBeGreaterThanOrEqual(m.curvePeakMlS)
  })

  it('flags a clamped shape factor and says the drawn peak is lower', () => {
    // S = 0.01 is below even the fine range (0.0125), so the replay also misses this peak
    const m = flowModel({ ...v, qAvgMlS: 0.3, qMaxMlS: 30 })!
    expect(m.shapeClamped).toBe(true)
    expect(m.peakOffset).toBe('lower')
    expect(m.curvePeakMlS).toBeLessThan(30)
    expect(m.areaMl).toBeCloseTo(300, 4)
  })

  it('fix2: uses the replay grid, so a shape factor the fine grid supports honours the measured peak', () => {
    // S = 1/30 is outside SHAPE_FACTOR_RANGE but inside FINE_SHAPE_FACTOR_RANGE: the replay
    // draws it on the fine grid with the measured peak, and so must the chart. This case
    // used to be flagged as clamped (the old test asserted that), which disagreed with the replay.
    const m = flowModel({ ...v, qAvgMlS: 1, qMaxMlS: 30 })!
    const grid = curveGridFor(1, 30, CHART_SAMPLES)
    expect(m.rows).toHaveLength(grid.samples)
    expect(m.shapeClamped).toBe(false)
    expect(m.peakOffset).toBeNull()
    expect(peakMatches(m.curvePeakMlS, 30)).toBe(true)
    expect(m.areaMl).toBeCloseTo(300, 3)
    // and a perfect box (S = 1) overshoots by less than the tolerance
    const box = flowModel({ ...v, qAvgMlS: 20, qMaxMlS: 20 })!
    expect(box.shapeClamped).toBe(false)
  })

  it('returns null rather than throwing for unusable input', () => {
    expect(flowModel({ ...v, qAvgMlS: 0 })).toBeNull()
  })
})

describe('multiplesData', () => {
  const sessions = Array.from({ length: 15 }, (_, i) =>
    mkSession(`s${i}`, `2026-11-${String(i + 1).padStart(2, '0')}`, 8, [mkVoid(0, { qMaxMlS: 15 + i })]),
  )
  const list = flowVoids(mkDs(sessions))

  it('caps at 12 panels laid out on a grid with a shared y maximum', () => {
    const d = multiplesData(list)
    expect(d.panelCount).toBe(12)
    expect(d.panels[0]).toMatchObject({ col: 0, row: 0, param: 's14:0' })
    expect(d.panels[11]).toMatchObject({ col: 3, row: 2 })
    expect(d.rows.every((r) => r.hi <= d.yMax + 1e-9)).toBe(true)
    expect(d.rows.filter((r) => r.col === 0 && r.row === 0).length).toBeGreaterThan(10)
  })

  it('handles fewer voids than the limit and none at all', () => {
    expect(multiplesData(list.slice(0, 3)).panelCount).toBe(3)
    const none = multiplesData([])
    expect(none.panelCount).toBe(0)
    expect(none.rows).toEqual([])
  })
})
