/**
 * Round 2 contract changes: a nullable session duration, the optional per-event timing
 * and average-flow provenance, and the cap on the number of voids drawn per session.
 */
import { describe, expect, it } from 'vitest'
import type { DerivedSession, VoidRecord } from '../contracts/derived.ts'
import type { FlushScript, UrineEvent } from '../contracts/script.ts'
import { makeRng, realTimeAt } from '../contracts/emission.ts'
import { compile, knownRealDurationOf, realDurationOf } from './compile.ts'
import { FLUSH_S, MAX_VOID_DRAWN_S, MAX_VOIDS_DRAWN, OUTRO_S, WRAP_MAX_S } from './constants.ts'
import { HUD_LOCAL } from './hud.ts'
import { TEST_START, hostileSession, makeContext, makeSession, makeStool, makeVoid, randomSession } from './testing.ts'
import { validateScript } from './validate.ts'

const ctx = makeContext()

function at(offsetS: number): string {
  return new Date(Date.parse(TEST_START) + offsetS * 1000).toISOString()
}

function urine(script: FlushScript): UrineEvent[] {
  return script.events.filter((e): e is UrineEvent => e.kind === 'urine')
}

function hud(script: FlushScript, id: string) {
  return script.hud.filter((item) => item.id === id)
}

describe('unknown session duration (DerivedSession.durationS null)', () => {
  const unknown = (overrides: Partial<DerivedSession>): DerivedSession =>
    makeSession({ durationS: null, totalSessionS: null, ...overrides })

  it('is unknown, never 0', () => {
    expect(knownRealDurationOf({ durationS: null, totalSessionS: null })).toBeNull()
    expect(knownRealDurationOf({ durationS: Number.NaN, totalSessionS: null })).toBeNull()
    expect(knownRealDurationOf({ durationS: 0, totalSessionS: null })).toBe(0)
    expect(knownRealDurationOf({ durationS: null, totalSessionS: 42 })).toBe(42)
    // The numeric helper is unchanged for callers that need a number.
    expect(realDurationOf({ durationS: null, totalSessionS: null })).toBe(0)
  })

  it('builds the real clock from the events alone and keeps the delivered timestamp', () => {
    const session = unknown({
      voids: [makeVoid({ t: at(40), volumeMl: 300, qAvgMlS: 15, qMaxMlS: 25, activeS: 20 })],
    })
    const script = compile(session, ctx)
    expect(validateScript(script)).toEqual([])
    const [ev] = urine(script)
    expect(ev).toBeDefined()
    // 300 / 15 = 20 s of flow starting at 40 s: the clock covers exactly that.
    expect(script.realDurationS).toBeCloseTo(60, 9)
    expect(realTimeAt(script, ev!.t0)).toBeCloseTo(40, 9)
    expect(realTimeAt(script, ev!.t1)).toBeCloseTo(60, 9)
    expect(ev!.timing).toBe('delivered')
    // Not drawn as a zero-length session: no held clock, no modeled placement.
    expect(hud(script, HUD_LOCAL.urineTiming)).toEqual([])
    const clock = hud(script, HUD_LOCAL.sessionClock)
    expect(clock).toHaveLength(1)
    expect(clock[0]!.kind).toBe('modeled')
    expect(clock[0]!.value).toMatch(/^not measured/)
    expect(clock[0]!.value).not.toMatch(/held/)
    const duration = hud(script, 'session.duration')
    expect(duration).toHaveLength(1)
    expect(duration[0]!.value).toBe('not measured')
    expect(duration[0]!.unit).toBe('')
  })

  it('differs from a recorded length of 0, which holds the clock', () => {
    const v = makeVoid({ t: at(40), volumeMl: 300, qAvgMlS: 15, qMaxMlS: 25, activeS: 20 })
    const zero = compile(makeSession({ durationS: 0, voids: [v] }), ctx)
    const none = compile(unknown({ voids: [v] }), ctx)
    expect(zero.realDurationS).toBe(0)
    expect(hud(zero, HUD_LOCAL.sessionClock)[0]!.value).toMatch(/held/)
    expect(none.realDurationS).toBeGreaterThan(0)
  })

  it('places measured stool timing and keeps it at real speed', () => {
    const script = compile(
      unknown({ stool: makeStool({ timeToFirstS: 100, evacuations: 1, tpWads: 2, wrapUpS: null }) }),
      ctx,
    )
    expect(validateScript(script)).toEqual([])
    const stool = script.events.find((e) => e.kind === 'stool')!
    expect(realTimeAt(script, stool.t0)).toBeCloseTo(100, 6)
    expect(script.realDurationS).toBeCloseTo(100 + (stool.t1 - stool.t0), 6)
    expect(hud(script, HUD_LOCAL.sessionClock)[0]!.value).toMatch(/^not measured/)
  })

  it('a session with no events and no length still compiles to a valid replay', () => {
    const script = compile(unknown({}), ctx)
    expect(validateScript(script)).toEqual([])
    expect(script.realDurationS).toBe(0)
    expect(script.events.filter((e) => e.kind === 'flush')).toHaveLength(1)
    expect(hud(script, HUD_LOCAL.sessionClock)).toHaveLength(1)
  })

  it('the vendor total still wins when only the end time is missing', () => {
    const script = compile(unknown({ totalSessionS: 90, voids: [makeVoid()] }), ctx)
    expect(script.realDurationS).toBe(90)
    expect(hud(script, HUD_LOCAL.sessionClock)).toEqual([])
  })
})

describe('UrineEvent.timing and UrineEvent.avgFlowSource', () => {
  it('reports where the average flow came from', () => {
    const script = compile(
      makeSession({
        voids: [
          makeVoid({ index: 0 }),
          makeVoid({ index: 1, flowAvailable: false, qAvgMlS: null, qMaxMlS: null, activeS: 30 }),
          makeVoid({ index: 2, flowAvailable: false, qAvgMlS: null, qMaxMlS: null, activeS: null }),
        ],
        durationS: 600,
      }),
      ctx,
    )
    expect(urine(script).map((e) => e.avgFlowSource)).toEqual(['measured', 'active-time', 'default'])
  })

  it('reports how each void was placed', () => {
    // 300 mL at 15 mL/s = 20 s. Session of 60 s.
    const v = (index: number, t: string | null): VoidRecord =>
      makeVoid({ index, t, volumeMl: 300, qAvgMlS: 15, qMaxMlS: 25, activeS: 20 })
    const timings = (voids: VoidRecord[]): (string | undefined)[] =>
      urine(compile(makeSession({ durationS: 60, voids }), ctx)).map((e) => e.timing)
    expect(timings([v(0, at(10))])).toEqual(['delivered'])
    expect(timings([v(0, at(55))])).toEqual(['as-end'])
    expect(timings([v(0, null)])).toEqual(['none'])
    // The second void cannot start at 55 (overruns) nor end there (overlaps the first).
    expect(timings([v(0, at(30)), v(1, at(55))])).toEqual(['fitted', 'fitted'])
  })

  it('is set on every urine event and agrees with the HUD timing item', () => {
    const rng = makeRng(0x5eed_f1e1d)
    const sessions: DerivedSession[] = []
    for (let i = 0; i < 300; i++) sessions.push(randomSession(rng, i))
    for (let i = 0; i < 300; i++) sessions.push(hostileSession(rng, i))
    const seen = new Set<string>()
    for (const session of sessions) {
      const script = compile(session, ctx)
      const events = urine(script)
      const timingItems = hud(script, HUD_LOCAL.urineTiming)
      // A void without a volume also gets a timing item, but no event.
      expect(timingItems.length).toBeGreaterThanOrEqual(events.filter((e) => e.timing !== 'delivered').length)
      for (const ev of events) {
        expect(['delivered', 'as-end', 'fitted', 'none']).toContain(ev.timing)
        expect(['measured', 'active-time', 'default']).toContain(ev.avgFlowSource)
        expect(['measured', 'modeled']).toContain(ev.peakFlowSource)
        expect(typeof ev.capped).toBe('boolean')
        // capped means drawn faster within the bound, so the event fills it exactly
        if (ev.capped) expect(ev.t1 - ev.t0).toBeCloseTo(MAX_VOID_DRAWN_S, 9)
        // a measured average is drawn as measured unless the peak is modeled (F2: an
        // average without a peak) or the void is capped; flowMeasured is the measured pair
        if (ev.avgFlowSource === 'measured') expect(ev.flowMeasured || ev.capped || ev.peakFlowSource === 'modeled').toBe(true)
        else expect([ev.flowMeasured, ev.peakFlowSource]).toEqual([false, 'modeled'])
        expect(ev.flowMeasured).toBe(ev.avgFlowSource === 'measured' && ev.peakFlowSource === 'measured' && !ev.capped)
        const v = session.voids.find((x) => x.index === ev.voidIndex)!
        if (typeof v.t !== 'string' || !Number.isFinite(Date.parse(v.t))) expect(ev.timing).toBe('none')
        seen.add(`${ev.timing}/${ev.avgFlowSource}`)
      }
    }
    for (const timing of ['delivered', 'none']) {
      expect([...seen].some((key) => key.startsWith(`${timing}/`))).toBe(true)
    }
    for (const source of ['measured', 'active-time', 'default']) {
      expect([...seen].some((key) => key.endsWith(`/${source}`))).toBe(true)
    }
  })
})

describe('voids drawn per session are capped', () => {
  const manyVoids = (n: number, overrides: Partial<VoidRecord> = {}): VoidRecord[] =>
    Array.from({ length: n }, (_, index) => makeVoid({ index, ...overrides }))

  /** Upper bound on a replay with MAX_VOIDS_DRAWN voids and the 12-evacuation stool lane. */
  const BOUND_S =
    1 + MAX_VOIDS_DRAWN * (MAX_VOID_DRAWN_S + 3) + 3 + 80 + 12 * 3 + WRAP_MAX_S + FLUSH_S + OUTRO_S

  it('draws the first MAX_VOIDS_DRAWN voids and says so', () => {
    expect(MAX_VOIDS_DRAWN).toBe(12)
    const script = compile(makeSession({ durationS: 3600, voids: manyVoids(400) }), ctx)
    expect(validateScript(script)).toEqual([])
    expect(urine(script).map((e) => e.voidIndex)).toEqual([...Array(12).keys()])
    const item = hud(script, HUD_LOCAL.urineVoidsDrawn)
    expect(item).toHaveLength(1)
    expect(item[0]!.kind).toBe('modeled')
    expect(item[0]!.value).toBe('12 of 400 (count capped for the replay)')
  })

  it('a session at the cap carries no cap item', () => {
    const script = compile(makeSession({ durationS: 3600, voids: manyVoids(12) }), ctx)
    expect(urine(script)).toHaveLength(12)
    expect(hud(script, HUD_LOCAL.urineVoidsDrawn)).toEqual([])
  })

  it('fuzz: hundreds of extreme voids never compile to a replay longer than the bound', () => {
    const rng = makeRng(0x0dd_ba11)
    for (let i = 0; i < 40; i++) {
      const base = hostileSession(rng, i)
      const n = 13 + Math.floor(rng.next() * 500)
      // Each void as long as possible: a tiny average flow and a long active time.
      const voids = manyVoids(n, {
        volumeMl: 900,
        qAvgMlS: 0.5,
        qMaxMlS: 1,
        activeS: 5000,
        flowAvailable: rng.next() < 0.5,
        t: rng.next() < 0.5 ? null : at(Math.floor(rng.next() * 7200)),
      })
      const script = compile({ ...base, voids, stool: makeStool({ evacuations: 500 }) }, ctx)
      expect(validateScript(script)).toEqual([])
      expect(urine(script)).toHaveLength(MAX_VOIDS_DRAWN)
      expect(script.durationS).toBeLessThan(BOUND_S)
      expect(hud(script, HUD_LOCAL.urineVoidsDrawn)).toHaveLength(1)
    }
  })
})

describe('validateScript and the optional urine fields', () => {
  const base = compile(makeSession({ voids: [makeVoid()] }), ctx)
  const withUrine = (patch: Record<string, unknown>): FlushScript => ({
    ...base,
    events: base.events.map((e) => (e.kind === 'urine' ? ({ ...e, ...patch } as UrineEvent) : e)),
  })

  it('accepts scripts without them and rejects unknown values', () => {
    expect(validateScript(withUrine({ timing: undefined, avgFlowSource: undefined }))).toEqual([])
    expect(validateScript(withUrine({ timing: 'guessed' })).join()).toMatch(/timing/)
    expect(validateScript(withUrine({ avgFlowSource: 'vibes' })).join()).toMatch(/avgFlowSource/)
    expect(validateScript(withUrine({ avgFlowSource: 'default', flowMeasured: true })).join()).toMatch(
      /flowMeasured/,
    )
  })
})
