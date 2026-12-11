/**
 * H5 and H3 (derive part) end to end on real-shaped sessions. Synthetic data only.
 *
 * H5: real void rows sit at startTime and mark the void START (F4). Derive used to leave
 * VoidRecord.t null whenever the row equalled the start, so every real void was captioned
 * "Urination timing not measured (modeled placement)". t is now set from the row.
 *
 * H3: about 18% of real flow voids carry urine.flow.avg without urine.flow.max (F2). The
 * average is kept (avgFlowAvailable) and counted in coverage.avgFlowCoverage.
 */
import { describe, expect, it } from 'vitest'
import { M } from '../../src/contracts/metric-ids.ts'
import { derive } from '../../src/derive/index.ts'
import { realCombined, realPeeOnly } from '../../src/derive/real-shape.ts'
import { UTC_SETTINGS } from '../../src/derive/testing.ts'
import { CAPTION_TIMING_NOT_MEASURED } from '../../src/script/constants.ts'
import { HUD_LOCAL } from '../../src/script/hud.ts'
import { compile } from '../../src/script/index.ts'

const OPTS = { generatedAt: '2026-12-09T12:00:00Z', demo: true }

describe('real-shape void timing (H5)', () => {
  const ds = derive(
    [
      realPeeOnly({ id: 'p3', startMs: Date.parse('2026-12-01T08:00:00Z') }),
      realPeeOnly({ id: 'p0', startMs: Date.parse('2026-12-01T10:00:00Z'), digits: 0 }),
      realPeeOnly({ id: 'p6', startMs: Date.parse('2026-12-01T12:00:00Z'), digits: 6 }),
      realCombined({ id: 'c1', startMs: Date.parse('2026-12-01T16:00:00Z') }),
    ],
    UTC_SETTINGS,
    OPTS,
  )
  const ctx = { settings: ds.settings, registry: ds.registry, demo: true }
  const byId = (id: string) => ds.sessions.find((s) => s.id === id)!

  it('a volume row at startTime gives t equal to the session start, for 0, 3 and 6 fractional digits', () => {
    for (const id of ['p3', 'p0', 'p6']) {
      const s = byId(id)
      expect(s.voids[0]!.t, id).toBe(s.start)
    }
  })

  it('the compiled replay places it as delivered: no "timing not measured" caption and no timing HUD row', () => {
    for (const id of ['p3', 'p0', 'p6']) {
      const script = compile(byId(id), ctx)
      const urine = script.events.filter((e) => e.kind === 'urine')
      expect(urine.length, id).toBe(1)
      expect(urine[0], id).toMatchObject({ timing: 'delivered' })
      const captions = script.events.flatMap((e) => (e.kind === 'caption' ? [e.text] : []))
      expect(captions, id).not.toContain(CAPTION_TIMING_NOT_MEASURED)
      expect(script.hud.find((h) => h.id === HUD_LOCAL.urineTiming), id).toBeUndefined()
    }
  })

  it('a combined visit has no volume row, so its void keeps t null (no timing is claimed)', () => {
    expect(byId('c1').voids[0]!.t).toBeNull()
    // the replay never draws it as a delivered void
    const urine = compile(byId('c1'), ctx).events.filter((e) => e.kind === 'urine')
    expect(urine.filter((e) => e.kind === 'urine' && e.timing === 'delivered')).toEqual([])
  })
})

describe('real-shape average flow without a peak (H3, derive part)', () => {
  const ds = derive(
    [
      realPeeOnly({ id: 'pair', startMs: Date.parse('2026-12-01T08:00:00Z'), volumeMl: 300, qAvgMlS: 15, qMaxMlS: 25 }),
      realPeeOnly({ id: 'avg', startMs: Date.parse('2026-12-01T12:00:00Z'), volumeMl: 300, qAvgMlS: 15, avgOnly: true }),
      realCombined({ id: 'comb', startMs: Date.parse('2026-12-01T16:00:00Z') }),
    ],
    UTC_SETTINGS,
    OPTS,
  )
  const v = (id: string) => ds.sessions.find((s) => s.id === id)!.voids[0]!

  it('keeps the measured average and the metrics that need only it', () => {
    const a = v('avg')
    expect([a.flowAvailable, a.avgFlowAvailable]).toEqual([false, true])
    expect(a.metrics[M.urineFlowTime]).toEqual({ v: 20 })
    // real-shape active time is flow time / 0.91, so the proxy is about 0.09
    expect(a.metrics[M.urineIntermittency]!.v as number).toBeCloseTo(0.09, 2)
    expect(a.metrics[M.urineExitVelocityMean]!.v).not.toBeNull()
    expect(a.metrics[M.urineShapeFactor]!.v).toBeNull()
    expect(a.metrics[M.urineFitEligible]).toEqual({ v: 0 })
  })

  it('coverage counts the pair and the average separately', () => {
    expect([v('pair').avgFlowAvailable, v('comb').avgFlowAvailable]).toEqual([true, false])
    expect(ds.coverage.flowCoverage).toBeCloseTo(1 / 3, 12)
    expect(ds.coverage.avgFlowCoverage).toBeCloseTo(2 / 3, 12)
  })
})
