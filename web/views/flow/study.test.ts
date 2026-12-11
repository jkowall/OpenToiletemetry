import { describe, it, expect } from 'vitest'
import { M } from '../../../src/contracts/metric-ids.ts'
import { validateDataset } from '#source/ui-core/lib/data.ts'
import { flowStudy } from './study.ts'

const voidRow = { volumeMl: 200, qAvgMlS: 10, qMaxMlS: 20, flowAvailable: true }
const dataset = (voids: unknown[], extra = {}) => validateDataset({
  schemaVersion: 1, days: [], registry: [], sessions: [{ id: 'example', voids }], ...extra,
})

describe('the flow analysis presentation', () => {
  it('counts usable pairs even without a volume but plots only observed inputs', () => {
    const d = dataset([voidRow, { ...voidRow, volumeMl: null }, { ...voidRow, volumeMl: -5 },
      { ...voidRow, qAvgMlS: 21 }, { ...voidRow, qMaxMlS: null },
      { ...voidRow, metrics: { [M.urineFlowAvg]: { v: 10, kind: 'future' } } }])
    const s = flowStudy(d)
    expect([s.total, s.usable, s.eligible, s.points.length, s.voids.length]).toEqual([6, 3, 1, 1, 1])
    expect(s.reference.v).toBeNull()
  })
  it('keeps the reason from derive when all observed volumes are identical', () => {
    const reason = 'no variance in sqrt(volume): every eligible void has the same volume'
    const d = dataset(Array.from({length: 22}, () => ({ ...voidRow, metrics: { [M.urineQmaxResidualZ]: { v: null, reason } } })))
    expect(flowStudy(d).reference).toEqual({ v: null, reason })
  })
  it('does not draw stale coefficients across volumes that the observations never covered', () => {
    const rows = Array.from({ length: 21 }, (_, i) => ({ ...voidRow, volumeMl: i + 180 }))
    const d = dataset(rows, { qmaxFit: { n: 21, b0: 1, b1: .1, residualSd: 1, volumeRange: [150, 400], qmaxAt300: { v: 18 } } })
    expect(flowStudy(d)).toMatchObject({ fit: null, reference: { v: null }, curve: [], band: [] })
  })
  it('uses the local day of a timestamped void and retains the missing active time reason', () => {
    const d = validateDataset({ schemaVersion: 1, days: [], registry: [], settings: { timezone: 'UTC' }, sessions: [{
      id: 'evening', localDay: '2026-11-01', localHour: 23.75, voids: [{
        ...voidRow, t: '2026-11-02T00:06:00Z', metrics: { [M.urineActiveTime]: { v: null, reason: 'Two active-time rows were ambiguous.' } },
      }],
    }] })
    expect(flowStudy(d).voids[0]).toMatchObject({ day: '2026-11-02', hour: .1, activeTime: { v: null, reason: 'Two active-time rows were ambiguous.' } })
  })
  it('withholds an out-of-range reference even if a partial file supplies a number', () => {
    const rows = Array.from({ length: 21 }, (_, i) => ({ ...voidRow, volumeMl: i + 180 }))
    const d = dataset(rows, { qmaxFit: { n: 21, b0: 1, b1: .1, residualSd: 1, volumeRange: [180, 200], qmaxAt300: { v: 18 } } })
    const s = flowStudy(d)
    expect(s.fit).toBeTruthy()
    expect(s.reference.v).toBeNull()
    expect(s.reference.reason).toMatch(/outside/)
    expect(s.curve.at(0)?.v).toBe(180)
    expect(s.curve.at(-1)?.v).toBe(200)
  })
})
