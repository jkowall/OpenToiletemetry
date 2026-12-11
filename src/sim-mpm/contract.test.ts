/**
 * Revision 2 of mpm2d against the shared rules: the flush window comes from the script
 * (flushWindowTicks) with exactly one flush-start and one flush-end, long logs are drawn
 * in the pieces the HUD announces (longStoolPieces), the half tick of urine before a
 * rounded start tick is emitted at the start tick, and the pool is reported as made of
 * particles (snapshot.particlePool).
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { DerivedDataset, DerivedSession } from '../contracts/derived.ts'
import { SIM_DT, integrateCurveRange, startTick, totalTicks, urineVolumeInTick } from '../contracts/emission.ts'
import type { FlushScript, StoolEvent, UrineEvent } from '../contracts/script.ts'
import type { SimSnapshot, TickFx } from '../contracts/sim.ts'
import { compile, flushWindowTicks, longStoolPieces } from '../script/index.ts'
import { MAX_STOOL_PIECE_CM } from '../script/constants.ts'
import { HUD_LOCAL } from '../script/hud.ts'
import { makeContext, makeSession, makeStool } from '../script/testing.ts'
import { collectFx } from '../sim/collect-fx.ts'
import { fixtureScript, fixtureStoolEvent, fixtureUrineEvent } from './fixtures.ts'
import { createMpmSolver } from './index.ts'

const COARSE = { cellSizeCm: 1.0 }
const LONG_TIMEOUT_MS = 300_000

const DEMO = JSON.parse(
  readFileSync(new URL('../../fixtures/demo/derived.json', import.meta.url), 'utf8'),
) as DerivedDataset
const DEMO_CTX = { settings: DEMO.settings, registry: DEMO.registry, demo: DEMO.demo }

/** Three demo sessions: one void only, stool only, and both. The shortest of each kind. */
function demoTrio(): DerivedSession[] {
  const shortest = (predicate: (s: DerivedSession) => boolean): DerivedSession => {
    const found = DEMO.sessions
      .filter(predicate)
      .map((s) => ({ s, d: compile(s, DEMO_CTX).durationS }))
      .sort((a, b) => a.d - b.d || (a.s.id < b.s.id ? -1 : 1))[0]
    if (found === undefined) throw new Error('demo data has no such session')
    return found.s
  }
  return [
    shortest((s) => s.voids.length === 1 && s.stool === null),
    shortest((s) => s.voids.length === 0 && s.stool !== null && (s.stool.tpWads ?? 0) > 0),
    shortest((s) => s.voids.length > 0 && s.stool !== null),
  ]
}

function expectResting(snap: SimSnapshot, label: string): void {
  expect(snap.bowl.flush, label).toBe(0)
  expect(snap.bodies, label).toHaveLength(0)
  expect(snap.paper, label).toHaveLength(0)
  expect(snap.urineRate, label).toBe(0)
  expect(snap.fx, label).toEqual([])
  expect(snap.particlePool, label).toBe(true)
  // the refill puts back exactly the resting number of water particles
  expect(Math.abs(snap.bowl.waterLevel), label).toBeLessThan(0.75)
}

describe('flush window from the script', () => {
  it(
    'collectFx over three compiled demo sessions: one flush-start, one flush-end, inside the window, then rest',
    () => {
      const solver = createMpmSolver(COARSE)
      for (const session of demoTrio()) {
        const script = compile(session, DEMO_CTX)
        const window = flushWindowTicks(script)
        const fx: TickFx[] = collectFx(solver, script)
        const starts = fx.filter((f) => f.type === 'flush-start')
        const ends = fx.filter((f) => f.type === 'flush-end')
        expect(starts, session.id).toHaveLength(1)
        expect(ends, session.id).toHaveLength(1)
        // post-step ticks, the same as the kinematic solver: raised by the step from the
        // window's first tick and by the step from its last tick
        expect(starts[0]!.tick, session.id).toBe(window.startTick + 1)
        expect(ends[0]!.tick, session.id).toBe(window.startTick + window.lengthTicks)
        expect(totalTicks(script.durationS) - ends[0]!.tick, session.id).toBe(window.outroTicks)
        expectResting(solver.snapshot(), session.id)
      }
    },
    LONG_TIMEOUT_MS,
  )

  it(
    'follows an unusual tail exactly like the kinematic solver, also a tail of one tick',
    () => {
      const solver = createMpmSolver(COARSE)
      const urine = fixtureUrineEvent({ t0: 0.2, volumeMl: 20, qAvg: 20 })
      for (const tailS of [1 / 120, 0.5, 3, 12]) {
        const base = fixtureScript({ sessionId: `mpm-tail-${tailS}`, posture: 'seated', events: [urine], flushT: 2 })
        const script: FlushScript = {
          ...base,
          durationS: 2 + tailS,
          timeline: [
            { simT: 0, realT: 0 },
            { simT: 2, realT: 2 },
            { simT: 2 + tailS, realT: 2 },
          ],
        }
        const window = flushWindowTicks(script)
        const fx = collectFx(solver, script)
        const starts = fx.filter((f) => f.type === 'flush-start')
        const ends = fx.filter((f) => f.type === 'flush-end')
        expect(starts, `tail ${tailS}`).toHaveLength(1)
        expect(ends, `tail ${tailS}`).toHaveLength(1)
        expect(ends[0]!.tick - starts[0]!.tick, `tail ${tailS}`).toBe(window.lengthTicks - 1)
        expect(ends[0]!.tick).toBeLessThanOrEqual(totalTicks(script.durationS))
        expect(solver.snapshot().bowl.flush).toBe(0)
      }
    },
    LONG_TIMEOUT_MS,
  )
})

describe('long logs in pieces', () => {
  it(
    `a compiled log longer than ${MAX_STOOL_PIECE_CM} cm is drawn as the bodies the HUD announces`,
    () => {
      const session = makeSession({
        id: 'mpm-long-log',
        durationS: 120,
        stool: makeStool({ bristol: 4, diameter: 'small', volume: 'large', evacuations: 1, timeToFirstS: 2, tpWads: 0 }),
      })
      const script = compile(session, makeContext())
      const ev = script.events.find((e): e is StoolEvent => e.kind === 'stool')!
      const pieces = longStoolPieces(ev.preset, ev.lengthCm)
      expect(pieces).toBeGreaterThan(1)
      const item = script.hud.find((h) => h.id === HUD_LOCAL.stoolPieces)!
      expect(item.value).toContain(`drawn in ${pieces} pieces`)

      const solver = createMpmSolver(COARSE)
      solver.reset(script)
      const flushAt = flushWindowTicks(script).startTick
      const eventIndex = script.events.indexOf(ev)
      let attachedMax = 0
      let ids = new Set<number>()
      for (let k = 0; k < flushAt; k++) {
        solver.step()
        const snap = solver.snapshot()
        attachedMax = Math.max(attachedMax, snap.bodies.filter((b) => b.attached).length)
        ids = new Set([...ids, ...snap.bodies.filter((b) => b.eventIndex === eventIndex).map((b) => b.id)])
      }
      // every piece became its own body, and at most one hangs from the origin at a time
      expect(ids.size).toBe(pieces)
      expect(attachedMax).toBe(1)
      expect(solver.snapshot().bodies.every((b) => !b.attached)).toBe(true)
    },
    LONG_TIMEOUT_MS,
  )

  it(`a log of ${MAX_STOOL_PIECE_CM} cm or less stays one body`, () => {
    const solver = createMpmSolver(COARSE)
    const log = fixtureStoolEvent({ t0: 0.5, bristol: 4, lengthCm: 14, speedCmS: 4 })
    const script = fixtureScript({ sessionId: 'mpm-short-log', posture: 'seated', events: [log], flushT: 6 })
    solver.reset(script)
    for (let k = 0; k < 600; k++) solver.step()
    expect(solver.snapshot().bodies).toHaveLength(1)
  })
})

describe('urine volume at the rounded start tick', () => {
  it('emits the part of the curve before the start tick at the start tick, so the total is exact', () => {
    const solver = createMpmSolver(COARSE)
    // starts just past a half tick: startTick rounds up and part of the curve lies before it
    for (const offset of [0.51, 0.75, 0.99, 0.2, 0]) {
      const t0 = 1 + offset / 120
      const ev: UrineEvent = fixtureUrineEvent({ t0, volumeMl: 3, qAvg: 40 })
      const script = fixtureScript({ sessionId: `mpm-catch-up-${offset}`, posture: 'standing', events: [ev], flushT: 2 })
      const first = startTick(ev)
      const lead = integrateCurveRange(ev.curve, Number.NEGATIVE_INFINITY, first * SIM_DT)
      if (offset > 0.5) expect(lead, `offset ${offset}`).toBeGreaterThan(0)
      else expect(lead, `offset ${offset}`).toBe(0)
      solver.reset(script)
      let total = 0
      for (let k = 0; k < totalTicks(script.durationS); k++) {
        solver.step()
        const vol = solver.snapshot().urineRate * SIM_DT
        if (k === first) expect(vol, `offset ${offset}`).toBeCloseTo(urineVolumeInTick(ev, k) + lead, 12)
        if (k < first) expect(vol).toBe(0)
        total += vol
      }
      expect(Math.abs(total - ev.volumeMl), `offset ${offset}`).toBeLessThan(1e-9)
    }
  })
})

describe('particlePool', () => {
  it('is true on every snapshot, before reset, after reset and after restore', () => {
    const solver = createMpmSolver(COARSE)
    expect(solver.snapshot().particlePool).toBe(true)
    const script = fixtureScript({
      sessionId: 'mpm-pool',
      posture: 'standing',
      events: [fixtureUrineEvent({ t0: 0.2, volumeMl: 30, qAvg: 15 })],
      flushT: 3,
    })
    solver.reset(script)
    expect(solver.snapshot().particlePool).toBe(true)
    for (let k = 0; k < 120; k++) solver.step()
    const saved = solver.save()
    const hash = solver.hash()
    for (let k = 0; k < 60; k++) solver.step()
    solver.restore(saved)
    expect(solver.hash()).toBe(hash)
    expect(solver.snapshot().particlePool).toBe(true)
  })
})
