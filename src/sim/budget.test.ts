/**
 * Replay cost stays bounded for any input (ssd-07, ssd-08, ssd-11): compile plus a full
 * headless solve of one script takes well under 2 s in Node, for the plausible fuzz
 * sessions and for hostile ones (absurd volumes, counts and durations).
 *
 * Wall-clock time depends on the machine, so the time assertion uses a generous
 * ceiling (BUDGET_MS, 5 s locally, 15 s on CI) that only a regression or a badly overloaded
 * runner reaches.
 * What actually bounds the cost is asserted machine-independently: the number of solver
 * steps (ticks) per script, the peak number of fluid particles and the peak number of
 * stool segments alive in any one state.
 *
 * The limits that make this true live in src/script/constants.ts (MAX_VOID_DRAWN_S,
 * MAX_STOOL_LANE_S, MAX_EVACUATIONS) and in the solver (MAX_EMIT_PER_TICK,
 * SEGMENT_BUDGET, MAX_PELLETS, the hash-grid collision sweep).
 */
import { describe, expect, it } from 'vitest'
import type { DerivedSession } from '../contracts/derived.ts'
import { makeRng, totalTicks } from '../contracts/emission.ts'
import { compile } from '../script/compile.ts'
import { hostileSession, makeContext, makeSession, makeStool, makeVoid, randomSession } from '../script/testing.ts'
import { validateScript } from '../script/validate.ts'
import { createKinematicSolver, planChains } from './kinematic.ts'
import { MAX_PARTICLES } from './particles.ts'
import { MAX_PELLETS, SEGMENT_BUDGET } from './stool.ts'

const ctx = makeContext()
/**
 * Wall-clock ceiling per script. Measured worst on a developer machine is about 1.4 s, so 5 s
 * only catches regressions. On shared CI runners the engine suite runs its files in parallel
 * workers, and the same script measured 2.8 to 7.7 s there with identical code; CI gets a 15 s
 * ceiling, which still catches a regression of 10x. The machine-independent bounds below
 * (ticks, particles, segments) are the real cost guard and are the same everywhere.
 */
const BUDGET_MS = process.env.CI ? 15_000 : 5_000
/**
 * Machine-independent: no replay is longer than 30 minutes of sim time. The worst case
 * is a session at the void cap: MAX_VOIDS_DRAWN voids of MAX_VOID_DRAWN_S each (24 min),
 * plus the 80 s stool lane, compressed waits and the tail.
 */
const MAX_TICKS = 30 * 60 * 120
/** Machine-independent: stool segments alive at once (chains within budget plus capped pellets). */
const MAX_LIVE_SEGMENTS = 2 * SEGMENT_BUDGET + 4 * MAX_PELLETS

interface Timing {
  id: string
  ms: number
  ticks: number
  /** most fluid particles alive in any one state */
  peakParticles: number
  /** most stool segments alive in any one state */
  peakSegments: number
}

function compileAndSolve(session: DerivedSession, solver = createKinematicSolver()): Timing {
  // Only compile and step() count toward the time; the peak bookkeeping below does not.
  let ms = 0
  let t0 = performance.now()
  const script = compile(session, ctx)
  const ticks = totalTicks(script.durationS)
  solver.reset(script)
  ms += performance.now() - t0
  let peakParticles = 0
  let peakSegments = 0
  for (let k = 0; k < ticks; k++) {
    t0 = performance.now()
    solver.step()
    ms += performance.now() - t0
    const snap = solver.snapshot()
    if (snap.fluid.count > peakParticles) peakParticles = snap.fluid.count
    let segments = 0
    for (const body of snap.bodies) segments += body.segments
    if (segments > peakSegments) peakSegments = segments
  }
  expect(validateScript(script), session.id).toEqual([])
  expect(ticks, session.id).toBeLessThanOrEqual(MAX_TICKS)
  expect(peakParticles, session.id).toBeLessThanOrEqual(MAX_PARTICLES)
  expect(peakSegments, session.id).toBeLessThanOrEqual(MAX_LIVE_SEGMENTS)
  // a full run always ends with the bowl at rest
  const snap = solver.snapshot()
  expect(snap.bodies.length + snap.fluid.count + snap.paper.length, session.id).toBe(0)
  expect(snap.bowl.flush, session.id).toBe(0)
  return { id: session.id, ms, ticks, peakParticles, peakSegments }
}

function worst(timings: Timing[]): Timing {
  return timings.reduce((a, b) => (b.ms > a.ms ? b : a))
}

describe('replay cost is bounded', () => {
  it('the worst shapes a session can take each compile and solve within the step, particle and time bounds', () => {
    const huge = { qAvgMlS: null, qMaxMlS: null, flowAvailable: false } as const
    const sessions: DerivedSession[] = [
      // many evacuations of the presets with the most bodies and segments (was 3.6 to 10 s)
      ...([1, 2, 4, 5, 6] as const).map((bristol) =>
        makeSession({
          id: `b${bristol}-small-large-x30`,
          durationS: 900,
          stool: makeStool({ bristol, diameter: 'small', volume: 'large', buoyancy: 'floating', evacuations: 30, activeEvacuationS: null, tpWads: 60 }),
        }),
      ),
      // three voids that would have run for hours, each at tens of litres per second
      makeSession({
        id: 'three-absurd-voids',
        durationS: 60,
        voids: [0, 1, 2].map((index) => makeVoid({ index, t: null, volumeMl: 1e7 * (index + 1), activeS: 1e6, ...huge })),
        stool: makeStool({ bristol: 6, diameter: 'small', volume: 'large', evacuations: 1e6, tpWads: 1e6 }),
      }),
      // a dense pile, then long voids that keep the water level moving (was 3.8 s)
      makeSession({
        id: 'pile-then-slow-voids',
        durationS: 600,
        voids: [0, 1, 2].map((index) => makeVoid({ index, t: null, volumeMl: 250, qAvgMlS: 0.5, qMaxMlS: 1, activeS: null })),
        stool: makeStool({ bristol: 6, diameter: 'small', volume: 'large', buoyancy: 'floating', evacuations: 12, timeToFirstS: 0, tpWads: 0 }),
      }),
      // the whole volume in one second (was seconds per tick)
      makeSession({ id: 'burst', durationS: 60, voids: [makeVoid({ volumeMl: 32_000, activeS: 1, ...huge })] }),
      makeSession({ id: 'overflow', durationS: 60, voids: [makeVoid({ volumeMl: 1e308, activeS: null, ...huge })] }),
      makeSession({ id: 'trickle', durationS: 60, voids: [makeVoid({ volumeMl: 300, qAvgMlS: 0.01, qMaxMlS: 20 })] }),
      // a corrupt session with hundreds of slow voids: only MAX_VOIDS_DRAWN are drawn
      makeSession({
        id: 'four-hundred-slow-voids',
        durationS: null,
        voids: Array.from({ length: 400 }, (_, index) =>
          makeVoid({ index, t: null, volumeMl: 900, qAvgMlS: 0.5, qMaxMlS: 1, activeS: 5000 }),
        ),
      }),
    ]
    const timings = sessions.map((session) => compileAndSolve(session))
    const slowest = worst(timings)
    expect(slowest.ms, `${slowest.id}: ${slowest.ms.toFixed(0)} ms for ${slowest.ticks} ticks`).toBeLessThan(BUDGET_MS)
    // every one of these replays is a few minutes at most, except the void-cap worst case
    for (const t of timings) {
      expect(t.ticks, t.id).toBeLessThan(t.id === 'four-hundred-slow-voids' ? MAX_TICKS : 600 * 120)
    }
  }, 120_000)

  /** A rough cost of solving a script: its ticks times the stool segments and pellets it draws. */
  function estimate(session: DerivedSession): number {
    const script = compile(session, ctx)
    let segments = 8
    for (const plan of planChains(script.events)) if (plan) segments += plan.bodies * plan.segmentsPerBody
    for (const ev of script.events) if (ev.kind === 'stool' && ev.preset === 'pellets') segments += ev.pieces
    return totalTicks(script.durationS) * segments
  }

  it('2000 hostile fuzz sessions: the first 40 and the 25 most expensive each compile and solve within the bounds', () => {
    const rng = makeRng(0xbad_da7a)
    const sessions = Array.from({ length: 2000 }, (_, i) => hostileSession(rng, i))
    const heavy = sessions
      .map((session, i) => ({ session, i, cost: estimate(session) }))
      .sort((a, b) => b.cost - a.cost || a.i - b.i)
      .slice(0, 25)
      .map((x) => x.session)
    const solver = createKinematicSolver()
    const timings = [...new Set([...sessions.slice(0, 40), ...heavy])].map((session) => compileAndSolve(session, solver))
    const slowest = worst(timings)
    // before the caps: replays of up to 17 million seconds; after the first round of caps
    // the slowest of the 2000 (a dense pile followed by two long voids) still took 3.8 s
    expect(slowest.ms, `${slowest.id}: ${slowest.ms.toFixed(0)} ms for ${slowest.ticks} ticks`).toBeLessThan(BUDGET_MS)
  }, 240_000)

  it('80 plausible fuzz sessions: every one compiles and solves within the bounds', () => {
    const rng = makeRng(0x900d_da7a)
    const solver = createKinematicSolver()
    const timings: Timing[] = []
    for (let i = 0; i < 80; i++) timings.push(compileAndSolve(randomSession(rng, i), solver))
    const slowest = worst(timings)
    expect(slowest.ms, `${slowest.id}: ${slowest.ms.toFixed(0)} ms for ${slowest.ticks} ticks`).toBeLessThan(BUDGET_MS)
  }, 180_000)
})
