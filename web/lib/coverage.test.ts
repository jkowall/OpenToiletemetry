import { describe, expect, it } from 'vitest'
import { validateDataset } from '#source/ui-core/lib/data.ts'
import { derive } from '../../src/derive/index.ts'
import { realCombined, realPeeOnly, realStoolOnly } from '../../src/derive/real-shape.ts'
import { UTC_SETTINGS } from '../../src/derive/testing.ts'
import { flowStudy } from '../views/flow/study.ts'
import { NO_FLOW_WITH_STOOL, stoolFreeFlowCoverage } from './coverage.ts'

/**
 * H8: the device reports flow and volume only on urination-only visits (F1). The overall
 * flow share stays as it is; a second share over voids from sessions without stool shows
 * whether the device captured flow where it can. Synthetic values, real API shape.
 */
describe('flow coverage over sessions without stool (H8)', () => {
  const at = (h: number) => Date.parse(`2026-12-01T${String(h).padStart(2, '0')}:00:00Z`)
  const dataset = validateDataset(JSON.parse(JSON.stringify(derive([
    realPeeOnly({ id: 'pee', startMs: at(7) }),
    realPeeOnly({ id: 'pee-no-flow', startMs: at(8), noFlow: true }),
    realPeeOnly({ id: 'pee-2', startMs: at(9) }),
    realPeeOnly({ id: 'pee-avg-only', startMs: at(9) + 1_800_000, avgOnly: true }),
    realCombined({ id: 'combined-1', startMs: at(10) }),
    realCombined({ id: 'combined-2', startMs: at(12) }),
    realStoolOnly({ id: 'stool', startMs: at(14) }),
  ], UTC_SETTINGS, { generatedAt: '2026-12-09T12:00:00Z', demo: true }))))

  it('counts voids in sessions with stool apart from the share', () => {
    expect(dataset.coverage.flowCoverage).toBeCloseTo(2 / 6)
    expect(stoolFreeFlowCoverage(dataset.sessions)).toEqual({
      total: 4, usable: 2, avgUsable: 3, withStool: 2, share: 2 / 4, avgShare: 3 / 4,
    })
  })

  it('counts an average without a peak in the average share, as RecordDetail calls it usable (H3)', () => {
    const avgOnly = dataset.sessions.find(s => s.id === 'pee-avg-only')!
    expect(avgOnly.voids[0]).toMatchObject({ flowAvailable: false, avgFlowAvailable: true })
    expect(stoolFreeFlowCoverage([avgOnly])).toMatchObject({ usable: 0, avgUsable: 1, share: 0, avgShare: 1 })
    // the same rule as the dataset-level average share
    expect(dataset.coverage.avgFlowCoverage).toBeCloseTo(3 / 6)
  })

  it('gives the flow lab the same split', () => {
    const study = flowStudy(dataset)
    expect([study.total, study.usable]).toEqual([6, 2])
    expect(study.withoutStool).toEqual({ total: 4, usable: 2, avgUsable: 3 })
    expect(study.withStool).toBe(2)
  })

  it('has no share when every void is in a session with stool', () => {
    expect(stoolFreeFlowCoverage([dataset.sessions.find(s => s.id === 'combined-1')!])).toEqual({
      total: 0, usable: 0, avgUsable: 0, withStool: 1, share: null, avgShare: null,
    })
    expect(NO_FLOW_WITH_STOOL).toMatch(/does not report flow or volume/)
  })
})
