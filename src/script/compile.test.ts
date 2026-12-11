import { describe, expect, it } from 'vitest'
import type {
  CaptionEvent,
  FlushScript,
  PaperEvent,
  ScriptEvent,
  StoolEvent,
  UrineEvent,
} from '../contracts/script.ts'
import { fnv1a32, realTimeAt, sampleCurve } from '../contracts/emission.ts'
import {
  DEFAULT_BRISTOL,
  DEFAULT_SHAPE_FACTOR,
  DEFAULT_URINE_HEX,
  EXTRUSION_SPEED_CM_S,
  STOOL_DENSITY,
  STOOL_DIAMETER_CM,
  STOOL_MASS_G,
  exitAreaMm2,
} from '../contracts/models.ts'
import { M } from '../contracts/metric-ids.ts'
import { compile, realDurationOf, resolvePosture } from './compile.ts'
import {
  CAPTION_STREAM_MODELED,
  CAPTION_VOLUME_NOT_MEASURED,
  DEFAULT_MODELED_FLOW_TIME_S,
  DEFAULT_QAVG_ML_S,
  DISCLAIMER,
  EXPECTED_ACTIVE_FLOW_RATIO,
  FLUSH_S,
  INTRO_S,
  MAX_FLUSH_S,
  MAX_IDLE_SIM_S,
  MAX_STOOL_EVENT_S,
  MIN_FLUSH_S,
  OUTRO_S,
} from './constants.ts'
import { FIXTURE_CONTEXT, FIXTURE_SCRIPTS, FIXTURE_SESSIONS } from './fixtures.ts'
import { integrateCurve } from './flow.ts'
import { flushWindowTicks } from './tail.ts'
import { TEST_START, makeContext, makeSession, makeStool, makeVoid } from './testing.ts'
import { planVoid } from './urine.ts'
import { validateScript } from './validate.ts'

const ctx = makeContext()

function ofKind<K extends ScriptEvent['kind']>(
  script: FlushScript,
  kind: K,
): Extract<ScriptEvent, { kind: K }>[] {
  return script.events.filter((e): e is Extract<ScriptEvent, { kind: K }> => e.kind === kind)
}

function startOf(ev: ScriptEvent): number {
  return ev.kind === 'paper' || ev.kind === 'flush' ? ev.t : ev.t0
}

function hudValue(script: FlushScript, id: string): string | undefined {
  return script.hud.find((h) => h.id === id)?.value
}

function captionTexts(script: FlushScript): string[] {
  return ofKind(script, 'caption').map((c: CaptionEvent) => c.text)
}

/** Real seconds that pass between two sim times. */
function realSpan(script: FlushScript, t0: number, t1: number): number {
  return realTimeAt(script, t1) - realTimeAt(script, t0)
}

describe('fixtures', () => {
  it('compile to valid scripts', () => {
    expect(FIXTURE_SCRIPTS).toHaveLength(3)
    for (const script of FIXTURE_SCRIPTS) expect(validateScript(script)).toEqual([])
  })

  it('FIXTURE_SCRIPTS is compile() over FIXTURE_SESSIONS', () => {
    FIXTURE_SESSIONS.forEach((session, i) => {
      expect(compile(session, FIXTURE_CONTEXT)).toEqual(FIXTURE_SCRIPTS[i])
    })
  })

  it('1: standing void with measured flow, 420 mL over 30 s', () => {
    const script = FIXTURE_SCRIPTS[0]!
    expect(script.posture).toBe('standing')
    const [urine] = ofKind(script, 'urine')
    expect(ofKind(script, 'urine')).toHaveLength(1)
    expect(ofKind(script, 'stool')).toHaveLength(0)
    expect(ofKind(script, 'paper')).toHaveLength(0)
    expect(urine!.volumeMl).toBe(420)
    expect(urine!.flowMeasured).toBe(true)
    expect(urine!.colorMeasured).toBe(true)
    expect(urine!.t1 - urine!.t0).toBeCloseTo(30, 9)
    expect(integrateCurve(urine!.curve)).toBeCloseTo(420, 6)
    expect(Math.max(...urine!.curve.map((p) => p.q))).toBeCloseTo(22.4, 6)
  })

  it('2: seated combined session, a modeled stream without volume, then two Bristol 4 evacuations and 3 wads', () => {
    const script = FIXTURE_SCRIPTS[1]!
    expect(script.posture).toBe('seated')
    // F1: the device reports no volume or flow for a urination in a visit with stool, so the
    // stream is modeled (owner decision 2026-12-11; it used to be a caption only): the
    // default flow over the measured 21.5 s active time less the usual overhead, with the
    // measured colour. This fixture used to carry a 260 mL volume, a shape the real account
    // never produces.
    const [stream] = ofKind(script, 'urine')
    expect(ofKind(script, 'urine')).toHaveLength(1)
    expect(stream).toMatchObject({
      volumeMeasured: false,
      flowMeasured: false,
      avgFlowSource: 'default',
      peakFlowSource: 'modeled',
      colorMeasured: true,
      colorHex: '#d9bf4f',
    })
    const flowS = 21.5 / EXPECTED_ACTIVE_FLOW_RATIO
    expect(stream!.t1 - stream!.t0).toBeCloseTo(flowS, 9)
    expect(stream!.volumeMl).toBeCloseTo(DEFAULT_QAVG_ML_S * flowS, 9)
    const urine = ofKind(script, 'caption').find((c) => c.text.startsWith('Urination detected'))
    expect(urine!.text).toBe(CAPTION_STREAM_MODELED)
    expect(urine!.text).toBe('Urination detected; volume and flow not measured, stream modeled')
    expect([urine!.t0, urine!.t1]).toEqual([stream!.t0, stream!.t1])
    expect(captionTexts(script)).not.toContain(CAPTION_VOLUME_NOT_MEASURED)

    const stools = ofKind(script, 'stool')
    expect(stools.map((s) => s.evacuationIndex)).toEqual([0, 1])
    for (const s of stools) {
      expect(s).toMatchObject({ bristol: 4, preset: 'log', bristolAssumed: false, sizeAssumed: false, pieces: 1 })
      expect(s.pieceDensity).toEqual([STOOL_DENSITY.sinking])
      expect(s.extrusionSpeedCmS).toBe(EXTRUSION_SPEED_CM_S[4]!.mid)
    }
    // Measured timing: first at 48 s, last at 48 + 36 s of real time.
    expect(realTimeAt(script, stools[0]!.t0)).toBeCloseTo(48, 9)
    expect(realTimeAt(script, stools[1]!.t0)).toBeCloseTo(84, 9)
    expect(urine!.t1).toBeLessThanOrEqual(stools[0]!.t0)
    expect(ofKind(script, 'paper')).toHaveLength(3)
  })

  it('3: Bristol 1 pellets, small and floating, after a long compressed wait', () => {
    const script = FIXTURE_SCRIPTS[2]!
    const [stool] = ofKind(script, 'stool')
    expect(ofKind(script, 'urine')).toHaveLength(0)
    expect(stool!.preset).toBe('pellets')
    expect(stool!.pieces).toBeGreaterThanOrEqual(3)
    expect(stool!.pieceDensity.every((d) => d === STOOL_DENSITY.floating)).toBe(true)
    expect(realTimeAt(script, stool!.t0)).toBeCloseTo(312, 9)
    expect(stool!.t0).toBeCloseTo(INTRO_S + MAX_IDLE_SIM_S, 9)
    expect(captionTexts(script)).toContain('Waiting 5 min 12 s (time compressed)')
    expect(script.durationS).toBeLessThan(60)
  })

  it('stay under about a minute of replay', () => {
    for (const script of FIXTURE_SCRIPTS) expect(script.durationS).toBeLessThan(60)
  })
})

describe('script header', () => {
  const script = compile(makeSession({ id: 'abc-123', voids: [makeVoid()] }), makeContext({ dropHeightCm: 14 }))

  it('carries version, session id, seed, drop height, disclaimer and the demo flag', () => {
    expect(script.version).toBe(1)
    expect(script.sessionId).toBe('abc-123')
    expect(script.seed).toBe(fnv1a32('abc-123'))
    expect(script.dropHeightCm).toBe(14)
    expect(script.disclaimer).toBe(
      'Reconstruction from summary values, not a recording. Unofficial; not affiliated with Throne Science, OpenTelemetry, the CNCF or the Linux Foundation.',
    )
    expect(script.disclaimer).toBe(DISCLAIMER)
    expect(script.demo).toBe(true)
    expect(compile(makeSession(), { ...ctx, demo: false }).demo).toBe(false)
  })

  it('uses the vendor total session time when present, else end minus start', () => {
    expect(realDurationOf({ totalSessionS: 140, durationS: 150 })).toBe(140)
    expect(realDurationOf({ totalSessionS: null, durationS: 150 })).toBe(150)
    expect(compile(makeSession({ durationS: 150, totalSessionS: 140 }), ctx).realDurationS).toBe(140)
    expect(compile(makeSession({ durationS: 150 }), ctx).realDurationS).toBe(150)
  })
})

describe('posture', () => {
  const flowVoid = makeVoid({ flowAvailable: true })
  const noFlowVoid = makeVoid({ flowAvailable: false, qAvgMlS: null, qMaxMlS: null })

  it('explicit settings win over the data', () => {
    const combined = makeSession({ voids: [flowVoid], stool: makeStool() })
    expect(compile(combined, makeContext({ posture: 'standing' })).posture).toBe('standing')
    const standing = makeSession({ voids: [flowVoid] })
    expect(compile(standing, makeContext({ posture: 'seated' })).posture).toBe('seated')
  })

  it("'auto' is seated when the session has stool", () => {
    expect(compile(makeSession({ voids: [flowVoid], stool: makeStool() }), ctx).posture).toBe('seated')
    expect(resolvePosture({ hasStool: true, stool: null, voids: [flowVoid] }, 'auto')).toBe('seated')
  })

  it("'auto' is standing when there is no stool and any void has flow", () => {
    expect(compile(makeSession({ voids: [noFlowVoid, { ...flowVoid, index: 1 }] }), ctx).posture).toBe('standing')
  })

  it("'auto' is seated when there is no stool and no void has flow", () => {
    expect(compile(makeSession({ voids: [noFlowVoid] }), ctx).posture).toBe('seated')
    expect(compile(makeSession(), ctx).posture).toBe('seated')
  })

  it('an unknown setting behaves like auto', () => {
    const settings = { ...ctx.settings, posture: 'hovering' as unknown as 'auto' }
    expect(compile(makeSession({ voids: [flowVoid] }), { ...ctx, settings }).posture).toBe('standing')
  })
})

describe('urine', () => {
  it('integrates to the measured volume within 1% for single and multi-lobe voids', () => {
    const cases = [
      makeVoid({ volumeMl: 420, qAvgMlS: 14, qMaxMlS: 22.4, activeS: 31 }),
      makeVoid({ volumeMl: 300, qAvgMlS: 10, qMaxMlS: 18, activeS: 40 }),
      makeVoid({ volumeMl: 300, qAvgMlS: 10, qMaxMlS: 18, activeS: 55 }),
      makeVoid({ volumeMl: 35, qAvgMlS: 4, qMaxMlS: 30, activeS: null }),
      makeVoid({ volumeMl: 650, qAvgMlS: null, qMaxMlS: null, activeS: 44, flowAvailable: false }),
      makeVoid({ volumeMl: 180, qAvgMlS: null, qMaxMlS: null, activeS: null, flowAvailable: false }),
    ]
    for (const v of cases) {
      const script = compile(makeSession({ voids: [v], durationS: 200 }), ctx)
      const [urine] = ofKind(script, 'urine')
      expect(Math.abs(integrateCurve(urine!.curve) - v.volumeMl!) / v.volumeMl!).toBeLessThan(0.01)
      expect(validateScript(script)).toEqual([])
    }
  })

  it('lasts exactly T = V / Qavg when the active time agrees with the flow time', () => {
    const v = makeVoid({ volumeMl: 300, qAvgMlS: 10, qMaxMlS: 18, activeS: 32 })
    const [urine] = ofKind(compile(makeSession({ voids: [v] }), ctx), 'urine')
    expect(urine!.t1 - urine!.t0).toBeCloseTo(30, 9)
  })

  it('splits into two lobes with a gap only beyond the expected active time, and draws only the excess', () => {
    // T = 30 s; the device's usual overhead makes the expected active time 30 / 0.91.
    // 40 s is above 1.15 x that, so two lobes; the gap is 40 - 30 / 0.91, never 40 - 30.
    const v = makeVoid({ volumeMl: 300, qAvgMlS: 10, qMaxMlS: 18, activeS: 40 })
    const [urine] = ofKind(compile(makeSession({ voids: [v] }), ctx), 'urine')
    const gapS = 40 - 30 / 0.91
    expect(urine!.t1 - urine!.t0).toBeCloseTo(30 + gapS, 9)
    // 60% of the flow time, then the gap, then the remaining 40%.
    const pauseStart = urine!.t0 + 18
    const pauseEnd = pauseStart + gapS
    expect(sampleCurve(urine!.curve, pauseStart - 3)).toBeGreaterThan(0)
    expect(sampleCurve(urine!.curve, pauseStart + 0.01)).toBe(0)
    expect(sampleCurve(urine!.curve, (pauseStart + pauseEnd) / 2)).toBe(0)
    expect(sampleCurve(urine!.curve, pauseEnd - 0.01)).toBe(0)
    expect(sampleCurve(urine!.curve, pauseEnd + 3)).toBeGreaterThan(0)
    expect(integrateCurve(urine!.curve)).toBeCloseTo(300, 6)
    // Lobe volumes are proportional to lobe durations.
    const firstLobe = urine!.curve.filter((p) => p.t <= pauseStart + 1e-9)
    expect(integrateCurve(firstLobe)).toBeCloseTo(180, 6)
  })

  it('splits into three lobes above 1.6 x the expected active time', () => {
    const v = makeVoid({ volumeMl: 300, qAvgMlS: 10, qMaxMlS: 18, activeS: 60 })
    const [urine] = ofKind(compile(makeSession({ voids: [v] }), ctx), 'urine')
    // Two equal gaps share the excess over the expected active time 30 / 0.91.
    const gapS = (60 - 30 / 0.91) / 2
    expect(urine!.t1 - urine!.t0).toBeCloseTo(30 + 2 * gapS, 9)
    // Lobes of 15, 9 and 6 s.
    const zeroRuns = [urine!.t0 + 15 + gapS / 2, urine!.t0 + 15 + gapS + 9 + gapS / 2]
    for (const t of zeroRuns) expect(sampleCurve(urine!.curve, t)).toBe(0)
    for (const t of [urine!.t0 + 5, urine!.t0 + 15 + gapS + 4.5, urine!.t1 - 3]) {
      expect(sampleCurve(urine!.curve, t)).toBeGreaterThan(0)
    }
    expect(integrateCurve(urine!.curve)).toBeCloseTo(300, 6)
    // The measured peak is reached in every lobe.
    expect(Math.max(...urine!.curve.map((p) => p.q))).toBeCloseTo(18, 4)
  })

  it("never draws the device's usual onset and tail time as a gap (H4, F4)", () => {
    // V 300, Qavg 15, Qmax 25: T = 20 s, expected active time 20 / 0.91 = 21.98 s
    const at = (activeS: number) =>
      ofKind(compile(makeSession({ voids: [makeVoid({ volumeMl: 300, qAvgMlS: 15, qMaxMlS: 25, activeS })] }), ctx), 'urine')[0]!
    // the real median ratio (0.91) and the IQR (0.87 .. 0.94) all draw one lobe of T
    for (const activeS of [20 / 0.94, 20 / 0.91, 22.2, 20 / 0.87, 23]) {
      const ev = at(activeS)
      expect(ev.t1 - ev.t0, String(activeS)).toBeCloseTo(20, 9)
      expect(planVoid(makeVoid({ volumeMl: 300, qAvgMlS: 15, qMaxMlS: 25, activeS }))).toMatchObject({ pauseS: 0, lobeDurationsS: [20] })
    }
    // beyond the margin only the excess is a gap
    const p30 = planVoid(makeVoid({ volumeMl: 300, qAvgMlS: 15, qMaxMlS: 25, activeS: 30 }))
    expect(p30.kind === 'void' && p30.lobeDurationsS.length).toBe(2)
    expect(p30.kind === 'void' && p30.pauseS).toBeCloseTo(30 - 20 / 0.91, 9)
    const p75 = planVoid(makeVoid({ volumeMl: 300, qAvgMlS: 15, qMaxMlS: 25, activeS: 20 / 0.75 }))
    expect(p75.kind === 'void' && p75.lobeDurationsS.length).toBe(2)
    expect(p75.kind === 'void' && p75.pauseS).toBeCloseTo(20 / 0.75 - 20 / 0.91, 9)
  })

  it('draws one continuous lobe when the pauses would not fit inside the session', () => {
    const v = makeVoid({ volumeMl: 300, qAvgMlS: 10, qMaxMlS: 18, activeS: 50 })
    const script = compile(makeSession({ voids: [v], durationS: 35 }), ctx)
    const [urine] = ofKind(script, 'urine')
    expect(urine!.t1 - urine!.t0).toBeCloseTo(30, 9)
    expect(validateScript(script)).toEqual([])
  })

  it('without a flow series uses V / activeS and the default shape, and says so', () => {
    const v = makeVoid({ volumeMl: 240, qAvgMlS: null, qMaxMlS: null, activeS: 20, flowAvailable: false })
    const script = compile(makeSession({ voids: [v] }), ctx)
    const [urine] = ofKind(script, 'urine')
    expect(urine!.flowMeasured).toBe(false)
    expect(urine!.t1 - urine!.t0).toBeCloseTo(20, 9)
    expect(Math.max(...urine!.curve.map((p) => p.q))).toBeCloseTo(12 / DEFAULT_SHAPE_FACTOR, 4)
    expect(hudValue(script, M.urineFlowMax)).toBe('not measured')
    expect(hudValue(script, 'hud.urine.flow_curve')).toBe('default shape')
  })

  it('without flow or active time falls back to 12 mL/s', () => {
    const v = makeVoid({ volumeMl: 240, qAvgMlS: null, qMaxMlS: null, activeS: null, flowAvailable: false })
    const [urine] = ofKind(compile(makeSession({ voids: [v] }), ctx), 'urine')
    expect(urine!.t1 - urine!.t0).toBeCloseTo(20, 9)
  })

  it('does not trust flowAvailable when the flow values contradict it', () => {
    const v = makeVoid({ volumeMl: 240, qAvgMlS: 20, qMaxMlS: 10, activeS: 24, flowAvailable: true })
    const [urine] = ofKind(compile(makeSession({ voids: [v] }), ctx), 'urine')
    expect(urine!.flowMeasured).toBe(false)
    expect(urine!.t1 - urine!.t0).toBeCloseTo(24, 9)
  })

  it('a void without a volume is drawn as a modeled stream with its caption and a text-only HUD volume', () => {
    // Owner decision 2026-12-11: this used to compile to a caption only.
    const v = makeVoid({ volumeMl: null, qAvgMlS: null, qMaxMlS: null, flowAvailable: false, activeS: null })
    const script = compile(makeSession({ voids: [v] }), ctx)
    const [stream] = ofKind(script, 'urine')
    expect(ofKind(script, 'urine')).toHaveLength(1)
    expect(stream).toMatchObject({ volumeMeasured: false, flowMeasured: false, avgFlowSource: 'default', peakFlowSource: 'modeled' })
    expect(stream!.t1 - stream!.t0).toBeCloseTo(DEFAULT_MODELED_FLOW_TIME_S, 9)
    expect(integrateCurve(stream!.curve)).toBeCloseTo(DEFAULT_QAVG_ML_S * DEFAULT_MODELED_FLOW_TIME_S, 6)
    expect(captionTexts(script)).toContain(CAPTION_STREAM_MODELED)
    expect(captionTexts(script)).not.toContain(CAPTION_VOLUME_NOT_MEASURED)
    const item = script.hud.find((h) => h.id === M.urineVolume)
    expect(item).toMatchObject({ value: 'not measured (stream modeled)', unit: '', kind: 'derived' })
    // the modeled volume is never printed anywhere on the HUD
    expect(script.hud.some((h) => h.value.includes(String(DEFAULT_QAVG_ML_S * DEFAULT_MODELED_FLOW_TIME_S)))).toBe(false)
    expect(validateScript(script)).toEqual([])
    // Zero volume is not a measured void either: it is drawn modeled too.
    const zero = ofKind(compile(makeSession({ voids: [makeVoid({ volumeMl: 0 })] }), ctx), 'urine')
    expect(zero).toHaveLength(1)
    expect(zero[0]!.volumeMeasured).toBe(false)
    // a measured void's event leaves the field out (absent means measured)
    expect(ofKind(compile(makeSession({ voids: [makeVoid()] }), ctx), 'urine')[0]).not.toHaveProperty('volumeMeasured')
  })

  it('keeps the caption-only fallback for values no finite curve can carry', () => {
    // a measured volume so small that its flow time underflows to 0
    const v = makeVoid({ volumeMl: 1e-320, qAvgMlS: 1e300, qMaxMlS: 1e305, flowAvailable: true })
    expect(planVoid(v).kind).toBe('unmeasured')
    const script = compile(makeSession({ voids: [v] }), ctx)
    expect(ofKind(script, 'urine')).toHaveLength(0)
    expect(captionTexts(script)).toContain('Urination detected, volume not measured')
    expect(captionTexts(script)).toContain(CAPTION_VOLUME_NOT_MEASURED)
    expect(captionTexts(script)).not.toContain(CAPTION_STREAM_MODELED)
    expect(script.hud.find((h) => h.id === M.urineVolume)).toMatchObject({ value: 'not measured', unit: '' })
    expect(validateScript(script)).toEqual([])
  })

  it('takes the colour from the void, or the default when there is none', () => {
    const measured = ofKind(compile(makeSession({ voids: [makeVoid({ colorHex: '#D4B13C' })] }), ctx), 'urine')[0]!
    expect(measured).toMatchObject({ colorHex: '#d4b13c', colorMeasured: true })
    for (const colorHex of [null, 'yellow', '#abc']) {
      const script = compile(makeSession({ voids: [makeVoid({ colorHex })] }), ctx)
      expect(ofKind(script, 'urine')[0]).toMatchObject({ colorHex: DEFAULT_URINE_HEX, colorMeasured: false })
      expect(hudValue(script, 'hud.urine.color')).toBe('not measured (default shown)')
    }
  })

  it('models the exit area from the body mass in settings', () => {
    const session = makeSession({ voids: [makeVoid()] })
    expect(ofKind(compile(session, makeContext({ bodyMassKg: 62 })), 'urine')[0]!.exitAreaMm2).toBe(exitAreaMm2(62))
    // A nonsensical body mass falls back to the default instead of a zero area.
    expect(ofKind(compile(session, makeContext({ bodyMassKg: 0 })), 'urine')[0]!.exitAreaMm2).toBe(exitAreaMm2(80))
  })

  it('emits an envelope sampled at the curve points that brackets the curve', () => {
    const v = makeVoid({ volumeMl: 300, qAvgMlS: 10, qMaxMlS: 18, activeS: 50 })
    const [urine] = ofKind(compile(makeSession({ voids: [v] }), ctx), 'urine')
    const { lo, hi } = urine!.envelope!
    expect(lo).toHaveLength(urine!.curve.length)
    urine!.curve.forEach((p, i) => {
      expect(lo[i]!.t).toBe(p.t)
      expect(hi[i]!.t).toBe(p.t)
      expect(lo[i]!.q).toBeLessThanOrEqual(p.q)
      expect(hi[i]!.q).toBeGreaterThanOrEqual(p.q)
    })
  })

  it('plays several voids one after another, in index order', () => {
    const voids = [
      makeVoid({ index: 1, volumeMl: 120, qAvgMlS: 8, qMaxMlS: 12, activeS: 15 }),
      makeVoid({ index: 0, volumeMl: 300, qAvgMlS: 10, qMaxMlS: 18, activeS: 30 }),
    ]
    const script = compile(makeSession({ voids }), ctx)
    const urine = ofKind(script, 'urine')
    expect(urine.map((u) => u.voidIndex)).toEqual([0, 1])
    expect(urine[1]!.t0).toBeGreaterThan(urine[0]!.t1)
    expect(script.hud.filter((h) => h.id === M.urineVolume).map((h) => h.label)).toEqual([
      'Void volume (void 1)',
      'Void volume (void 2)',
    ])
    expect(validateScript(script)).toEqual([])
  })

  it('starts a void at its own timestamp when it has one', () => {
    const t = new Date(Date.parse(TEST_START) + 70_000).toISOString()
    const script = compile(makeSession({ voids: [makeVoid({ t })], durationS: 200 }), ctx)
    const [urine] = ofKind(script, 'urine')
    expect(realTimeAt(script, urine!.t0)).toBeCloseTo(70, 9)
    expect(captionTexts(script)).toContain('Waiting 1 min 10 s (time compressed)')
  })
})

describe('stool', () => {
  it('emits one event per evacuation, or one when the count is missing', () => {
    const count = (evacuations: number | null): number =>
      ofKind(compile(makeSession({ stool: makeStool({ evacuations, activeEvacuationS: 40 }) }), ctx), 'stool').length
    expect(count(3)).toBe(3)
    expect(count(1)).toBe(1)
    expect(count(0)).toBe(1)
    expect(count(null)).toBe(1)
  })

  it('emits no stool event when the session has no stool record', () => {
    const script = compile(makeSession({ voids: [makeVoid()] }), ctx)
    expect(ofKind(script, 'stool')).toHaveLength(0)
    expect(ofKind(script, 'paper')).toHaveLength(0)
  })

  it('a null Bristol is drawn as the default type and flagged as assumed', () => {
    const script = compile(makeSession({ stool: makeStool({ bristol: null }) }), ctx)
    const [stool] = ofKind(script, 'stool')
    expect(stool).toMatchObject({ bristol: DEFAULT_BRISTOL, bristolAssumed: true, preset: 'log' })
    const item = script.hud.find((h) => h.id === M.stoolBristol)
    expect(item).toMatchObject({ value: 'unknown (drawn as type 4)', kind: 'modeled' })
    // An out-of-range type is unknown too.
    expect(ofKind(compile(makeSession({ stool: makeStool({ bristol: 9 }) }), ctx), 'stool')[0]!.bristolAssumed).toBe(true)
    expect(ofKind(compile(makeSession({ stool: makeStool({ bristol: 6 }) }), ctx), 'stool')[0]).toMatchObject({
      bristol: 6,
      bristolAssumed: false,
      preset: 'mushy',
    })
  })

  it("missing size classes are drawn as 'medium' and flagged as assumed", () => {
    const script = compile(makeSession({ stool: makeStool({ diameter: null }) }), ctx)
    const [stool] = ofKind(script, 'stool')
    expect(stool!.sizeAssumed).toBe(true)
    expect(stool!.diameterCm).toBe(STOOL_DIAMETER_CM.medium.mid)
    expect(script.hud.find((h) => h.id === M.stoolDiameterClass)).toMatchObject({
      value: 'not measured (drawn as medium)',
      kind: 'modeled',
    })
    expect(ofKind(compile(makeSession({ stool: makeStool({ volume: null }) }), ctx), 'stool')[0]!.sizeAssumed).toBe(true)
    expect(ofKind(compile(makeSession({ stool: makeStool() }), ctx), 'stool')[0]!.sizeAssumed).toBe(false)
  })

  it('models volume, length and diameter from the class bands, split across evacuations', () => {
    const stool = makeStool({ volume: 'large', diameter: 'large', buoyancy: 'floating', evacuations: 2, activeEvacuationS: 50 })
    const events = ofKind(compile(makeSession({ stool, durationS: 300 }), ctx), 'stool')
    const sessionVolume = STOOL_MASS_G.large.mid / STOOL_DENSITY.floating
    const d = STOOL_DIAMETER_CM.large.mid
    for (const ev of events) {
      expect(ev.diameterCm).toBe(d)
      expect(ev.volumeMl).toBeCloseTo(sessionVolume / 2, 9)
      expect(ev.lengthCm).toBeCloseTo((4 * (sessionVolume / 2)) / (Math.PI * d * d), 9)
      expect(ev.t1).toBeCloseTo(ev.t0 + ev.lengthCm / ev.extrusionSpeedCmS, 9)
    }
  })

  it('pellets come in max(3, round(length / diameter)) pieces; other presets are one body', () => {
    const pellets = ofKind(
      compile(makeSession({ stool: makeStool({ bristol: 1, diameter: 'small', volume: 'small' }) }), ctx),
      'stool',
    )[0]!
    expect(pellets.preset).toBe('pellets')
    expect(pellets.pieces).toBe(Math.max(3, Math.round(pellets.lengthCm / pellets.diameterCm)))
    expect(pellets.pieceDensity).toHaveLength(pellets.pieces)

    const fewPellets = ofKind(
      compile(makeSession({ stool: makeStool({ bristol: 1, diameter: 'large', volume: 'small' }) }), ctx),
      'stool',
    )[0]!
    expect(fewPellets.pieces).toBe(3)

    for (const bristol of [2, 3, 4, 5, 6, 7]) {
      const ev = ofKind(compile(makeSession({ stool: makeStool({ bristol }) }), ctx), 'stool')[0]!
      expect(ev.pieces).toBe(1)
      expect(ev.pieceDensity).toHaveLength(1)
    }
  })

  it('mixed buoyancy alternates sinking and floating, counted across the whole session', () => {
    const stool = makeStool({
      bristol: 1,
      buoyancy: 'mixed',
      diameter: 'medium',
      volume: 'medium',
      evacuations: 3,
      activeEvacuationS: 60,
    })
    const events = ofKind(compile(makeSession({ stool, durationS: 300 }), ctx), 'stool')
    expect(events).toHaveLength(3)
    // An odd piece count per event makes the cross-event count visible.
    expect(events[0]!.pieces % 2).toBe(1)
    const all = events.flatMap((e) => e.pieceDensity)
    all.forEach((density, k) => {
      expect(density).toBe(k % 2 === 0 ? STOOL_DENSITY.sinking : STOOL_DENSITY.floating)
    })
    expect(events[1]!.pieceDensity[0]).toBe(STOOL_DENSITY.floating)
    // A single mixed log sinks: the alternation starts with sinking.
    const log = ofKind(compile(makeSession({ stool: makeStool({ buoyancy: 'mixed' }) }), ctx), 'stool')[0]!
    expect(log.pieceDensity).toEqual([STOOL_DENSITY.sinking])
  })

  it('uniform buoyancy gives every piece the same density', () => {
    for (const buoyancy of ['sinking', 'floating'] as const) {
      const ev = ofKind(compile(makeSession({ stool: makeStool({ bristol: 1, buoyancy }) }), ctx), 'stool')[0]!
      expect(new Set(ev.pieceDensity)).toEqual(new Set([STOOL_DENSITY[buoyancy]]))
    }
  })

  it('caps an event at 20 s by raising the speed, while the HUD keeps the registry band', () => {
    const stool = makeStool({ bristol: 1, diameter: 'small', volume: 'large', buoyancy: 'sinking' })
    const script = compile(makeSession({ stool, durationS: 400 }), ctx)
    const [ev] = ofKind(script, 'stool')
    expect(ev!.t1 - ev!.t0).toBeCloseTo(MAX_STOOL_EVENT_S, 9)
    expect(ev!.extrusionSpeedCmS).toBeGreaterThan(EXTRUSION_SPEED_CM_S[1]!.hi)
    expect(ev!.extrusionSpeedCmS).toBeCloseTo(ev!.lengthCm / MAX_STOOL_EVENT_S, 9)
    expect(hudValue(script, M.stoolExtrusionSpeed)).toBe('0.2 to 1')
  })

  it('keeps the central speed when the event is short enough', () => {
    for (const bristol of [3, 4, 5, 6, 7]) {
      const ev = ofKind(compile(makeSession({ stool: makeStool({ bristol }) }), ctx), 'stool')[0]!
      expect(ev.extrusionSpeedCmS).toBe(EXTRUSION_SPEED_CM_S[bristol]!.mid)
    }
  })

  it('spreads evacuation starts evenly over the measured window', () => {
    const stool = makeStool({ evacuations: 3, timeToFirstS: 40, activeEvacuationS: 60 })
    const script = compile(makeSession({ stool, durationS: 300 }), ctx)
    const starts = ofKind(script, 'stool').map((ev) => realTimeAt(script, ev.t0))
    expect(starts[0]).toBeCloseTo(40, 9)
    expect(starts[1]).toBeCloseTo(70, 9)
    expect(starts[2]).toBeCloseTo(100, 9)
  })

  it('never lets one evacuation run into the next measured start', () => {
    // Pellets would take 20 s each, but the device saw the movements 6 s apart.
    const stool = makeStool({
      bristol: 1,
      diameter: 'small',
      volume: 'large',
      evacuations: 3,
      timeToFirstS: 20,
      activeEvacuationS: 12,
    })
    const script = compile(makeSession({ stool, durationS: 200 }), ctx)
    const events = ofKind(script, 'stool')
    expect(realTimeAt(script, events[1]!.t0)).toBeCloseTo(26, 9)
    expect(events[0]!.t1).toBeLessThanOrEqual(events[1]!.t0 + 1e-9)
    expect(events[1]!.t1).toBeLessThanOrEqual(events[2]!.t0 + 1e-9)
    expect(validateScript(script)).toEqual([])
  })

  it('falls back to modeled spacing after the urine when timing was not measured', () => {
    const stool = makeStool({ evacuations: 2, timeToFirstS: null, activeEvacuationS: null })
    const script = compile(makeSession({ voids: [makeVoid()], stool, durationS: 300 }), ctx)
    const [urine] = ofKind(script, 'urine')
    const events = ofKind(script, 'stool')
    expect(events[0]!.t0).toBeGreaterThan(urine!.t1)
    expect(events[1]!.t0).toBeGreaterThan(events[0]!.t1)
    expect(hudValue(script, 'hud.stool.timing')).toBe('not measured (modeled spacing)')
    expect(script.hud.find((h) => h.id === M.stoolTimeToFirst)).toBeUndefined()
    expect(validateScript(script)).toEqual([])
  })

  it('urine comes first in a combined session without void timestamps', () => {
    const script = compile(
      makeSession({ voids: [makeVoid()], stool: makeStool({ timeToFirstS: 0 }), durationS: 200 }),
      ctx,
    )
    const physical = script.events.filter((e) => e.kind === 'urine' || e.kind === 'stool')
    expect(physical.map((e) => e.kind)).toEqual(['urine', 'stool'])
  })

  it('lets urine and stool overlap when their measured timings do', () => {
    // 25 s of urine from the start; the first movement was measured at 10 s.
    const session = makeSession({ voids: [makeVoid()], stool: makeStool({ timeToFirstS: 10 }), durationS: 200 })
    const script = compile(session, ctx)
    const [urine] = ofKind(script, 'urine')
    const [stool] = ofKind(script, 'stool')
    expect(realTimeAt(script, stool!.t0)).toBeCloseTo(10, 9)
    expect(stool!.t0).toBeLessThan(urine!.t1)
    expect(validateScript(script)).toEqual([])
  })
})

describe('paper and flush', () => {
  it('emits one paper event per wad, spread across the wrap-up, then one flush', () => {
    const script = compile(makeSession({ stool: makeStool({ tpWads: 5 }) }), ctx)
    const papers: PaperEvent[] = ofKind(script, 'paper')
    const [flush] = ofKind(script, 'flush')
    const [stool] = ofKind(script, 'stool')
    expect(papers).toHaveLength(5)
    expect(ofKind(script, 'flush')).toHaveLength(1)
    const gaps = papers.slice(1).map((p, i) => p.t - papers[i]!.t)
    for (const gap of gaps) expect(gap).toBeCloseTo(gaps[0]!, 9)
    expect(papers[0]!.t).toBeGreaterThan(stool!.t1)
    expect(papers[4]!.t).toBeLessThan(flush!.t)
    expect(script.events[script.events.length - 1]).toEqual(flush)
  })

  it('emits no paper for zero or unknown wads', () => {
    for (const tpWads of [0, null]) {
      expect(ofKind(compile(makeSession({ stool: makeStool({ tpWads }) }), ctx), 'paper')).toHaveLength(0)
    }
  })

  // ssd-01. This test used to pin the tail at 3 s + 1.5 s, shorter than the 6 s the
  // kinematic solver took, so no compiled replay ever finished its flush. The tail is now
  // one pair of constants that the solvers read back from the script (tail.ts).
  it('ends with FLUSH_S of flush and OUTRO_S of outro, which is what a solver reads back', () => {
    expect(FLUSH_S).toBe(5)
    expect(OUTRO_S).toBe(2)
    for (const script of FIXTURE_SCRIPTS) {
      const [flush] = ofKind(script, 'flush')
      expect(script.durationS - flush!.t).toBeCloseTo(FLUSH_S + OUTRO_S, 9)
      const window = flushWindowTicks(script)
      expect(window.startTick).toBe(Math.round(flush!.t * 120))
      expect(window.lengthTicks).toBe(FLUSH_S * 120)
      expect(window.outroTicks).toBe(OUTRO_S * 120)
    }
  })

  it('flushWindowTicks clamps unusual hand-written tails and never returns less than one tick', () => {
    const tail = (tailS: number): ReturnType<typeof flushWindowTicks> =>
      flushWindowTicks({ durationS: 10 + tailS, events: [{ kind: 'flush', t: 10 }] })
    // a roomy tail: the flush is capped, the rest is resting bowl
    expect(tail(60)).toEqual({ startTick: 1200, lengthTicks: MAX_FLUSH_S * 120, outroTicks: (60 - MAX_FLUSH_S) * 120 })
    // a tail too short for the full outro gives the outro up first
    expect(tail(3)).toEqual({ startTick: 1200, lengthTicks: MIN_FLUSH_S * 120, outroTicks: 120 })
    // shorter than the minimum: all flush, ending on the last tick
    expect(tail(0.5)).toEqual({ startTick: 1200, lengthTicks: 60, outroTicks: 0 })
    // malformed: no flush, a flush at or after the end, a non-finite duration
    expect(flushWindowTicks({ durationS: 10, events: [] }).startTick).toBe(-1)
    for (const window of [
      flushWindowTicks({ durationS: 10, events: [] }),
      tail(0),
      tail(-4),
      flushWindowTicks({ durationS: Number.NaN, events: [{ kind: 'flush', t: 10 }] }),
      flushWindowTicks({ durationS: 10, events: undefined as never }),
    ]) {
      expect(window.lengthTicks).toBe(FLUSH_S * 120)
      expect(window.outroTicks).toBe(0)
    }
  })
})

describe('time compression', () => {
  const session = makeSession({
    voids: [makeVoid({ volumeMl: 300, qAvgMlS: 10, qMaxMlS: 18, activeS: 30 })],
    stool: makeStool({ evacuations: 2, timeToFirstS: 125, activeEvacuationS: 80, tpWads: 3 }),
    durationS: 600,
    totalSessionS: 590,
  })
  const script = compile(session, ctx)

  it('starts at (0, 0) and ends exactly at (durationS, realDurationS)', () => {
    expect(script.timeline[0]).toEqual({ simT: 0, realT: 0 })
    expect(script.timeline[script.timeline.length - 1]).toEqual({ simT: script.durationS, realT: 590 })
    expect(script.realDurationS).toBe(590)
    for (const fixture of FIXTURE_SCRIPTS) {
      expect(fixture.timeline[fixture.timeline.length - 1]).toEqual({
        simT: fixture.durationS,
        realT: fixture.realDurationS,
      })
    }
  })

  it('keeps sim time strictly increasing and real time non-decreasing', () => {
    for (let i = 1; i < script.timeline.length; i++) {
      expect(script.timeline[i]!.simT).toBeGreaterThan(script.timeline[i - 1]!.simT)
      expect(script.timeline[i]!.realT).toBeGreaterThanOrEqual(script.timeline[i - 1]!.realT)
    }
  })

  it('runs every physical event at real speed (slope 1), end to end and in every part', () => {
    const physical = script.events.filter((e): e is UrineEvent | StoolEvent => e.kind === 'urine' || e.kind === 'stool')
    expect(physical).toHaveLength(3)
    for (const ev of physical) {
      expect(realSpan(script, ev.t0, ev.t1)).toBeCloseTo(ev.t1 - ev.t0, 9)
      const steps = 16
      for (let i = 0; i < steps; i++) {
        const a = ev.t0 + ((ev.t1 - ev.t0) * i) / steps
        const b = ev.t0 + ((ev.t1 - ev.t0) * (i + 1)) / steps
        expect(realSpan(script, a, b)).toBeCloseTo(b - a, 9)
      }
    }
  })

  it('compresses every idle stretch longer than 3 s to 3 s and announces it', () => {
    const [urine] = ofKind(script, 'urine')
    const stools = ofKind(script, 'stool')
    // Urine ends at 30 s real; the first movement is at 125 s real: 95 s of waiting.
    expect(stools[0]!.t0 - urine!.t1).toBeCloseTo(MAX_IDLE_SIM_S, 9)
    expect(realSpan(script, urine!.t1, stools[0]!.t0)).toBeCloseTo(95, 9)
    expect(captionTexts(script)).toContain('Waiting 1 min 35 s (time compressed)')
    const waiting = ofKind(script, 'caption').find((c) => c.text.startsWith('Waiting 1 min 35 s'))!
    expect(waiting.t0).toBeCloseTo(urine!.t1, 9)
    expect(waiting.t1).toBeCloseTo(stools[0]!.t0, 9)
    expect(stools[1]!.t0 - stools[0]!.t1).toBeCloseTo(MAX_IDLE_SIM_S, 9)
  })

  it('leaves short idle stretches at real speed, without a caption', () => {
    const short = compile(
      makeSession({
        voids: [makeVoid({ volumeMl: 300, qAvgMlS: 10, qMaxMlS: 18, activeS: 30 })],
        stool: makeStool({ timeToFirstS: 32, tpWads: 0 }),
        durationS: 60,
      }),
      ctx,
    )
    const [urine] = ofKind(short, 'urine')
    const [stool] = ofKind(short, 'stool')
    expect(stool!.t0 - urine!.t1).toBeCloseTo(2, 9)
    expect(captionTexts(short).filter((t) => t.startsWith('Waiting'))).toEqual([])
  })

  it('holds real time at the session end through flush and outro', () => {
    const [flush] = ofKind(script, 'flush')
    // The knot itself is exact; realTimeAt interpolates, so allow rounding there.
    expect(script.timeline.find((p) => p.simT === flush!.t)).toEqual({ simT: flush!.t, realT: 590 })
    expect(realTimeAt(script, flush!.t)).toBeCloseTo(590, 9)
    expect(realTimeAt(script, flush!.t + 2)).toBe(590)
    expect(realTimeAt(script, script.durationS)).toBe(590)
  })

  it('never truncates a long physical event, even past a minute', () => {
    const long = compile(
      makeSession({ voids: [makeVoid({ volumeMl: 700, qAvgMlS: 7, qMaxMlS: 12, activeS: 100 })], durationS: 180 }),
      ctx,
    )
    const [urine] = ofKind(long, 'urine')
    expect(urine!.t1 - urine!.t0).toBeCloseTo(100, 9)
    expect(integrateCurve(urine!.curve)).toBeCloseTo(700, 6)
    expect(validateScript(long)).toEqual([])
  })

  it('a session with nothing to show still compiles to a short valid script', () => {
    const empty = compile(makeSession({ durationS: 90 }), ctx)
    expect(validateScript(empty)).toEqual([])
    expect(empty.events.map((e) => e.kind)).toEqual(['caption', 'flush'])
    expect(empty.durationS).toBeCloseTo(INTRO_S + MAX_IDLE_SIM_S + FLUSH_S + OUTRO_S, 9)
  })
})

describe('event order', () => {
  const rank = { caption: 0, urine: 1, stool: 2, paper: 3, flush: 4 } as const

  function expectContractOrder(script: FlushScript): void {
    for (let i = 1; i < script.events.length; i++) {
      const a = script.events[i - 1]!
      const b = script.events[i]!
      expect(startOf(a)).toBeLessThanOrEqual(startOf(b))
      if (startOf(a) === startOf(b)) expect(rank[a.kind]).toBeLessThanOrEqual(rank[b.kind])
    }
  }

  it('sorts by start time, then caption, urine, stool, paper, flush', () => {
    for (const script of FIXTURE_SCRIPTS) expectContractOrder(script)
  })

  it('breaks a tie between simultaneous urine and stool in favour of urine', () => {
    const script = compile(
      makeSession({ voids: [makeVoid()], stool: makeStool({ timeToFirstS: 0 }), durationS: 200 }),
      ctx,
    )
    const [urine] = ofKind(script, 'urine')
    const [stool] = ofKind(script, 'stool')
    expect(stool!.t0).toBe(urine!.t0)
    expect(script.events.indexOf(urine!)).toBeLessThan(script.events.indexOf(stool!))
    expectContractOrder(script)
  })
})

describe('HUD', () => {
  it('labels every item measured, derived or modeled', () => {
    for (const script of FIXTURE_SCRIPTS) {
      expect(script.hud.length).toBeGreaterThan(0)
      for (const item of script.hud) expect(['measured', 'derived', 'modeled']).toContain(item.kind)
    }
  })

  it('shows measured, derived and modeled readouts for a void with flow', () => {
    const script = FIXTURE_SCRIPTS[0]!
    const byId = new Map(script.hud.map((h) => [h.id, h]))
    expect(byId.get(M.urineVolume)).toMatchObject({ label: 'Void volume', value: '420', unit: 'mL', kind: 'measured' })
    expect(byId.get(M.urineFlowAvg)).toMatchObject({ value: '14', unit: 'mL/s', kind: 'measured' })
    expect(byId.get(M.urineFlowMax)).toMatchObject({ value: '22.4', kind: 'measured' })
    expect(byId.get(M.urineFlowTime)).toMatchObject({ value: '30', unit: 's', kind: 'derived' })
    expect(byId.get(M.urineShapeFactor)).toMatchObject({ value: '0.625', unit: '', kind: 'derived' })
    expect(byId.get(M.urineExitVelocityPeak)).toMatchObject({ unit: 'm/s', kind: 'modeled' })
    expect(byId.get(M.urineExitVelocityPeak)!.value).toMatch(/^\d(\.\d+)? to \d(\.\d+)?$/)
    expect(byId.get('hud.urine.flow_curve')).toMatchObject({ value: 'reconstructed', kind: 'modeled' })
    // End minus start is arithmetic, not a vendor measurement.
    expect(byId.get(M.sessionDuration)).toMatchObject({ value: '62', kind: 'derived' })
    expect(byId.get(M.dwellRatio)).toMatchObject({ kind: 'derived' })
  })

  it('shows classes, counts, timings and modeled bands for a stool', () => {
    const script = FIXTURE_SCRIPTS[1]!
    const byId = new Map(script.hud.map((h) => [h.id, h]))
    expect(byId.get(M.stoolBristol)).toMatchObject({ value: '4', unit: '', kind: 'measured' })
    expect(byId.get(M.stoolBuoyancy)).toMatchObject({ value: 'sinking', kind: 'measured' })
    expect(byId.get(M.stoolDiameterClass)).toMatchObject({ value: 'medium', kind: 'measured' })
    expect(byId.get(M.stoolVolumeClass)).toMatchObject({ value: 'medium', kind: 'measured' })
    expect(byId.get(M.stoolEvacuations)).toMatchObject({ value: '2', kind: 'measured' })
    expect(byId.get(M.stoolTimeToFirst)).toMatchObject({ value: '48', unit: 's', kind: 'measured' })
    expect(byId.get(M.stoolTpWads)).toMatchObject({ value: '3', kind: 'measured' })
    expect(byId.get(M.stoolMassBand)).toMatchObject({ value: '80 to 180', unit: 'g', kind: 'modeled' })
    expect(byId.get(M.stoolExtrusionSpeed)).toMatchObject({ value: '1 to 3', unit: 'cm/s', kind: 'modeled' })
    expect(byId.get(M.stoolLength)).toMatchObject({ unit: 'cm', kind: 'modeled' })
    expect(byId.get(M.sessionDuration)).toMatchObject({ value: '185', kind: 'measured' })
  })

  it('windows each item to the event it describes', () => {
    const script = FIXTURE_SCRIPTS[1]!
    // the urination has no volume (F1): its items window to its modeled stream
    const [urine] = ofKind(script, 'urine')
    const stools = ofKind(script, 'stool')
    const [flush] = ofKind(script, 'flush')
    const byId = new Map(script.hud.map((h) => [h.id, h]))
    expect(byId.get(M.urineVolume)).toMatchObject({ t0: urine!.t0, t1: urine!.t1, value: 'not measured (stream modeled)' })
    expect(byId.get(M.urineActiveTime)).toMatchObject({ t0: urine!.t0, t1: urine!.t1, value: '21.5', kind: 'measured' })
    expect(byId.get(M.stoolBristol)).toMatchObject({ t0: stools[0]!.t0, t1: stools[1]!.t1 })
    expect(byId.get(M.stoolTpWads)).toMatchObject({ t0: stools[1]!.t1, t1: flush!.t })
    expect(byId.get(M.sessionDuration)!.t0).toBeUndefined()
    expect(byId.get(M.sessionDuration)!.t1).toBeUndefined()
  })

  it('never prints more than 3 significant digits', () => {
    const v = makeVoid({ volumeMl: 1234.567, qAvgMlS: 12.3456, qMaxMlS: 20.9876, activeS: 101.2345 })
    const script = compile(makeSession({ voids: [v], durationS: 400 }), ctx)
    for (const item of [...script.hud, ...FIXTURE_SCRIPTS.flatMap((s) => s.hud)]) {
      for (const number of item.value.match(/\d+(\.\d+)?/g) ?? []) {
        const significant = number.replace('.', '').replace(/^0+/, '').replace(/0+$/, '')
        expect(significant.length).toBeLessThanOrEqual(3)
      }
    }
    expect(hudValue(script, M.urineVolume)).toBe('1230')
  })

  it('falls back to local labels and computed values when the registry and metrics are empty', () => {
    const session = makeSession({ voids: [makeVoid()], stool: makeStool({ evacuations: 2, activeEvacuationS: 30 }) })
    const script = compile(session, { ...ctx, registry: [] })
    const byId = new Map(script.hud.map((h) => [h.id, h]))
    expect(byId.get(M.urineVolume)).toMatchObject({ label: 'Void volume', value: '300', unit: 'mL', kind: 'measured' })
    expect(byId.get(M.urineFlowTime)).toMatchObject({ value: '25', kind: 'derived' })
    expect(byId.get(M.urineShapeFactor)).toMatchObject({ value: '0.6', kind: 'derived' })
    expect(byId.get(M.urineExitVelocityPeak)).toMatchObject({ kind: 'modeled' })
    expect(byId.get(M.stoolMassBand)).toMatchObject({ value: '80 to 180', kind: 'modeled' })
    expect(byId.get(M.stoolExtrusionSpeed)).toMatchObject({ value: '1 to 3', kind: 'modeled' })
    expect(validateScript(script)).toEqual([])
  })

  it('takes labels and units from the registry when it has the id', () => {
    const registry = FIXTURE_CONTEXT.registry.map((d) =>
      d.id === M.urineVolume ? { ...d, label: 'Volume voided', unit: 'cL' } : d,
    )
    const script = compile(makeSession({ voids: [makeVoid()] }), { ...ctx, registry })
    expect(script.hud.find((h) => h.id === M.urineVolume)).toMatchObject({ label: 'Volume voided', unit: 'cL' })
  })

  it('never lets a modeled readout pass as anything else, whatever the registry says', () => {
    const registry = FIXTURE_CONTEXT.registry.map((d) => ({ ...d, kind: 'measured' as const }))
    const script = compile(makeSession({ voids: [makeVoid()], stool: makeStool() }), { ...ctx, registry })
    for (const id of [M.urineExitVelocityPeak, M.stoolMassBand, M.stoolExtrusionSpeed, M.stoolLength]) {
      expect(script.hud.find((h) => h.id === id)!.kind).toBe('modeled')
    }
  })
})

describe('determinism and robustness', () => {
  it('the same input compiles to deep-equal output, and the input is not mutated', () => {
    for (const session of FIXTURE_SESSIONS) {
      const before = JSON.stringify(session)
      const a = compile(session, FIXTURE_CONTEXT)
      const b = compile(structuredClone(session), structuredClone(FIXTURE_CONTEXT))
      expect(a).toEqual(b)
      expect(JSON.stringify(a)).toBe(JSON.stringify(b))
      expect(JSON.stringify(session)).toBe(before)
    }
  })

  it('produces JSON-safe output: no NaN or Infinity anywhere', () => {
    for (const script of FIXTURE_SCRIPTS) {
      expect(JSON.parse(JSON.stringify(script))).toEqual(script)
    }
  })

  it('tolerates unknown and corrupt values without throwing', () => {
    const weird = makeSession({
      voids: [
        makeVoid({ volumeMl: Number.NaN, t: 'not a date' }),
        makeVoid({ index: 1, volumeMl: 200, qAvgMlS: Number.NaN, activeS: -4, t: 'not a date', colorHex: 'teal' }),
      ],
      stool: makeStool({
        bristol: 3.6,
        buoyancy: 'hovering' as unknown as 'mixed',
        diameter: 'huge' as unknown as 'large',
        evacuations: 2.9,
        timeToFirstS: -5,
        activeEvacuationS: Number.NaN,
        tpWads: 1e9,
      }),
      durationS: 400,
    })
    const script = compile(weird, makeContext({ dropHeightCm: Number.NaN, bodyMassKg: -1 }))
    expect(validateScript(script)).toEqual([])
    expect(script.dropHeightCm).toBe(15)
    const [stool] = ofKind(script, 'stool')
    expect(stool).toMatchObject({ bristol: 4, bristolAssumed: false, sizeAssumed: true })
    expect(ofKind(script, 'stool')).toHaveLength(2)
    // A corrupt wad count is bounded rather than flooding the script.
    expect(ofKind(script, 'paper').length).toBeLessThanOrEqual(100)
  })

  it('a session recorded as shorter than its flow time keeps the flow time and holds the clock', () => {
    // 600 mL at 6 mL/s is 100 s of flow in a session said to last 40 s.
    const session = makeSession({
      voids: [makeVoid({ volumeMl: 600, qAvgMlS: 6, qMaxMlS: 10, activeS: 100 })],
      durationS: 40,
    })
    const script = compile(session, ctx)
    const [urine] = ofKind(script, 'urine')
    // The flow time is never shortened to make the data look consistent.
    expect(urine!.t1 - urine!.t0).toBeCloseTo(100, 9)
    expect(integrateCurve(urine!.curve)).toBeCloseTo(600, 6)
    // Real speed until the recorded end, then the clock stops; it never runs past 40 s.
    expect(realSpan(script, urine!.t0, urine!.t0 + 40)).toBeCloseTo(40, 9)
    expect(realSpan(script, urine!.t0 + 40, urine!.t1)).toBe(0)
    expect(script.timeline[script.timeline.length - 1]).toEqual({ simT: script.durationS, realT: 40 })
    expect(hudValue(script, 'hud.session.clock')).toBe('held at the recorded end (replay runs past it)')
    expect(validateScript(script)).toEqual([])
  })

  it('a zero-length manual entry still replays its stool at the modeled speed', () => {
    const session = makeSession({
      type: 'MANUAL',
      durationS: 0,
      stool: makeStool({
        bristol: 4,
        evacuations: 2,
        timeToFirstS: null,
        activeEvacuationS: null,
        wrapUpS: null,
        tpWads: null,
      }),
    })
    const script = compile(session, ctx)
    const stools = ofKind(script, 'stool')
    expect(stools).toHaveLength(2)
    for (const ev of stools) expect(ev.extrusionSpeedCmS).toBe(EXTRUSION_SPEED_CM_S[4]!.mid)
    expect(stools[1]!.t0).toBeGreaterThan(stools[0]!.t1)
    expect(script.realDurationS).toBe(0)
    expect(script.timeline.every((p) => p.realT === 0)).toBe(true)
    expect(hudValue(script, 'hud.session.clock')).toBeDefined()
    expect(hudValue(script, 'hud.stool.timing')).toBe('not measured (modeled spacing)')
    expect(validateScript(script)).toEqual([])
  })

  it('does not mention the clock when the session is consistent', () => {
    for (const script of FIXTURE_SCRIPTS) expect(hudValue(script, 'hud.session.clock')).toBeUndefined()
  })
})
