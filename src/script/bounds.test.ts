/**
 * What the compiler does when the numbers cannot be drawn as they stand, and how the
 * replay says so: a peak the curve family cannot reach (ssd-04), a void or a session
 * that would make the replay unbounded (ssd-07), a log too long for the bowl (ssd-11),
 * capped counts. Every such case adds a HUD item of kind 'modeled'.
 */
import { describe, expect, it } from 'vitest'
import { makeRng, urineSpeedCmS } from '../contracts/emission.ts'
import { M } from '../contracts/metric-ids.ts'
import { EXTRUSION_SPEED_CM_S, URETHRA_ALPHA, exitAreaMm2 } from '../contracts/models.ts'
import type { FlushScript, HudItem, StoolEvent, UrineEvent } from '../contracts/script.ts'
import { compile } from './compile.ts'
import {
  MAX_EVACUATIONS,
  MAX_PAPER_EVENTS,
  MAX_STOOL_EVENT_S,
  MAX_STOOL_LANE_S,
  MAX_STOOL_PIECE_CM,
  MAX_VOID_DRAWN_S,
} from './constants.ts'
import { FINE_SAMPLES_MIN, integrateCurve, peakMatches } from './flow.ts'
import { HUD_LOCAL } from './hud.ts'
import { longStoolPieces } from './stool.ts'
import { hostileSession, makeContext, makeSession, makeStool, makeVoid, randomSession } from './testing.ts'
import { drawnPeakMlS } from './urine.ts'
import { validateScript } from './validate.ts'

const ctx = makeContext()
const BODY_MASS_KG = ctx.settings.bodyMassKg

function hud(script: FlushScript, id: string): HudItem | undefined {
  return script.hud.find((h) => h.id === id)
}

function urineOf(script: FlushScript): UrineEvent {
  const ev = script.events.find((e): e is UrineEvent => e.kind === 'urine')
  if (!ev) throw new Error('no urine event')
  return ev
}

function stoolsOf(script: FlushScript): StoolEvent[] {
  return script.events.filter((e): e is StoolEvent => e.kind === 'stool')
}

/** [lo, hi] of a HUD band 'lo to hi'. */
function band(item: HudItem): [number, number] {
  const [lo, hi] = item.value.split(' to ').map(Number)
  return [lo!, hi!]
}

/** Peak exit speed the solver would launch at, m/s: the drawn peak through the script's exit area. */
function simulatedPeakExitMS(ev: UrineEvent): number {
  return urineSpeedCmS(drawnPeakMlS(ev), ev.exitAreaMm2) / 100
}

describe('measured peak flow (ssd-04)', () => {
  it('the drawn curve reaches the measured peak for strongly peaked voids, with no label needed', () => {
    for (const [qAvgMlS, qMaxMlS] of [
      [3, 25], // S = 0.12: was drawn with a peak of 12 mL/s
      [5, 25], // S = 0.20: was 20
      [3, 45], // S = 0.067
      [12, 20],
    ] as const) {
      const script = compile(
        makeSession({ durationS: 200, voids: [makeVoid({ volumeMl: 300, qAvgMlS, qMaxMlS, activeS: null })] }),
        ctx,
      )
      const ev = urineOf(script)
      expect(drawnPeakMlS(ev), `Qavg ${qAvgMlS}, Qmax ${qMaxMlS}`).toBeCloseTo(qMaxMlS, 6)
      expect(integrateCurve(ev.curve)).toBeCloseTo(300, 6)
      expect(ev.t1 - ev.t0).toBeCloseTo(300 / qAvgMlS, 9)
      expect(hud(script, HUD_LOCAL.urinePeakDrawn)).toBeUndefined()
      expect(hud(script, M.urineFlowMax)!.value).toBe(String(qMaxMlS))
      expect(validateScript(script)).toEqual([])
    }
  })

  it('reaches the measured peak in every lobe of a void with pauses', () => {
    const script = compile(
      makeSession({ durationS: 400, voids: [makeVoid({ volumeMl: 300, qAvgMlS: 3, qMaxMlS: 25, activeS: 170 })] }),
      ctx,
    )
    const ev = urineOf(script)
    expect(ev.t1 - ev.t0).toBeCloseTo(MAX_VOID_DRAWN_S, 9) // 170 s of active time, capped below
    expect(drawnPeakMlS(ev)).toBeCloseTo(25, 6)
    expect(integrateCurve(ev.curve)).toBeCloseTo(300, 6)
  })

  it('reaches the measured peak for a box-like void and for a single spurt, on a finer grid', () => {
    // Qavg = Qmax: a box. A sampled curve with zero end points overshoots it by 1 / (samples - 2).
    const boxy = compile(
      makeSession({ durationS: 200, voids: [makeVoid({ volumeMl: 300, qAvgMlS: 12, qMaxMlS: 12, activeS: null })] }),
      ctx,
    )
    expect(peakMatches(drawnPeakMlS(urineOf(boxy)), 12)).toBe(true)
    expect(urineOf(boxy).curve.length).toBeGreaterThanOrEqual(FINE_SAMPLES_MIN)
    expect(hud(boxy, HUD_LOCAL.urinePeakDrawn)).toBeUndefined()
    expect(integrateCurve(urineOf(boxy).curve)).toBeCloseTo(300, 6)
    expect(validateScript(boxy)).toEqual([])

    // a peak 50 times the average
    const spurt = compile(
      makeSession({ durationS: 400, voids: [makeVoid({ volumeMl: 100, qAvgMlS: 1, qMaxMlS: 50, activeS: null })] }),
      ctx,
    )
    expect(drawnPeakMlS(urineOf(spurt))).toBeCloseTo(50, 6)
    expect(integrateCurve(urineOf(spurt).curve)).toBeCloseTo(100, 6)
    expect(hud(spurt, HUD_LOCAL.urinePeakDrawn)).toBeUndefined()
    expect(validateScript(spurt)).toEqual([])

    // an ordinary void keeps the ordinary grid
    const ordinary = compile(makeSession({ durationS: 200, voids: [makeVoid({ activeS: null })] }), ctx)
    expect(urineOf(ordinary).curve).toHaveLength(81)
  })

  it('says so when the measured average and peak do not fit the curve family at all', () => {
    // a peak 200 times the average: narrower than even the fine grid can draw
    const spike = compile(
      makeSession({ durationS: 400, voids: [makeVoid({ volumeMl: 25, qAvgMlS: 0.25, qMaxMlS: 50, activeS: null })] }),
      ctx,
    )
    const item = hud(spike, HUD_LOCAL.urinePeakDrawn)!
    expect(item.kind).toBe('modeled')
    expect(item.unit).toBe('')
    expect(item.label).toBe('Peak flow drawn')
    expect(item.value).toBe('20 mL/s (the measured peak does not fit the measured average)')
    // the measured values stay on screen as measured; volume and flow time are still honoured
    expect(hud(spike, M.urineFlowMax)).toMatchObject({ value: '50', kind: 'measured' })
    expect(integrateCurve(urineOf(spike).curve)).toBeCloseTo(25, 6)
    expect(urineOf(spike).t1 - urineOf(spike).t0).toBeCloseTo(100, 9)
    expect(validateScript(spike)).toEqual([])
  })

  it('says so when the device flagged flow as available but average and peak contradict each other', () => {
    const script = compile(
      makeSession({ durationS: 200, voids: [makeVoid({ volumeMl: 300, qAvgMlS: 20, qMaxMlS: 12, activeS: null })] }),
      ctx,
    )
    expect(hud(script, HUD_LOCAL.flowCurve)).toMatchObject({
      value: 'default shape (delivered flow values are inconsistent)',
      kind: 'modeled',
    })
    expect(urineOf(script).flowMeasured).toBe(false)
    // a void that simply has no flow series keeps the plain wording
    const plain = compile(
      makeSession({ durationS: 200, voids: [makeVoid({ qAvgMlS: null, qMaxMlS: null, flowAvailable: false })] }),
      ctx,
    )
    expect(hud(plain, HUD_LOCAL.flowCurve)!.value).toBe('default shape')
  })

  it('the exit-speed band on the HUD always contains the peak exit speed the solver launches at', () => {
    const cases: [number, number][] = [
      [3, 25],
      [12, 20],
      [12, 12],
      [1, 50],
      [0.4, 40], // S = 0.01: outside even the fine grid, so the band follows the drawn peak
      [0.25, 50],
    ]
    for (const [qAvgMlS, qMaxMlS] of cases) {
      const script = compile(
        makeSession({ durationS: 900, voids: [makeVoid({ volumeMl: 100, qAvgMlS, qMaxMlS, activeS: null })] }),
        ctx,
      )
      const ev = urineOf(script)
      const [lo, hi] = band(hud(script, M.urineExitVelocityPeak)!)
      const simulated = simulatedPeakExitMS(ev)
      // formatBand keeps 3 significant digits
      expect(simulated, `Qavg ${qAvgMlS}, Qmax ${qMaxMlS}`).toBeGreaterThanOrEqual(lo * 0.995)
      expect(simulated, `Qavg ${qAvgMlS}, Qmax ${qMaxMlS}`).toBeLessThanOrEqual(hi * 1.005)
      // and the band is the model's: drawn peak through the exit area at both ends of alpha
      const drawn = drawnPeakMlS(ev)
      expect(lo).toBeCloseTo(drawn / exitAreaMm2(BODY_MASS_KG, URETHRA_ALPHA.hi), 1)
      expect(hi).toBeCloseTo(drawn / exitAreaMm2(BODY_MASS_KG, URETHRA_ALPHA.lo), 1)
    }
  })

  it('over 2000 generated sessions no flow-measured void launches outside its HUD band', () => {
    const rng = makeRng(0x55d04)
    let checked = 0
    let labelled = 0
    for (let i = 0; i < 2000; i++) {
      const session = randomSession(rng, i)
      const script = compile(session, ctx)
      const multi = session.voids.length > 1
      script.events.forEach((ev) => {
        if (ev.kind !== 'urine') return
        const v = session.voids.find((x) => x.index === ev.voidIndex)!
        if (!v.flowAvailable) return
        const suffix = multi ? ` (void ${session.voids.indexOf(v) + 1})` : ''
        const item = script.hud.find((h) => h.id === M.urineExitVelocityPeak && h.label.endsWith(`(modeled)${suffix}`))!
        const [lo, hi] = band(item)
        const simulated = simulatedPeakExitMS(ev)
        expect(simulated, session.id).toBeGreaterThanOrEqual(lo * 0.995)
        expect(simulated, session.id).toBeLessThanOrEqual(hi * 1.005)
        // the peak is either the measured one, or the replay says which peak it drew
        const drawnLabel = script.hud.some((h) => h.id === HUD_LOCAL.urinePeakDrawn && h.label === `Peak flow drawn${suffix}`)
        expect(drawnLabel, session.id).toBe(!peakMatches(drawnPeakMlS(ev), v.qMaxMlS!))
        if (drawnLabel) labelled++
        checked++
      })
    }
    expect(checked).toBeGreaterThan(1000)
    // The generator's shape factors go from 0.12 to 1. All of them are drawable, so no
    // void needs the label. (Before the fix 90 of 1792 launched outside their band.)
    expect(labelled).toBe(0)
  })
})

describe('bounded replay length (ssd-07)', () => {
  it('draws a void whose flow time is absurd within MAX_VOID_DRAWN_S, whole volume, and says so', () => {
    const cases = [
      makeVoid({ volumeMl: 300, qAvgMlS: 0.01, qMaxMlS: 20 }), // 30000 s of flow time
      makeVoid({ volumeMl: 1e7, qAvgMlS: null, qMaxMlS: null, activeS: null, flowAvailable: false }), // 833 000 s
      makeVoid({ volumeMl: 1e300, qAvgMlS: null, qMaxMlS: null, activeS: null, flowAvailable: false }),
      makeVoid({ volumeMl: 300, qAvgMlS: null, qMaxMlS: null, activeS: 1e9, flowAvailable: false }),
    ]
    for (const v of cases) {
      const script = compile(makeSession({ durationS: 60, voids: [v] }), ctx)
      expect(validateScript(script), String(v.volumeMl)).toEqual([])
      const ev = urineOf(script)
      expect(ev.t1 - ev.t0).toBeCloseTo(MAX_VOID_DRAWN_S, 9)
      expect(script.durationS).toBeLessThan(MAX_VOID_DRAWN_S + 20)
      expect(Math.abs(integrateCurve(ev.curve) / v.volumeMl! - 1)).toBeLessThan(1e-9)
      expect(hud(script, HUD_LOCAL.urineReplayLength)).toMatchObject({
        label: 'Replay length',
        value: 'shortened to 2 min (flow drawn faster than measured)',
        kind: 'modeled',
        unit: '',
      })
      // drawn faster than measured, so the event no longer claims the device's flow
      expect(ev.flowMeasured).toBe(false)
      expect(JSON.parse(JSON.stringify(script))).toEqual(script)
    }
  })

  it('keeps the measured numbers on screen and the exit-speed band on the drawn stream when a void is capped', () => {
    const script = compile(
      makeSession({ durationS: 60, voids: [makeVoid({ volumeMl: 600, qAvgMlS: 1, qMaxMlS: 2, activeS: null })] }),
      ctx,
    )
    const ev = urineOf(script)
    expect(hud(script, M.urineFlowAvg)).toMatchObject({ value: '1', kind: 'measured' })
    expect(hud(script, M.urineFlowMax)).toMatchObject({ value: '2', kind: 'measured' })
    expect(hud(script, M.urineFlowTime)!.value).toBe('600')
    // 600 mL in 120 s: drawn at 5 mL/s average, 10 mL/s peak (same shape factor)
    expect(drawnPeakMlS(ev)).toBeCloseTo(10, 6)
    const [lo, hi] = band(hud(script, M.urineExitVelocityPeak)!)
    expect(simulatedPeakExitMS(ev)).toBeGreaterThan(lo * 0.995)
    expect(simulatedPeakExitMS(ev)).toBeLessThan(hi * 1.005)
    // one label for the cap; no second one for the peak it implies
    expect(hud(script, HUD_LOCAL.urinePeakDrawn)).toBeUndefined()
  })

  it('shortens pauses, not the flow, when only the active time is too long', () => {
    const script = compile(
      makeSession({ durationS: 2000, voids: [makeVoid({ volumeMl: 300, qAvgMlS: 10, qMaxMlS: 18, activeS: 1500 })] }),
      ctx,
    )
    const ev = urineOf(script)
    expect(ev.t1 - ev.t0).toBeCloseTo(MAX_VOID_DRAWN_S, 9)
    expect(drawnPeakMlS(ev)).toBeCloseTo(18, 6)
    expect(ev.flowMeasured).toBe(true)
    expect(hud(script, HUD_LOCAL.urineReplayLength)!.value).toBe('pauses shortened to fit 2 min')
    expect(validateScript(script)).toEqual([])
  })

  it('does not touch voids of ordinary length', () => {
    const script = compile(
      makeSession({ durationS: 300, voids: [makeVoid({ volumeMl: 700, qAvgMlS: 7, qMaxMlS: 12, activeS: 100 })] }),
      ctx,
    )
    expect(urineOf(script).t1 - urineOf(script).t0).toBeCloseTo(100, 9)
    expect(hud(script, HUD_LOCAL.urineReplayLength)).toBeUndefined()
  })

  it('gives many evacuations an equal share of MAX_STOOL_LANE_S and caps their number, with labels', () => {
    const script = compile(
      makeSession({
        durationS: 5000,
        stool: makeStool({ bristol: 1, diameter: 'small', volume: 'large', evacuations: 500, timeToFirstS: null, activeEvacuationS: null, tpWads: 5000 }),
      }),
      ctx,
    )
    expect(validateScript(script)).toEqual([])
    const stools = stoolsOf(script)
    expect(stools).toHaveLength(MAX_EVACUATIONS)
    const total = stools.reduce((sum, e) => sum + (e.t1 - e.t0), 0)
    expect(total).toBeLessThanOrEqual(MAX_STOOL_LANE_S + 1e-6)
    for (const e of stools) expect(e.t1 - e.t0).toBeLessThanOrEqual(MAX_STOOL_EVENT_S + 1e-9)
    expect(hud(script, HUD_LOCAL.stoolEvacuationsDrawn)).toMatchObject({
      value: `${MAX_EVACUATIONS} (count capped for the replay)`,
      kind: 'modeled',
    })
    // the measured count stays on screen as delivered
    expect(hud(script, M.stoolEvacuations)!.value).toBe('500')
    expect(script.events.filter((e) => e.kind === 'paper')).toHaveLength(MAX_PAPER_EVENTS)
    expect(hud(script, HUD_LOCAL.stoolPaperDrawn)!.value).toBe(`${MAX_PAPER_EVENTS} (count capped for the replay)`)
    // extruded faster than the band for Bristol 1 to fit: said out loud
    expect(stools[0]!.extrusionSpeedCmS).toBeGreaterThan(EXTRUSION_SPEED_CM_S[1]!.hi)
    expect(hud(script, HUD_LOCAL.stoolReplaySpeed)).toMatchObject({
      value: 'faster than the modeled band (shortened to fit the replay)',
      kind: 'modeled',
    })
  })

  it('four evacuations or fewer are not affected by the lane budget, and ordinary sessions get no cap labels', () => {
    const script = compile(
      makeSession({
        durationS: 900,
        stool: makeStool({ bristol: 2, diameter: 'medium', volume: 'large', evacuations: 4, timeToFirstS: null, activeEvacuationS: null }),
      }),
      ctx,
    )
    // 250 g / 1.07 / (pi 2.75^2 / 4) / 4 = 9.8 cm each at 0.6 cm/s: 16.4 s, uncapped
    for (const e of stoolsOf(script)) expect(e.extrusionSpeedCmS).toBe(EXTRUSION_SPEED_CM_S[2]!.mid)
    for (const id of [HUD_LOCAL.stoolEvacuationsDrawn, HUD_LOCAL.stoolPaperDrawn, HUD_LOCAL.stoolReplaySpeed, HUD_LOCAL.stoolPieces]) {
      expect(hud(script, id), id).toBeUndefined()
    }
  })

  it('no hostile session compiles to more than a few minutes of replay', () => {
    const rng = makeRng(0xbad_da7a)
    let longest = 0
    for (let i = 0; i < 2000; i++) {
      const session = hostileSession(rng, i)
      const script = compile(session, ctx)
      longest = Math.max(longest, script.durationS)
      const voids = script.events.filter((e) => e.kind === 'urine' || (e.kind === 'caption' && e.text.includes('volume not measured'))).length
      // intro + per void (cap + wait) + evacuations (lane + a wait each) + wrap-up + tail
      const bound = 1 + voids * (MAX_VOID_DRAWN_S + 3) + (MAX_STOOL_LANE_S + 3 * (MAX_EVACUATIONS + 1)) + 9 + 7
      expect(script.durationS, session.id).toBeLessThanOrEqual(bound)
    }
    // was 17 317 006 s for the worst of these sessions
    expect(longest).toBeLessThan(3 * (MAX_VOID_DRAWN_S + 3) + MAX_STOOL_LANE_S + 3 * (MAX_EVACUATIONS + 1) + 17 + 1e-6)
  })
})

describe('long logs (ssd-11)', () => {
  it('longStoolPieces cuts a log or lumpy stool into equal pieces of at most MAX_STOOL_PIECE_CM', () => {
    expect(longStoolPieces('log', 18.9)).toBe(1)
    expect(longStoolPieces('log', MAX_STOOL_PIECE_CM)).toBe(1)
    expect(longStoolPieces('log', MAX_STOOL_PIECE_CM + 0.01)).toBe(2)
    expect(MAX_STOOL_PIECE_CM).toBe(20)
    expect(longStoolPieces('lumpy', 148.9)).toBe(8)
    expect(longStoolPieces('log', 132.2)).toBe(7)
    expect(longStoolPieces('log', 40)).toBe(2)
    // presets that are separate bodies by nature, and liquid, are not this rule's business
    for (const preset of ['pellets', 'soft-blobs', 'mushy', 'liquid']) expect(longStoolPieces(preset, 500)).toBe(1)
    expect(longStoolPieces('log', Number.NaN)).toBe(1)
  })

  it('the HUD says when a long modeled log is drawn in pieces, and how many', () => {
    const long = compile(
      makeSession({
        durationS: 300,
        stool: makeStool({ bristol: 3, diameter: 'small', volume: 'large', buoyancy: 'floating', evacuations: 1, activeEvacuationS: 0, tpWads: 0 }),
      }),
      ctx,
    )
    const [ev] = stoolsOf(long)
    expect(ev!.lengthCm).toBeCloseTo(148.9, 1) // the modeled length is kept, and drawn in full
    expect(ev!.pieces).toBe(1) // contract: only pellets carry a piece count
    expect(hud(long, HUD_LOCAL.stoolPieces)).toMatchObject({
      label: 'Long stool',
      value: 'drawn in 8 pieces (modeled length is over 20 cm)',
      kind: 'modeled',
      unit: '',
    })
    // 149 cm in the 20 s cap is 7.4 cm/s, above the 1 to 3 cm/s band on the HUD: labelled too
    expect(ev!.extrusionSpeedCmS).toBeGreaterThan(EXTRUSION_SPEED_CM_S[3]!.hi)
    expect(hud(long, HUD_LOCAL.stoolReplaySpeed)!.kind).toBe('modeled')

    const ordinary = compile(makeSession({ durationS: 300, stool: makeStool({ bristol: 4 }) }), ctx)
    expect(hud(ordinary, HUD_LOCAL.stoolPieces)).toBeUndefined()
    expect(hud(ordinary, HUD_LOCAL.stoolReplaySpeed)).toBeUndefined()
  })
})
