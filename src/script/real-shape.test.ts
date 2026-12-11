/**
 * The replay on real-shaped sessions (src/derive/real-shape.ts), derived end to end.
 * Synthetic data only.
 *
 * H1: the API sends active-time.pee, active-time.poo and active-time.total on nearly
 * every device visit, '0' when the activity did not happen (F5, F11). Derive no longer
 * treats a zero row as evidence; the compiler gates the stool lane on isStoolSession and
 * draws only voids with urination evidence, so a pee-only visit is not drawn with a
 * stool, and a stool-only or empty visit is not captioned "Urination detected".
 *
 * H6: photo entries (APP_IMAGE) and records of an unrecognised type keep the event
 * structure and say where they came from (hud.session.source and a caption).
 *
 * O1: a combined visit (no volume or flow, F1) shows its measured active time as measured.
 * Since the owner's decision of 2026-12-11 it is drawn as a modeled stream (default flow
 * over the active time less the usual overhead, measured colour), never with a number that
 * reads as a measured volume or flow.
 *
 * H3: an average flow without a peak (F2) is drawn and shown as measured; only the peak is
 * modeled. H4 (lobes) is pinned in compile.test.ts. C1: the stool length of several
 * evacuations says it is all of them combined. O5: the urine event carries the void's
 * measured colour samples so a renderer can colour the stream from the series.
 */
import { describe, expect, it } from 'vitest'
import { MAX_COLOR_SAMPLES, decimateEvenly, isStoolSession } from '../contracts/derived.ts'
import type { DerivedSession } from '../contracts/derived.ts'
import { M } from '../contracts/metric-ids.ts'
import { DEFAULT_SHAPE_FACTOR } from '../contracts/models.ts'
import type { CaptionEvent, FlushScript, UrineEvent } from '../contracts/script.ts'
import { derive } from '../derive/index.ts'
import {
  realAppImage,
  realCombined,
  realNeither,
  realPeeOnly,
  realStoolNullHabits,
  realStoolOnly,
  realUnknownType,
} from '../derive/real-shape.ts'
import { normaliseSession } from '../derive/normalise.ts'
import { UTC_SETTINGS } from '../derive/testing.ts'
import type { ThroneSession } from '../contracts/throne.ts'
import { compile, resolvePosture } from './compile.ts'
import {
  CAPTION_STREAM_MODELED,
  CAPTION_STREAM_MODELED_FLOW_MEASURED,
  CAPTION_VOLUME_NOT_MEASURED,
  DEFAULT_MODELED_FLOW_TIME_S,
  DEFAULT_QAVG_ML_S,
  EXPECTED_ACTIVE_FLOW_RATIO,
  MAX_PAPER_EVENTS,
  MAX_VOID_DRAWN_S,
  SOURCE_CAPTION,
  UNMEASURED_VOID_CAPTION_S,
} from './constants.ts'
import { FIXTURE_SCRIPTS, FIXTURE_SESSIONS } from './fixtures.ts'
import {
  HUD_LOCAL,
  MODELED_STREAM_CURVE_TEXT,
  MODELED_STREAM_FLOW_MEASURED_CURVE_TEXT,
  SESSION_SOURCE_TEXT, STOOL_LENGTH_ALL_EVACUATIONS_LABEL, sessionSource } from './hud.ts'
import { TEST_START, makeContext, makeSession, makeStool, makeVoid } from './testing.ts'
import { planVoid } from './urine.ts'
import { validateScript } from './validate.ts'

const OPTS = { generatedAt: '2026-12-09T12:00:00Z', demo: true }
const at = (h: number) => Date.parse(`2026-12-01T${String(h).padStart(2, '0')}:00:00.000Z`)

const ds = derive(
  [
    realPeeOnly({ id: 'pee', startMs: at(7) }),
    // a positive active-time.poo on a visit flagged without stool: timing only (set below)
    realPeeOnly({ id: 'pee-poo-active', startMs: at(8) }),
    realNeither({ id: 'neither', startMs: at(9) }),
    realStoolOnly({ id: 'stool', startMs: at(10) }),
    realCombined({ id: 'combined', startMs: at(11), activePeeS: 15 }),
    realStoolNullHabits({ id: 'nullhabits', startMs: at(13) }),
    realAppImage({ id: 'photo', startMs: at(15) }),
    realUnknownType({ id: 'unknown', startMs: at(17), type: 'SOMETHING_NEW' }),
  ].map((s) =>
    s.id === 'pee-poo-active'
      ? { ...s, metrics: (s.metrics ?? []).map((m) => (m.series === 'active-time.poo' ? { ...m, value: '4000000' } : m)) }
      : s,
  ),
  UTC_SETTINGS,
  OPTS,
)
const ctx = { settings: { ...ds.settings, posture: 'auto' as const }, registry: ds.registry, demo: true }
const byId = (id: string): DerivedSession => ds.sessions.find((s) => s.id === id)!
const scriptOf = (id: string): FlushScript => compile(byId(id), ctx)
const kinds = (script: FlushScript) => script.events.map((e) => e.kind)
const captions = (script: FlushScript): CaptionEvent[] => script.events.filter((e): e is CaptionEvent => e.kind === 'caption')
const hud = (script: FlushScript, id: string) => script.hud.filter((h) => h.id === id)

describe('H1: zero activity rows draw no phantom stool and no phantom void', () => {
  it('a pee-only visit draws no stool, no wrap-up, no stool readouts, and stands', () => {
    const script = scriptOf('pee')
    expect(kinds(script)).not.toContain('stool')
    expect(kinds(script)).toContain('urine')
    // wrap-up is a stool quantity: the idle tail before the flush is captioned as an
    // interval, never as a wrap-up (measured, unmeasured or remainder)
    expect(captions(script).filter((c) => c.text.startsWith('Wrap-up'))).toEqual([])
    expect(captions(script).some((c) => c.text.startsWith('Interval before flush '))).toBe(true)
    expect(script.hud.filter((h) => h.id.startsWith('stool.') || h.id.startsWith('hud.stool.'))).toEqual([])
    expect(script.posture).toBe('standing')
    expect(validateScript(script)).toEqual([])
  })

  it('a positive active-time.poo on a visit without stool is timing only: no stool is drawn', () => {
    const s = byId('pee-poo-active')
    expect(s.stool).not.toBeNull()
    expect(isStoolSession(s)).toBe(false)
    const script = compile(s, ctx)
    expect(kinds(script)).not.toContain('stool')
    expect(script.posture).toBe('standing')
  })

  it('a timing-only record with paper uses draws its paper and shows the paper count (and its cap) in the HUD', () => {
    const timingOnly = (tpWads: number) =>
      makeSession({
        hasStool: false,
        voids: [makeVoid()],
        stool: makeStool({ bristol: null, buoyancy: null, diameter: null, volume: null, tpWads, activeS: 4 }),
      })
    expect(isStoolSession(timingOnly(12))).toBe(false)
    const script = compile(timingOnly(12), makeContext())
    expect(kinds(script)).not.toContain('stool')
    expect(script.posture).toBe('standing')
    expect(kinds(script).filter((k) => k === 'paper')).toHaveLength(12)
    expect(hud(script, M.stoolTpWads)).toEqual([expect.objectContaining({ value: '12', kind: 'measured' })])
    expect(hud(script, HUD_LOCAL.stoolPaperDrawn)).toEqual([])
    // only the paper count: no other stool readout on a visit that is not a stool
    expect(script.hud.filter((h) => h.id.startsWith('stool.') && h.id !== M.stoolTpWads)).toEqual([])
    expect(validateScript(script)).toEqual([])
    // above the drawing cap the HUD also says how many were drawn
    const many = compile(timingOnly(MAX_PAPER_EVENTS + 20), makeContext())
    expect(kinds(many).filter((k) => k === 'paper')).toHaveLength(MAX_PAPER_EVENTS)
    expect(hud(many, M.stoolTpWads)).toEqual([expect.objectContaining({ value: String(MAX_PAPER_EVENTS + 20), kind: 'measured' })])
    expect(hud(many, HUD_LOCAL.stoolPaperDrawn)).toEqual([
      expect.objectContaining({ value: `${MAX_PAPER_EVENTS} (count capped for the replay)`, kind: 'modeled' }),
    ])
    expect(validateScript(many)).toEqual([])
  })

  it('a visit with neither activity draws only captions and the flush, seated by the fallback', () => {
    const s = byId('neither')
    expect(s.voids).toEqual([])
    const script = compile(s, ctx)
    expect(kinds(script).filter((k) => k !== 'caption' && k !== 'flush')).toEqual([])
    expect(kinds(script).filter((k) => k === 'flush')).toHaveLength(1)
    expect(captions(script).map((c) => c.text)).not.toContain(CAPTION_VOLUME_NOT_MEASURED)
    expect(script.posture).toBe('seated')
    expect(validateScript(script)).toEqual([])
  })

  it('a stool-only visit is not captioned "Urination detected" and is drawn seated with its stool', () => {
    const script = scriptOf('stool')
    expect(captions(script).map((c) => c.text)).not.toContain(CAPTION_VOLUME_NOT_MEASURED)
    expect(hud(script, M.urineVolume)).toEqual([])
    expect(kinds(script)).toContain('stool')
    expect(script.posture).toBe('seated')
    // the stool wrap-up caption the pee-only case must not have
    expect(captions(script).map((c) => c.text).join(' ')).toMatch(/Wrap-up[^)]*\((measured|duration not measured)/)
  })

  it('a stool visit with all-null bathroomHabits (F7) still compiles to a seated stool replay', () => {
    const script = scriptOf('nullhabits')
    expect(kinds(script)).toContain('stool')
    expect(script.posture).toBe('seated')
    expect(validateScript(script)).toEqual([])
  })

  it('resolvePosture: a timing-only stool record with a flowing void stands', () => {
    const timingOnly = makeStool({ bristol: null, volume: null, diameter: null, buoyancy: null, activeS: 0 })
    expect(resolvePosture({ hasStool: false, stool: timingOnly, voids: [makeVoid()] }, 'auto')).toBe('standing')
    expect(resolvePosture({ hasStool: true, stool: timingOnly, voids: [makeVoid()] }, 'auto')).toBe('seated')
  })

  it('an older dataset void with no urination evidence is neither drawn nor counted', () => {
    const phantom = makeVoid({
      t: null,
      volumeMl: null,
      qAvgMlS: null,
      qMaxMlS: null,
      activeS: 0,
      osmolality: null,
      colorHex: null,
      flowAvailable: false,
    })
    const real = makeVoid({ index: 1, key: 'test#v1' })
    const script = compile(makeSession({ hasUrination: false, voids: [phantom, real] }), makeContext())
    expect(captions(script).map((c) => c.text)).not.toContain(CAPTION_VOLUME_NOT_MEASURED)
    expect(script.events.filter((e) => e.kind === 'urine').map((e) => (e.kind === 'urine' ? e.voidIndex : -1))).toEqual([1])
    expect(hud(script, HUD_LOCAL.urineVoidsDrawn)).toEqual([])
    // hasUrination keeps it: the flag alone is evidence of the one void, drawn as a modeled
    // stream (it used to be the caption-only "volume not measured")
    const flagged = compile(makeSession({ hasUrination: true, voids: [phantom] }), makeContext())
    expect(captions(flagged).map((c) => c.text)).toContain(CAPTION_STREAM_MODELED)
    expect(captions(flagged).map((c) => c.text)).not.toContain(CAPTION_VOLUME_NOT_MEASURED)
    expect(flagged.events.filter((e) => e.kind === 'urine')).toEqual([expect.objectContaining({ volumeMeasured: false })])
  })
})

describe('O1: a combined visit keeps its measured active time and is drawn as a modeled stream', () => {
  it('one modeled urine event over the measured 15 s less the usual overhead, measured colour, the new caption', () => {
    const s = byId('combined')
    expect(s.voids).toHaveLength(1)
    expect(s.voids[0]!.volumeMl).toBeNull()
    expect(s.voids[0]!.activeS).toBeCloseTo(15, 9)
    expect(s.voids[0]!.colorHex).toMatch(/^#[0-9a-f]{6}$/i)
    const script = compile(s, ctx)
    const urine = script.events.filter((e): e is UrineEvent => e.kind === 'urine')
    expect(urine).toHaveLength(1)
    const ev = urine[0]!
    expect(ev).toMatchObject({
      volumeMeasured: false,
      flowMeasured: false,
      avgFlowSource: 'default',
      peakFlowSource: 'modeled',
      capped: false,
      colorMeasured: true,
      colorHex: s.voids[0]!.colorHex!.toLowerCase(),
    })
    const flowS = 15 / EXPECTED_ACTIVE_FLOW_RATIO
    expect(ev.t1 - ev.t0).toBeCloseTo(flowS, 6)
    expect(ev.volumeMl).toBeCloseTo(DEFAULT_QAVG_ML_S * flowS, 6)
    // one lobe at the default shape: no zero-rate gap inside the stream
    expect(ev.curve.slice(1, -1).every((p) => p.q > 0)).toBe(true)
    expect(Math.max(...ev.curve.map((p) => p.q))).toBeGreaterThan(DEFAULT_QAVG_ML_S)
    const slot = captions(script).find((c) => c.text === CAPTION_STREAM_MODELED)!
    expect(slot.text).toBe('Urination detected; volume and flow not measured, stream modeled')
    expect([slot.t0, slot.t1]).toEqual([ev.t0, ev.t1])
    expect(captions(script).map((c) => c.text)).not.toContain(CAPTION_VOLUME_NOT_MEASURED)
    // the HUD: the active time is measured; volume and flow are not, and nothing of the
    // drawing (modeled volume, exit speed, shape factor) is shown
    expect(hud(script, M.urineActiveTime)).toEqual([expect.objectContaining({ value: '15', kind: 'measured' })])
    expect(hud(script, M.urineVolume)).toEqual([
      expect.objectContaining({ value: 'not measured (stream modeled)', unit: '', kind: 'derived' }),
    ])
    expect(hud(script, M.urineFlowAvg)).toEqual([expect.objectContaining({ value: 'not measured', kind: 'derived' })])
    expect(hud(script, M.urineFlowMax)).toEqual([expect.objectContaining({ value: 'not measured', kind: 'derived' })])
    expect(hud(script, M.urineFlowTime)).toEqual([])
    expect(hud(script, M.urineExitVelocityPeak)).toEqual([])
    expect(hud(script, M.urineShapeFactor)).toEqual([])
    expect(hud(script, HUD_LOCAL.flowCurve)).toEqual([
      expect.objectContaining({
        value: 'modeled (default flow over the measured active time; volume and flow not measured)',
        kind: 'modeled',
      }),
    ])
    expect(hud(script, HUD_LOCAL.urineColor)).toEqual([])
    expect(validateScript(script)).toEqual([])
  })

  it('compiles deterministically: the script is a pure function of the session', () => {
    expect(compile(structuredClone(byId('combined')), ctx)).toEqual(scriptOf('combined'))
  })

  it('planVoid: active time present, absent, too short or corrupt, and a rejected volume', () => {
    const active = planVoid(makeVoid({ volumeMl: null, qAvgMlS: null, qMaxMlS: null, flowAvailable: false, activeS: 22 }))
    expect(active).toMatchObject({
      kind: 'void',
      volumeSource: 'modeled',
      modeledFlowTime: { basis: 'active-time', bounded: false },
      qAvgMlS: DEFAULT_QAVG_ML_S,
      qMaxMlS: DEFAULT_QAVG_ML_S / DEFAULT_SHAPE_FACTOR,
      flowMeasured: false,
      avgFlowSource: 'default',
      peakFlowSource: 'modeled',
      capped: 'none',
      pauseS: 0,
    })
    if (active.kind !== 'void') throw new Error('expected a drawn void')
    expect(active.flowTimeS).toBeCloseTo(22 * 0.91, 9)
    expect(active.lobeDurationsS).toEqual([active.flowTimeS])
    expect(active.durationS).toBe(active.flowTimeS)
    expect(active.volumeMl).toBeCloseTo(DEFAULT_QAVG_ML_S * 22 * 0.91, 9)

    const none = planVoid(makeVoid({ volumeMl: null, qAvgMlS: null, qMaxMlS: null, flowAvailable: false, activeS: null }))
    expect(none).toMatchObject({ volumeSource: 'modeled', modeledFlowTime: { basis: 'default', bounded: false } })
    expect(none.durationS).toBe(DEFAULT_MODELED_FLOW_TIME_S)

    const short = planVoid(makeVoid({ volumeMl: null, activeS: 1 }))
    expect(short).toMatchObject({ modeledFlowTime: { basis: 'active-time', bounded: true } })
    expect(short.durationS).toBe(UNMEASURED_VOID_CAPTION_S)
    const corrupt = planVoid(makeVoid({ volumeMl: null, activeS: 3600 }))
    expect(corrupt).toMatchObject({ modeledFlowTime: { basis: 'active-time', bounded: true } })
    expect(corrupt.durationS).toBe(MAX_VOID_DRAWN_S)

    // a supplied volume derive rejected arrives as null with device flow values beside
    // it: the flow is not trusted without a volume, so the whole stream is modeled
    const rejected = planVoid(makeVoid({ volumeMl: null, qAvgMlS: 14, qMaxMlS: 25, flowAvailable: true, activeS: 30 }))
    expect(rejected).toMatchObject({
      volumeSource: 'modeled',
      qAvgMlS: DEFAULT_QAVG_ML_S,
      flowMeasured: false,
      avgFlowSource: 'default',
      peakFlowSource: 'modeled',
    })
    expect(planVoid(makeVoid({ volumeMl: -5 }))).toMatchObject({ volumeSource: 'modeled' })
    expect(planVoid(makeVoid({ volumeMl: Number.NaN }))).toMatchObject({ volumeSource: 'modeled' })

    // a measured volume keeps the measured plan
    expect(planVoid(makeVoid())).toMatchObject({ volumeSource: 'measured', modeledFlowTime: null })
    // values no finite curve can carry still fall back to the caption only
    expect(planVoid(makeVoid({ volumeMl: 1e-320, qAvgMlS: 1e300, qMaxMlS: 1e305, flowAvailable: true })).kind).toBe('unmeasured')
  })

  it('without an active time the stream takes the default length; a corrupt one is bounded to 120 s', () => {
    // no device flow either (a combined visit): the flow is not measured
    const noFlow = { volumeMl: null, qAvgMlS: null, qMaxMlS: null, flowAvailable: false } as const
    const none = compile(makeSession({ voids: [makeVoid({ ...noFlow, activeS: null })] }), makeContext())
    const a = none.events.find((e): e is UrineEvent => e.kind === 'urine')!
    expect(a.t1 - a.t0).toBeCloseTo(DEFAULT_MODELED_FLOW_TIME_S, 9)
    expect(hud(none, M.urineActiveTime)).toEqual([])
    expect(hud(none, HUD_LOCAL.flowCurve)[0]).toMatchObject({
      value: 'modeled (default flow and duration; volume, flow and timing of the stream not measured)',
    })
    expect(validateScript(none)).toEqual([])
    const huge = compile(makeSession({ durationS: 4000, voids: [makeVoid({ ...noFlow, activeS: 3600 })] }), makeContext())
    const b = huge.events.find((e): e is UrineEvent => e.kind === 'urine')!
    expect(b.t1 - b.t0).toBeCloseTo(MAX_VOID_DRAWN_S, 9)
    expect(hud(huge, HUD_LOCAL.flowCurve)[0]!.value).toBe(MODELED_STREAM_CURVE_TEXT.activeTimeBounded)
    expect(hud(huge, HUD_LOCAL.flowCurve)[0]!.value).toContain('within 3 s to 2 min')
    expect(validateScript(huge)).toEqual([])
  })
})

describe('H6: records the device did not produce say so', () => {
  it('sessionSource compares in upper case and never echoes an unknown type', () => {
    expect(sessionSource('THRONE_DEVICE')).toBe('device')
    expect(sessionSource('throne_device')).toBe('device')
    expect(sessionSource('APP_IMAGE')).toBe('photo')
    expect(sessionSource('app_image')).toBe('photo')
    expect(sessionSource('MANUAL')).toBe('manual')
    expect(sessionSource('SOMETHING_NEW')).toBe('unrecognised')
    expect(sessionSource(undefined)).toBe('unrecognised')
  })

  it('a photo entry keeps its stool event and is labelled as a photo, seated with the posture assumed', () => {
    const s = byId('photo')
    const script = compile(s, ctx)
    expect(kinds(script)).toContain('stool')
    const source = hud(script, HUD_LOCAL.sessionSource)
    expect(source).toHaveLength(1)
    expect(source[0]).toMatchObject({ label: 'Record source', kind: 'modeled', value: SESSION_SOURCE_TEXT.photo })
    expect(source[0]!.value).toMatch(/posture assumed/)
    const caption = captions(script).find((c) => c.text === SOURCE_CAPTION.photo)!
    expect(caption.text).toMatch(/photo/)
    const firstStool = script.events.find((e) => e.kind === 'stool')!
    expect(caption.t0).toBe(firstStool.kind === 'stool' ? firstStool.t0 : -1)
    expect(script.posture).toBe('seated')
    expect(validateScript(script)).toEqual([])
  })

  it('a derived photo entry has no session length: the HUD says "not measured", never 0 s', () => {
    const s = byId('photo')
    // contract change 2026-12-11: not timed by the device, so durationS is null
    expect(s.durationS).toBeNull()
    expect(s.metrics[M.sessionDuration]).toEqual({ v: null, reason: 'not timed by the device (photo or manual entry)' })
    const script = compile(s, ctx)
    expect(hud(script, M.sessionDuration)).toHaveLength(1)
    expect(hud(script, M.sessionDuration)[0]).toMatchObject({ value: 'not measured' })
    expect(hud(script, HUD_LOCAL.sessionClock)[0]!.value).toMatch(/^not measured/)
    expect(Number.isFinite(script.durationS)).toBe(true)
    expect(Number.isFinite(script.realDurationS)).toBe(true)
    expect(validateScript(script)).toEqual([])
  })

  it('a hand-built APP_IMAGE session of length 0 gets the same label', () => {
    const script = compile(
      makeSession({ type: 'APP_IMAGE', durationS: 0, stool: makeStool({ bristol: 5, timeToFirstS: null, activeEvacuationS: null }) }),
      makeContext(),
    )
    expect(hud(script, HUD_LOCAL.sessionSource)).toHaveLength(1)
    expect(captions(script).some((c) => /photo/.test(c.text))).toBe(true)
  })

  it('a manual entry is labelled as one', () => {
    const script = compile(makeSession({ type: 'MANUAL', durationS: 0, voids: [makeVoid({ qAvgMlS: null, qMaxMlS: null, flowAvailable: false })] }), makeContext())
    expect(hud(script, HUD_LOCAL.sessionSource)[0]!.value).toBe(SESSION_SOURCE_TEXT.manual)
    expect(captions(script).map((c) => c.text)).toContain(SOURCE_CAPTION.manual)
  })

  it('an unrecognised type says "unrecognised" and the raw string appears nowhere in the script', () => {
    const script = scriptOf('unknown')
    expect(hud(script, HUD_LOCAL.sessionSource)[0]!.value).toBe(SESSION_SOURCE_TEXT.unrecognised)
    expect(captions(script).map((c) => c.text)).toContain(SOURCE_CAPTION.unrecognised)
    expect(JSON.stringify(script)).not.toContain('SOMETHING_NEW')
    expect(validateScript(script)).toEqual([])
    // a free-text type is never echoed either
    const free = compile(makeSession({ type: 'free text with a name in it', voids: [makeVoid()] }), makeContext())
    expect(JSON.stringify(free)).not.toContain('free text')
    // an unrecognised record with a flowing void is still drawn seated: its posture is assumed
    expect(free.posture).toBe('seated')
  })

  it('device sessions carry no source item and no source caption', () => {
    for (const script of FIXTURE_SCRIPTS) {
      expect(hud(script, HUD_LOCAL.sessionSource), script.sessionId).toEqual([])
      expect(captions(script).map((c) => c.text).filter((t) => Object.values(SOURCE_CAPTION).includes(t)), script.sessionId).toEqual([])
    }
    expect(hud(scriptOf('pee'), HUD_LOCAL.sessionSource)).toEqual([])
  })
})

// ---------------------------------------------------------------------------------
// B2b: average flow without a peak (H3), lobes (H4), stool length label (C1), colour
// samples on the urine event (O5)
// ---------------------------------------------------------------------------------

const ds2 = derive(
  [
    realPeeOnly({ id: 'avg-only', startMs: at(7), volumeMl: 300, qAvgMlS: 15, avgOnly: true }),
    realPeeOnly({ id: 'pair', startMs: at(8), volumeMl: 300, qAvgMlS: 15, qMaxMlS: 25, colourRows: 300 }),
    realPeeOnly({ id: 'no-colour', startMs: at(9), colourRows: 0 }),
    realStoolOnly({ id: 'three-evac', startMs: at(10), evacuations: 3 }),
    realStoolOnly({ id: 'one-evac', startMs: at(11), evacuations: 1 }),
  ],
  UTC_SETTINGS,
  OPTS,
)
const ctx2 = { settings: { ...ds2.settings, posture: 'auto' as const }, registry: ds2.registry, demo: true }
const byId2 = (id: string): DerivedSession => ds2.sessions.find((s) => s.id === id)!
const urineOf = (script: FlushScript): UrineEvent => script.events.find((e): e is UrineEvent => e.kind === 'urine')!

describe('H3: a measured average flow without a peak is used and shown as measured', () => {
  it('planVoid keeps the device average and models only the peak', () => {
    const plan = planVoid(makeVoid({ volumeMl: 250, qAvgMlS: 15, qMaxMlS: null, flowAvailable: false, activeS: 20 }))
    expect(plan.kind).toBe('void')
    if (plan.kind !== 'void') return
    expect(plan.avgFlowSource).toBe('measured')
    expect(plan.qAvgMlS).toBe(15)
    expect(plan.flowTimeS).toBeCloseTo(250 / 15, 9)
    expect(plan.peakFlowSource).toBe('modeled')
    expect(plan.qMaxMlS).toBeCloseTo(15 / DEFAULT_SHAPE_FACTOR, 9)
    expect(plan.flowMeasured).toBe(false)
    expect(plan.flowInconsistent).toBe(false)
    // 20 s is within the expected active time margin of T = 16.7 s: one lobe
    expect(plan.lobeDurationsS).toHaveLength(1)
  })

  it('a real-shaped avg-only visit replays at the measured average, standing, not capped', () => {
    const s = byId2('avg-only')
    expect([s.voids[0]!.flowAvailable, s.voids[0]!.avgFlowAvailable]).toEqual([false, true])
    const script = compile(s, ctx2)
    const ev = urineOf(script)
    expect(ev).toMatchObject({ avgFlowSource: 'measured', peakFlowSource: 'modeled', capped: false, flowMeasured: false })
    // drawn for T = V / Qavg = 20 s, not V / activeS
    expect(ev.t1 - ev.t0).toBeCloseTo(20, 6)
    expect(script.posture).toBe('standing')
    expect(resolvePosture({ hasStool: false, stool: null, voids: [makeVoid({ qMaxMlS: null, flowAvailable: false })] }, 'auto')).toBe('standing')
    expect(validateScript(script)).toEqual([])
  })

  it('the HUD shows the average and flow time as measured and derived, the peak as not measured (default shape)', () => {
    const script = compile(byId2('avg-only'), ctx2)
    expect(hud(script, M.urineFlowAvg)[0]).toMatchObject({ value: '15', kind: 'measured' })
    expect(hud(script, M.urineFlowTime)[0]).toMatchObject({ value: '20', kind: 'derived' })
    expect(hud(script, M.urineFlowMax)[0]).toMatchObject({ value: 'not measured (default shape)', unit: '' })
    for (const id of [M.urineFlowMax, M.urineShapeFactor, M.urineExitVelocityPeak]) {
      expect(hud(script, id).filter((h) => h.kind === 'measured'), id).toEqual([])
    }
    expect(hud(script, M.urineShapeFactor)).toEqual([])
    expect(hud(script, M.urineExitVelocityPeak)).toEqual([])
    expect(hud(script, HUD_LOCAL.urinePeakDrawn)).toEqual([])
    expect(hud(script, HUD_LOCAL.flowCurve)[0]!.value).toBe('reconstructed from the measured average (default shape; no usable peak)')
  })

  it('the pair keeps every peak readout, and a long void is flagged capped', () => {
    const pair = compile(byId2('pair'), ctx2)
    expect(urineOf(pair)).toMatchObject({ avgFlowSource: 'measured', peakFlowSource: 'measured', capped: false, flowMeasured: true })
    expect(hud(pair, M.urineFlowMax)[0]).toMatchObject({ value: '25', kind: 'measured' })
    expect(hud(pair, M.urineShapeFactor)).toHaveLength(1)
    const long = compile(makeSession({ durationS: 400, voids: [makeVoid({ volumeMl: 900, qAvgMlS: 3, qMaxMlS: 6, activeS: null })] }), makeContext())
    expect(urineOf(long)).toMatchObject({ capped: true, flowMeasured: false, avgFlowSource: 'measured', peakFlowSource: 'measured' })
    expect(validateScript(long)).toEqual([])
  })
})

describe('C1: the stool length names all evacuations when there are several', () => {
  it('labels the session total "all evacuations combined" above one evacuation only', () => {
    const three = hud(compile(byId2('three-evac'), ctx2), M.stoolLength)[0]!
    expect(three.label).toBe(STOOL_LENGTH_ALL_EVACUATIONS_LABEL)
    expect(three.label).toMatch(/evacuations combined/)
    const one = hud(compile(byId2('one-evac'), ctx2), M.stoolLength)[0]!
    expect(one.label).not.toMatch(/evacuations combined/)
    const unknown = hud(compile(makeSession({ stool: makeStool({ bristol: 4, evacuations: null }) }), makeContext()), M.stoolLength)[0]!
    expect(unknown.label).not.toMatch(/evacuations combined/)
    // Bristol 1 keeps its own wording (its pieces are combined already), as in the
    // session view's stoolLengthLabel
    for (const evacuations of [1, 3]) {
      const pellets = hud(compile(makeSession({ stool: makeStool({ bristol: 1, evacuations }) }), makeContext()), M.stoolLength)[0]!
      expect(pellets.label).toBe('Stool length, all pieces combined (modeled)')
    }
  })
})

describe('O5: the urine event carries the measured colour samples', () => {
  it('derive keeps at most 64 time-ordered samples per void, timed from the void instant', () => {
    const v = byId2('pair').voids[0]!
    const samples = v.colorSamples!
    expect(samples.length).toBe(MAX_COLOR_SAMPLES)
    expect(samples.every((s, i) => i === 0 || s.offsetS >= samples[i - 1]!.offsetS)).toBe(true)
    expect(samples[0]!.offsetS).toBeGreaterThan(0)
    expect(samples.every((s) => /^#[0-9a-f]{6}$/.test(s.hex))).toBe(true)
    expect(byId2('no-colour').voids[0]!.colorSamples).toEqual([])
  })

  it('the event keeps only the samples taken while the stream is drawn, as measured, offset from t0', () => {
    const s = byId2('pair')
    const script = compile(s, ctx2)
    const ev = urineOf(script)
    const samples = ev.colorSamples!
    const lengthS = ev.t1 - ev.t0
    expect(samples.length).toBeGreaterThan(0)
    expect(samples.length).toBeLessThanOrEqual(MAX_COLOR_SAMPLES)
    for (const x of samples) {
      expect(x.kind).toBe('measured')
      expect(x.offsetS).toBeGreaterThanOrEqual(0)
      expect(x.offsetS).toBeLessThanOrEqual(lengthS)
    }
    // the void is drawn at its row (the session start), so offsets are the derived ones
    const derivedInside = s.voids[0]!.colorSamples!.filter((x) => x.offsetS <= lengthS)
    expect(samples.map((x) => [x.offsetS, x.hex])).toEqual(derivedInside.map((x) => [x.offsetS, x.hex]))
    expect(validateScript(script)).toEqual([])
  })

  it('is empty when the colour is missing, and drops invalid or out-of-stream samples', () => {
    expect(urineOf(compile(byId2('no-colour'), ctx2)).colorSamples).toEqual([])
    const ev = urineOf(
      compile(
        makeSession({
          voids: [
            makeVoid({
              t: TEST_START,
              volumeMl: 300,
              qAvgMlS: 15,
              qMaxMlS: 25,
              activeS: null,
              colorHex: '#e0c060',
              colorSamples: [
                { offsetS: -1, hex: '#111111' },
                { offsetS: 5, hex: '#E0C060' },
                { offsetS: 6, hex: 'yellow' },
                { offsetS: 10, hex: '#d0b050' },
                { offsetS: 25, hex: '#222222' },
              ],
            }),
          ],
        }),
        makeContext(),
      ),
    )
    expect(ev.colorSamples).toEqual([
      { offsetS: 5, hex: '#e0c060', kind: 'measured' },
      { offsetS: 10, hex: '#d0b050', kind: 'measured' },
    ])
    // a default colour carries no samples, even when the record has some
    const unmeasured = urineOf(
      compile(makeSession({ voids: [makeVoid({ colorHex: null, colorSamples: [{ offsetS: 1, hex: '#e0c060' }] })] }), makeContext()),
    )
    expect(unmeasured.colorSamples).toEqual([])
  })

  it('samples follow the void when it is drawn off the session start', () => {
    // a void whose row is 30 s into the session: its sample 2 s after the row is 2 s into the event
    const t = new Date(Date.parse(TEST_START) + 30_000).toISOString()
    const ev = urineOf(
      compile(
        makeSession({ voids: [makeVoid({ t, activeS: null, colorSamples: [{ offsetS: 2, hex: '#e0c060' }] })] }),
        makeContext(),
      ),
    )
    expect(ev.timing).toBe('delivered')
    expect(ev.colorSamples).toEqual([{ offsetS: 2, hex: '#e0c060', kind: 'measured' }])
  })

  it('decimateEvenly keeps the first and the last and spreads the rest evenly', () => {
    const xs = Array.from({ length: 488 }, (_, i) => i)
    const d = decimateEvenly(xs, 64)
    expect(d).toHaveLength(64)
    expect(d[0]).toBe(0)
    expect(d[63]).toBe(487)
    expect(d.every((x, i) => i === 0 || x > d[i - 1]!)).toBe(true)
    expect(decimateEvenly([1, 2, 3], 64)).toEqual([1, 2, 3])
    expect(decimateEvenly([1, 2, 3], 1)).toEqual([1])
    expect(decimateEvenly([1, 2, 3], 0)).toEqual([])
  })

  it('validateScript rejects malformed colour samples', () => {
    const script = compile(byId2('pair'), ctx2)
    const ev = urineOf(script)
    const bad = (colorSamples: unknown, over: Partial<UrineEvent> = {}) =>
      validateScript({ ...script, events: script.events.map((e) => (e === ev ? { ...ev, ...over, colorSamples } as UrineEvent : e)) })
    expect(bad([{ offsetS: -1, hex: '#e0c060', kind: 'measured' }]).join(' ')).toMatch(/colorSamples\[0\]/)
    expect(bad([{ offsetS: 1, hex: 'yellow', kind: 'measured' }]).join(' ')).toMatch(/colorSamples\[0\]/)
    expect(bad([{ offsetS: 1, hex: '#e0c060', kind: 'modeled' }]).join(' ')).toMatch(/colorSamples\[0\]/)
    expect(bad([{ offsetS: 2, hex: '#e0c060', kind: 'measured' }, { offsetS: 1, hex: '#e0c060', kind: 'measured' }]).join(' ')).toMatch(/time order/)
    expect(bad(Array.from({ length: 65 }, () => ({ offsetS: 1, hex: '#e0c060', kind: 'measured' }))).join(' ')).toMatch(/more than 64/)
    expect(bad([{ offsetS: 1, hex: '#e0c060', kind: 'measured' }], { colorMeasured: false }).join(' ')).toMatch(/not measured/)
    expect(bad([], { peakFlowSource: 'modeled', flowMeasured: true }).join(' ')).toMatch(/peak flow is modeled/)
    expect(bad([], { capped: true, flowMeasured: true }).join(' ')).toMatch(/capped/)
  })
})

describe('hand fixtures carry a Bristol provenance derive could produce', () => {
  // Re-derive each fixture's Bristol type from the raw shape it carries (scores and rows),
  // so a fixture can never show a source that normalise.ts bristolFact would not choose.
  for (const fixture of FIXTURE_SESSIONS) {
    if (fixture.stool?.bristol == null) continue
    it(fixture.id, () => {
      const raw: ThroneSession = {
        id: fixture.id,
        userId: 'demo-user',
        startTime: fixture.start,
        endTime: fixture.end!,
        created: fixture.start,
        updated: fixture.updated ?? fixture.start,
        status: 'COMPLETED',
        type: fixture.type,
        hasStool: fixture.hasStool,
        hasUrination: fixture.hasUrination,
        scores: fixture.scores as ThroneSession['scores'],
        metrics: Object.values(fixture.rawSeries ?? {}).flat(),
      }
      const derived = normaliseSession(raw, UTC_SETTINGS)!
      expect(derived.stool?.bristol).toBe(fixture.stool!.bristol)
      expect(fixture.stool!.bristolSource).toBe(derived.stool?.bristolSource)
      expect(fixture.metrics[M.stoolBristol]?.src).toBe(derived.metrics[M.stoolBristol]?.src)
    })
  }
})

describe('a modeled stream never calls a measured flow not measured (review of 2026-12-11)', () => {
  // a pee-only visit whose urine.volume row is '0': derive keeps the volume unusable but the
  // device's average and peak flow measured (flowAvailable), so the stream is modeled
  const rejectedDs = derive(
    [realPeeOnly({ id: 'rejected', startMs: at(7) })].map((s) => ({
      ...s,
      metrics: (s.metrics ?? []).map((m) => (m.series === 'urine.volume' ? { ...m, value: '0' } : m)),
    })),
    UTC_SETTINGS,
    OPTS,
  )
  const session = rejectedDs.sessions[0]!
  const script = compile(session, { settings: { ...rejectedDs.settings, posture: 'auto' }, registry: rejectedDs.registry, demo: true })

  it('derive keeps the flow measured beside the unusable volume', () => {
    const v = session.voids[0]!
    expect(v.flowAvailable).toBe(true)
    expect(v.qAvgMlS).toBeGreaterThan(0)
    expect(v.qMaxMlS).toBeGreaterThan(0)
  })

  it('draws a modeled stream at the default flow, never the device flow', () => {
    const ev = script.events.find((e): e is UrineEvent => e.kind === 'urine')!
    expect(ev).toMatchObject({ volumeMeasured: false, flowMeasured: false, avgFlowSource: 'default', peakFlowSource: 'modeled' })
    expect(validateScript(script)).toEqual([])
  })

  it('shows the measured average and peak flow as measured, and the caption omits "and flow"', () => {
    const v = session.voids[0]!
    expect(hud(script, M.urineVolume)).toEqual([expect.objectContaining({ value: 'not measured (stream modeled)', kind: 'derived' })])
    expect(hud(script, M.urineFlowAvg)).toEqual([expect.objectContaining({ value: String(v.qAvgMlS), kind: 'measured' })])
    expect(hud(script, M.urineFlowMax)).toEqual([expect.objectContaining({ value: String(v.qMaxMlS), kind: 'measured' })])
    expect(hud(script, HUD_LOCAL.flowCurve)).toEqual([
      expect.objectContaining({ value: MODELED_STREAM_FLOW_MEASURED_CURVE_TEXT.activeTime, kind: 'modeled' }),
    ])
    // nothing of the drawing is shown as a device quantity
    expect(hud(script, M.urineExitVelocityPeak)).toEqual([])
    expect(hud(script, M.urineShapeFactor)).toEqual([])
    const texts = captions(script).map((c) => c.text)
    expect(texts).toContain(CAPTION_STREAM_MODELED_FLOW_MEASURED)
    expect(CAPTION_STREAM_MODELED_FLOW_MEASURED).toBe('Urination detected; volume not measured, stream modeled')
    expect(texts).not.toContain(CAPTION_STREAM_MODELED)
    for (const h of script.hud) expect(`${h.label}: ${h.value}`).not.toMatch(/\bflow not measured|flow and timing of the stream not measured/i)
    // no flow readout of this void says the measured flow is missing
    expect(script.hud.filter((h) => /flow/i.test(h.label) && /^not measured/i.test(h.value))).toEqual([])
  })

  it('planVoid records the device flow it does not draw; a combined visit has none', () => {
    const rejected = planVoid(makeVoid({ volumeMl: null, qAvgMlS: 14, qMaxMlS: 25, flowAvailable: true, activeS: 30 }))
    expect(rejected).toMatchObject({ volumeSource: 'modeled', deviceFlowNotDrawn: { qAvgMlS: 14, qMaxMlS: 25 } })
    // F2: an average without a peak is still a measurement
    const avgOnly = planVoid(makeVoid({ volumeMl: null, qAvgMlS: 14, qMaxMlS: null, flowAvailable: false, avgFlowAvailable: true, activeS: 30 }))
    expect(avgOnly).toMatchObject({ deviceFlowNotDrawn: { qAvgMlS: 14, qMaxMlS: null } })
    const combined = planVoid(makeVoid({ volumeMl: null, qAvgMlS: null, qMaxMlS: null, flowAvailable: false, avgFlowAvailable: false }))
    expect(combined).toMatchObject({ volumeSource: 'modeled', deviceFlowNotDrawn: null })
    expect(planVoid(makeVoid())).toMatchObject({ volumeSource: 'measured', deviceFlowNotDrawn: null })
  })

  it('an average without a peak shows the average measured and the peak not measured', () => {
    const s = compile(
      makeSession({ voids: [makeVoid({ volumeMl: null, qAvgMlS: 14, qMaxMlS: null, flowAvailable: false, avgFlowAvailable: true, activeS: 30 })] }),
      makeContext(),
    )
    expect(hud(s, M.urineFlowAvg)).toEqual([expect.objectContaining({ value: '14', kind: 'measured' })])
    expect(hud(s, M.urineFlowMax)).toEqual([expect.objectContaining({ value: 'not measured', kind: 'derived' })])
    expect(validateScript(s)).toEqual([])
  })
})

describe('a default-length modeled stream stays inside a shorter recorded session (review of 2026-12-11)', () => {
  const noActive = makeVoid({ volumeMl: null, qAvgMlS: null, qMaxMlS: null, activeS: null, flowAvailable: false })

  it('planVoid shortens the 20 s default to the recorded length, floored at 3 s', () => {
    expect(planVoid(noActive, { recordedS: 8 })).toMatchObject({ durationS: 8, modeledFlowTime: { basis: 'default', bounded: true } })
    expect(planVoid(noActive, { recordedS: 1 })).toMatchObject({ durationS: UNMEASURED_VOID_CAPTION_S, modeledFlowTime: { basis: 'default', bounded: true } })
    // a known length of 0 (end equals start) is known, so the 3 s floor applies, not the 20 s default
    expect(planVoid(noActive, { recordedS: 0 })).toMatchObject({ durationS: UNMEASURED_VOID_CAPTION_S, modeledFlowTime: { basis: 'default', bounded: true } })
    // an unknown length leaves the default
    expect(planVoid(noActive, { recordedS: Infinity }).durationS).toBe(DEFAULT_MODELED_FLOW_TIME_S)
    expect(planVoid(noActive, { recordedS: Number.NaN }).durationS).toBe(DEFAULT_MODELED_FLOW_TIME_S)
    expect(planVoid(noActive, { recordedS: 60 })).toMatchObject({ durationS: DEFAULT_MODELED_FLOW_TIME_S, modeledFlowTime: { basis: 'default', bounded: false } })
    expect(planVoid(noActive)).toMatchObject({ durationS: DEFAULT_MODELED_FLOW_TIME_S })
    // a measured active time is not shortened by the session length
    expect(planVoid(makeVoid({ volumeMl: null, activeS: 22 }), { recordedS: 8 }).durationS).toBeCloseTo(22 / EXPECTED_ACTIVE_FLOW_RATIO, 9)
  })

  it('an 8 s session draws an 8 s stream and the replay does not run past the recorded end', () => {
    const s = compile(makeSession({ durationS: 8, hasUrination: true, voids: [noActive] }), makeContext())
    const ev = s.events.find((e): e is UrineEvent => e.kind === 'urine')!
    expect(ev.t1 - ev.t0).toBeCloseTo(8, 9)
    expect(hud(s, HUD_LOCAL.sessionClock)).toEqual([])
    expect(hud(s, HUD_LOCAL.flowCurve)[0]!.value).toBe(MODELED_STREAM_CURVE_TEXT.default)
    expect(validateScript(s)).toEqual([])
  })
})
