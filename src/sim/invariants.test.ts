/**
 * Whole-run invariants of the kinematic solver over compiled scripts: the flush always
 * completes (ssd-01), nothing leaves the picture (ssd-02, ssd-11), hash() covers
 * everything save() captures (ssd-06), emitted volume is exact (ssd-08, ssd-09), frames
 * map to ticks as documented (ssd-10), and seeking never changes the state.
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { DerivedDataset, DerivedSession } from '../contracts/derived.ts'
import {
  SIM_DT,
  fnv1a32,
  integrateCurveRange,
  makeRng,
  startTick,
  tickForFrame,
  totalTicks,
  urineVolumeInTick,
} from '../contracts/emission.ts'
import type { FlushScript, StoolEvent, UrineEvent } from '../contracts/script.ts'
import type { SimSnapshot, Skin, Solver } from '../contracts/sim.ts'
import { DEFAULT_SETTINGS } from '../contracts/settings.ts'
import { derive } from '../derive/index.ts'
import { compile } from '../script/compile.ts'
import { generateSessions } from '../synth/generate.ts'
import { FLUSH_S, MAX_STOOL_PIECE_CM, OUTRO_S } from '../script/constants.ts'
import { HUD_LOCAL } from '../script/hud.ts'
import { longStoolPieces } from '../script/stool.ts'
import { flushWindowTicks } from '../script/tail.ts'
import { makeContext, makeSession, makeStool, makeVoid, randomSession } from '../script/testing.ts'
import { validateScript } from '../script/validate.ts'
import { collectFx } from './collect-fx.ts'
import { FIXTURE_DISCLAIMER, FIXTURE_SCRIPTS, makeStoolEvent, makeUrineEvent } from './fixtures.ts'
import { CLEAR_WATER_HEX, MAX_EMIT_PER_TICK, REST_LEVEL_CM, createKinematicSolver, planChains } from './kinematic.ts'
import { MAX_PARTICLES } from './particles.ts'
import { createPlayerEngine } from './player-core.ts'
import { MAX_SEGMENTS, MAX_SPACING_OVER_RADIUS, SEGMENT_BUDGET, chainPlan } from './stool.ts'

const ctx = makeContext()

const DEMO = JSON.parse(readFileSync(new URL('../../fixtures/demo/derived.json', import.meta.url), 'utf8')) as DerivedDataset
const DEMO_CTX = { settings: DEMO.settings, registry: DEMO.registry, demo: DEMO.demo }

/**
 * Visits with two voids. The real account has at most one urine.volume row a visit, so the
 * demo has none; the generator's doubleVoidRate option still makes them, so the solver keeps
 * covering a multi-void script.
 */
const MULTI_VOID: DerivedSession[] = derive(
  generateSessions({ seed: 20261209, days: 30, endDate: '2026-11-30', timezone: 'America/New_York', doubleVoidRate: 0.15 }),
  { ...DEFAULT_SETTINGS, timezone: 'America/New_York' },
  { generatedAt: '2026-11-30T23:59:59Z', demo: true },
).sessions.filter((s) => s.voids.length > 1)

/** What a session contains, e.g. 'void', 'void+b4', 'b7', 'empty'. */
function sessionType(session: DerivedSession): string {
  const parts: string[] = []
  if (session.voids.length > 0) parts.push(session.voids.length > 1 ? 'voids' : 'void')
  if (session.stool) parts.push(`b${session.stool.bristol}`)
  return parts.join('+') || 'empty'
}

/**
 * `count` demo sessions (plus the multi-void visits), taken round-robin over the session
 * types so every type is covered.
 */
function demoSample(count: number): DerivedSession[] {
  const groups = new Map<string, DerivedSession[]>()
  for (const session of [...DEMO.sessions, ...MULTI_VOID]) {
    const key = sessionType(session)
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key)!.push(session)
  }
  const lists = [...groups.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([, list]) => list)
  const out: DerivedSession[] = []
  for (let round = 0; out.length < count; round++) {
    let took = false
    for (const list of lists) {
      if (round < list.length && out.length < count) {
        out.push(list[round]!)
        took = true
      }
    }
    if (!took) break
  }
  return out
}

function stoolSession(bristol: number, overrides: Parameters<typeof makeStool>[0] = {}): DerivedSession {
  return makeSession({
    id: `bristol-${bristol}-${JSON.stringify(overrides)}`,
    durationS: 300,
    stool: makeStool({ bristol: bristol as never, evacuations: 1, activeEvacuationS: 0, tpWads: 2, ...overrides }),
  })
}

interface Extent {
  outOfBounds: string[]
  maxBodyY: number
  maxBodies: number
  ticks: number
}

/** Step a solver through a whole script and check every state against the scene bounds. */
function runWithinBounds(solver: Solver, script: FlushScript, every = 1): Extent {
  solver.reset(script)
  const { bounds, rimY } = solver.geometry
  const out: Extent = { outOfBounds: [], maxBodyY: Number.NEGATIVE_INFINITY, maxBodies: 0, ticks: totalTicks(script.durationS) }
  const inside = (x: number, y: number): boolean =>
    x >= bounds.minX && x <= bounds.maxX && y >= bounds.minY && y <= bounds.maxY
  for (let k = 1; k <= out.ticks; k++) {
    solver.step()
    if (k % every !== 0 && k !== out.ticks) continue
    const snap = solver.snapshot()
    const f = snap.fluid
    for (let i = 0; i < f.count; i++) {
      if (!inside(f.x[i]!, f.y[i]!) && out.outOfBounds.length < 5) {
        out.outOfBounds.push(`tick ${snap.tick}: particle ${i} (kind ${f.kind[i]}) at ${f.x[i]}, ${f.y[i]}`)
      }
    }
    out.maxBodies = Math.max(out.maxBodies, snap.bodies.length)
    for (const b of snap.bodies) {
      for (let i = 0; i < b.segments; i++) {
        if (b.y[i]! > out.maxBodyY) out.maxBodyY = b.y[i]!
        if ((!inside(b.x[i]!, b.y[i]!) || b.y[i]! > rimY + 1e-4) && out.outOfBounds.length < 5) {
          out.outOfBounds.push(`tick ${snap.tick}: body ${b.id} segment ${i} at ${b.x[i]}, ${b.y[i]} (rim ${rimY})`)
        }
      }
    }
    for (const p of snap.paper) {
      if (!inside(p.x, p.y) && out.outOfBounds.length < 5) out.outOfBounds.push(`tick ${snap.tick}: paper at ${p.x}, ${p.y}`)
    }
  }
  return out
}

function expectResting(snap: SimSnapshot, what: string): void {
  expect(snap.bowl.flush, what).toBe(0)
  expect(snap.bowl.waterLevel, what).toBe(0)
  expect(snap.bowl.turbidity, what).toBe(0)
  expect(snap.bowl.tintHex, what).toBe(CLEAR_WATER_HEX)
  expect(snap.bodies, what).toHaveLength(0)
  expect(snap.fluid.count, what).toBe(0)
  expect(snap.paper, what).toHaveLength(0)
  expect(snap.urineRate, what).toBe(0)
}

describe('the flush completes (ssd-01)', () => {
  it('210 demo scripts of every session type: one flush-start, one flush-end, and a clean resting bowl at the end', () => {
    const sample = demoSample(210)
    const types = new Set(sample.map(sessionType))
    // one void, several voids, stool only, both, and every Bristol type
    for (const t of ['void', 'voids', 'b1', 'b2', 'b3', 'b4', 'b5', 'b6', 'b7']) {
      expect([...types].some((x) => x.split('+').includes(t)), t).toBe(true)
    }
    expect(types.has('b4') && types.has('void+b4')).toBe(true)
    expect(sample.length).toBeGreaterThanOrEqual(200)
    // the demo data has no session with nothing in it: add one
    const empty = makeSession({ id: 'empty', durationS: 40, voids: [], stool: null })
    const solver = createKinematicSolver()
    for (const session of [...sample, empty]) {
      const script = compile(session, session === empty ? ctx : DEMO_CTX)
      const window = flushWindowTicks(script)
      const fx = collectFx(solver, script)
      const starts = fx.filter((f) => f.type === 'flush-start')
      const ends = fx.filter((f) => f.type === 'flush-end')
      expect(starts, session.id).toHaveLength(1)
      expect(ends, session.id).toHaveLength(1)
      // the flush takes exactly the window the script reserves, then the bowl rests
      expect(ends[0]!.tick - starts[0]!.tick, session.id).toBe(window.lengthTicks - 1)
      expect(window.lengthTicks).toBe(FLUSH_S * 120)
      expect(totalTicks(script.durationS) - ends[0]!.tick, session.id).toBeGreaterThanOrEqual(OUTRO_S * 120 - 1)
      expectResting(solver.snapshot(), session.id)
    }
  }, 120_000)

  it('the hand-written fixtures and odd tails finish too', () => {
    const solver = createKinematicSolver()
    for (const script of FIXTURE_SCRIPTS) {
      const fx = collectFx(solver, script)
      expect(fx.filter((f) => f.type === 'flush-end'), script.sessionId).toHaveLength(1)
      expectResting(solver.snapshot(), script.sessionId)
    }
    // a hand-written script whose tail is shorter than any flush constant: still one start
    // and one end, on the last tick
    for (const tailS of [0.5, 2, 3, 4.5, 7, 30]) {
      const urine = makeUrineEvent({ t0: 1, volumeMl: 60, qAvg: 12 })
      const script: FlushScript = {
        ...FIXTURE_SCRIPTS[0]!,
        sessionId: `tail-${tailS}`,
        seed: fnv1a32(`tail-${tailS}`),
        durationS: 8 + tailS,
        realDurationS: 8,
        timeline: [
          { simT: 0, realT: 0 },
          { simT: 8, realT: 8 },
          { simT: 8 + tailS, realT: 8 },
        ],
        events: [urine, { kind: 'flush', t: 8 }],
        hud: [],
        disclaimer: FIXTURE_DISCLAIMER,
      }
      expect(validateScript(script)).toEqual([])
      const fx = collectFx(solver, script)
      expect(fx.filter((f) => f.type === 'flush-start'), `tail ${tailS}`).toHaveLength(1)
      expect(fx.filter((f) => f.type === 'flush-end'), `tail ${tailS}`).toHaveLength(1)
      expectResting(solver.snapshot(), `tail ${tailS}`)
    }
  })
})

describe('nothing leaves the scene (ssd-02, ssd-11)', () => {
  it('no remainder sliver: a chain event is cut into equal bodies', () => {
    // 20.0034 cm of soft blobs used to be four 5 cm bodies and one of 0.0034 cm
    const plan = chainPlan('soft-blobs', 20.003436100904285, 2.75)
    expect(plan.bodies).toBe(4)
    expect(plan.bodyLenCm).toBeCloseTo(20.003436100904285 / 4, 12)
    for (const [preset, lengthCm, diameterCm] of [
      ['soft-blobs', 5.0259, 3.5],
      ['mushy', 3.7186, 3.5],
      ['mushy', 1.8593, 3.5],
      ['mushy', 1.9697, 3.5],
      ['log', 148.9, 1.5],
      ['lumpy', 0.01, 2.75],
      ['soft-blobs', 0, 2.75],
    ] as const) {
      const p = chainPlan(preset, lengthCm, diameterCm)
      expect(p.bodies).toBeGreaterThanOrEqual(1)
      expect(p.bodies * p.bodyLenCm).toBeCloseTo(lengthCm, 9)
      expect(p.segmentsPerBody).toBeLessThanOrEqual(MAX_SEGMENTS)
      expect(p.spacing).toBeLessThanOrEqual(MAX_SPACING_OVER_RADIUS * p.baseR + 1e-12)
    }
  })

  it('the reviewer\'s Bristol 5 case makes four bodies of six segments and none is launched', () => {
    const script = compile(stoolSession(5, { diameter: 'medium', volume: 'medium', buoyancy: null, tpWads: 0 }), ctx)
    const stool = script.events.find((e): e is StoolEvent => e.kind === 'stool')!
    expect(stool.lengthCm).toBeCloseTo(20.0034, 3)
    const solver = createKinematicSolver()
    solver.reset(script)
    const flushAt = flushWindowTicks(script).startTick
    const segments = new Map<number, number>()
    let maxY = Number.NEGATIVE_INFINITY
    for (let k = 0; k < flushAt; k++) {
      solver.step()
      for (const b of solver.snapshot().bodies) {
        if (!b.attached) segments.set(b.id, b.segments)
        for (let i = 0; i < b.segments; i++) maxY = Math.max(maxY, b.y[i]!)
      }
    }
    expect([...segments.values()]).toEqual([6, 6, 6, 6])
    expect(maxY).toBeLessThanOrEqual(solver.geometry.stoolOrigin.y + 1e-6) // was 41 cm, 26 cm above the rim
  })

  it('Bristol 1 to 7, ordinary and extreme sizes: every particle, body and paper stays inside geometry.bounds, bodies below the rim', () => {
    const solver = createKinematicSolver()
    const sessions: DerivedSession[] = []
    for (let bristol = 1; bristol <= 7; bristol++) {
      sessions.push(stoolSession(bristol, { diameter: 'medium', volume: 'medium', buoyancy: null }))
      sessions.push(stoolSession(bristol, { diameter: 'small', volume: 'large', buoyancy: 'floating' }))
      sessions.push(stoolSession(bristol, { diameter: 'large', volume: 'small', buoyancy: 'sinking', evacuations: 2 }))
    }
    for (const session of sessions) {
      const script = compile(session, ctx)
      expect(validateScript(script), session.id).toEqual([])
      const extent = runWithinBounds(solver, script)
      expect(extent.outOfBounds, session.id).toEqual([])
      if (session.stool!.bristol !== 7) expect(extent.maxBodies, session.id).toBeGreaterThan(0)
      expectResting(solver.snapshot(), session.id)
    }
  }, 120_000)

  it('the four hand-written fixtures stay inside the bounds', () => {
    const solver = createKinematicSolver()
    for (const script of FIXTURE_SCRIPTS) expect(runWithinBounds(solver, script).outOfBounds, script.sessionId).toEqual([])
  })

  it('100 generated sessions stay inside the bounds from the first tick to the last', () => {
    const rng = makeRng(0x55d02)
    const solver = createKinematicSolver()
    let withBodies = 0
    let withVoids = 0
    for (let i = 0; i < 100; i++) {
      const session = randomSession(rng, i)
      const script = compile(session, ctx)
      const extent = runWithinBounds(solver, script, 2)
      expect(extent.outOfBounds, session.id).toEqual([])
      if (extent.maxBodies > 0) withBodies++
      if (script.events.some((e) => e.kind === 'urine')) withVoids++
      expectResting(solver.snapshot(), session.id)
    }
    expect(withBodies).toBeGreaterThan(20)
    expect(withVoids).toBeGreaterThan(50)
  }, 180_000)

  it('a long thin log is drawn as the pieces the HUD announces, overlapping, and never above the rim', () => {
    const solver = createKinematicSolver()
    const cases = [
      { bristol: 3, buoyancy: 'floating' },
      { bristol: 4, buoyancy: 'sinking' },
      { bristol: 3, buoyancy: 'sinking' },
      { bristol: 4, buoyancy: 'floating' },
      { bristol: 2, buoyancy: 'floating' },
    ] as const
    for (const { bristol, buoyancy } of cases) {
      for (const id of ['g-small-large-1', 'seed-2', 'seed-7']) {
        const session = makeSession({
          id: `${id}-${bristol}-${buoyancy}`,
          durationS: 300,
          stool: makeStool({ bristol, diameter: 'small', volume: 'large', buoyancy, evacuations: 1, activeEvacuationS: 0, tpWads: 0 }),
        })
        const script = compile(session, ctx)
        const stool = script.events.find((e): e is StoolEvent => e.kind === 'stool')!
        expect(stool.lengthCm).toBeGreaterThan(120)
        const pieces = longStoolPieces(stool.preset, stool.lengthCm)
        expect(pieces).toBe(Math.ceil(stool.lengthCm / MAX_STOOL_PIECE_CM))
        // what the HUD says is what the solver draws
        expect(script.hud.find((h) => h.id === HUD_LOCAL.stoolPieces)!.value).toBe(
          `drawn in ${pieces} pieces (modeled length is over ${MAX_STOOL_PIECE_CM} cm)`,
        )
        const [plan] = planChains(script.events.filter((e) => e.kind === 'stool'))
        expect(plan!.bodies).toBe(pieces)
        expect(plan!.bodies * plan!.segmentsPerBody).toBeLessThanOrEqual(SEGMENT_BUDGET + plan!.bodies)
        // neighbouring circles overlap: spacing below one diameter (it was 2.7 cm for r = 0.75)
        expect(plan!.spacing).toBeLessThanOrEqual(MAX_SPACING_OVER_RADIUS * plan!.baseR + 1e-12)
        expect(plan!.spacing).toBeLessThan(2 * plan!.baseR)

        solver.reset(script)
        const { rimY } = solver.geometry
        const flushAt = flushWindowTicks(script).startTick
        const ids = new Set<number>()
        let maxY = Number.NEGATIVE_INFINITY
        for (let k = 0; k < flushAt; k++) {
          solver.step()
          for (const b of solver.snapshot().bodies) {
            ids.add(b.id)
            expect(b.segments).toBeLessThanOrEqual(MAX_SEGMENTS)
            for (let i = 0; i < b.segments; i++) maxY = Math.max(maxY, b.y[i]!)
          }
        }
        expect(ids.size, session.id).toBe(pieces)
        expect(maxY, session.id).toBeLessThanOrEqual(rimY) // was up to 20.2 with the rim at 15
      }
    }
  }, 120_000)
})

/**
 * A hand-written script with long real-speed waits (a compiled one compresses idle time
 * to 3 s, which is too short for a piece to settle): two Bristol 4 pieces 20 s apart,
 * a 30 s void 20 s later, the flush 12 s after that.
 */
function restScript(): FlushScript {
  const first = makeStoolEvent({ t0: 2, bristol: 4, lengthCm: 9, speedCmS: 3 })
  const second = makeStoolEvent({ t0: 25, bristol: 4, lengthCm: 9, speedCmS: 3, evacuationIndex: 1 })
  const urine = makeUrineEvent({ t0: 48, volumeMl: 360, qAvg: 12 })
  const flushT = 90
  const durationS = flushT + FLUSH_S + OUTRO_S
  return {
    ...FIXTURE_SCRIPTS[1]!,
    sessionId: 'rest',
    seed: fnv1a32('rest'),
    durationS,
    realDurationS: flushT,
    timeline: [
      { simT: 0, realT: 0 },
      { simT: flushT, realT: flushT },
      { simT: durationS, realT: flushT },
    ],
    events: [first, second, urine, { kind: 'flush', t: flushT }],
    hud: [],
  }
}

interface RestState {
  state: { asleep: boolean; restRef: number[]; restLevel: number; level: number; bodies: { x: number[]; y: number[] }[] }
}

describe('resting bodies', () => {
  it('a settled piece falls asleep, stays exactly where it is, and wakes for the next piece, a rising water level and the flush', () => {
    const script = restScript()
    expect(validateScript(script)).toEqual([])
    const [first, second, urine] = script.events as [StoolEvent, StoolEvent, UrineEvent]
    const solver = createKinematicSolver()
    solver.reset(script)
    const stateAt = (tick: number): RestState['state'] => {
      while (solver.snapshot().tick < tick) solver.step()
      return (solver.save() as RestState).state
    }
    const positions = (state: RestState['state']): number[][] => state.bodies.map((b) => [...b.x, ...b.y])
    // while the first piece is extruded and falls: awake
    expect(stateAt(startTick(first) + 60).asleep).toBe(false)
    // long before the second piece starts, the first one has settled
    const secondStart = startTick(second)
    const early = stateAt(secondStart - 600)
    expect(early.asleep).toBe(true)
    expect(early.bodies).toHaveLength(1)
    // asleep bodies do not move at all
    expect(positions(stateAt(secondStart - 1))).toEqual(positions(early))
    // the second piece wakes everything
    expect(stateAt(secondStart + 30).asleep).toBe(false)
    // asleep again before the void
    const voidStart = startTick(urine)
    const beforeVoid = stateAt(voidStart - 1)
    expect(beforeVoid.asleep).toBe(true)
    expect(beforeVoid.bodies).toHaveLength(2)
    // the void raises the water level: the bodies are woken every REST_LEVEL_CM of rise,
    // and never sleep through more than that
    let wakeUps = 0
    let wasAsleep = true
    const voidEnd = Math.round(urine.t1 * 120) + 240
    for (let tick = voidStart; tick <= voidEnd; tick++) {
      const state = stateAt(tick)
      if (wasAsleep && !state.asleep) wakeUps++
      wasAsleep = state.asleep
      if (state.asleep) expect(Math.abs(state.level - state.restLevel)).toBeLessThanOrEqual(REST_LEVEL_CM + 0.01)
    }
    const rise = stateAt(voidEnd).level - beforeVoid.level
    expect(rise).toBeGreaterThan(3 * REST_LEVEL_CM)
    expect(wakeUps).toBeGreaterThanOrEqual(2)
    expect(wakeUps).toBeLessThanOrEqual(Math.ceil(rise / REST_LEVEL_CM) + 1)
    // the flush wakes them and carries them away
    const window = flushWindowTicks(script)
    expect(stateAt(window.startTick + 5).asleep).toBe(false)
    stateAt(totalTicks(script.durationS))
    expectResting(solver.snapshot(), 'end')
    expect(stateAt(totalTicks(script.durationS))).toMatchObject({ asleep: false, restRef: [] })
  })

  it('sleeping does not break seeking: a restore into the sleep continues exactly like the straight run', () => {
    const script = restScript()
    const a = createKinematicSolver()
    const b = createKinematicSolver()
    a.reset(script)
    b.reset(script)
    const last = totalTicks(script.durationS)
    const checkpoints = new Map<number, unknown>()
    const hashes: string[] = [a.hash()]
    for (let k = 1; k <= last; k++) {
      a.step()
      hashes.push(a.hash())
      if (k % 480 === 0) checkpoints.set(k, a.save())
    }
    for (const [tick, saved] of [...checkpoints].reverse()) {
      b.restore(saved)
      expect(b.hash()).toBe(hashes[tick])
      for (let k = tick + 1; k <= Math.min(last, tick + 500); k++) {
        b.step()
        if (b.hash() !== hashes[k]) throw new Error(`diverged at tick ${k} after a restore at ${tick}`)
      }
    }
  })
})

describe('hash() covers everything save() captures (ssd-06)', () => {
  /** every leaf of a saved state: path, getter and a mutation that changes it */
  interface Leaf {
    path: string
    mutate(): void
  }

  function leaves(root: unknown, path = 'save'): Leaf[] {
    const out: Leaf[] = []
    const visit = (holder: Record<string | number, unknown>, key: string | number, here: string): void => {
      const value = holder[key]
      if (typeof value === 'number') {
        // enough to cross the 1e-3 quantum of the hash, in a direction that stays a
        // valid value for unsigned integer arrays
        out.push({ path: here, mutate: () => (holder[key] = value + 1) })
      } else if (typeof value === 'boolean') {
        out.push({ path: here, mutate: () => (holder[key] = !value) })
      } else if (typeof value === 'string') {
        out.push({ path: here, mutate: () => (holder[key] = `${value}x`) })
      } else if (ArrayBuffer.isView(value)) {
        const arr = value as unknown as number[]
        // first, middle and last element of every particle field
        for (const i of new Set([0, arr.length >> 1, arr.length - 1])) {
          if (i >= 0 && i < arr.length) out.push({ path: `${here}[${i}]`, mutate: () => (arr[i] = arr[i]! + 1) })
        }
      } else if (Array.isArray(value)) {
        value.forEach((_, i) => visit(value as never, i, `${here}[${i}]`))
      } else if (value && typeof value === 'object') {
        for (const k of Object.keys(value)) visit(value as never, k, `${here}.${k}`)
      }
    }
    visit({ root } as never, 'root', path)
    return out
  }

  /** a mid-run state of a script that has, at the same time, particles, bodies, paper and fx */
  function busyState(script: FlushScript, predicate: (snap: SimSnapshot, solver: Solver) => boolean): number {
    const solver = createKinematicSolver()
    solver.reset(script)
    const n = totalTicks(script.durationS)
    for (let k = 1; k <= n; k++) {
      solver.step()
      if (predicate(solver.snapshot(), solver)) return k
    }
    throw new Error('no state matched')
  }


  it('changing any single saved value changes the hash', () => {
    const seated = FIXTURE_SCRIPTS[1]! // seated, Bristol 4, two pieces, paper, urine
    const rest = restScript()
    const states: [FlushScript, number][] = [
      [seated, busyState(seated, (s) => s.fluid.count > 20 && s.fx.length > 0)],
      [seated, busyState(seated, (s) => s.bodies.length > 0 && s.bodies.some((b) => b.attached))],
      [seated, busyState(seated, (s) => s.paper.length > 0 && s.bodies.length > 0)],
      [seated, busyState(seated, (s) => s.bowl.flush > 0.5)],
      // bodies at rest, asleep, with their reference positions kept
      [rest, busyState(rest, (_s, solver) => (solver.save() as RestState).state.asleep)],
    ]
    let checked = 0
    const seenKeys = new Set<string>()
    for (const [script, tick] of states) {
      const a = createKinematicSolver()
      a.reset(script)
      for (let k = 0; k < tick; k++) a.step()
      const reference = a.hash()
      const count = leaves(a.save()).length
      const b = createKinematicSolver()
      b.reset(script)
      for (let i = 0; i < count; i++) {
        const saved = a.save()
        const leaf = leaves(saved)[i]!
        leaf.mutate()
        b.restore(saved)
        expect(b.hash(), `tick ${tick}: ${leaf.path}`).not.toBe(reference)
        seenKeys.add(leaf.path.replace(/\[\d+\]/g, '[]'))
        checked++
      }
      // and an untouched save restores to the same hash
      b.restore(a.save())
      expect(b.hash()).toBe(reference)
    }
    expect(checked).toBeGreaterThan(400)
    // the walk really reached every part of the state
    for (const key of [
      'save.state.tick',
      'save.state.rng',
      'save.state.cursors[].wobble',
      'save.state.cursors[].wobbleV',
      'save.state.cursors[].acc',
      'save.state.bodies[].x[]',
      'save.state.bodies[].startLen',
      'save.state.papers[].soaked',
      'save.state.fx[].type',
      'save.state.tint[]',
      'save.state.asleep',
      'save.state.restRef[]',
      'save.state.restLevel',
      'save.state.level',
      'save.particles.count',
      'save.particles.fields.vol[]',
      'save.particles.fields.flags[]',
    ]) {
      expect(seenKeys.has(key), key).toBe(true)
    }
  })

  it('the stream wobble is in the hash at its natural scale: two states that will diverge never hash equal', () => {
    const script = compile(makeSession({ durationS: 200, voids: [makeVoid({ activeS: null })] }), ctx)
    const index = script.events.findIndex((e) => e.kind === 'urine')
    const a = createKinematicSolver()
    const b = createKinematicSolver()
    a.reset(script)
    b.reset(script)
    const at = startTick(script.events[index]!) + 240
    for (let k = 0; k < at; k++) {
      a.step()
      b.step()
    }
    for (const [field, delta] of [
      ['wobble', 1e-5],
      ['wobbleV', 1e-7],
    ] as const) {
      const saved = b.save() as { state: { cursors: Record<string, number>[] } }
      saved.state.cursors[index]![field]! += delta
      b.restore(saved)
      expect(b.hash(), field).not.toBe(a.hash())
    }
  })
})

describe('emitted volume is exact (ssd-08, ssd-09)', () => {
  /** A urine event with a triangular curve of exactly `volumeMl`, any length, anywhere. */
  function triangleUrine(volumeMl: number, t0: number, flowS: number): UrineEvent {
    const t1 = t0 + flowS
    const curve = [
      { t: t0, q: 0 },
      { t: t0 + 0.3 * flowS, q: (2 * volumeMl) / flowS },
      { t: t1, q: 0 },
    ]
    return { ...makeUrineEvent({ t0, volumeMl: 12, qAvg: 12 }), t0, t1, volumeMl, curve, envelope: { lo: curve, hi: curve } }
  }

  function urineScript(volumeMl: number, t0: number, flowS: number): FlushScript {
    const urine = triangleUrine(volumeMl, t0, flowS)
    const flushT = Math.ceil(t0 + flowS) + 2
    return {
      ...FIXTURE_SCRIPTS[0]!,
      sessionId: `urine-${volumeMl}-${t0}-${flowS}`,
      seed: fnv1a32(`urine-${volumeMl}-${t0}-${flowS}`),
      durationS: flushT + FLUSH_S + OUTRO_S,
      realDurationS: flushT,
      timeline: [
        { simT: 0, realT: 0 },
        { simT: flushT, realT: flushT },
        { simT: flushT + FLUSH_S + OUTRO_S, realT: flushT },
      ],
      events: [urine, { kind: 'flush', t: flushT }],
      hud: [],
    }
  }

  const CASES: [volumeMl: number, t0: number, flowS: number][] = [
    [300, 1, 25],
    [5, 1, 5 / 12],
    [1, 1, 1 / 12],
    [0.5, 1, 0.5 / 12], // five ticks
    [0.05, 1, 0.05 / 12], // half a tick
    [0.001, 1, 0.001 / 12], // a hundredth of a tick
    // not aligned to the tick grid, starting just before and just after a half tick
    [300, 1.00416, 25.0031],
    [1, 2.0042, 0.0833],
    [0.05, 3.0043, 0.0041],
    [0.05, 3.0001, 0.0041],
    [0.02, 0.9959, 0.003], // lies wholly before its own start tick
  ]

  it('the per-tick volumes of the contract sum to the curve area', () => {
    for (const [volumeMl, t0, flowS] of CASES) {
      const script = urineScript(volumeMl, t0, flowS)
      const ev = script.events[0] as UrineEvent
      const area = integrateCurveRange(ev.curve, Number.NEGATIVE_INFINITY, Number.POSITIVE_INFINITY)
      let sum = 0
      for (let k = 0; k < totalTicks(script.durationS); k++) sum += urineVolumeInTick(ev, k)
      expect(Math.abs(sum / area - 1), `${volumeMl} mL at ${t0}`).toBeLessThan(1e-9)
    }
  })

  it('the solver emits exactly the curve area, for long voids and for voids shorter than a tick', () => {
    const solver = createKinematicSolver()
    for (const [volumeMl, t0, flowS] of CASES) {
      const script = urineScript(volumeMl, t0, flowS)
      expect(validateScript(script), script.sessionId).toEqual([])
      const ev = script.events[0] as UrineEvent
      const area = integrateCurveRange(ev.curve, Number.NEGATIVE_INFINITY, Number.POSITIVE_INFINITY)
      solver.reset(script)
      const flushAt = flushWindowTicks(script).startTick
      let inFlight = 0
      for (let k = 0; k < flushAt; k++) {
        solver.step()
        // at every tick: emitted so far never exceeds the area, and what is in the air
        // plus what the bowl absorbed is what was emitted
        const account = solver.account(0)
        expect(account.emittedMl).toBeLessThanOrEqual(area * (1 + 1e-9))
        inFlight = account.emittedMl - account.absorbedMl
        expect(inFlight).toBeGreaterThanOrEqual(-1e-9)
      }
      const account = solver.account(0)
      expect(Math.abs(account.emittedMl / area - 1), script.sessionId).toBeLessThan(1e-9)
      expect(Math.abs(account.absorbedMl / area - 1), script.sessionId).toBeLessThan(1e-9)
      expect(Math.abs(area / volumeMl - 1), script.sessionId).toBeLessThan(1e-6)
    }
  })

  it('compiled demo voids: emitted volume equals the measured volume', () => {
    const solver = createKinematicSolver()
    let checked = 0
    // visits with a measured volume (a urination beside stool has none, F1, and draws no stream)
    const measured = [...DEMO.sessions, ...MULTI_VOID].filter((s) => s.voids.some((v) => v.volumeMl !== null))
    const sample = [...MULTI_VOID.slice(0, 5), ...measured.filter((_, k) => k % 25 === 0)]
    for (const session of sample) {
      const script = compile(session, DEMO_CTX)
      solver.reset(script)
      const n = totalTicks(script.durationS)
      const flushAt = flushWindowTicks(script).startTick
      for (let k = 0; k < Math.min(n, flushAt); k++) solver.step()
      script.events.forEach((ev, i) => {
        if (ev.kind !== 'urine') return
        expect(Math.abs(solver.account(i).emittedMl / ev.volumeMl - 1), session.id).toBeLessThan(1e-9)
        checked++
      })
    }
    expect(checked).toBeGreaterThan(30)
  }, 60_000)

  it('a flow far beyond the particle store stays cheap per tick and loses no volume', () => {
    for (const volumeMl of [20_000, 26_000, 32_000, 5e6]) {
      // one second of flow: 26 L/s and up used to take seconds per tick
      const script = urineScript(volumeMl, 1, 1)
      const solver = createKinematicSolver()
      solver.reset(script)
      const first = startTick(script.events[0]!)
      for (let k = 0; k < first; k++) solver.step()
      let worstMs = 0
      let maxCount = 0
      let before = 0
      for (let k = 0; k < 130; k++) {
        const t0 = performance.now()
        solver.step()
        worstMs = Math.max(worstMs, performance.now() - t0)
        const snap = solver.snapshot()
        maxCount = Math.max(maxCount, snap.fluid.count)
        // never more new volume particles in a tick than the cap
        const emitted = solver.account(0).emittedMl
        expect(emitted).toBeGreaterThanOrEqual(before)
        before = emitted
      }
      expect(worstMs, `${volumeMl} mL`).toBeLessThan(100) // was 1.4 to 4.6 s
      expect(maxCount).toBeLessThanOrEqual(MAX_PARTICLES)
      expect(maxCount).toBeLessThanOrEqual(MAX_EMIT_PER_TICK * 130)
      const account = solver.account(0)
      expect(Math.abs(account.emittedMl / volumeMl - 1), `${volumeMl} mL`).toBeLessThan(1e-6)
      // run to the flush: everything emitted ends up in the bowl
      const flushAt = flushWindowTicks(script).startTick
      for (let k = first + 130; k < flushAt; k++) solver.step()
      expect(Math.abs(solver.account(0).absorbedMl / volumeMl - 1), `${volumeMl} mL`).toBeLessThan(1e-6)
    }
  })

  it('an ordinary stream is not touched by the per-tick cap', () => {
    // 50 mL/s is 8 or 9 particles of 0.05 mL per tick
    expect(Math.ceil((50 * SIM_DT) / 0.05)).toBeLessThan(MAX_EMIT_PER_TICK / 4)
  })
})

describe('frames map to ticks as documented (ssd-10)', () => {
  it('tickForFrame is round(n * 120 / fps) for every frame rate, including 48, 80 and 240', () => {
    for (const fps of [15, 24, 25, 30, 48, 50, 60, 80, 120, 240]) {
      let differences = 0
      for (let n = 0; n < 20_000; n++) {
        if (tickForFrame(n, fps, 1e9) !== Math.round((n * 120) / fps)) differences++
      }
      expect(differences, `${fps} fps`).toBe(0) // was 273 at 48 fps, 137 at 80, 204 at 240
    }
  })
})

describe('determinism under seeking', () => {
  const nullSkin: Skin = { id: 'null', name: 'Null', draw: () => {} }

  it('20 demo sessions: hash() at 50 random ticks is the same in a straight run and in a seek-heavy run', () => {
    const rng = makeRng(0x5eed5eed)
    const sessions = demoSample(20)
    expect(new Set(sessions.map(sessionType)).size).toBeGreaterThan(8)
    for (const session of sessions) {
      const script = compile(session, DEMO_CTX)
      const last = totalTicks(script.durationS)
      const ticks = Array.from({ length: 50 }, () => Math.min(last, Math.floor(rng.next() * (last + 1))))

      // straight run: one solver, stepped once from 0 to the end
      const straight = createKinematicSolver()
      straight.reset(script)
      const wanted = new Set(ticks)
      const expected = new Map<number, string>()
      if (wanted.has(0)) expected.set(0, straight.hash())
      for (let k = 1; k <= last; k++) {
        straight.step()
        if (wanted.has(k)) expected.set(k, straight.hash())
      }

      // seek-heavy run: a player that draws nothing, visiting the same ticks in random
      // order (so about half the seeks go backwards), with a detour before each one
      const solver = createKinematicSolver()
      const player = createPlayerEngine({
        script,
        solver,
        skin: nullSkin,
        now: () => 0,
        schedule: () => 0,
        cancel: () => {},
        draw: () => {},
      })
      for (const tick of ticks) {
        player.seek(rng.next() * script.durationS)
        player.renderFrame(tick, 120)
        expect(player.tick).toBe(tick)
        expect(solver.hash(), `${session.id} tick ${tick}`).toBe(expected.get(tick))
      }

      // and a save taken by one solver restores into another
      const other = createKinematicSolver()
      other.reset(script)
      const probe = ticks[0]!
      player.renderFrame(probe, 120)
      other.restore(solver.save())
      expect(other.hash()).toBe(expected.get(probe))
      const next = Math.min(last, probe + 37)
      for (let k = probe; k < next; k++) other.step()
      player.renderFrame(next, 120)
      expect(other.hash()).toBe(solver.hash())
      player.destroy()
    }
  }, 180_000)
})
