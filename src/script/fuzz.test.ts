import { describe, expect, it } from 'vitest'
import type { DerivedSession } from '../contracts/derived.ts'
import { isStoolSession } from '../contracts/derived.ts'
import type { FlushScript } from '../contracts/script.ts'
import { makeRng, realTimeAt } from '../contracts/emission.ts'
import { compile } from './compile.ts'
import { CAPTION_VOLUME_NOT_MEASURED, FLUSH_S, OUTRO_S } from './constants.ts'
import { integrateCurve } from './flow.ts'
import { hostileSession, makeContext, randomSession } from './testing.ts'
import { validateScript } from './validate.ts'

const SESSIONS = 300
const SEED = 0x70_11e7

function generate(): DerivedSession[] {
  const rng = makeRng(SEED)
  const sessions: DerivedSession[] = []
  for (let i = 0; i < SESSIONS; i++) sessions.push(randomSession(rng, i))
  return sessions
}

describe('fuzz: 300 seeded random-but-plausible sessions', () => {
  const ctx = makeContext()
  const sessions = generate()
  const scripts: FlushScript[] = sessions.map((session) => compile(session, ctx))

  it('the generator is seeded and covers the main session shapes', () => {
    expect(generate()).toEqual(sessions)
    const count = (predicate: (s: DerivedSession) => boolean): number => sessions.filter(predicate).length
    expect(count((s) => s.stool === null)).toBeGreaterThan(40)
    expect(count((s) => s.stool !== null && s.voids.length === 0)).toBeGreaterThan(20)
    expect(count((s) => s.stool !== null && s.voids.length > 0)).toBeGreaterThan(40)
    expect(count((s) => s.voids.length > 1)).toBeGreaterThan(10)
    expect(count((s) => s.voids.some((v) => v.volumeMl === null))).toBeGreaterThan(5)
    expect(count((s) => s.voids.some((v) => v.t !== null))).toBeGreaterThan(20)
    expect(count((s) => s.voids.some((v) => v.flowAvailable))).toBeGreaterThan(50)
    expect(count((s) => s.voids.some((v) => v.volumeMl !== null && !v.flowAvailable))).toBeGreaterThan(30)
    expect(count((s) => s.stool?.bristol === null)).toBeGreaterThan(3)
    expect(count((s) => s.stool?.buoyancy === 'mixed')).toBeGreaterThan(10)
    expect(count((s) => s.stool?.timeToFirstS === null)).toBeGreaterThan(5)
    expect(count((s) => s.totalSessionS === null)).toBeGreaterThan(50)
    for (let bristol = 1; bristol <= 7; bristol++) {
      expect(count((s) => s.stool?.bristol === bristol)).toBeGreaterThan(0)
    }
  })

  it('every script satisfies every contract invariant', () => {
    const failures = scripts
      .map((script, i) => ({ id: sessions[i]!.id, violations: validateScript(script) }))
      .filter((r) => r.violations.length > 0)
    expect(failures).toEqual([])
  })

  it('every script survives a JSON round trip unchanged (no NaN, no Infinity)', () => {
    for (const script of scripts) {
      const revived = JSON.parse(JSON.stringify(script)) as FlushScript
      expect(revived).toEqual(script)
      expect(validateScript(revived)).toEqual([])
    }
  })

  it('compiles deterministically', () => {
    sessions.forEach((session, i) => {
      expect(compile(structuredClone(session), ctx)).toEqual(scripts[i])
    })
  })

  it('never invents a physical event: one urine event per void with a volume, one stool event per evacuation', () => {
    sessions.forEach((session, i) => {
      const script = scripts[i]!
      const voidsWithVolume = session.voids.filter((v) => v.volumeMl !== null && v.volumeMl > 0)
      const urine = script.events.filter((e) => e.kind === 'urine')
      expect(urine.map((e) => e.voidIndex)).toEqual(voidsWithVolume.map((v) => v.index))
      urine.forEach((e, k) => {
        const v = voidsWithVolume[k]!
        expect(e.volumeMl).toBe(v.volumeMl)
        expect(Math.abs(integrateCurve(e.curve) - v.volumeMl!) / v.volumeMl!).toBeLessThan(0.01)
        expect(e.flowMeasured).toBe(v.flowAvailable)
      })
      const expectedStools =
        session.stool === null ? 0 : session.stool.evacuations !== null && session.stool.evacuations >= 1 ? session.stool.evacuations : 1
      expect(script.events.filter((e) => e.kind === 'stool')).toHaveLength(expectedStools)
      expect(script.events.filter((e) => e.kind === 'paper')).toHaveLength(session.stool?.tpWads ?? 0)
      expect(script.events.filter((e) => e.kind === 'flush')).toHaveLength(1)
    })
  })

  it('measured timing wins: flow time, void timestamps and evacuation starts are kept', () => {
    sessions.forEach((session, i) => {
      const script = scripts[i]!
      for (const ev of script.events) {
        if (ev.kind !== 'urine') continue
        const v = session.voids.find((x) => x.index === ev.voidIndex)!
        if (v.flowAvailable) {
          // Never shorter than T = V / Qavg; longer only by measured active time.
          const flowTimeS = v.volumeMl! / v.qAvgMlS!
          expect(ev.t1 - ev.t0).toBeGreaterThanOrEqual(flowTimeS - 1e-9)
          expect(ev.t1 - ev.t0).toBeLessThanOrEqual(Math.max(flowTimeS, v.activeS ?? 0) + 1e-9)
        }
      }
      const stool = session.stool
      if (stool !== null && stool.timeToFirstS !== null) {
        const firstStool = script.events.find((e) => e.kind === 'stool')!
        expect(realTimeAt(script, firstStool.t0)).toBeCloseTo(stool.timeToFirstS, 6)
      }
    })
  })

  it('typical sessions replay in well under a minute; only long physical events run longer', () => {
    const durations = scripts.map((s) => s.durationS).sort((a, b) => a - b)
    expect(durations[Math.floor(durations.length / 2)]!).toBeLessThan(60)
    scripts.forEach((script) => {
      // A void without a volume holds its caption slot for its measured active time (O1):
      // real elapsed time at slope 1, like a physical event.
      const physicalS = script.events.reduce(
        (sum, e) =>
          e.kind === 'urine' || e.kind === 'stool' || (e.kind === 'caption' && e.text === CAPTION_VOLUME_NOT_MEASURED)
            ? sum + (e.t1 - e.t0)
            : sum,
        0,
      )
      // Everything that is not a physical event is bounded: intro, compressed waits, wrap-up, flush, outro.
      const physicalEvents = script.events.filter((e) => e.kind === 'urine' || e.kind === 'stool').length
      expect(script.durationS).toBeLessThanOrEqual(physicalS + 1 + 3 * (physicalEvents + 1) + 3 * 3 + 9 + FLUSH_S + OUTRO_S + 1e-6)
    })
  })
})

describe('fuzz: 2000 seeded hostile sessions', () => {
  const rng = makeRng(0xbad_da7a)
  const sessions: DerivedSession[] = []
  for (let i = 0; i < 2000; i++) sessions.push(hostileSession(rng, i))

  it('never throws and always yields a script that satisfies every invariant', () => {
    const contexts = [
      makeContext(),
      makeContext({ bodyMassKg: Number.NaN, dropHeightCm: -3, posture: 'standing' }),
      { ...makeContext(), registry: [] },
    ]
    const failures: { id: string; violations: string[] }[] = []
    sessions.forEach((session, i) => {
      const script = compile(session, contexts[i % contexts.length]!)
      const violations = validateScript(script)
      if (violations.length > 0) failures.push({ id: session.id, violations })
      expect(JSON.parse(JSON.stringify(script))).toEqual(script)
    })
    expect(failures).toEqual([])
  })

  it('still never invents a urine event for a void without a usable volume', () => {
    sessions.forEach((session) => {
      const script = compile(session, makeContext())
      const usable = session.voids.filter(
        (v) => typeof v.volumeMl === 'number' && Number.isFinite(v.volumeMl) && v.volumeMl > 0,
      )
      expect(script.events.filter((e) => e.kind === 'urine').map((e) => e.voidIndex)).toEqual(
        usable.map((v) => v.index),
      )
      // only a session that counts as a stool is drawn with one (H1)
      if (!isStoolSession(session)) expect(script.events.some((e) => e.kind === 'stool')).toBe(false)
    })
  })
})
