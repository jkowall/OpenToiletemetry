/**
 * Determinism and the save/restore property of the Solver contract.
 *
 * The exhaustive checks (every tick, every fixture) run on a coarse grid so they stay
 * fast; the code path is identical at every cell size. One fixture is also checked at
 * the default resolution.
 */
import { describe, expect, it } from 'vitest'
import { makeRng, totalTicks } from '../contracts/emission.ts'
import type { FlushScript } from '../contracts/script.ts'
import { fixtureScript, fixtureStoolEvent, fixtureUrineEvent } from './fixtures.ts'
import { FIXTURE_SCRIPTS, createMpmSolver } from './index.ts'

const COARSE = { cellSizeCm: 1.0 }
const LONG_TIMEOUT_MS = 240_000

function hashSequence(script: FlushScript, opts: { cellSizeCm?: number }, every = 1): string[] {
  const solver = createMpmSolver(opts)
  solver.reset(script)
  const out: string[] = [solver.hash()]
  const n = totalTicks(script.durationS)
  for (let k = 1; k <= n; k++) {
    solver.step()
    if (k % every === 0) out.push(solver.hash())
  }
  return out
}

describe('determinism', () => {
  for (const script of FIXTURE_SCRIPTS) {
    it(
      `${script.sessionId}: two runs give the same hash after every tick`,
      () => {
        const a = hashSequence(script, COARSE)
        const b = hashSequence(script, COARSE)
        expect(a).toHaveLength(totalTicks(script.durationS) + 1)
        expect(b).toEqual(a)
        for (const h of a) expect(h).toMatch(/^[0-9a-f]{16}$/)
        // the state really evolves: nearly every tick has its own hash
        expect(new Set(a).size).toBeGreaterThan(0.95 * a.length)
      },
      LONG_TIMEOUT_MS,
    )
  }

  it(
    'reset() on a used solver reproduces a fresh one, also after a different script',
    () => {
      const [first, second] = FIXTURE_SCRIPTS as [FlushScript, FlushScript]
      const reference = hashSequence(first, COARSE).slice(0, 601)
      const solver = createMpmSolver(COARSE)
      solver.reset(second)
      for (let k = 0; k < 400; k++) solver.step()
      solver.reset(first)
      const again: string[] = [solver.hash()]
      for (let k = 0; k < 600; k++) {
        solver.step()
        again.push(solver.hash())
      }
      expect(again).toEqual(reference)
    },
    LONG_TIMEOUT_MS,
  )

  it('the seed is the only source of randomness: another seed gives another sequence', () => {
    const make = (sessionId: string) =>
      fixtureScript({
        sessionId,
        posture: 'seated',
        events: [fixtureUrineEvent({ t0: 0.2, volumeMl: 40, qAvg: 20 })],
        flushT: 3,
      })
    const run = (script: FlushScript) => {
      const solver = createMpmSolver(COARSE)
      solver.reset(script)
      for (let k = 0; k < 240; k++) solver.step()
      return solver.hash()
    }
    expect(run(make('mpm-seed-a'))).toBe(run(make('mpm-seed-a')))
    expect(run(make('mpm-seed-a'))).not.toBe(run(make('mpm-seed-b')))
  })

  it(
    'default resolution: seated log, two solvers in lockstep, checkpoints replay exactly',
    () => {
      const script = FIXTURE_SCRIPTS[1]!
      const n = totalTicks(script.durationS)
      const a = createMpmSolver()
      const b = createMpmSolver()
      a.reset(script)
      b.reset(script)
      // checkpoints mid-stream, with the log hanging from the origin, and mid-flush
      const checkpointTicks = [600, 1680, 2880]
      const window = 150
      const checkpoints = new Map<number, unknown>()
      const hashes: string[] = [a.hash()]
      expect(b.hash()).toBe(hashes[0])
      for (let k = 1; k <= n; k++) {
        a.step()
        b.step()
        const ha = a.hash()
        hashes.push(ha)
        if (k % 20 === 0 || k === n) expect(b.hash(), `tick ${k}`).toBe(ha)
        if (checkpointTicks.includes(k)) checkpoints.set(k, b.save())
      }
      for (const c of checkpointTicks) {
        b.restore(checkpoints.get(c))
        expect(b.hash(), `restored tick ${c}`).toBe(hashes[c])
        for (let k = c + 1; k <= c + window; k++) b.step()
        expect(b.hash(), `tick ${c + window} from checkpoint ${c}`).toBe(hashes[c + window])
      }
    },
    LONG_TIMEOUT_MS,
  )
})

describe('save and restore', () => {
  for (const script of FIXTURE_SCRIPTS) {
    it(
      `${script.sessionId}: restoring any checkpoint and stepping to tick k matches the direct run`,
      () => {
        const n = totalTicks(script.durationS)
        const direct = hashSequence(script, COARSE)

        // one pass taking a checkpoint every second of sim time, as the player does
        const solver = createMpmSolver(COARSE)
        solver.reset(script)
        const checkpoints: { tick: number; state: unknown }[] = [{ tick: 0, state: solver.save() }]
        for (let k = 1; k <= n; k++) {
          solver.step()
          if (k % 120 === 0) checkpoints.push({ tick: k, state: solver.save() })
        }
        expect(solver.hash()).toBe(direct[n])

        // random (checkpoint, target) pairs in arbitrary order, each checkpoint reusable
        const rng = makeRng(script.seed ^ 0x5eed)
        for (let trial = 0; trial < 14; trial++) {
          const cp = checkpoints[Math.floor(rng.next() * checkpoints.length)]!
          const target = Math.min(n, cp.tick + Math.floor(rng.next() * 240))
          solver.restore(cp.state)
          expect(solver.hash(), `restored ${cp.tick}`).toBe(direct[cp.tick])
          expect(solver.snapshot().tick).toBe(cp.tick)
          for (let k = cp.tick; k < target; k++) solver.step()
          expect(solver.hash(), `tick ${target} from ${cp.tick}`).toBe(direct[target])
        }

        // every checkpoint is still intact after all of that
        for (const cp of checkpoints) {
          solver.restore(cp.state)
          expect(solver.hash(), `checkpoint ${cp.tick} intact`).toBe(direct[cp.tick])
        }

        // a checkpoint also loads into another solver instance for the same script
        const other = createMpmSolver(COARSE)
        other.reset(script)
        const mid = checkpoints[Math.floor(checkpoints.length / 2)]!
        other.restore(mid.state)
        const target = Math.min(n, mid.tick + 90)
        for (let k = mid.tick; k < target; k++) other.step()
        expect(other.hash()).toBe(direct[target])
      },
      LONG_TIMEOUT_MS,
    )
  }

  it(
    'covers the effect rate limiters: a hard impact that splashes, default resolution',
    () => {
      // the fixtures hardly splash, so their checkpoints do not exercise the splash limiter
      const script = fixtureScript({
        sessionId: 'mpm-splash',
        posture: 'seated',
        dropHeightCm: 40,
        events: [fixtureStoolEvent({ t0: 0.2, bristol: 1, lengthCm: 12, speedCmS: 6, pieces: 4, diameterClass: 'large' })],
        flushT: 4,
      })
      const solver = createMpmSolver()
      solver.reset(script)
      const hashes: string[] = [solver.hash()]
      let splashes = 0
      let checkpoint: unknown = null
      for (let k = 1; k <= 300; k++) {
        solver.step()
        hashes.push(solver.hash())
        if (solver.snapshot().fx.some((e) => e.type === 'splash')) splashes++
        if (k === 100) {
          expect(splashes).toBeGreaterThanOrEqual(1)
          checkpoint = solver.save()
        }
      }
      expect(splashes).toBeGreaterThanOrEqual(3)
      solver.restore(checkpoint)
      expect(solver.hash()).toBe(hashes[100])
      for (let k = 101; k <= 260; k++) {
        solver.step()
        expect(solver.hash(), `tick ${k}`).toBe(hashes[k])
      }
    },
    LONG_TIMEOUT_MS,
  )

  it('save() returns a deep copy that later steps and restores do not touch', () => {
    const script = FIXTURE_SCRIPTS[0]!
    const solver = createMpmSolver(COARSE)
    solver.reset(script)
    for (let k = 0; k < 300; k++) solver.step()
    const hashAtSave = solver.hash()
    const state = solver.save()
    const frozen = structuredClone(state)
    for (let k = 0; k < 300; k++) solver.step()
    expect(solver.hash()).not.toBe(hashAtSave)
    solver.restore(state)
    for (let k = 0; k < 50; k++) solver.step()
    expect(state).toEqual(frozen)
    solver.restore(state)
    expect(solver.hash()).toBe(hashAtSave)
    // two saves of the same state are equal but share nothing
    const again = solver.save()
    expect(again).toEqual(state)
    expect(again).not.toBe(state)
  })

  it('restores the visible state too, not only the hash', () => {
    const script = FIXTURE_SCRIPTS[1]!
    const solver = createMpmSolver(COARSE)
    solver.reset(script)
    for (let k = 0; k < 1500; k++) solver.step()
    const state = solver.save()
    const before = structuredClone({
      snap: { ...solver.snapshot(), fluid: undefined, fx: undefined },
      count: solver.snapshot().fluid.count,
      x: Array.from(solver.snapshot().fluid.x.subarray(0, solver.snapshot().fluid.count)),
      diagnostics: solver.diagnostics(),
    })
    for (let k = 0; k < 200; k++) solver.step()
    solver.restore(state)
    const snap = solver.snapshot()
    expect(snap.fx).toEqual([])
    const after = structuredClone({
      snap: { ...snap, fluid: undefined, fx: undefined },
      count: snap.fluid.count,
      x: Array.from(snap.fluid.x.subarray(0, snap.fluid.count)),
      diagnostics: solver.diagnostics(),
    })
    expect(after).toEqual(before)
  })

  it('refuses a checkpoint that is not its own or belongs to another script', () => {
    const solver = createMpmSolver(COARSE)
    solver.reset(FIXTURE_SCRIPTS[0]!)
    const good = solver.save()
    const other = createMpmSolver(COARSE)
    other.reset(FIXTURE_SCRIPTS[1]!)
    expect(() => other.restore(good)).toThrow(/mpm2d/)
    for (const bad of [null, undefined, 42, 'state', {}, { solver: 'kinematic' }]) {
      expect(() => solver.restore(bad)).toThrow(/mpm2d/)
    }
    // the failed restores left the solver usable
    solver.restore(good)
    solver.step()
    expect(solver.snapshot().tick).toBe(1)
  })
})
