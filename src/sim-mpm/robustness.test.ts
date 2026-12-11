/**
 * Behaviour outside the three fixtures: options, the Bristol range, the particle
 * budget, snapshot shape, and scripts that are malformed or far outside the expected
 * range. A solver that throws or fills with NaN on odd input is a failure here.
 */
import { describe, expect, it } from 'vitest'
import { SIM_DT, totalTicks, urineRateAt } from '../contracts/emission.ts'
import { BRISTOL_PRESET, STOOL_DENSITY } from '../contracts/models.ts'
import type { FlushScript, ScriptEvent, UrineEvent } from '../contracts/script.ts'
import { FluidKind } from '../contracts/sim.ts'
import { fixtureScript, fixtureStoolEvent, fixtureUrineEvent } from './fixtures.ts'
import { FIXTURE_SCRIPTS, createMpmSolver } from './index.ts'
import { BOWL, SOUND_SPEED_CM_S } from './params.ts'
import { rowHalfWidth } from './solver.ts'
import { nonFiniteInSnapshot, rmsSpeed, runScript } from './test-support.ts'

const COARSE = { cellSizeCm: 1.0 }
const MEDIUM = { cellSizeCm: 0.75 }
const LONG_TIMEOUT_MS = 180_000

describe('options', () => {
  it('clamps cell size and particle budget, and ignores junk', () => {
    const d = (opts?: Record<string, unknown>) => createMpmSolver(opts as never).diagnostics()
    expect(d().cellSizeCm).toBe(0.5)
    expect(d().maxParticles).toBe(16000)
    expect(d({ cellSizeCm: Number.NaN }).cellSizeCm).toBe(0.5)
    expect(d({ cellSizeCm: 'big' }).cellSizeCm).toBe(0.5)
    expect(d({ cellSizeCm: 0.001 }).cellSizeCm).toBe(0.3)
    expect(d({ cellSizeCm: 50 }).cellSizeCm).toBe(1.5)
    expect(d({ maxParticles: 3 }).maxParticles).toBe(512)
    expect(d({ maxParticles: Number.POSITIVE_INFINITY }).maxParticles).toBe(16000)
    expect(d({ maxParticles: 1e12 }).maxParticles).toBe(200000)
    expect(d({ maxParticles: 2000.7 }).maxParticles).toBe(2000)
    expect(d({ unknownOption: true }).cellSizeCm).toBe(0.5)
  })

  it('uses more substeps on a finer grid', () => {
    const coarse = createMpmSolver({ cellSizeCm: 1.0 }).diagnostics()
    const fine = createMpmSolver({ cellSizeCm: 0.5 }).diagnostics()
    expect(coarse.substepsPerTick).toBe(14)
    expect(fine.substepsPerTick).toBe(27)
    expect(fine.gridWidth).toBeGreaterThan(coarse.gridWidth)
  })

  it('works before reset() is called: an idle pool with no events', () => {
    const solver = createMpmSolver(COARSE)
    expect(solver.geometry.rimY).toBeGreaterThan(0)
    for (let k = 0; k < 30; k++) solver.step()
    const snap = solver.snapshot()
    expect(snap.tick).toBe(30)
    expect(snap.fluid.count).toBeGreaterThan(0)
    expect(nonFiniteInSnapshot(snap)).toBe(0)
    expect(solver.hash()).toMatch(/^[0-9a-f]{16}$/)
    solver.restore(solver.save())
  })
})

describe('snapshot', () => {
  it('follows the contract shape during a void', () => {
    const script = FIXTURE_SCRIPTS[0]!
    const urine = script.events[0] as UrineEvent
    const solver = createMpmSolver(COARSE)
    solver.reset(script)
    const g = solver.geometry
    expect(g.rimY).toBe(script.dropHeightCm)
    expect(g.waterHalfWidth).toBe(BOWL.waterHalfWidth)
    expect(g.bowlOutline[0]!.x).toBeLessThan(0)
    expect(g.bowlOutline[g.bowlOutline.length - 1]!.x).toBeGreaterThan(0)

    const first = solver.snapshot()
    expect(first.tick).toBe(0)
    expect(first.t).toBe(0)
    expect(first.bowl.waterLevel).toBeCloseTo(0, 1)
    expect(first.bowl.flush).toBe(0)
    expect(first.urineRate).toBe(0)
    expect(first.fx).toEqual([])
    expect(first.bodies).toEqual([])

    const midTick = Math.round(((urine.t0 + urine.t1) / 2) * 120)
    let sawFx = false
    for (let k = 0; k < midTick; k++) {
      solver.step()
      const snap = solver.snapshot()
      if (snap.fx.length > 0) {
        sawFx = true
        // effects belong to the most recent step only: the next quiet step clears them
      }
    }
    expect(sawFx).toBe(true)
    const snap = solver.snapshot()
    expect(snap.tick).toBe(midTick)
    expect(snap.t).toBeCloseTo(midTick * SIM_DT, 12)
    expect(snap.urineRate).toBeCloseTo(urineRateAt(urine, (midTick - 0.5) * SIM_DT), 0)
    expect(snap.bowl.tintHex).toMatch(/^#[0-9a-f]{6}$/)
    expect(snap.bowl.waterLevel).toBeGreaterThan(0.05)

    const f = snap.fluid
    const kinds = new Set<number>()
    for (let i = 0; i < f.count; i++) {
      kinds.add(f.kind[i]!)
      expect(f.r[i]!).toBeGreaterThan(0)
      if (f.kind[i] === FluidKind.urine) expect(f.src[i]).toBe(0)
      else expect(f.src[i]).toBe(-1)
      // nothing escapes the scene
      expect(Math.abs(f.x[i]!)).toBeLessThan(BOWL.rimHalfWidth + 1)
      expect(f.y[i]!).toBeGreaterThan(-BOWL.waterDepth - 1)
    }
    expect(kinds.has(FluidKind.urine)).toBe(true)
    expect(kinds.has(FluidKind.water)).toBe(true)
    for (const k of kinds) expect([0, 1, 2, 3]).toContain(k)

    // snapshot() is a view: calling it twice without a step changes nothing
    const h = solver.hash()
    solver.snapshot()
    solver.snapshot()
    expect(solver.hash()).toBe(h)
  })

  it('fx are cleared by a step that raises none', () => {
    const solver = createMpmSolver(COARSE)
    solver.reset(FIXTURE_SCRIPTS[0]!)
    let cleared = false
    let had = false
    for (let k = 0; k < 600; k++) {
      solver.step()
      const n = solver.snapshot().fx.length
      if (had && n === 0) cleared = true
      had = n > 0
    }
    expect(cleared).toBe(true)
  })
})

describe('Bristol range', () => {
  const speeds = [0, 1, 1, 2, 2, 4, 30, 80]
  for (let bristol = 1; bristol <= 7; bristol++) {
    it(
      `type ${bristol} (${BRISTOL_PRESET[bristol]}) runs clean and ends below the rim`,
      () => {
        const stool = fixtureStoolEvent({
          t0: 0.5,
          bristol,
          lengthCm: 10,
          speedCmS: speeds[bristol]!,
          pieces: bristol === 1 ? 4 : 1,
        })
        const script = fixtureScript({
          sessionId: `mpm-bristol-${bristol}`,
          posture: 'seated',
          events: [stool],
          flushT: Math.ceil(stool.t1 + 4),
        })
        const rec = runScript(script, MEDIUM)
        const pre = rec.preFlush!
        expect(rec.nonFiniteParticleValues).toBe(0)
        expect(rec.nonFiniteSnapshotValues).toBe(0)
        expect(rec.worstCountError).toBe(0)
        expect(rec.worstMassError).toBeLessThan(1e-5)
        expect(rec.end.diagnostics.deformationResets).toBe(0)
        expect(rec.peakRmsSpeed).toBeLessThan(0.5 * SOUND_SPEED_CM_S)
        expect(rec.end.diagnostics.particleCount).toBe(rec.end.diagnostics.initialParticles)
        expect(rec.end.bodies).toBe(0)
        // the added material raised the level
        expect(pre.waterLevel).toBeGreaterThan(0.3)
        if (bristol === 7) {
          // liquid: a fluid emitter, no bodies, and it clouds the bowl
          expect(pre.bodies).toHaveLength(0)
          expect(pre.liquidStoolParticles).toBeGreaterThan(20)
          expect(pre.turbidity).toBeGreaterThan(0.2)
        } else {
          expect(pre.liquidStoolParticles).toBe(0)
          expect(pre.bodies.length).toBeGreaterThanOrEqual(bristol === 1 ? 4 : 1)
          for (const body of pre.bodies) {
            expect(body.eventIndex).toBe(0)
            expect(body.bristol).toBe(bristol)
            expect(body.attached).toBe(false)
            expect(body.segments).toBeGreaterThanOrEqual(1)
            for (let k = 0; k < body.segments; k++) {
              expect(body.y[k]! + body.r[k]!).toBeLessThan(script.dropHeightCm)
              expect(body.y[k]!).toBeGreaterThan(-BOWL.waterDepth)
              expect(body.r[k]!).toBeGreaterThan(0)
            }
          }
          expect(rec.fx.some((e) => e.type === 'plop')).toBe(true)
        }
      },
      LONG_TIMEOUT_MS,
    )
  }

  it(
    'a floating log (density below water) ends at the surface, a sinking one under it',
    () => {
      const run = (density: number) => {
        const stool = fixtureStoolEvent({ t0: 0.5, bristol: 3, lengthCm: 6, speedCmS: 3, densities: [density] })
        const script = fixtureScript({
          sessionId: 'mpm-buoyancy',
          posture: 'seated',
          events: [stool],
          flushT: 9,
        })
        const pre = runScript(script).preFlush!
        let top = -Infinity
        let sum = 0
        let n = 0
        for (const b of pre.bodies) {
          for (let k = 0; k < b.segments; k++) {
            top = Math.max(top, b.y[k]! + b.r[k]!)
            sum += b.y[k]!
            n++
          }
        }
        return { level: pre.waterLevel, top, mean: sum / n, submerged: pre.bodies[0]!.submerged }
      }
      const floating = run(STOOL_DENSITY.floating)
      const sinking = run(STOOL_DENSITY.sinking)
      expect(sinking.top).toBeLessThan(sinking.level)
      expect(sinking.submerged).toBe(1)
      expect(floating.top).toBeGreaterThan(floating.level - 0.5)
      expect(floating.mean).toBeGreaterThan(sinking.mean + 1)
    },
    LONG_TIMEOUT_MS,
  )
})

describe('particle budget', () => {
  it(
    'never exceeds the cap; refused emission is counted, not silently lost',
    () => {
      const script = FIXTURE_SCRIPTS[0]!
      const rec = runScript(script, { cellSizeCm: 1.0, maxParticles: 600 })
      const d = rec.end.diagnostics
      expect(d.maxParticles).toBe(600)
      expect(d.initialParticles).toBeLessThan(600)
      expect(rec.peakParticles).toBeLessThanOrEqual(600)
      expect(d.droppedByCap).toBeGreaterThan(0)
      expect(rec.worstCountError).toBe(0)
      expect(rec.worstMassError).toBeLessThan(1e-5)
      expect(rec.nonFiniteParticleValues).toBe(0)
      // the shortfall shows up in the emitted volume instead of being hidden
      expect(rec.preFlush!.diagnostics.urineEmittedMl[0]!).toBeLessThan(0.9 * 160)
    },
    LONG_TIMEOUT_MS,
  )
})

describe('odd and hostile scripts', () => {
  const base = FIXTURE_SCRIPTS[1]!

  function survive(script: FlushScript, ticks = 480): void {
    const solver = createMpmSolver(COARSE)
    expect(() => solver.reset(script)).not.toThrow()
    let worst = 0
    for (let k = 0; k < ticks; k++) {
      solver.step()
      if (k % 20 === 0) {
        const d = solver.diagnostics()
        expect(d.nonFiniteValues).toBe(0)
        expect(nonFiniteInSnapshot(solver.snapshot())).toBe(0)
        worst = Math.max(worst, rmsSpeed(d))
        solver.hash()
      }
    }
    expect(worst).toBeLessThan(SOUND_SPEED_CM_S)
    const state = solver.save()
    solver.restore(state)
  }

  it('tolerates unknown event kinds, missing fields and nonsense values', () => {
    const junk = [
      null,
      undefined,
      7,
      'flush',
      {},
      { kind: 'bidet', t: 1 },
      { kind: 'urine' },
      { kind: 'urine', t0: Number.NaN, t1: 3, curve: [] },
      { kind: 'urine', t0: 0.5, t1: 2, volumeMl: -5, curve: 'steep', exitAreaMm2: 0 },
      { kind: 'urine', t0: 0.5, t1: 2, volumeMl: 30, curve: [{ t: 0.5, q: 0 }, { t: 1, q: Number.NaN }, { t: 2, q: 0 }], exitAreaMm2: -1, colorHex: 'yellow' },
      { kind: 'urine', t0: 0.6, t1: 2, volumeMl: 30, curve: [{ t: 0.6, q: 0 }, { t: 1, q: 1e9 }, { t: 2, q: 0 }], exitAreaMm2: 1e-9, colorHex: '#12' },
      { kind: 'stool' },
      { kind: 'stool', t0: 0.5, t1: 1, lengthCm: -4, extrusionSpeedCmS: 2 },
      { kind: 'stool', t0: 0.5, t1: 1.5, lengthCm: 5, extrusionSpeedCmS: 5, preset: 'granite', diameterCm: 'wide', pieces: 0, pieceDensity: null, bristol: 99 },
      { kind: 'stool', t0: 0.7, t1: 0.7, lengthCm: 1e9, extrusionSpeedCmS: 1e9, preset: 'pellets', diameterCm: 1e6, pieces: 1e6, pieceDensity: [Number.NaN, -3, 1e9], bristol: Number.NaN },
      { kind: 'stool', t0: 0.8, t1: Number.POSITIVE_INFINITY, lengthCm: 6, extrusionSpeedCmS: 0 },
      { kind: 'paper' },
      { kind: 'paper', t: Number.NaN },
      { kind: 'paper', t: 1 },
      { kind: 'flush', t: 'soon' },
      { kind: 'flush', t: 2.5 },
      { kind: 'flush', t: 2.6 },
      { kind: 'caption', t0: 0, t1: 1, text: 42 },
    ] as unknown as ScriptEvent[]
    survive({ ...base, sessionId: 'mpm-junk', events: junk })
  })

  it('tolerates a script with missing or wrong top-level fields', () => {
    survive({ ...base, events: undefined } as unknown as FlushScript, 60)
    survive({ ...base, events: 'none', seed: Number.NaN, dropHeightCm: Number.NaN, posture: 'hovering' } as unknown as FlushScript, 60)
    survive({ ...base, dropHeightCm: -100 }, 60)
    survive({ ...base, dropHeightCm: 1e9 }, 60)
    survive({ events: [{ kind: 'flush', t: 0 }] } as unknown as FlushScript, 240)
    const extra = { ...base, futureField: { nested: true } } as unknown as FlushScript
    survive(extra, 60)
  })

  it('clamps the drop height into the supported range', () => {
    const solver = createMpmSolver(COARSE)
    solver.reset({ ...base, dropHeightCm: 2 })
    expect(solver.geometry.rimY).toBe(6)
    solver.reset({ ...base, dropHeightCm: 500 })
    expect(solver.geometry.rimY).toBe(40)
    solver.reset({ ...base, dropHeightCm: 22 })
    expect(solver.geometry.rimY).toBe(22)
  })

  it(
    'stays finite and bounded when everything arrives at once, and still flushes clean',
    () => {
      const events: ScriptEvent[] = [
        fixtureUrineEvent({ t0: 0.2, volumeMl: 400, qAvg: 40 }),
        fixtureStoolEvent({ t0: 0.3, bristol: 4, lengthCm: 30, speedCmS: 10, diameterClass: 'large' }),
        fixtureStoolEvent({ t0: 0.3, bristol: 1, lengthCm: 12, speedCmS: 6, pieces: 8, evacuationIndex: 1 }),
        fixtureStoolEvent({ t0: 0.4, bristol: 7, lengthCm: 30, speedCmS: 150, evacuationIndex: 2 }),
        { kind: 'paper', t: 1 },
        { kind: 'paper', t: 1 },
        { kind: 'paper', t: 1.1 },
      ]
      const script = fixtureScript({ sessionId: 'mpm-pileup', posture: 'standing', dropHeightCm: 40, events, flushT: 11 })
      const rec = runScript(script, MEDIUM)
      expect(rec.nonFiniteParticleValues).toBe(0)
      expect(rec.nonFiniteSnapshotValues).toBe(0)
      expect(rec.worstCountError).toBe(0)
      expect(rec.worstMassError).toBeLessThan(1e-5)
      expect(rec.peakRmsSpeed).toBeLessThan(SOUND_SPEED_CM_S)
      expect(rec.peakParticles).toBeLessThanOrEqual(rec.end.diagnostics.maxParticles)
      expect(rec.end.diagnostics.particleCount).toBe(rec.end.diagnostics.initialParticles)
      expect(Math.abs(rec.end.waterLevel)).toBeLessThan(0.2)
      expect(rec.endRmsSpeed).toBeLessThan(5)
    },
    LONG_TIMEOUT_MS,
  )

  it('a script that ends before the flush has finished does not misbehave', () => {
    const script = fixtureScript({
      sessionId: 'mpm-short',
      posture: 'seated',
      events: [fixtureUrineEvent({ t0: 0.1, volumeMl: 20, qAvg: 20 })],
      flushT: 1.5,
    })
    const short = { ...script, durationS: 2.5, timeline: [{ simT: 0, realT: 0 }, { simT: 1.5, realT: 1.5 }, { simT: 2.5, realT: 1.5 }] }
    const rec = runScript(short, COARSE)
    expect(rec.ticks).toBe(totalTicks(2.5))
    expect(rec.nonFiniteParticleValues).toBe(0)
    expect(rec.worstCountError).toBe(0)
    // stepping past the end of the script is harmless too
    const solver = createMpmSolver(COARSE)
    solver.reset(short)
    for (let k = 0; k < rec.ticks + 600; k++) solver.step()
    expect(solver.diagnostics().nonFiniteValues).toBe(0)
    expect(solver.snapshot().bowl.flush).toBe(0)
  })
})

describe('extrusion profile', () => {
  it('rounds both ends of a piece and is full width in between', () => {
    const r = 1.4
    expect(rowHalfWidth(0, 10, r)).toBeLessThan(r)
    expect(rowHalfWidth(10, 10, r)).toBeLessThan(r)
    expect(rowHalfWidth(5, 10, r)).toBeCloseTo(r, 9)
    expect(rowHalfWidth(r, 10, r)).toBeCloseTo(r, 9)
    for (let s = 0; s <= 10; s += 0.25) {
      const w = rowHalfWidth(s, 10, r)
      expect(w).toBeGreaterThanOrEqual(0)
      expect(w).toBeLessThanOrEqual(r + 1e-12)
      expect(w).toBeCloseTo(rowHalfWidth(10 - s, 10, r), 9)
    }
    // a piece shorter than its diameter is still well defined
    expect(Number.isFinite(rowHalfWidth(0.2, 0.5, r))).toBe(true)
  })
})
