/**
 * Kinematic solver: deterministic, fixed-tick, cheap. Urine and liquid stool are
 * ballistic particles, stool bodies are PBD circle chains, paper is a rigid strip and the
 * flush is a scripted level curve plus a flow field toward the trap.
 *
 * Every random draw comes from makeRng(script.seed) and every emission from the helpers
 * in contracts/emission.ts, so the state sequence is a pure function of the script.
 *
 * Things this solver takes from the script and never decides on its own:
 *  - the flush window: from the FlushEvent to durationS minus the outro, read with
 *    flushWindowTicks (src/script/tail.ts). There is no flush-length constant here;
 *  - how a long log is cut into pieces: longStoolPieces (src/script/stool.ts), the same
 *    rule the HUD reports.
 *
 * Bounds that keep hostile input cheap and inside the picture:
 *  - at most MAX_EMIT_PER_TICK particles per event and tick; a tick that has to carry
 *    more volume than that makes each particle carry more, so the volume emitted per
 *    tick and in total is exact;
 *  - a particle that leaves geometry.bounds is returned to the bowl (its volume is
 *    kept), and stool bodies are confined to the bowl (stool.ts);
 *  - stool bodies that have come to rest are not stepped until something disturbs them
 *    (SimState.asleep), so a long replay does not pay for a settled pile.
 */
import {
  SIM_DT,
  integrateCurveRange,
  makeRng,
  fnv1a32,
  startTick,
  stoolLengthAt,
  stoolPiecesReleasedAt,
  urineRateAt,
  urineSpeedCmS,
  urineVolumeInTick,
  type Rng,
} from '../contracts/emission.ts'
import type { FlushScript, ScriptEvent, StoolEvent, UrineEvent } from '../contracts/script.ts'
import { FluidKind, type SceneGeometry, type SimFx, type SimSnapshot, type Solver, type StoolBody, type PaperBody } from '../contracts/sim.ts'
import { mixRgb, parseHex, toHex, type Rgb } from './color.ts'
import {
  RIM_TOP_WIDTH_CM,
  URINE_ANGLE_RAD,
  WATER_SURFACE_AREA_CM2,
  WEIR_HEIGHT_CM,
  createBowl,
  makeContact,
  resolveWall,
  wallsAt,
  type Bowl,
} from './geometry.ts'
import { StateHasher } from './hash.ts'
import {
  FLAG_DEAD,
  FLAG_ON_RIM,
  FLAG_ON_WALL,
  MAX_PARTICLES,
  compact,
  createParticleStore,
  isVolumeKind,
  pushParticle,
  restoreParticles,
  saveParticles,
  type ParticleStore,
  type SavedParticles,
} from './particles.ts'
import { flushWindowTicks } from '../script/tail.ts'
import {
  GRAVITY,
  MAX_BODY_SPEED_CM_S,
  MAX_PELLETS,
  MAX_SEGMENTS,
  SEGMENT_BUDGET,
  advectionTarget,
  chainPlan,
  materialFor,
  removeSegment,
  stepBodies,
  type BodyState,
  type ChainPlan,
  type PhysicsEnv,
} from './stool.ts'

/**
 * 2: flush window read from the script, exact per-tick urine volume with catch-up at the
 *    start tick, per-tick particle cap, equal-length chain pieces, long logs in pieces,
 *    hash-grid collisions, bodies confined to the bowl, particles confined to the bounds,
 *    resting bodies fall asleep.
 */
export const KINEMATIC_REVISION = 2

/** Volume carried by one urine particle, mL. */
export const URINE_PARTICLE_ML = 0.05
/** Volume carried by one liquid-stool particle, mL. */
export const LIQUID_PARTICLE_ML = 0.25
/** Water already in the bowl, mL, for tint mixing. Modeled. */
export const BOWL_WATER_ML = 1800
/** Colour of clean bowl water. */
export const CLEAR_WATER_HEX = '#dcecf4'
/** Tint used when stool material clouds the water. */
export const STOOL_TINT_HEX = '#7a5230'
/**
 * Most particles one urine or liquid-stool event spawns in one tick. Ordinary flows need
 * far fewer (50 mL/s is 8 urine particles per tick); beyond the cap each particle
 * carries more volume instead, so cost per tick is bounded and no volume is lost.
 */
export const MAX_EMIT_PER_TICK = 64
/** Ticks between two rest checks of the stool bodies (see SimState.asleep). */
export const REST_CHECK_TICKS = 60
/** Largest move of any segment between two rest checks that still counts as resting, cm. */
export const REST_MOVE_CM = 0.05
/** Change of the water level that wakes resting bodies, cm (one millimetre). */
export const REST_LEVEL_CM = 0.1
/** Lowest point the level reaches while the siphon runs, cm. */
const FLUSH_LOW_LEVEL = -7

const MAX_SPLASH = 400
const STREAM_HIT_MIN_TICKS = 10
const SPLASH_FX_MIN_TICKS = 10
const SPLASH_LIFETIME_TICKS = 120
const PAPER_LANDED_SINK_START = 0.6
const PAPER_SOAK_S = 4
/** per-drop aim jitter; the stream as a whole wanders via a smooth random walk */
const STREAM_SPREAD_RAD = (0.3 * Math.PI) / 180
const STREAM_WOBBLE_MAX_RAD = (3 * Math.PI) / 180
const DRAIN_CAPTURE_CM = 3.5
/** turbidity added per second by a fully submerged body, by Bristol type */
const TURBIDITY_RATE = [0, 0.001, 0.001, 0.002, 0.002, 0.012, 0.03, 0.05]
const MAX_TURBIDITY = 0.85
const STOOL_DIR = normalise(0.08, -1)

function normalise(x: number, y: number): [number, number] {
  const d = Math.hypot(x, y)
  return [x / d, y / d]
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v
}

function num(v: unknown, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback
}

function isChainEvent(ev: ScriptEvent): ev is StoolEvent {
  return ev?.kind === 'stool' && ev.preset !== 'liquid' && ev.preset !== 'pellets'
}

/**
 * Cut every chain stool event of a script into bodies. All events share one coarsening
 * factor: 1 while the script fits SEGMENT_BUDGET at the finest spacing, larger (wider
 * spacing, capped inside chainPlan) when it does not.
 */
export function planChains(events: readonly ScriptEvent[]): (ChainPlan | undefined)[] {
  const plan = (coarsen: number): (ChainPlan | undefined)[] =>
    events.map((ev) =>
      isChainEvent(ev) ? chainPlan(ev.preset, num(ev.lengthCm, 0), num(ev.diameterCm, 2.5), coarsen) : undefined,
    )
  const fine = plan(1)
  let segments = 0
  for (const c of fine) if (c) segments += c.bodies * c.segmentsPerBody
  return segments > SEGMENT_BUDGET ? plan(segments / SEGMENT_BUDGET) : fine
}

function smoothstep(u: number): number {
  const t = clamp(u, 0, 1)
  return t * t * (3 - 2 * t)
}

interface EventCursor {
  /** volume waiting to become a particle, mL */
  acc: number
  emittedMl: number
  absorbedMl: number
  done: boolean
  /** id of the body currently being extruded, or -1 */
  bodyId: number
  bodiesMade: number
  plopped: boolean
  /** slowly wandering aim offset of the stream, radians, and its rate */
  wobble: number
  wobbleV: number
}

interface PaperState {
  id: number
  x: number
  y: number
  vx: number
  vy: number
  angle: number
  phase: number
  soaked: number
  landed: boolean
}

interface SimState {
  tick: number
  rng: number
  /** urine and liquid added since the last flush, mL (drives the level rise) */
  addedMl: number
  /** water volume the tint is mixed into, mL */
  mixMl: number
  tint: Rgb
  turbidity: number
  level: number
  /** tick at which the running flush started, or -1 */
  flushStart: number
  flushValue: number
  bodies: BodyState[]
  papers: PaperState[]
  cursors: EventCursor[]
  nextId: number
  lastStreamHit: number
  lastSplashFx: number
  urineRate: number
  fx: SimFx[]
  /**
   * Resting bodies. Every REST_CHECK_TICKS, while nothing is being extruded and no flush
   * runs, the segment positions are compared with the ones kept from the previous check
   * (restRef, x then y per segment in body order). If nothing moved more than
   * REST_MOVE_CM the bodies fall asleep: they are no longer stepped until a body is
   * added, the flush starts, or the water level has moved more than REST_LEVEL_CM from
   * restLevel, the level they fell asleep at. A settled pile then costs nothing, however
   * long the replay; a slowly rising level moves floating pieces in steps of
   * REST_LEVEL_CM, and since the level only rises a few centimetres between two
   * flushes, the number of such wake-ups is bounded.
   */
  asleep: boolean
  restRef: number[]
  restLevel: number
}

interface Saved {
  state: SimState
  particles: SavedParticles
}

/** Per-event accounting exposed for tests and diagnostics. */
export interface EventAccount {
  emittedMl: number
  absorbedMl: number
  airborneMl: number
}

export interface KinematicSolver extends Solver {
  /** volume bookkeeping for a urine or liquid-stool event */
  account(eventIndex: number): EventAccount
}

export function createKinematicSolver(): KinematicSolver {
  let script: FlushScript | null = null
  let events: ScriptEvent[] = []
  let starts: number[] = []
  let bowl: Bowl = createBowl({ dropHeightCm: 18, posture: 'seated' })
  let rng: Rng = makeRng(0)
  const p: ParticleStore = createParticleStore(MAX_PARTICLES)
  const contact = makeContact()
  const clearRgb = parseHex(CLEAR_WATER_HEX)
  const stoolRgb = parseHex(STOOL_TINT_HEX)
  let s: SimState = initialState(0, 0)
  let eventRgb: Rgb[] = []
  /** ticks the flush takes, read from the script in reset() (never a local constant) */
  let flushTicks = 1
  /** per event: how a chain stool event is cut into bodies (undefined for other events) */
  let chainPlans: (ChainPlan | undefined)[] = []

  function initialState(seedState: number, nEvents: number): SimState {
    return {
      tick: 0,
      rng: seedState,
      addedMl: 0,
      mixMl: BOWL_WATER_ML,
      tint: [...clearRgb] as Rgb,
      turbidity: 0,
      level: 0,
      flushStart: -1,
      flushValue: 0,
      bodies: [],
      papers: [],
      cursors: Array.from({ length: nEvents }, () => ({
        acc: 0,
        emittedMl: 0,
        absorbedMl: 0,
        done: false,
        bodyId: -1,
        bodiesMade: 0,
        plopped: false,
        wobble: 0,
        wobbleV: 0,
      })),
      nextId: 1,
      lastStreamHit: -1_000_000,
      lastSplashFx: -1_000_000,
      urineRate: 0,
      fx: [],
      asleep: false,
      restRef: [],
      restLevel: 0,
    }
  }

  // ---------------------------------------------------------------- particles

  let splashCount = 0

  /**
   * Append a cosmetic particle (splash droplet or rim-jet water). These carry no volume,
   * so when the store or the splash quota is full they are simply skipped, which also
   * keeps indices stable while stepParticles iterates. Volume-carrying particles are
   * pushed by the emitters after makeRoom().
   */
  function spawn(x: number, y: number, vx: number, vy: number, r: number, kind: number, src: number, vol: number): void {
    if (p.count >= MAX_PARTICLES) return
    if (kind === FluidKind.splash) {
      if (splashCount >= MAX_SPLASH) return
      splashCount++
    }
    pushParticle(p, { x, y, vx, vy, r, kind, src, vol })
  }

  function absorbOldest(k: number): void {
    for (let i = 0; i < p.count && k > 0; i++) {
      if (p.flags[i]! & FLAG_DEAD) continue
      absorbParticle(i, false)
      k--
    }
    compact(p)
    recountSplash()
  }

  function recountSplash(): void {
    let n = 0
    for (let i = 0; i < p.count; i++) if (p.kind[i] === FluidKind.splash) n++
    splashCount = n
  }

  /** Move a particle's volume into the bowl water and mark it dead. */
  function absorbParticle(i: number, withFx: boolean): void {
    const kind = p.kind[i]!
    const vol = p.vol[i]!
    const src = p.src[i]!
    p.flags[i] = p.flags[i]! | FLAG_DEAD
    if (!isVolumeKind(kind) || vol <= 0) return
    const cur = src >= 0 ? s.cursors[src] : undefined
    if (cur) cur.absorbedMl += vol
    const colour = kind === FluidKind.urine ? (eventRgb[src] ?? clearRgb) : stoolRgb
    const f = vol / (s.mixMl + vol)
    s.tint = mixRgb(s.tint, colour, kind === FluidKind.urine ? f : f * 2)
    s.mixMl += vol
    s.addedMl += vol
    if (kind === FluidKind.liquidStool) s.turbidity = Math.min(MAX_TURBIDITY, s.turbidity + (vol / s.mixMl) * 4)
    if (!withFx) return
    const x = p.x[i]!
    const speed = Math.hypot(p.vx[i]!, p.vy[i]!)
    if (kind === FluidKind.urine) {
      if (s.tick - s.lastStreamHit >= STREAM_HIT_MIN_TICKS) {
        s.lastStreamHit = s.tick
        s.fx.push({ type: 'stream-hit', x, y: s.level, strength: clamp(speed / 600, 0.05, 1) })
      }
      if (rng.next() < 0.22) splashAt(x, 1, clamp(speed / 300, 0.1, 1))
    } else {
      if (cur && !cur.plopped) {
        cur.plopped = true
        const strength = clamp(0.3 + speed / 400, 0.05, 1)
        s.fx.push({ type: 'plop', x, y: s.level, strength })
        splashAt(x, 6, strength)
      } else if (s.tick - s.lastSplashFx >= SPLASH_FX_MIN_TICKS) {
        s.lastSplashFx = s.tick
        s.fx.push({ type: 'splash', x, y: s.level, strength: clamp(speed / 500, 0.05, 1) })
        splashAt(x, 2, 0.5)
      } else if (rng.next() < 0.3) splashAt(x, 1, 0.4)
    }
  }

  /** Spawn n short-lived droplets thrown up from the surface at x. */
  function splashAt(x: number, n: number, strength: number): void {
    for (let k = 0; k < n; k++) {
      const a = Math.PI / 2 + (rng.next() - 0.5) * 1.6
      const v = (40 + 120 * strength) * (0.5 + rng.next() * 0.5)
      spawn(x + (rng.next() - 0.5) * 0.8, s.level + 0.1, Math.cos(a) * v, Math.sin(a) * v, 0.1 + rng.next() * 0.08, FluidKind.splash, -1, 0)
    }
  }

  function stepParticles(): void {
    const dt = SIM_DT
    const rimY = bowl.rimY
    const leftOpen = bowl.rimInnerLeft
    const rightOpen = bowl.rimInnerRight
    const advect = s.flushStart >= 0 ? flushAdvect() : 0
    const env = physicsEnv(advect)
    const bounds = bowl.geometry.bounds
    for (let i = 0; i < p.count; i++) {
      if (p.flags[i]! & FLAG_DEAD) continue
      const kind = p.kind[i]!
      p.age[i] = Math.min(65535, p.age[i]! + 1)
      let x = p.x[i]!
      let y = p.y[i]!
      let vx = p.vx[i]!
      let vy = p.vy[i]!
      const r = p.r[i]!
      const prevY = y

      if (p.flags[i]! & FLAG_ON_RIM) {
        // sliding across the flat rim top toward the opening
        x += vx * dt
        if (x > leftOpen && x < rightOpen) {
          p.flags[i] = (p.flags[i]! & ~FLAG_ON_RIM) | FLAG_ON_WALL
          vy = 0
        } else {
          p.x[i] = x
          continue
        }
      } else {
        vy -= GRAVITY * dt
        x += vx * dt
        y += vy * dt
      }

      if (kind === FluidKind.splash) {
        if ((vy < 0 && y <= s.level) || p.age[i]! > SPLASH_LIFETIME_TICKS) {
          p.flags[i] = p.flags[i]! | FLAG_DEAD
          continue
        }
      } else if (y <= s.level && y < rimY) {
        p.x[i] = x
        p.y[i] = y
        p.vx[i] = vx
        p.vy[i] = vy
        if (kind === FluidKind.water) p.flags[i] = p.flags[i]! | FLAG_DEAD
        else absorbParticle(i, true)
        continue
      }

      // landing on the rim top from above, outside the opening
      if (prevY > rimY && y <= rimY && (x <= leftOpen || x >= rightOpen)) {
        const left = x <= leftOpen
        x = left ? Math.max(x, leftOpen - RIM_TOP_WIDTH_CM + r) : Math.min(x, rightOpen + RIM_TOP_WIDTH_CM - r)
        y = rimY + r * 0.5
        vx = left ? 25 : -25
        vy = 0
        p.flags[i] = p.flags[i]! | FLAG_ON_RIM
      } else if (y < rimY) {
        resolveWall(bowl, x, y, r, contact)
        if (contact.hit) {
          x = contact.x
          y = contact.y
          const vn = vx * contact.nx + vy * contact.ny
          if (vn < 0) {
            vx -= vn * contact.nx
            vy -= vn * contact.ny
          }
          // a thin film: strong tangential friction, so it runs down rather than skids
          const fr = Math.exp(-6 * dt)
          vx *= fr
          vy *= fr
          p.flags[i] = p.flags[i]! | FLAG_ON_WALL
        }
      }

      if (advect > 0 && y < s.level + r) {
        const [tx, ty] = advectionTarget(x, y, env)
        const k = Math.min(1, 10 * dt) * advect
        vx += (tx - vx) * k
        vy += (ty - vy) * k
      }

      // anything that leaves the framed scene is returned to the bowl so volume is kept
      // (the negated form also catches a non-finite position)
      if (!(x >= bounds.minX && x <= bounds.maxX && y >= bounds.minY && y <= bounds.maxY)) {
        p.x[i] = x
        p.y[i] = y
        absorbParticle(i, false)
        continue
      }

      p.x[i] = x
      p.y[i] = y
      p.vx[i] = vx
      p.vy[i] = vy
    }
    compact(p)
    recountSplash()
  }

  // ---------------------------------------------------------------- events

  function processEvents(): void {
    const tick = s.tick
    const t = tick * SIM_DT
    const tNext = (tick + 1) * SIM_DT
    s.urineRate = 0
    for (let i = 0; i < events.length; i++) {
      if (tick < starts[i]!) continue
      const ev = events[i]!
      const cur = s.cursors[i]!
      if (cur.done) continue
      switch (ev.kind) {
        case 'urine':
          emitUrine(ev, i, cur, tick, t)
          break
        case 'stool':
          stepStoolEvent(ev, i, cur, t, tNext)
          break
        case 'paper':
          spawnPaper()
          cur.done = true
          break
        case 'flush':
          if (s.flushStart < 0) {
            s.flushStart = tick
            s.fx.push({ type: 'flush-start', x: bowl.drain.x, y: bowl.drain.y, strength: 1 })
          }
          cur.done = true
          break
        default:
          // captions and unknown kinds have no physical effect
          cur.done = true
      }
    }
  }

  /** Make room for n new volume particles with one eviction pass (oldest first). */
  function makeRoom(n: number): void {
    const over = p.count + n - MAX_PARTICLES
    if (over > 0) absorbOldest(over)
  }

  /**
   * Turn the volume waiting in a cursor into particles for this tick.
   *
   * Not at the end of the event: whole particles of `unitMl` leave, the fraction stays in
   * the accumulator. At the end: everything leaves, so the event's total is exact. Never
   * more than MAX_EMIT_PER_TICK particles: a larger tick is spread over that many, each
   * carrying more. Returns the particle count and the volume each one carries.
   */
  function drainAccumulator(cur: EventCursor, unitMl: number, ended: boolean): { n: number; each: number } {
    let n: number
    let volume: number
    if (ended) {
      volume = cur.acc
      n = volume > 0 ? Math.max(1, Math.round(volume / unitMl)) : 0
    } else {
      n = Math.floor(cur.acc / unitMl + 1e-9)
      volume = Math.min(cur.acc, n * unitMl)
    }
    if (!(volume > 0) || !Number.isFinite(volume) || n < 1) {
      if (ended) cur.acc = 0
      return { n: 0, each: 0 }
    }
    if (n > MAX_EMIT_PER_TICK) n = MAX_EMIT_PER_TICK
    cur.acc = ended ? 0 : cur.acc - volume
    cur.emittedMl += volume
    makeRoom(n)
    return { n, each: volume / n }
  }

  function emitUrine(ev: UrineEvent, i: number, cur: EventCursor, tick: number, t: number): void {
    const tNext = (tick + 1) * SIM_DT
    let vol = urineVolumeInTick(ev, tick)
    // startTick rounds to the nearest tick, so up to half a tick of the curve can lie
    // before the first active tick. Emit it there: the event's volume stays exact.
    if (tick === Math.max(0, starts[i]!)) vol += integrateCurveRange(ev.curve, Number.NEGATIVE_INFINITY, t)
    const ended = tNext >= num(ev.t1, 0)
    if (vol > 0 && Number.isFinite(vol)) {
      cur.acc += vol
      s.urineRate += vol / SIM_DT
    }
    const { n, each } = drainAccumulator(cur, URINE_PARTICLE_ML, ended)
    if (ended) cur.done = true
    if (n === 0) return
    const area = num(ev.exitAreaMm2, 18)
    const q = Math.max(vol / SIM_DT, urineRateAt(ev, t + SIM_DT / 2))
    const speed = urineSpeedCmS(q, area)
    const origin = geometry().urineOrigin
    // low-pass random walk: the stream sways coherently instead of fizzing
    cur.wobbleV = (cur.wobbleV + (rng.next() - 0.5) * 0.002) * 0.92
    cur.wobble = clamp((cur.wobble + cur.wobbleV) * 0.997, -STREAM_WOBBLE_MAX_RAD, STREAM_WOBBLE_MAX_RAD)
    const base = URINE_ANGLE_RAD[bowl.posture] + cur.wobble
    const r = clamp(Math.sqrt(Math.max(area, 0) / Math.PI) / 10, 0.12, 0.4)
    for (let k = 0; k < n; k++) {
      const a = base + (rng.next() - 0.5) * STREAM_SPREAD_RAD
      const sp = speed * (1 + (rng.next() - 0.5) * 0.01)
      const vx = Math.cos(a) * sp
      const vy = Math.sin(a) * sp
      // stagger launches through the tick so the stream is continuous
      const lead = ((n - 1 - k) / n) * SIM_DT
      pushParticle(p, { x: origin.x + vx * lead, y: origin.y + vy * lead, vx, vy: vy - GRAVITY * lead, r, kind: FluidKind.urine, src: i, vol: each })
    }
  }

  function stepStoolEvent(ev: StoolEvent, i: number, cur: EventCursor, t: number, tNext: number): void {
    const t0 = num(ev.t0, 0)
    const t1 = Math.max(t0, num(ev.t1, t0))
    const preset = ev.preset
    if (preset === 'liquid') {
      emitLiquid(ev, i, cur, t, tNext, t0, t1)
      return
    }
    if (preset === 'pellets') {
      const pieces = clamp(Math.round(num(ev.pieces, 1)), 1, MAX_PELLETS)
      const released = stoolPiecesReleasedAt({ ...ev, pieces }, tNext)
      while (cur.bodiesMade < released) {
        spawnPellet(ev, i, cur.bodiesMade, pieces)
        cur.bodiesMade++
      }
      if (cur.bodiesMade >= pieces) cur.done = true
      return
    }
    extrude(ev, i, cur, tNext, t1)
  }

  /** How event i is cut into bodies; decided once per script in reset(). */
  function planFor(ev: StoolEvent, i: number): ChainPlan {
    return chainPlans[i] ?? chainPlan(ev.preset, num(ev.lengthCm, 0), num(ev.diameterCm, 2.5), 1)
  }

  function emitLiquid(ev: StoolEvent, i: number, cur: EventCursor, t: number, tNext: number, t0: number, t1: number): void {
    const total = Math.max(0, num(ev.volumeMl, 0))
    const span = t1 - t0
    const overlap = span > 0 ? Math.max(0, Math.min(tNext, t1) - Math.max(t, t0)) / span : 1
    cur.acc += total * overlap
    const ended = tNext >= t1
    const { n, each } = drainAccumulator(cur, LIQUID_PARTICLE_ML, ended)
    if (ended) cur.done = true
    const o = geometry().stoolOrigin
    const speed = Math.max(5, num(ev.extrusionSpeedCmS, 100))
    for (let k = 0; k < n; k++) {
      const a = -Math.PI / 2 + (rng.next() - 0.5) * 0.35
      const sp = speed * (0.85 + rng.next() * 0.3)
      const lead = ((n - 1 - k) / Math.max(1, n)) * SIM_DT
      const vx = Math.cos(a) * sp
      const vy = Math.sin(a) * sp
      pushParticle(p, {
        x: o.x + (rng.next() - 0.5) * 0.6 + vx * lead,
        y: o.y + vy * lead,
        vx,
        vy,
        r: 0.3 + rng.next() * 0.1,
        kind: FluidKind.liquidStool,
        src: i,
        vol: each,
      })
    }
  }

  function densityFor(ev: StoolEvent, piece: number): number {
    const arr = Array.isArray(ev.pieceDensity) ? ev.pieceDensity : []
    const d = arr.length > 0 ? arr[Math.min(piece, arr.length - 1)] : undefined
    return clamp(num(d, 1.05), 0.5, 2)
  }

  function newBody(ev: StoolEvent, i: number, piece: number, spacing: number, startLen: number): BodyState {
    const b: BodyState = {
      id: s.nextId++,
      eventIndex: i,
      bristol: clamp(Math.round(num(ev.bristol, 4)), 1, 7),
      preset: typeof ev.preset === 'string' ? ev.preset : 'log',
      density: densityFor(ev, piece),
      spacing,
      startLen,
      x: [],
      y: [],
      vx: [],
      vy: [],
      r: [],
      attached: true,
      entered: false,
      submerged: 0,
    }
    s.bodies.push(b)
    wakeBodies()
    return b
  }

  function spawnPellet(ev: StoolEvent, i: number, k: number, pieces: number): void {
    const o = geometry().stoolOrigin
    const m = materialFor('pellets')
    const volEach = Math.max(0.5, num(ev.volumeMl, 20) / pieces)
    const rFromVol = Math.cbrt((3 * volEach) / (4 * Math.PI))
    const r = clamp(rFromVol * (1 + (rng.next() - 0.5) * 2 * m.radiusNoise), 0.4, 3)
    const b = newBody(ev, i, k, 2 * r, 0)
    b.attached = false
    const speed = Math.max(0.2, num(ev.extrusionSpeedCmS, 0.5))
    b.x.push(o.x + (rng.next() - 0.5) * 1.5)
    b.y.push(o.y - r)
    b.vx.push((rng.next() - 0.5) * 30)
    b.vy.push(-speed)
    b.r.push(r)
  }

  /**
   * Grow the attached body of a chain preset and cut / release it as needed.
   *
   * The event is cut into plan.bodies equal bodies (chainPlan), so there is never a
   * leftover shorter than a body. A body is released the moment its full length is out;
   * the next one starts at the origin from there.
   */
  function extrude(ev: StoolEvent, i: number, cur: EventCursor, tNext: number, t1: number): void {
    const m = materialFor(ev.preset)
    const plan = planFor(ev, i)
    const total = plan.totalCm
    const L = Math.min(total, Math.max(0, stoolLengthAt(ev, tNext)))
    const speed = clamp(num(ev.extrusionSpeedCmS, 2), 0.1, MAX_BODY_SPEED_CM_S)
    const o = geometry().stoolOrigin
    const over = tNext >= t1

    for (let guard = 0; guard <= plan.bodies + 1; guard++) {
      let body = s.bodies.find((b) => b.id === cur.bodyId)
      if (!body) {
        if (cur.bodiesMade >= plan.bodies) {
          cur.done = true
          break
        }
        const startLen = cur.bodiesMade * plan.bodyLenCm
        // nothing of this body is out yet (a zero-length event still drops one blob at its end)
        if (L <= startLen && !(over && cur.bodiesMade === 0)) {
          if (over) cur.done = true
          break
        }
        body = newBody(ev, i, cur.bodiesMade, plan.spacing, startLen)
        cur.bodyId = body.id
        cur.bodiesMade++
      }
      // how far the head of this body is from the origin, and how much of it is out
      const reach = Math.max(0, L - body.startLen)
      const axisLen = Math.min(reach, plan.bodyLenCm)
      const needed = Math.min(MAX_SEGMENTS, Math.floor(axisLen / body.spacing + 1e-9) + 1)
      while (body.x.length < needed) {
        const k = body.x.length
        const along = Math.max(0, reach - k * body.spacing)
        const headTaper = k === 0 ? 0.7 : k === 1 ? 0.9 : 1
        const noise = 1 + (rng.next() - 0.5) * 2 * m.radiusNoise
        body.r.push(clamp(plan.baseR * headTaper * noise, 0.2, 4))
        body.x.push(o.x + STOOL_DIR[0] * along)
        body.y.push(o.y + STOOL_DIR[1] * along)
        body.vx.push(STOOL_DIR[0] * speed)
        body.vy.push(STOOL_DIR[1] * speed)
      }
      pinBody(body, L, speed)
      const complete = axisLen >= plan.bodyLenCm - 1e-9
      if (!complete && !over) break
      releaseBody(body)
      cur.bodyId = -1
      if (cur.bodiesMade >= plan.bodies) {
        cur.done = true
        break
      }
    }
  }

  /** Hold the newest segment of an attached body on the extrusion axis. */
  function pinBody(b: BodyState, L: number, speed: number): void {
    const n = b.x.length
    if (n === 0) return
    const o = geometry().stoolOrigin
    const along = Math.max(0, L - b.startLen - (n - 1) * b.spacing)
    b.x[n - 1] = o.x + STOOL_DIR[0] * along
    b.y[n - 1] = o.y + STOOL_DIR[1] * along
    b.vx[n - 1] = STOOL_DIR[0] * speed
    b.vy[n - 1] = STOOL_DIR[1] * speed
  }

  function releaseBody(b: BodyState): void {
    if (!b.attached) return
    b.attached = false
    const n = b.r.length
    if (n > 2) b.r[n - 1] = b.r[n - 1]! * 0.8
  }

  // ---------------------------------------------------------------- bodies

  function physicsEnv(advect: number): PhysicsEnv {
    return { bowl, originY: bowl.geometry.stoolOrigin.y, level: s.level, advect, drainX: bowl.drain.x, drainY: bowl.drain.y }
  }

  function wakeBodies(): void {
    s.asleep = false
    s.restRef = []
  }

  /** May the bodies be (or stay) asleep in the current state? */
  function restPossible(): boolean {
    if (s.flushStart >= 0) return false
    for (const b of s.bodies) if (b.attached) return false
    return true
  }

  /** Compare the segment positions with the previous check; fall asleep if nothing moved. */
  function checkRest(): void {
    if (!restPossible()) {
      s.restRef = []
      return
    }
    const now: number[] = []
    for (const b of s.bodies) {
      for (let k = 0; k < b.x.length; k++) now.push(b.x[k]!, b.y[k]!)
    }
    const ref = s.restRef
    let still = ref.length === now.length
    for (let k = 0; still && k < now.length; k++) {
      if (!(Math.abs(now[k]! - ref[k]!) <= REST_MOVE_CM)) still = false
    }
    s.restRef = now
    if (still) {
      s.asleep = true
      s.restLevel = s.level
    }
  }

  function stepAllBodies(advect: number): void {
    if (s.bodies.length === 0) {
      if (s.asleep || s.restRef.length > 0) wakeBodies()
      return
    }
    if (s.asleep && (Math.abs(s.level - s.restLevel) > REST_LEVEL_CM || !restPossible())) wakeBodies()
    const moving = !s.asleep
    // only a body that has not reached the water yet needs its previous state (for the plop)
    const before = s.bodies.map((b) => (b.entered || !moving ? undefined : b.y.slice()))
    const vyBefore = s.bodies.map((b) => (b.entered || !moving ? undefined : b.vy.slice()))
    if (moving) {
      // pinned segments keep their scripted position; nothing to do per substep
      stepBodies(s.bodies, SIM_DT, physicsEnv(advect), () => {})
      if (s.tick % REST_CHECK_TICKS === 0) checkRest()
    }
    for (let bi = 0; bi < s.bodies.length; bi++) {
      const b = s.bodies[bi]!
      const prevY = before[bi] ?? b.y
      if (!b.entered) {
        for (let k = 0; k < b.y.length; k++) {
          const yPrev = prevY[k] ?? b.y[k]!
          if (b.y[k]! < s.level && yPrev >= s.level - 1e-9) {
            b.entered = true
            const speed = Math.abs(Math.min(0, vyBefore[bi]?.[k] ?? 0))
            const size = b.r.reduce((a, r) => a + r, 0) / Math.max(1, b.r.length)
            const strength = b.attached ? 0.12 : clamp(0.1 + (speed / 300) * 0.6 + (size / 2.5) * 0.3, 0.05, 1)
            const x = b.x[k]!
            s.fx.push({ type: 'plop', x, y: s.level, strength })
            const cur = s.cursors[b.eventIndex]
            if (cur) cur.plopped = true
            splashAt(x, Math.round(2 + strength * 10), strength)
            break
          }
          if (b.y[k]! < s.level) {
            // already below the surface (e.g. spawned there): count it as entered quietly
            b.entered = true
            const cur = s.cursors[b.eventIndex]
            if (cur && !cur.plopped) {
              cur.plopped = true
              s.fx.push({ type: 'plop', x: b.x[k]!, y: s.level, strength: 0.1 })
            }
            break
          }
        }
      }
      const rate = TURBIDITY_RATE[b.bristol] ?? 0
      if (rate > 0 && b.submerged > 0 && s.flushStart < 0) {
        const add = rate * b.submerged * SIM_DT
        s.turbidity = Math.min(MAX_TURBIDITY, s.turbidity + add)
        s.tint = mixRgb(s.tint, stoolRgb, add * 0.3)
      }
    }
  }

  // ---------------------------------------------------------------- paper

  function spawnPaper(): void {
    s.papers.push({
      id: s.nextId++,
      x: -2 + (rng.next() - 0.5) * 8,
      y: bowl.rimY + 6,
      vx: 0,
      vy: -15,
      angle: (rng.next() - 0.5) * 0.6,
      phase: rng.next() * Math.PI * 2,
      soaked: 0,
      landed: false,
    })
  }

  function stepPapers(advect: number): void {
    const dt = SIM_DT
    const t = s.tick * dt
    const env = physicsEnv(advect)
    for (const pp of s.papers) {
      if (!pp.landed) {
        pp.vy += (-40 - pp.vy) * Math.min(1, 3 * dt)
        pp.vx = 16 * Math.sin(pp.phase + t * 4.5)
        pp.angle = 0.55 * Math.sin(pp.phase + t * 4.5 + 1.2)
        pp.x += pp.vx * dt
        pp.y += pp.vy * dt
        if (pp.y <= s.level) {
          pp.landed = true
          pp.y = s.level
          pp.vy = 0
          s.fx.push({ type: 'paper-drop', x: pp.x, y: s.level, strength: 0.3 })
        }
      } else {
        pp.soaked = Math.min(1, pp.soaked + dt / PAPER_SOAK_S)
        pp.angle *= 1 - Math.min(1, 2 * dt)
        if (pp.soaked < PAPER_LANDED_SINK_START) {
          // floating: ride the surface, slowly drawn down as it soaks
          pp.y = s.level - pp.soaked * 0.4
          pp.vx *= 1 - Math.min(1, 2 * dt)
        } else {
          const sink = 1.5 * ((pp.soaked - PAPER_LANDED_SINK_START) / (1 - PAPER_LANDED_SINK_START))
          pp.vy = -sink
          if (pp.y > s.level) pp.vy = -40
          pp.vx *= 1 - Math.min(1, 2 * dt)
        }
        if (advect > 0) {
          const [tx, ty] = advectionTarget(pp.x, pp.y, env)
          const k = Math.min(1, 10 * dt) * advect
          pp.vx += (tx - pp.vx) * k
          pp.vy += (ty - pp.vy) * k
        }
        pp.x += pp.vx * dt
        if (pp.soaked >= PAPER_LANDED_SINK_START || advect > 0) pp.y += pp.vy * dt
      }
      if (pp.y < bowl.rimY) {
        resolveWall(bowl, pp.x, pp.y, 0.4, contact)
        if (contact.hit) {
          pp.x = contact.x
          pp.y = contact.y
        }
        // keep the strip's ends off the walls while it floats
        const w = wallsAt(bowl, pp.y)
        const half = Math.min(3.5, (w.right - w.left) / 2 - 0.2)
        pp.x = clamp(pp.x, w.left + half, w.right - half)
      }
    }
  }

  // ---------------------------------------------------------------- flush

  /** 0 at the FlushEvent, 1 at the end of the flush window the script reserves. */
  function flushPhase(): number {
    return s.flushStart < 0 ? -1 : (s.tick - s.flushStart) / flushTicks
  }

  function flushAdvect(): number {
    const u = flushPhase()
    if (u < 0.1 || u > 0.62) return 0
    return smoothstep((u - 0.1) / 0.08) * (1 - smoothstep((u - 0.55) / 0.07))
  }

  function restingLevel(): number {
    return Math.min(WEIR_HEIGHT_CM, s.addedMl / WATER_SURFACE_AREA_CM2)
  }

  function stepFlush(): void {
    if (s.flushStart < 0) {
      s.level = restingLevel()
      s.flushValue = 0
      return
    }
    const u = flushPhase()
    const rise = restingLevel()
    const peak = rise + 1.2
    let level: number
    if (u < 0.12) level = rise + (peak - rise) * smoothstep(u / 0.12)
    else if (u < 0.5) level = peak + (FLUSH_LOW_LEVEL - peak) * smoothstep((u - 0.12) / 0.38)
    else if (u < 0.6) level = FLUSH_LOW_LEVEL
    else level = FLUSH_LOW_LEVEL * (1 - smoothstep((u - 0.6) / 0.4))
    s.level = level
    s.flushValue = Math.sin(Math.PI * clamp(u, 0, 1))

    // clean water from the rim jets
    if (u < 0.45) {
      for (const side of [-1, 1]) {
        const w = wallsAt(bowl, bowl.rimY - 0.8)
        const x = side < 0 ? w.left + 0.5 : w.right - 0.5
        if (rng.next() < 0.8) spawn(x, bowl.rimY - 0.8, -side * (5 + rng.next() * 10), -30 - rng.next() * 30, 0.25, FluidKind.water, -1, 0)
      }
    }
    // dilute toward clear as the siphon empties the bowl and the refill comes in
    if (u > 0.12) {
      const k = Math.min(1, 2.5 * SIM_DT)
      s.tint = mixRgb(s.tint, clearRgb, k)
      s.turbidity *= 1 - k
    }

    if (flushAdvect() > 0) captureAtDrain()

    if (u >= 0.62) clearContents()
    if (u >= 1) {
      clearContents()
      s.flushStart = -1
      s.flushValue = 0
      s.addedMl = 0
      s.mixMl = BOWL_WATER_ML
      s.level = 0
      s.tint = [...clearRgb] as Rgb
      s.turbidity = 0
      s.fx.push({ type: 'flush-end', x: bowl.drain.x, y: bowl.drain.y, strength: 1 })
    }
  }

  /** Remove whatever the flow has carried into the trap inlet. */
  function captureAtDrain(): void {
    const dx0 = bowl.drain.x
    const dy0 = bowl.drain.y
    const near = (x: number, y: number, extra = 0) => Math.hypot(x - dx0, y - dy0) < DRAIN_CAPTURE_CM + extra
    let dead = false
    for (let i = 0; i < p.count; i++) {
      if (near(p.x[i]!, p.y[i]!)) {
        absorbParticle(i, false)
        p.flags[i] = p.flags[i]! | FLAG_DEAD
        dead = true
      }
    }
    if (dead) {
      compact(p)
      recountSplash()
    }
    for (const b of s.bodies) {
      if (b.attached) continue
      // swallow from whichever end is in the inlet so long pieces are drawn in
      const grip = b.r[0] ?? 0
      while (b.x.length > 0 && near(b.x[0]!, b.y[0]!, grip)) removeSegment(b, 0)
      while (b.x.length > 0 && near(b.x[b.x.length - 1]!, b.y[b.y.length - 1]!, grip)) removeSegment(b, b.x.length - 1)
    }
    s.bodies = s.bodies.filter((b) => b.x.length > 0)
    s.papers = s.papers.filter((pp) => !(pp.landed && near(pp.x, pp.y)))
  }

  /** End of the siphon: everything still in the bowl goes down the trap. */
  function clearContents(): void {
    for (let i = 0; i < p.count; i++) absorbParticle(i, false)
    compact(p)
    recountSplash()
    // an attached body cannot exist after the flush ends; release then drop it
    s.bodies = []
    s.papers = []
  }

  // ---------------------------------------------------------------- solver API

  function geometry(): SceneGeometry {
    return bowl.geometry
  }

  function snapshot(): SimSnapshot {
    const bodies: StoolBody[] = s.bodies.map((b) => ({
      id: b.id,
      eventIndex: b.eventIndex,
      bristol: b.bristol,
      x: Float32Array.from(b.x),
      y: Float32Array.from(b.y),
      r: Float32Array.from(b.r),
      segments: b.x.length,
      attached: b.attached,
      submerged: b.submerged,
    }))
    const paper: PaperBody[] = s.papers.map((pp) => ({ id: pp.id, x: pp.x, y: pp.y, angle: pp.angle, soaked: pp.soaked }))
    return {
      t: s.tick * SIM_DT,
      tick: s.tick,
      fluid: { count: p.count, x: p.x, y: p.y, vx: p.vx, vy: p.vy, r: p.r, kind: p.kind, src: p.src },
      bodies,
      paper,
      bowl: { waterLevel: s.level, tintHex: toHex(s.tint), turbidity: s.turbidity, flush: s.flushValue },
      urineRate: s.urineRate,
      fx: s.fx.map((f) => ({ ...f })),
    }
  }

  function hash(): string {
    const h = new StateHasher()
    h.int(KINEMATIC_REVISION).int(s.tick).int(rng.state() | 0)
    h.num(s.addedMl).num(s.mixMl).num(s.tint[0]).num(s.tint[1]).num(s.tint[2])
    h.num(s.turbidity).num(s.level).int(s.flushStart).num(s.flushValue)
    h.int(s.nextId).int(s.lastStreamHit).int(s.lastSplashFx).num(s.urineRate)
    h.int(p.count)
    for (let i = 0; i < p.count; i++) {
      h.num(p.x[i]!).num(p.y[i]!).num(p.vx[i]!).num(p.vy[i]!).num(p.r[i]!)
      h.int(p.kind[i]!).int(p.src[i]!).num(p.vol[i]!).int(p.age[i]!).int(p.flags[i]!)
    }
    h.int(s.bodies.length)
    for (const b of s.bodies) {
      h.int(b.id).int(b.eventIndex).int(b.bristol).str(b.preset).num(b.density).num(b.spacing).num(b.startLen)
      h.bool(b.attached).bool(b.entered).num(b.submerged).int(b.x.length)
      for (let k = 0; k < b.x.length; k++) h.num(b.x[k]!).num(b.y[k]!).num(b.vx[k]!).num(b.vy[k]!).num(b.r[k]!)
    }
    h.int(s.papers.length)
    for (const pp of s.papers) {
      h.int(pp.id).num(pp.x).num(pp.y).num(pp.vx).num(pp.vy).num(pp.angle).num(pp.phase).num(pp.soaked).bool(pp.landed)
    }
    h.int(s.cursors.length)
    for (const c of s.cursors) {
      h.num(c.acc).num(c.emittedMl).num(c.absorbedMl).bool(c.done).int(c.bodyId).int(c.bodiesMade).bool(c.plopped)
      // the stream wobble is of order 1e-2 rad and its rate 1e-3: scaled so the 1e-3
      // quantum of num() resolves them
      h.num(c.wobble * 1e3).num(c.wobbleV * 1e6)
    }
    h.bool(s.asleep).num(s.restLevel).int(s.restRef.length)
    for (const v of s.restRef) h.num(v)
    h.int(s.fx.length)
    for (const f of s.fx) h.str(f.type).num(f.x).num(f.y).num(f.strength)
    return h.digest()
  }

  const solver: KinematicSolver = {
    id: 'kinematic',
    revision: KINEMATIC_REVISION,
    get geometry() {
      return geometry()
    },
    reset(next: FlushScript) {
      script = next
      events = Array.isArray(next.events) ? next.events : []
      starts = events.map((ev) => {
        const st = startTick(ev)
        return Number.isFinite(st) ? st : Number.MAX_SAFE_INTEGER
      })
      bowl = createBowl(next)
      const seed = Number.isFinite(next.seed) ? next.seed : fnv1a32(String(next.sessionId ?? ''))
      rng = makeRng(seed)
      eventRgb = events.map((ev) => (ev.kind === 'urine' ? parseHex(ev.colorHex, parseHex('#e8d87a')) : clearRgb))
      flushTicks = flushWindowTicks(next).lengthTicks
      chainPlans = planChains(events)
      p.count = 0
      splashCount = 0
      s = initialState(rng.state(), events.length)
      stepFlush()
    },
    step() {
      if (!script) return
      s.fx = []
      processEvents()
      stepParticles()
      const advect = s.flushStart >= 0 ? flushAdvect() : 0
      stepAllBodies(advect)
      stepPapers(advect)
      s.tick++
      stepFlush()
      s.rng = rng.state()
    },
    snapshot,
    save(): Saved {
      s.rng = rng.state()
      return { state: structuredClone(s), particles: saveParticles(p) }
    },
    restore(state: unknown) {
      const saved = state as Saved
      if (!saved || typeof saved !== 'object' || !('state' in saved) || !('particles' in saved)) {
        throw new Error('kinematic solver: restore() needs a value returned by save()')
      }
      s = structuredClone(saved.state)
      restoreParticles(p, saved.particles)
      rng.setState(s.rng)
      recountSplash()
    },
    hash,
    account(eventIndex: number): EventAccount {
      const c = s.cursors[eventIndex]
      let airborne = 0
      for (let i = 0; i < p.count; i++) if (p.src[i] === eventIndex) airborne += p.vol[i]!
      return { emittedMl: c?.emittedMl ?? 0, absorbedMl: c?.absorbedMl ?? 0, airborneMl: airborne }
    },
  }
  return solver
}
