/**
 * ssd-03: where a void is drawn relative to its delivered timestamp, and how the replay
 * says so. VoidRecord.t is the timestamp as delivered; whether it marks the start or the
 * end of the void is undocumented (src/contracts/derived.ts, clarifications).
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { DerivedDataset, DerivedSession, VoidRecord } from '../contracts/derived.ts'
import { makeRng, realTimeAt } from '../contracts/emission.ts'
import type { CaptionEvent, FlushScript, UrineEvent } from '../contracts/script.ts'
import { compile, placeVoids, realDurationOf } from './compile.ts'
import {
  CAPTION_TIMING_AS_END,
  CAPTION_TIMING_FITTED,
  CAPTION_TIMING_NOT_MEASURED,
  INTRO_S,
  TIMING_CAPTION_S,
  VOID_TIMING_TOLERANCE_S,
} from './constants.ts'
import { HUD_LOCAL, VOID_TIMING_TEXT } from './hud.ts'
import { TEST_START, makeContext, makeSession, makeStool, makeVoid, randomSession } from './testing.ts'
import { planVoid } from './urine.ts'
import { validateScript } from './validate.ts'

const ctx = makeContext()
const TIMING_CAPTIONS = [CAPTION_TIMING_AS_END, CAPTION_TIMING_FITTED, CAPTION_TIMING_NOT_MEASURED]

function at(offsetS: number): string {
  return new Date(Date.parse(TEST_START) + offsetS * 1000).toISOString()
}

/** A 300 mL void at 12 mL/s: 25 s of flow, no pauses. */
function void25(overrides: Partial<VoidRecord> = {}): VoidRecord {
  return makeVoid({ volumeMl: 300, qAvgMlS: 12, qMaxMlS: 20, activeS: null, ...overrides })
}

function urineOf(script: FlushScript): UrineEvent[] {
  return script.events.filter((e): e is UrineEvent => e.kind === 'urine')
}

function timingItems(script: FlushScript): { label: string; value: string; kind: string; unit: string }[] {
  return script.hud
    .filter((h) => h.id === HUD_LOCAL.urineTiming)
    .map(({ label, value, kind, unit }) => ({ label, value, kind, unit }))
}

function timingCaptions(script: FlushScript): CaptionEvent[] {
  return script.events.filter((e): e is CaptionEvent => e.kind === 'caption' && TIMING_CAPTIONS.includes(e.text))
}

describe('void placement (ssd-03)', () => {
  it('reads the timestamp as the start when the void then fits the session: measured timing, no label', () => {
    const script = compile(makeSession({ durationS: 70, voids: [void25({ t: at(20) })] }), ctx)
    const [urine] = urineOf(script)
    expect(realTimeAt(script, urine!.t0)).toBeCloseTo(20, 9)
    expect(timingItems(script)).toEqual([])
    expect(timingCaptions(script)).toEqual([])
    expect(validateScript(script)).toEqual([])
  })

  it('reads the timestamp as the END when the start reading overruns the session and the end reading fits', () => {
    // the reviewer's case: timestamp 49 s into a 70 s session, 36.9 s of flow
    const v = makeVoid({ t: at(49), volumeMl: 369, qAvgMlS: 10, qMaxMlS: 17, activeS: null })
    const script = compile(makeSession({ durationS: 70, voids: [v] }), ctx)
    const [urine] = urineOf(script)
    expect(realTimeAt(script, urine!.t1)).toBeCloseTo(49, 9)
    expect(realTimeAt(script, urine!.t0)).toBeCloseTo(49 - 36.9, 9)
    // the drawn start is 36.9 s away from the delivered timestamp, and the replay says so
    expect(timingItems(script)).toEqual([
      { label: 'Void timing', value: VOID_TIMING_TEXT['as-end'], kind: 'modeled', unit: '' },
    ])
    const [caption] = timingCaptions(script)
    expect(caption!.text).toBe(CAPTION_TIMING_AS_END)
    expect(caption!.t0).toBe(urine!.t0)
    expect(caption!.t1).toBeCloseTo(urine!.t0 + TIMING_CAPTION_S, 9)
    expect(validateScript(script)).toEqual([])
  })

  it('places the void to fit the session when neither reading fits, and labels it', () => {
    // 25 s of flow, timestamp at 10 s, session of 30 s: the start reading overruns (35 s)
    // and the end reading underruns the session start (-15 s)
    const script = compile(makeSession({ durationS: 30, voids: [void25({ t: at(10) })] }), ctx)
    const [urine] = urineOf(script)
    expect(realTimeAt(script, urine!.t0)).toBeCloseTo(5, 9)
    expect(timingItems(script)).toEqual([
      { label: 'Void timing', value: 'placed to fit the session', kind: 'modeled', unit: '' },
    ])
    expect(timingCaptions(script).map((c) => c.text)).toEqual([CAPTION_TIMING_FITTED])
    expect(validateScript(script)).toEqual([])
  })

  it('does not read the timestamp as the end when that would run into the previous void', () => {
    const voids = [
      void25({ index: 0, t: at(5) }), // 5..30 as a start
      void25({ index: 1, t: at(50) }), // as a start 50..75 overruns 60; as an end 25..50 overlaps void 0
    ]
    const session = makeSession({ durationS: 60, voids })
    const placements = placeVoids(session, voids.map((v) => planVoid(v, { recordedS: realDurationOf(session) })), realDurationOf(session))
    expect(placements.map((p) => p.timing)).toEqual(['delivered', 'fitted'])
    // pulled back so the lane ends with the session, behind the first void
    expect(placements[1]!.startS).toBeCloseTo(35, 9)
    expect(placements[0]!.startS).toBeCloseTo(5, 9)
    const script = compile(session, ctx)
    expect(timingItems(script)).toEqual([
      { label: 'Void timing (void 2)', value: 'placed to fit the session', kind: 'modeled', unit: '' },
    ])
    expect(validateScript(script)).toEqual([])
  })

  it('a void without a timestamp is placed by the model and says "not measured"', () => {
    const script = compile(makeSession({ durationS: 120, voids: [void25({ t: null })] }), ctx)
    const [urine] = urineOf(script)
    expect(realTimeAt(script, urine!.t0)).toBe(0)
    expect(timingItems(script)).toEqual([
      { label: 'Void timing', value: 'not measured (modeled placement)', kind: 'modeled', unit: '' },
    ])
    expect(timingCaptions(script).map((c) => c.text)).toEqual([CAPTION_TIMING_NOT_MEASURED])
  })

  it('labels a void whose timestamp lies outside the session, in either direction', () => {
    for (const offsetS of [-40, 500]) {
      const script = compile(makeSession({ durationS: 120, voids: [void25({ t: at(offsetS) })] }), ctx)
      expect(timingItems(script).map((h) => h.value), `offset ${offsetS}`).toEqual(['placed to fit the session'])
      expect(validateScript(script)).toEqual([])
    }
  })

  it('a move within the tolerance is not worth a label; a larger one is', () => {
    const within = makeSession({ durationS: 60, voids: [void25({ t: at(35 + VOID_TIMING_TOLERANCE_S - 0.1) })] })
    expect(timingItems(compile(within, ctx))).toEqual([])
    // overrunning by a rounding error is still a start; overrunning by more reads as the end
    const beyond = makeSession({ durationS: 60, voids: [void25({ t: at(35 + VOID_TIMING_TOLERANCE_S + 0.1) })] })
    expect(timingItems(compile(beyond, ctx)).map((h) => h.value)).toEqual([VOID_TIMING_TEXT['as-end']])
  })

  it('labels the timing of a void without a volume too: its modeled stream gets the timing caption', () => {
    const v = makeVoid({ t: null, volumeMl: null, qAvgMlS: null, qMaxMlS: null, flowAvailable: false })
    const script = compile(makeSession({ durationS: 60, voids: [v] }), ctx)
    expect(timingItems(script).map((h) => h.value)).toEqual(['not measured (modeled placement)'])
    const [stream] = urineOf(script)
    expect(stream!.volumeMeasured).toBe(false)
    expect(timingCaptions(script)).toHaveLength(1)
    expect(timingCaptions(script)[0]!.t0).toBeCloseTo(stream!.t0, 9)
  })

  it('the caption-only fallback labels its timing without a second caption', () => {
    // a measured volume so small that its flow time underflows: no curve can carry it
    const v = makeVoid({ t: null, volumeMl: 1e-320, qAvgMlS: 1e300, qMaxMlS: 1e305, flowAvailable: true })
    const script = compile(makeSession({ durationS: 60, voids: [v] }), ctx)
    expect(urineOf(script)).toEqual([])
    expect(timingItems(script).map((h) => h.value)).toEqual(['not measured (modeled placement)'])
    expect(timingCaptions(script)).toEqual([])
  })

  it('the timing caption never outlasts a short void', () => {
    const v = makeVoid({ t: null, volumeMl: 12, qAvgMlS: 12, qMaxMlS: 20, activeS: null })
    const script = compile(makeSession({ durationS: 60, voids: [v] }), ctx)
    const [urine] = urineOf(script)
    const [caption] = timingCaptions(script)
    expect(caption!.t1).toBeCloseTo(urine!.t1, 9)
    expect(validateScript(script)).toEqual([])
  })

  /**
   * Intro consistency (wave 2 playground report). The intro is INTRO_S with the real
   * clock held at 0 in every replay. What follows is the real wait before the first
   * event. A playground-style session (void without a timestamp, stool at lead + flow +
   * gap) therefore starts its void right after the intro, labelled as a modeled
   * placement; the lead-in is drawn as a wait only when the void carries a timestamp.
   */
  it('the intro is the same in every replay; a lead-in is a wait only when the void has a timestamp', () => {
    const LEAD_S = 3
    const GAP_S = 4
    const flowS = 25
    const playground = (t: string | null): DerivedSession =>
      makeSession({
        durationS: LEAD_S + flowS + GAP_S + 20 + 15,
        voids: [void25({ t })],
        stool: makeStool({ bristol: 4, timeToFirstS: LEAD_S + flowS + GAP_S, activeEvacuationS: 10, evacuations: 1 }),
      })

    const untimed = compile(playground(null), ctx)
    const timed = compile(playground(at(LEAD_S)), ctx)
    for (const script of [untimed, timed, compile(makeSession({ durationS: 60, voids: [], stool: null }), ctx)]) {
      expect(script.timeline[0]).toEqual({ simT: 0, realT: 0 })
      expect(script.timeline[1]).toEqual({ simT: INTRO_S, realT: 0 })
      expect(validateScript(script)).toEqual([])
    }
    // no timestamp: straight after the intro, and the replay says the placement is modeled
    expect(urineOf(untimed)[0]!.t0).toBe(INTRO_S)
    expect(timingItems(untimed).map((h) => h.value)).toEqual(['not measured (modeled placement)'])
    // with the timestamp: the 3 s lead-in plays as a real-speed wait, nothing to label
    expect(urineOf(timed)[0]!.t0).toBeCloseTo(INTRO_S + LEAD_S, 9)
    expect(realTimeAt(timed, urineOf(timed)[0]!.t0)).toBeCloseTo(LEAD_S, 9)
    expect(timingItems(timed)).toEqual([])
    // either way the stool starts where the session says, on the real clock
    for (const script of [untimed, timed]) {
      const stool = script.events.find((e) => e.kind === 'stool')!
      expect(realTimeAt(script, (stool as { t0: number }).t0)).toBeCloseTo(LEAD_S + flowS + GAP_S, 9)
    }
  })

  /**
   * The invariant behind all of the above, over generated and demo sessions: a void is
   * either drawn within the tolerance of its delivered timestamp, or the HUD carries a
   * modeled timing item for it (and a caption when it is drawn as a urine event).
   */
  function checkLabelled(session: DerivedSession, script: FlushScript): Record<string, number> {
    const voids = [...session.voids].sort((a, b) => a.index - b.index)
    const placements = placeVoids(session, voids.map((v) => planVoid(v, { recordedS: realDurationOf(session) })), realDurationOf(session))
    const counts: Record<string, number> = { delivered: 0, 'as-end': 0, fitted: 0, none: 0 }
    const items = script.hud.filter((h) => h.id === HUD_LOCAL.urineTiming)
    let expectedItems = 0
    let expectedCaptions = 0
    voids.forEach((v, i) => {
      const { timing, startS } = placements[i]!
      counts[timing] = (counts[timing] ?? 0) + 1
      const delivered = typeof v.t === 'string' ? (Date.parse(v.t) - Date.parse(session.start)) / 1000 : null
      const offTimestamp = delivered === null || !Number.isFinite(delivered) || Math.abs(startS - delivered) > VOID_TIMING_TOLERANCE_S
      expect(timing !== 'delivered', `${session.id} void ${v.index}`).toBe(offTimestamp)
      if (timing !== 'delivered') {
        expectedItems++
        if (planVoid(v, { recordedS: realDurationOf(session) }).kind === 'void') expectedCaptions++
      }
    })
    expect(items, session.id).toHaveLength(expectedItems)
    for (const item of items) {
      expect(item.kind).toBe('modeled')
      expect(item.unit).toBe('')
      expect(Object.values(VOID_TIMING_TEXT)).toContain(item.value)
    }
    expect(timingCaptions(script), session.id).toHaveLength(expectedCaptions)
    return counts
  }

  it('every void off its timestamp is labelled: 300 generated sessions', () => {
    const rng = makeRng(0x55d03)
    const total: Record<string, number> = {}
    for (let i = 0; i < 300; i++) {
      const session = randomSession(rng, i)
      const counts = checkLabelled(session, compile(session, ctx))
      for (const [k, n] of Object.entries(counts)) total[k] = (total[k] ?? 0) + n
    }
    expect(total.delivered).toBeGreaterThan(20)
    expect(total.none).toBeGreaterThan(100)
  })

  it('every void off its timestamp is labelled: the whole demo dataset', () => {
    const dataset = JSON.parse(
      readFileSync(new URL('../../fixtures/demo/derived.json', import.meta.url), 'utf8'),
    ) as DerivedDataset
    const demoCtx = { settings: dataset.settings, registry: dataset.registry, demo: dataset.demo }
    const total: Record<string, number> = {}
    let voids = 0
    for (const session of dataset.sessions) {
      voids += session.voids.length
      const counts = checkLabelled(session, compile(session, demoCtx))
      for (const [k, n] of Object.entries(counts)) total[k] = (total[k] ?? 0) + n
    }
    expect(voids).toBeGreaterThan(500)
    expect(Object.values(total).reduce((a, b) => a + b, 0)).toBe(voids)
    // nothing is moved silently any more; a void that is not at its timestamp says why
    expect(total.delivered! + total['as-end']! + total.fitted! + total.none!).toBe(voids)
  })
})
