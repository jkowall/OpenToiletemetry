/**
 * The Solver contract on top of the MPM core: turns a FlushScript into emission, the
 * flush and paper, and turns particle state into a SimSnapshot.
 *
 * One tick (SIM_DT) is:
 *   1. start the paper and flush events whose start tick is this tick;
 *   2. emit: urine particles (urineVolumeInTick through an accumulator), stool rows
 *      (stoolLengthAt), flush wash and refill water;
 *   3. run the fixed number of MPM substeps;
 *   4. measure the water level, raise effects, move the paper.
 *
 * Everything that affects a later step lives in fields that save() copies and hash()
 * covers. The only randomness is makeRng(script.seed).
 */
import {
  SIM_DT,
  TICKS_PER_SECOND,
  integrateCurveRange,
  makeRng,
  startTick,
  stoolLengthAt,
  urineSpeedCmS,
  urineVolumeInTick,
} from '../contracts/emission.ts'
import type { Rng } from '../contracts/emission.ts'
import type { FlushScript, Posture, StoolEvent, UrineEvent } from '../contracts/script.ts'
import { FluidKind } from '../contracts/sim.ts'
import { flushWindowTicks, longStoolPieces } from '../script/index.ts'
import type { FlushWindow } from '../script/index.ts'
import type {
  FluidParticles,
  PaperBody,
  SceneGeometry,
  SimFx,
  SimSnapshot,
  Solver,
  StoolBody,
} from '../contracts/sim.ts'
import { BodyChainBuilder } from './bodies.ts'
import type { PieceInfo } from './bodies.ts'
import { FLAG_IN_POOL, MpmCore } from './core.ts'
import type { Nozzle } from './core.ts'
import { createBowl, createSceneGeometry, stoolEmitter, urineEmitter } from './geometry.ts'
import type { Bowl, Emitter } from './geometry.ts'
import { StateHasher } from './hash.ts'
import { Material, materialForPreset } from './materials.ts'
import {
  BOWL,
  DEFAULT_CELL_SIZE_CM,
  DEFAULT_DROP_HEIGHT_CM,
  DEFAULT_MAX_PARTICLES,
  FLUSH,
  GRAVITY_CM_S2,
  MAX_CELL_SIZE_CM,
  MAX_DROP_HEIGHT_CM,
  MAX_MAX_PARTICLES,
  MAX_URINE_RATE_ML_S,
  MIN_CELL_SIZE_CM,
  MIN_DROP_HEIGHT_CM,
  MIN_MAX_PARTICLES,
  SLAB_THICKNESS_CM,
  SOUND_SPEED_CM_S,
  URINE_AREA_DIVISOR,
  WATER_DENSITY,
  clampNumber,
  substepsForCellSize,
} from './params.ts'

export const MPM_SOLVER_ID = 'mpm2d'
/**
 * 2: the flush window is read from the script (flushWindowTicks) with exactly one
 * flush-start and one flush-end inside it; long logs and lumpy events are drawn in
 * longStoolPieces pieces; the half tick of urine before the rounded start tick is emitted
 * at the start tick; snapshots set particlePool.
 */
export const MPM_SOLVER_REVISION = 2

export interface MpmSolverOptions {
  /** grid cell size in cm; smaller is sharper and slower. Default 0.5 */
  cellSizeCm?: number
  /** hard cap on live particles. Default 16000 */
  maxParticles?: number
}

/** Numbers for tests, the benchmark and the README. Not part of the Solver contract. */
export interface MpmDiagnostics {
  cellSizeCm: number
  substepsPerTick: number
  gridWidth: number
  gridHeight: number
  particleCount: number
  maxParticles: number
  /** particles in the resting pool right after reset */
  initialParticles: number
  /** particles added by emission since reset (urine, stool, flush water) */
  emittedParticles: number
  /** particles removed by the flush drain since reset */
  flushedParticles: number
  /** emission requests refused because the particle budget was full */
  droppedByCap: number
  /** mass of everything ever added, including the initial pool, g per cm of depth */
  massIn: number
  /** mass removed by the flush drain */
  massOut: number
  /** mass currently in the scene */
  totalMass: number
  /** sum of m v^2 / 2 over all particles, erg per cm of depth */
  kineticEnergy: number
  /** times the grid velocity fuse clamped a node (0 in the fixtures; see README.md) */
  velocityFuseTrips: number
  /** stool particles whose deformation gradient had to be reset (0 in a healthy run) */
  deformationResets: number
  /** NaN or infinite values anywhere in the live particle state (0 in a healthy run) */
  nonFiniteValues: number
  /** modeled urine volume actually emitted per urine event, mL, keyed by event index */
  urineEmittedMl: Record<number, number>
  /** cm^2 of drawing plane one urine particle stands for */
  urineParticleAreaCm2: number
  slabThicknessCm: number
}

export interface MpmSolver extends Solver {
  diagnostics(): MpmDiagnostics
}

const EMPTY_SCRIPT: FlushScript = {
  version: 1,
  sessionId: '',
  seed: 0,
  posture: 'seated',
  dropHeightCm: DEFAULT_DROP_HEIGHT_CM,
  durationS: 0,
  realDurationS: 0,
  timeline: [
    { simT: 0, realT: 0 },
  ],
  events: [],
  hud: [],
  disclaimer: '',
  demo: true,
}

const FX_TYPES: readonly string[] = ['stream-hit', 'plop', 'splash', 'paper-drop', 'flush-start', 'flush-end']

/** Minimum ticks between two stream-hit effects, and between two splash effects. */
const FX_MIN_TICKS = 10

/**
 * How far above y = 0 the pool is filled, in cells, to offset free-surface compaction.
 * Calibrated: the settled surface is within 0.1 cell of y = 0 for cells of 0.5 to 1 cm.
 */
const SURFACE_FILL_CELLS = 0.65

type Rgb = [number, number, number]
const WATER_RGB: Rgb = [214, 236, 246]
const LIQUID_STOOL_RGB: Rgb = [122, 84, 48]
const DEFAULT_URINE_RGB: Rgb = [232, 216, 122]

function parseHex(hex: unknown, fallback: Rgb): Rgb {
  if (typeof hex !== 'string') return fallback
  const m = /^#([0-9a-fA-F]{6})$/.exec(hex)
  if (!m) return fallback
  const v = parseInt(m[1]!, 16)
  return [(v >> 16) & 0xff, (v >> 8) & 0xff, v & 0xff]
}

function toHex(rgb: Rgb): string {
  const c = (v: number) =>
    Math.max(0, Math.min(255, Math.round(v)))
      .toString(16)
      .padStart(2, '0')
  return `#${c(rgb[0])}${c(rgb[1])}${c(rgb[2])}`
}

function isFiniteNumber(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v)
}

interface UrineState {
  index: number
  ev: UrineEvent
  /** first active tick (startTick, never below 0); the catch-up volume is emitted here */
  startTick: number
  rgb: Rgb
  exitAreaMm2: number
  /** fractional particles carried to the next tick */
  acc: number
  emitted: number
}

interface StoolState {
  index: number
  ev: StoolEvent
  material: number
  liquid: boolean
  startTick: number
  endTick: number
  diameter: number
  pieces: number
  /**
   * true for a log or lumpy event cut into longStoolPieces > 1 pieces: extruded like a
   * single piece through the nozzle, with every pieceLen of length a new body
   */
  segmented: boolean
  pieceLen: number
  speed: number
  rowsPerPiece: number
  totalRows: number
  /** rows emitted so far */
  rows: number
  /** multi-piece events: first tick at which the next piece may appear */
  nextPieceTick: number
  /** piece index to body index, -1 until the piece's first row */
  bodyOfPiece: number[]
}

interface BodyState {
  id: number
  eventIndex: number
  stool: number
  piece: number
  bristol: number
  diameter: number
  plopped: boolean
}

interface PaperState {
  id: number
  x: number
  y: number
  vx: number
  vy: number
  angle: number
  spin: number
  soaked: number
  floating: boolean
}

/** settle: refill complete, the water calms until the end of the window */
const FlushPhase = { idle: 0, drain: 1, refill: 2, done: 3, settle: 4 } as const

/** Nominal shape of a flush; scaled to the window the script reserves. */
const FLUSH_SETTLE_S = 0.6

interface FlushState {
  phase: number
  startTick: number
  drainEndTick: number
  refillTicks: number
  /** tick whose step raises flush-end: the last tick of the script's flush window */
  endTick: number
  /** water particles the refill has to add */
  need: number
  refilled: number
  acc: number
  washAcc: number
  side: number
}

interface Counters {
  emittedParticles: number
  droppedByCap: number
  massIn: number
  initialParticles: number
}

interface SavedState {
  solver: string
  revision: number
  seed: number
  tick: number
  count: number
  rng: number
  waterLevel: number
  urineRate: number
  f32: Float32Array[]
  u8: Uint8Array[]
  i16: Int16Array[]
  urine: { acc: number; emitted: number }[]
  stool: { rows: number; nextPieceTick: number; bodyOfPiece: number[] }[]
  bodies: BodyState[]
  paper: PaperState[]
  nextPaperId: number
  pendingPaper: number
  lastStreamHit: number
  lastSplash: number
  flush: FlushState
  counters: Counters
  core: { fuse: number; resets: number; drained: number; drainedMass: number }
  fx: SimFx[]
}

class MpmSolverImpl implements MpmSolver {
  readonly id = MPM_SOLVER_ID
  readonly revision = MPM_SOLVER_REVISION

  private readonly dx: number
  private readonly substeps: number
  private readonly maxParticles: number
  /** water and stool particle spacing */
  private readonly spacing: number
  private readonly waterVol: number
  private readonly urineVol: number

  private script: FlushScript = EMPTY_SCRIPT
  /** script.seed as used: a uint32, 0 when the script has none */
  private seed = 0
  private bowl!: Bowl
  private core!: MpmCore
  private geom!: SceneGeometry
  private urineOut!: Emitter
  private stoolOut!: Emitter
  private rng: Rng = makeRng(0)

  private tick = 0
  private waterLevel = 0
  private urineRate = 0
  private restArea = 1
  /** pool area measured right after reset; calibrates the level estimate */
  private baseArea = 1
  private urine: UrineState[] = []
  private stool: StoolState[] = []
  private bodies: BodyState[] = []
  private paper: PaperState[] = []
  private paperTicks: number[] = []
  private pendingPaper = 0
  private nextPaperId = 1
  private flushTick = -1
  private flushWindow: FlushWindow = { startTick: -1, lengthTicks: 1, outroTicks: 0 }
  private lastStreamHit = -FX_MIN_TICKS
  private lastSplash = -FX_MIN_TICKS
  private flush: FlushState = MpmSolverImpl.idleFlush()
  private counters: Counters = { emittedParticles: 0, droppedByCap: 0, massIn: 0, initialParticles: 0 }
  private fx: SimFx[] = []

  // snapshot storage, reused between calls
  private readonly fluid: FluidParticles
  private readonly chainBuilder = new BodyChainBuilder()
  private readonly snapBodies: StoolBody[] = []
  private readonly snapPaper: PaperBody[] = []
  private readonly snap: SimSnapshot
  private pieceInfo: PieceInfo[] = []
  // per-body scratch for the plop detector
  private bodyMinY = new Float64Array(0)
  private bodyMinX = new Float64Array(0)
  private bodyVy = new Float64Array(0)
  private bodyN = new Float64Array(0)

  constructor(opts: MpmSolverOptions = {}) {
    this.dx = clampNumber(opts.cellSizeCm, MIN_CELL_SIZE_CM, MAX_CELL_SIZE_CM, DEFAULT_CELL_SIZE_CM)
    this.maxParticles = Math.floor(
      clampNumber(opts.maxParticles, MIN_MAX_PARTICLES, MAX_MAX_PARTICLES, DEFAULT_MAX_PARTICLES),
    )
    this.substeps = substepsForCellSize(this.dx)
    this.spacing = this.dx / 2
    this.waterVol = this.spacing * this.spacing
    this.urineVol = this.waterVol / URINE_AREA_DIVISOR

    const cap = this.maxParticles
    this.fluid = {
      count: 0,
      x: new Float32Array(cap),
      y: new Float32Array(cap),
      vx: new Float32Array(cap),
      vy: new Float32Array(cap),
      r: new Float32Array(cap),
      kind: new Uint8Array(cap),
      src: new Int16Array(cap),
    }
    this.snap = {
      t: 0,
      tick: 0,
      fluid: this.fluid,
      bodies: this.snapBodies,
      paper: this.snapPaper,
      bowl: { waterLevel: 0, tintHex: toHex(WATER_RGB), turbidity: 0, flush: 0 },
      urineRate: 0,
      // the standing water is made of particles: skins must not draw a flat fill on top
      particlePool: true,
      fx: [],
    }
    this.reset(EMPTY_SCRIPT)
  }

  private static idleFlush(): FlushState {
    return {
      phase: FlushPhase.idle,
      startTick: 0,
      drainEndTick: 0,
      refillTicks: 1,
      endTick: 0,
      need: 0,
      refilled: 0,
      acc: 0,
      washAcc: 0,
      side: 0,
    }
  }

  get geometry(): SceneGeometry {
    return this.geom
  }

  // ---------------------------------------------------------------- reset

  reset(script: FlushScript): void {
    this.script = script
    const rimY = clampNumber(
      script.dropHeightCm,
      MIN_DROP_HEIGHT_CM,
      MAX_DROP_HEIGHT_CM,
      DEFAULT_DROP_HEIGHT_CM,
    )
    const posture: Posture = script.posture === 'standing' ? 'standing' : 'seated'
    if (!this.core || this.bowl.rimY !== rimY) {
      this.bowl = createBowl(rimY)
      this.core = new MpmCore(this.bowl, this.dx, this.substeps, SIM_DT, this.maxParticles)
    }
    this.core.clear()
    this.geom = createSceneGeometry(this.bowl, posture)
    this.urineOut = urineEmitter(this.bowl, posture)
    this.stoolOut = stoolEmitter(this.bowl)
    this.seed = isFiniteNumber(script.seed) ? script.seed >>> 0 : 0
    this.rng = makeRng(this.seed)

    this.tick = 0
    this.waterLevel = 0
    this.urineRate = 0
    this.urine = []
    this.stool = []
    this.bodies = []
    this.paper = []
    this.paperTicks = []
    this.pendingPaper = 0
    this.nextPaperId = 1
    // The flush window comes from the script, read exactly as every solver reads it.
    this.flushWindow = flushWindowTicks(script)
    this.flushTick = this.flushWindow.startTick
    this.lastStreamHit = -FX_MIN_TICKS
    this.lastSplash = -FX_MIN_TICKS
    this.flush = MpmSolverImpl.idleFlush()
    this.counters = { emittedParticles: 0, droppedByCap: 0, massIn: 0, initialParticles: 0 }
    this.fx = []

    this.loadEvents(script)
    this.fillPool()
    this.core.primeVolumeFraction()
    this.restArea = this.bowl.areaBelow(0)
    this.baseArea = 1
    const area = this.measurePoolArea(false)
    this.baseArea = area > 0 ? area : 1
  }

  /** Read the events defensively: anything malformed or unknown is skipped, not thrown. */
  private loadEvents(script: FlushScript): void {
    const events = Array.isArray(script.events) ? script.events : []
    events.forEach((ev, index) => {
      if (!ev || typeof ev !== 'object') return
      if (ev.kind === 'urine') {
        if (!Array.isArray(ev.curve) || !isFiniteNumber(ev.t0)) return
        this.urine.push({
          index,
          ev,
          startTick: Math.max(0, startTick(ev)),
          rgb: parseHex(ev.colorHex, DEFAULT_URINE_RGB),
          exitAreaMm2: isFiniteNumber(ev.exitAreaMm2) && ev.exitAreaMm2 > 0 ? ev.exitAreaMm2 : 19,
          acc: 0,
          emitted: 0,
        })
      } else if (ev.kind === 'stool') {
        const ok =
          isFiniteNumber(ev.t0) &&
          isFiniteNumber(ev.t1) &&
          isFiniteNumber(ev.lengthCm) &&
          ev.lengthCm > 0 &&
          isFiniteNumber(ev.extrusionSpeedCmS) &&
          ev.extrusionSpeedCmS > 0
        if (!ok) return
        const diameter = clampNumber(ev.diameterCm, 0.5, 8, 2.75)
        const length = Math.min(ev.lengthCm, 120)
        // A log or lumpy event longer than MAX_STOOL_PIECE_CM is drawn in the pieces the
        // HUD announces ('drawn in N pieces'): the same longStoolPieces the kinematic
        // solver and the HUD use, from the modeled length.
        const cut = longStoolPieces(ev.preset, ev.lengthCm)
        const segmented = cut > 1
        const pieces = segmented
          ? Math.min(64, cut)
          : Math.max(1, Math.min(64, Math.floor(clampNumber(ev.pieces, 1, 64, 1))))
        const material = materialForPreset(ev.preset)
        const rowsPerPiece = Math.max(1, Math.round(length / pieces / this.spacing))
        this.stool.push({
          index,
          ev,
          material,
          liquid: material === Material.liquidStool,
          startTick: startTick(ev),
          endTick: Math.round(ev.t1 * TICKS_PER_SECOND),
          diameter,
          pieces,
          segmented,
          pieceLen: length / pieces,
          speed: Math.min(ev.extrusionSpeedCmS, 400),
          rowsPerPiece,
          totalRows: pieces * rowsPerPiece,
          rows: 0,
          nextPieceTick: 0,
          bodyOfPiece: new Array<number>(pieces).fill(-1),
        })
      } else if (ev.kind === 'paper') {
        if (isFiniteNumber(ev.t)) this.paperTicks.push(startTick(ev))
      }
      // The flush is not read here: reset() takes its window from flushWindowTicks, which
      // uses the first flush event (a second one would start before the first refilled).
    })
  }

  /**
   * Fill the sump so that it settles with its surface at y = 0. Rows are packed closer
   * with depth by the hydrostatic compression g * depth / c^2, so the pool starts in
   * equilibrium instead of collapsing by a few percent and ringing during the first
   * second. The top row starts SURFACE_FILL_CELLS above the target because the layer
   * within a cell of a free surface carries no pressure and compacts by about that much.
   */
  private fillPool(): void {
    const h = this.spacing
    const jitter = 0.08 * h
    const c2 = SOUND_SPEED_CM_S * SOUND_SPEED_CM_S
    const margin = 0.45 * h
    let y = -0.5 * h + SURFACE_FILL_CELLS * this.dx
    while (y > this.bowl.floorY) {
      const half = this.bowl.halfWidthAt(y)
      for (let i = 0; (i + 0.5) * h < half; i++) {
        for (const side of [-1, 1] as const) {
          const px = side * (i + 0.5) * h + (this.rng.next() - 0.5) * 2 * jitter
          const py = y + (this.rng.next() - 0.5) * 2 * jitter
          if (this.bowl.sdf(px, py) < margin) continue
          this.core.add(px, py, 0, 0, Material.water, this.waterVol, WATER_DENSITY, -1, -1, 0)
        }
      }
      y -= h / (1 + (GRAVITY_CM_S2 * -y) / c2)
    }
    this.counters.initialParticles = this.core.count
    this.counters.massIn = this.core.totalMass()
  }

  // ---------------------------------------------------------------- step

  step(): void {
    const tick = this.tick
    this.fx = []

    while (this.pendingPaper < this.paperTicks.length && this.paperTicks[this.pendingPaper]! <= tick) {
      this.dropPaper()
      this.pendingPaper++
    }
    if (this.flush.phase === FlushPhase.idle && this.flushTick >= 0 && tick >= this.flushTick) {
      this.startFlush(tick)
    }

    this.urineRate = 0
    for (const u of this.urine) this.emitUrine(u, tick)
    const nozzles: Nozzle[] = []
    for (const s of this.stool) this.emitStool(s, tick, nozzles)
    this.advanceFlush(tick)

    const core = this.core
    core.nozzles = nozzles
    core.drainOpen = this.flush.phase === FlushPhase.drain
    core.waterLevel = this.waterLevel
    for (let s = 0; s < this.substeps; s++) core.substep()

    this.updateLevelAndEffects()
    this.updatePaper()
    this.tick = tick + 1
  }

  /** Add one particle, keeping the conservation counters honest. */
  private spawn(
    x: number,
    y: number,
    vx: number,
    vy: number,
    mat: number,
    vol: number,
    density: number,
    src: number,
    body: number,
    along: number,
  ): boolean {
    const i = this.core.add(x, y, vx, vy, mat, vol, density, src, body, along)
    if (i < 0) {
      this.counters.droppedByCap++
      return false
    }
    this.counters.emittedParticles++
    this.counters.massIn += this.core.mass[i]!
    return true
  }

  /**
   * Urine: the volume for this tick, divided by the area one particle stands for times
   * the assumed slab thickness, is a (fractional) particle count. The fraction carries
   * over, so the total count tracks the event volume to within one particle.
   */
  private emitUrine(u: UrineState, tick: number): void {
    // The step from the start tick is the first in which the event is active (contract).
    if (tick < u.startTick) return
    let volMl = urineVolumeInTick(u.ev, tick)
    // startTick rounds to the nearest tick, so up to half a tick of the curve can lie
    // before the first active tick: emit it there, so the event's volume stays exact.
    if (tick === u.startTick) volMl += integrateCurveRange(u.ev.curve, Number.NEGATIVE_INFINITY, tick * SIM_DT)
    if (!(volMl > 0)) return
    // a corrupt curve must not ask for millions of particles per tick
    if (volMl > MAX_URINE_RATE_ML_S * SIM_DT) volMl = MAX_URINE_RATE_ML_S * SIM_DT
    const rate = volMl / SIM_DT
    this.urineRate += rate
    u.acc += volMl / (this.urineVol * SLAB_THICKNESS_CM)
    const n = Math.floor(u.acc)
    if (n <= 0) return
    u.acc -= n

    const o = this.urineOut
    const speed = Math.min(urineSpeedCmS(rate, u.exitAreaMm2), 600)
    // stream width from the exit area, as the diameter of a circle of that area, in cm
    const width = Math.sqrt((4 * u.exitAreaMm2) / Math.PI) / 10
    const perpX = -o.dirY
    const perpY = o.dirX
    for (let j = 0; j < n; j++) {
      // spread the particles along the path the stream covers during the tick
      const travelled = ((j + this.rng.next()) / n) * SIM_DT
      const side = (this.rng.next() - 0.5) * 0.8 * width
      const wobble = 1 + (this.rng.next() - 0.5) * 0.04
      const px = o.x + o.dirX * speed * travelled + perpX * side
      const py = o.y + o.dirY * speed * travelled + perpY * side - 0.5 * GRAVITY_CM_S2 * travelled * travelled
      const vx = o.dirX * speed * wobble
      const vy = o.dirY * speed * wobble - GRAVITY_CM_S2 * travelled
      if (this.spawn(px, py, vx, vy, Material.urine, this.urineVol, WATER_DENSITY, u.index, -1, 0)) {
        u.emitted++
      }
    }
  }

  /**
   * Stool. Two emission modes, both driven only by stoolLengthAt():
   *
   *  - one piece (logs and softer): rows of particles across the diameter appear at the
   *    origin as the extruded length grows, one row per particle spacing. While the
   *    event is active a nozzle drives the material at the origin downward at the
   *    extrusion speed, so the piece hangs from the origin by its own strength until it
   *    docks in the water, tears, or the event ends;
   *  - several pieces (pellets): piece k appears whole and falls freely as soon as the
   *    extruded length passes k pieces, which is the release time the contract gives
   *    (stoolPiecesReleasedAt). Pieces extruded back to back would weld together,
   *    because particles that share grid nodes move as one material.
   *
   * The liquid preset uses the first mode without a nozzle and emits fluid particles.
   */
  private emitStool(s: StoolState, tick: number, nozzles: Nozzle[]): void {
    if (tick < s.startTick) return
    // extruded through the nozzle: one piece, or a long log cut into segments
    const single = s.pieces === 1 || s.segmented
    if (s.rows < s.totalRows) {
      const h = this.spacing
      const tEnd = (tick + 1) * SIM_DT
      const o = this.stoolOut
      const travel = s.speed * SIM_DT
      // Extruded length by the end of this tick. The script's value, but never ahead of
      // what the (clamped) extrusion speed allows: a script whose t1 is too early for
      // its length keeps extruding at its speed instead of dumping the rest in one tick.
      const paced = (tick + 1 - s.startTick) * travel
      const scripted = stoolLengthAt(s.ev, tEnd)
      const length = scripted < paced ? scripted : paced
      const finished = tEnd >= s.ev.t1 && paced >= s.pieces * s.pieceLen
      while (s.rows < s.totalRows) {
        if (single) {
          const local = (s.rows + 0.5) * h
          if (!finished && local > length) break
          // start of tick position such that the row has emerged by `length - local`
          // once the nozzle has carried it through the tick
          const emerged = Math.max(0, Math.min(length - local, travel))
          // a segmented log starts a new body (with its own tapered ends) every pieceLen
          const piece = s.segmented ? Math.min(s.pieces - 1, Math.floor(s.rows / s.rowsPerPiece)) : 0
          const inPiece = s.segmented ? ((s.rows - piece * s.rowsPerPiece) + 0.5) * h : local
          this.emitRow(s, piece, inPiece, o.y - emerged + travel)
        } else {
          const piece = Math.floor(s.rows / s.rowsPerPiece)
          const row = s.rows % s.rowsPerPiece
          if (row === 0) {
            if (!finished && !(length > piece * s.pieceLen)) break
            // wait until the previous piece has fallen clear of the origin
            if (tick < s.nextPieceTick) break
            const clearS = Math.sqrt((2 * (s.pieceLen + 2 * h)) / GRAVITY_CM_S2)
            s.nextPieceTick = tick + Math.ceil(clearS * TICKS_PER_SECOND) + 1
          }
          const local = (row + 0.5) * h
          // the head of the piece is its lowest point
          this.emitRow(s, piece, local, o.y - (s.pieceLen - local))
        }
        s.rows++
      }
    }
    if (single && !s.liquid && (tick < s.endTick || s.rows < s.totalRows)) nozzles.push(this.nozzleFor(s))
  }

  /** One row of particles across the piece at material coordinate `local`. */
  private emitRow(s: StoolState, piece: number, local: number, rowY: number): void {
    const h = this.spacing
    const o = this.stoolOut
    const half = rowHalfWidth(local, s.pieceLen, 0.5 * s.diameter)
    let across = Math.round((2 * half) / h)
    if (across < 1 && half > 0.3 * h) across = 1
    if (across < 1) return

    let body = -1
    if (!s.liquid) {
      body = s.bodyOfPiece[piece]!
      if (body < 0) {
        body = this.bodies.length
        this.bodies.push({
          id: body + 1,
          eventIndex: s.index,
          stool: this.stool.indexOf(s),
          piece,
          bristol: isFiniteNumber(s.ev.bristol) ? s.ev.bristol : 4,
          diameter: s.diameter,
          plopped: false,
        })
        s.bodyOfPiece[piece] = body
      }
    }
    const densities = Array.isArray(s.ev.pieceDensity) ? s.ev.pieceDensity : []
    const density = clampNumber(densities[piece], 0.6, 1.6, 1.07)
    for (let i = 0; i < across; i++) {
      const px = o.x + (i - 0.5 * (across - 1)) * h + (this.rng.next() - 0.5) * 0.1 * h
      const py = rowY + (this.rng.next() - 0.5) * 0.1 * h
      if (s.liquid) {
        const vx = (this.rng.next() - 0.5) * 0.1 * s.speed
        this.spawn(px, py, vx, -s.speed, Material.liquidStool, this.waterVol, density, s.index, -1, 0)
      } else {
        this.spawn(px, py, 0, -s.speed, s.material, this.waterVol, density, s.index, body, local)
      }
    }
  }

  private nozzleFor(s: StoolState): Nozzle {
    const core = this.core
    const o = this.stoolOut
    const dx = this.dx
    const halfW = 0.5 * s.diameter + dx
    const top = o.y + s.speed * SIM_DT + dx
    const bottom = o.y - 3 * dx
    const clampI = (v: number) => Math.max(0, Math.min(core.nx - 1, v))
    const clampJ = (v: number) => Math.max(0, Math.min(core.ny - 1, v))
    return {
      i0: clampI(Math.ceil((o.x - halfW - core.gx0) / dx)),
      i1: clampI(Math.floor((o.x + halfW - core.gx0) / dx)),
      j0: clampJ(Math.ceil((bottom - core.gy0) / dx)),
      j1: clampJ(Math.floor((top - core.gy0) / dx)),
      speed: s.speed,
    }
  }

  // ---------------------------------------------------------------- flush

  /**
   * The flush fills exactly the window the script reserves (flushWindowTicks): drain,
   * refill and settle are the nominal shape scaled to it. flush-start is raised by the
   * step from the window's start tick, flush-end by the step from its last tick, so the
   * two are lengthTicks - 1 ticks apart, as in every solver.
   */
  private startFlush(tick: number): void {
    const lengthTicks = Math.max(1, this.flushWindow.lengthTicks)
    const nominal = FLUSH.drainS + FLUSH.refillS + FLUSH_SETTLE_S
    const drainTicks = Math.min(lengthTicks - 1, Math.round((lengthTicks * FLUSH.drainS) / nominal))
    const refillTicks = Math.max(1, Math.round((lengthTicks * FLUSH.refillS) / nominal))
    this.flush = {
      phase: FlushPhase.drain,
      startTick: tick,
      drainEndTick: tick + drainTicks,
      refillTicks,
      endTick: tick + lengthTicks - 1,
      need: 0,
      refilled: 0,
      acc: 0,
      washAcc: 0,
      side: 0,
    }
    this.fx.push({ type: 'flush-start', x: this.bowl.drain.x, y: this.bowl.drain.y, strength: 1 })
  }

  /**
   * Flush: the drain at the bottom is a sink and a siphon pulls toward it, while a rim
   * wash runs down both walls. When the drain closes, the wash keeps running until the
   * bowl holds exactly as many water particles as it did at rest: the level reset.
   */
  private advanceFlush(tick: number): void {
    const f = this.flush
    if (f.phase === FlushPhase.drain) {
      if (tick >= f.drainEndTick) {
        f.phase = FlushPhase.refill
        let water = 0
        const core = this.core
        for (let p = 0; p < core.count; p++) if (core.mat[p] === Material.water) water++
        f.need = Math.max(0, this.counters.initialParticles - water)
        f.refilled = 0
        f.acc = 0
      } else {
        // wash: a quarter of the pool per second, all of it leaves through the drain
        f.washAcc += (0.25 * this.counters.initialParticles) / TICKS_PER_SECOND
        const n = Math.floor(f.washAcc)
        f.washAcc -= n
        for (let k = 0; k < n; k++) this.emitRimJet(f)
      }
    }
    if (f.phase === FlushPhase.refill) {
      f.acc += f.need / f.refillTicks
      let n = Math.floor(f.acc)
      f.acc -= n
      // the window is over: whatever the refill still owes comes in now
      if (tick >= f.endTick) n = f.need - f.refilled
      if (n > f.need - f.refilled) n = f.need - f.refilled
      for (let k = 0; k < n; k++) {
        this.emitRimJet(f)
        // a refused particle still counts as attempted, so a full budget cannot stall the flush
        f.refilled++
      }
      if (f.refilled >= f.need) f.phase = FlushPhase.settle
    }
    // exactly one flush-end, on the last tick of the window
    if ((f.phase === FlushPhase.settle || f.phase === FlushPhase.refill) && tick >= f.endTick) {
      f.phase = FlushPhase.done
      this.fx.push({ type: 'flush-end', x: this.bowl.drain.x, y: this.bowl.drain.y, strength: 1 })
    }
  }

  /** One particle of rim wash, alternating sides, launched down along the wall. */
  private emitRimJet(f: FlushState): void {
    const bowl = this.bowl
    const side = f.side === 0 ? -1 : 1
    f.side = 1 - f.side
    const y = bowl.rimY - 1.5 - this.rng.next() * 1.5
    const x = side * (bowl.halfWidthAt(y) - 0.5 - this.rng.next() * 0.7)
    // unit vector down the flared wall toward the water
    const tx = BOWL.waterHalfWidth - BOWL.rimHalfWidth
    const ty = -bowl.rimY
    const len = Math.sqrt(tx * tx + ty * ty)
    const speed = FLUSH.rimJetSpeedCmS * (0.85 + 0.3 * this.rng.next())
    this.spawn(
      x,
      y,
      (side * tx * speed) / len,
      (ty * speed) / len,
      Material.water,
      this.waterVol,
      WATER_DENSITY,
      -1,
      -1,
      0,
    )
  }

  // ---------------------------------------------------------------- level, effects, paper

  /**
   * Area of the connected pool, cm^2: rest volume of every particle that sits in dense
   * material below (roughly) the current surface, corrected for its compression.
   */
  private measurePoolArea(trackEffects: boolean): number {
    const core = this.core
    const { x, y, vy, phi, vol, mat, flags, body } = core
    const ceiling = Math.min(this.waterLevel + 1, this.bowl.rimY)
    const level = this.waterLevel
    const nBodies = this.bodies.length
    if (trackEffects && this.bodyN.length < nBodies) {
      const size = Math.max(8, nBodies * 2)
      this.bodyMinY = new Float64Array(size)
      this.bodyMinX = new Float64Array(size)
      this.bodyVy = new Float64Array(size)
      this.bodyN = new Float64Array(size)
    }
    if (trackEffects) {
      this.bodyMinY.fill(Number.POSITIVE_INFINITY, 0, nBodies)
      this.bodyVy.fill(0, 0, nBodies)
      this.bodyN.fill(0, 0, nBodies)
    }
    let area = 0
    let hits = 0
    let hitX = 0
    let hitSpeed = 0
    let splashes = 0
    let splashX = 0
    let splashY = 0

    for (let p = 0; p < core.count; p++) {
      const py = y[p]!
      const ph = phi[p]!
      if (py < ceiling) {
        const w = ph >= 0.7 ? 1 : ph <= 0.3 ? 0 : (ph - 0.3) * 2.5
        area += (w * vol[p]!) / (ph > 1 ? ph : 1)
      }
      if (!trackEffects) continue
      const b = body[p]!
      if (b >= 0) {
        if (b < nBodies) {
          this.bodyN[b] = this.bodyN[b]! + 1
          this.bodyVy[b] = this.bodyVy[b]! + vy[p]!
          if (py < this.bodyMinY[b]!) {
            this.bodyMinY[b] = py
            this.bodyMinX[b] = x[p]!
          }
        }
        continue
      }
      const wasIn = (flags[p]! & FLAG_IN_POOL) !== 0
      if (!wasIn) {
        if (ph > 0.6 && py < ceiling) {
          flags[p] = flags[p]! | FLAG_IN_POOL
          if (mat[p] !== Material.water) {
            hits++
            hitX += x[p]!
            hitSpeed += Math.abs(vy[p]!)
          }
        }
      } else if (ph < 0.3 && py > level + 1.2) {
        flags[p] = flags[p]! & ~FLAG_IN_POOL
        splashes++
        splashX += x[p]!
        splashY += py
      }
    }

    if (trackEffects) {
      // continuous sources are rate limited so a stream is a steady patter, not 120 events/s
      if (hits > 0 && this.tick - this.lastStreamHit >= FX_MIN_TICKS) {
        this.lastStreamHit = this.tick
        // the particle has already been slowed by the pool when it is counted
        const strength = Math.max(0.05, Math.min(1, hitSpeed / hits / 150))
        this.fx.push({ type: 'stream-hit', x: hitX / hits, y: level, strength })
      }
      if (splashes >= 3 && this.tick - this.lastSplash >= FX_MIN_TICKS) {
        this.lastSplash = this.tick
        this.fx.push({
          type: 'splash',
          x: splashX / splashes,
          y: splashY / splashes,
          strength: Math.min(1, splashes / 24),
        })
      }
      for (let b = 0; b < nBodies; b++) {
        const info = this.bodies[b]!
        const count = this.bodyN[b]!
        if (info.plopped || count === 0 || !(this.bodyMinY[b]! < level)) continue
        info.plopped = true
        const speed = Math.abs(this.bodyVy[b]! / count)
        const size = Math.min(1, 0.4 + (count * this.waterVol) / 15)
        this.fx.push({
          type: 'plop',
          x: this.bodyMinX[b]!,
          y: level,
          strength: Math.max(0.1, Math.min(1, (speed / 160) * size)),
        })
      }
    }
    return area
  }

  private updateLevelAndEffects(): void {
    const area = this.measurePoolArea(true)
    this.waterLevel = this.bowl.levelForArea((this.restArea * area) / this.baseArea)
  }

  private dropPaper(): void {
    const o = this.stoolOut
    const p: PaperState = {
      id: this.nextPaperId++,
      x: o.x - 4 + this.rng.next() * 3,
      y: this.bowl.rimY - 1,
      vx: (this.rng.next() - 0.5) * 6,
      vy: 0,
      angle: (this.rng.next() - 0.5) * 1.2,
      spin: (this.rng.next() - 0.5) * 5,
      soaked: 0,
      floating: false,
    }
    this.paper.push(p)
  }

  /**
   * Paper is a one-way coupled prop: it falls with drag, lands on the water or slides
   * down the wall, drifts with the grid velocity and soaks. It does not push the fluid.
   */
  private updatePaper(): void {
    if (this.paper.length === 0) return
    const core = this.core
    const dt = SIM_DT
    const draining = this.flush.phase === FlushPhase.drain
    const keep: PaperState[] = []
    for (const p of this.paper) {
      const surface = this.waterLevel + 0.15 - 0.5 * p.soaked
      if (!p.floating) {
        p.vy -= GRAVITY_CM_S2 * dt
        // drag with a terminal speed near 80 cm/s
        const dragKeep = 1 - 12 * dt
        p.vx *= dragKeep
        p.vy *= dragKeep
        p.x += p.vx * dt
        p.y += p.vy * dt
        p.angle += p.spin * dt
        if (p.y <= surface) {
          p.floating = true
          p.y = surface
          p.vy = 0
          this.fx.push({ type: 'paper-drop', x: p.x, y: this.waterLevel, strength: 0.3 })
        }
      } else {
        const g = core.velocityAt(p.x, p.y)
        p.vx += (g.vx - p.vx) * Math.min(1, 6 * dt)
        if (draining) p.vx += (this.bowl.drain.x - p.x) * 8 * dt
        p.x += p.vx * dt
        p.y += (surface - p.y) * Math.min(1, 10 * dt)
        p.spin *= 1 - 3 * dt
        p.angle += p.spin * dt
        p.soaked = Math.min(1, p.soaked + dt / 2.5)
      }
      // keep it inside the bowl: push out of the wall along the distance gradient
      const pad = 0.6
      const sd = core.sdfAt(p.x, p.y)
      if (sd < pad) {
        const e = 0.25 * this.dx
        let nx = core.sdfAt(p.x + e, p.y) - core.sdfAt(p.x - e, p.y)
        let ny = core.sdfAt(p.x, p.y + e) - core.sdfAt(p.x, p.y - e)
        const len = Math.sqrt(nx * nx + ny * ny)
        if (len > 1e-9) {
          nx /= len
          ny /= len
          p.x += (pad - sd) * nx
          p.y += (pad - sd) * ny
          const vn = p.vx * nx + p.vy * ny
          if (vn < 0) {
            p.vx -= vn * nx
            p.vy -= vn * ny
          }
        }
      }
      // the flush takes it once it has followed the water down to the drain
      if (draining && p.y < this.bowl.floorY + 3) continue
      keep.push(p)
    }
    this.paper = keep
  }

  // ---------------------------------------------------------------- snapshot

  snapshot(): SimSnapshot {
    const core = this.core
    const fluid = this.fluid
    const level = this.waterLevel
    const waterR = 0.62 * this.spacing
    const urineR = waterR / Math.sqrt(URINE_AREA_DIVISOR)

    // pool colour: volume-weighted mix of what is in the pool
    let mixR = 0
    let mixG = 0
    let mixB = 0
    let mixVol = 0
    let urineVol = 0
    let liquidVol = 0
    const urineRgb = new Map<number, Rgb>()
    for (const u of this.urine) urineRgb.set(u.index, u.rgb)

    let n = 0
    for (let p = 0; p < core.count; p++) {
      const m = core.mat[p]!
      if (m > Material.liquidStool) continue
      const py = core.y[p]!
      const inPool = (core.flags[p]! & FLAG_IN_POOL) !== 0
      fluid.x[n] = core.x[p]!
      fluid.y[n] = py
      fluid.vx[n] = core.vx[p]!
      fluid.vy[n] = core.vy[p]!
      fluid.src[n] = core.src[p]!
      let rgb = WATER_RGB
      if (m === Material.water) {
        // water thrown clear of the pool is reported as splash
        const airborne = core.phi[p]! < 0.3 && py > level + 0.6
        fluid.kind[n] = airborne ? FluidKind.splash : FluidKind.water
        fluid.r[n] = waterR
      } else if (m === Material.urine) {
        fluid.kind[n] = FluidKind.urine
        fluid.r[n] = urineR
        rgb = urineRgb.get(core.src[p]!) ?? DEFAULT_URINE_RGB
        if (inPool) urineVol += core.vol[p]!
      } else {
        fluid.kind[n] = FluidKind.liquidStool
        fluid.r[n] = waterR
        rgb = LIQUID_STOOL_RGB
        if (inPool) liquidVol += core.vol[p]!
      }
      if (inPool || (m === Material.water && py < level)) {
        const v = core.vol[p]!
        mixR += rgb[0] * v
        mixG += rgb[1] * v
        mixB += rgb[2] * v
        mixVol += v
      }
      n++
    }
    fluid.count = n

    // stool bodies
    const info = this.pieceInfo
    info.length = this.bodies.length
    const now = this.tick
    for (let b = 0; b < this.bodies.length; b++) {
      const body = this.bodies[b]!
      const s = this.stool[body.stool]!
      // attached: a single piece that is still being extruded (pellets fall freely)
      // a segmented log: only the piece still coming out of the nozzle is attached
      const extruding = s.segmented
        ? body.piece === Math.min(s.pieces - 1, Math.floor(Math.max(0, s.rows - 1) / s.rowsPerPiece))
        : s.pieces === 1
      info[b] = {
        id: body.id,
        eventIndex: body.eventIndex,
        bristol: body.bristol,
        diameterCm: body.diameter,
        attached: extruding && (now < s.endTick || s.rows < s.totalRows),
      }
    }
    this.chainBuilder.build(core, info, level, this.snapBodies)

    this.snapPaper.length = 0
    for (const p of this.paper) {
      this.snapPaper.push({ id: p.id, x: p.x, y: p.y, angle: p.angle, soaked: p.soaked })
    }

    const snap = this.snap
    snap.tick = this.tick
    snap.t = this.tick * SIM_DT
    snap.urineRate = this.urineRate
    snap.fx = this.fx.map((e) => ({ ...e }))
    snap.bowl.waterLevel = level
    snap.bowl.tintHex =
      mixVol > 0 ? toHex([mixR / mixVol, mixG / mixVol, mixB / mixVol]) : toHex(WATER_RGB)
    snap.bowl.turbidity =
      mixVol > 0 ? Math.min(1, (0.2 * urineVol + 3 * liquidVol) / mixVol) : 0
    snap.bowl.flush = this.flushAmount()
    return snap
  }

  /** 0 idle, ramps to 1 over the first quarter second of the drain, falls during refill. */
  private flushAmount(): number {
    const f = this.flush
    if (f.phase === FlushPhase.drain) {
      return Math.min(1, ((this.tick - f.startTick) * SIM_DT) / 0.25)
    }
    if (f.phase === FlushPhase.refill) {
      return f.need > 0 ? Math.max(0, 1 - f.refilled / f.need) : 0
    }
    return 0
  }

  // ---------------------------------------------------------------- save, restore, hash

  save(): unknown {
    const core = this.core
    const n = core.count
    const state: SavedState = {
      solver: this.id,
      revision: this.revision,
      seed: this.seed,
      tick: this.tick,
      count: n,
      rng: this.rng.state(),
      waterLevel: this.waterLevel,
      urineRate: this.urineRate,
      f32: core.floatFields.map((a) => a.slice(0, n)),
      u8: core.byteFields.map((a) => a.slice(0, n)),
      i16: core.shortFields.map((a) => a.slice(0, n)),
      urine: this.urine.map((u) => ({ acc: u.acc, emitted: u.emitted })),
      stool: this.stool.map((s) => ({
        rows: s.rows,
        nextPieceTick: s.nextPieceTick,
        bodyOfPiece: s.bodyOfPiece.slice(),
      })),
      bodies: this.bodies.map((b) => ({ ...b })),
      paper: this.paper.map((p) => ({ ...p })),
      nextPaperId: this.nextPaperId,
      pendingPaper: this.pendingPaper,
      lastStreamHit: this.lastStreamHit,
      lastSplash: this.lastSplash,
      flush: { ...this.flush },
      counters: { ...this.counters },
      core: {
        fuse: core.velocityFuseTrips,
        resets: core.deformationResets,
        drained: core.drainedParticles,
        drainedMass: core.drainedMass,
      },
      fx: this.fx.map((e) => ({ ...e })),
    }
    return state
  }

  restore(state: unknown): void {
    const s = state as SavedState
    const core = this.core
    const valid =
      !!s &&
      typeof s === 'object' &&
      s.solver === this.id &&
      s.revision === this.revision &&
      s.seed === this.seed &&
      Array.isArray(s.f32) &&
      s.f32.length === core.floatFields.length &&
      s.count <= core.capacity &&
      s.urine.length === this.urine.length &&
      s.stool.length === this.stool.length
    if (!valid) {
      throw new Error('mpm2d: restore() needs a checkpoint saved by this solver for the same script')
    }
    const n = s.count
    core.count = n
    core.floatFields.forEach((a, k) => a.set(s.f32[k]!.subarray(0, n)))
    core.byteFields.forEach((a, k) => a.set(s.u8[k]!.subarray(0, n)))
    core.shortFields.forEach((a, k) => a.set(s.i16[k]!.subarray(0, n)))
    core.velocityFuseTrips = s.core.fuse
    core.deformationResets = s.core.resets
    core.drainedParticles = s.core.drained
    core.drainedMass = s.core.drainedMass
    core.nozzles = []
    core.drainOpen = false

    this.tick = s.tick
    this.rng.setState(s.rng)
    this.waterLevel = s.waterLevel
    this.urineRate = s.urineRate
    this.urine.forEach((u, k) => {
      u.acc = s.urine[k]!.acc
      u.emitted = s.urine[k]!.emitted
    })
    this.stool.forEach((st, k) => {
      st.rows = s.stool[k]!.rows
      st.nextPieceTick = s.stool[k]!.nextPieceTick
      st.bodyOfPiece = s.stool[k]!.bodyOfPiece.slice()
    })
    this.bodies = s.bodies.map((b) => ({ ...b }))
    this.paper = s.paper.map((p) => ({ ...p }))
    this.nextPaperId = s.nextPaperId
    this.pendingPaper = s.pendingPaper
    this.lastStreamHit = s.lastStreamHit
    this.lastSplash = s.lastSplash
    this.flush = { ...s.flush }
    this.counters = { ...s.counters }
    this.fx = s.fx.map((e) => ({ ...e }))
  }

  hash(): string {
    const core = this.core
    const n = core.count
    const h = new StateHasher()
    h.int(this.tick).int(n).int(this.rng.state()).num(this.waterLevel).num(this.urineRate)
    for (const a of core.floatFields) h.floats(a, n)
    for (const a of core.byteFields) h.ints(a, n)
    for (const a of core.shortFields) h.ints(a, n)
    h.int(core.velocityFuseTrips).int(core.deformationResets).int(core.drainedParticles)
    h.num(core.drainedMass)
    for (const u of this.urine) h.num(u.acc).int(u.emitted)
    for (const s of this.stool) {
      h.int(s.rows).int(s.nextPieceTick)
      for (const b of s.bodyOfPiece) h.int(b)
    }
    h.int(this.bodies.length)
    for (const b of this.bodies) h.int(b.id).int(b.eventIndex).int(b.piece).bool(b.plopped)
    h.int(this.paper.length).int(this.nextPaperId).int(this.pendingPaper)
    h.int(this.lastStreamHit).int(this.lastSplash)
    for (const p of this.paper) {
      h.int(p.id).num(p.x).num(p.y).num(p.vx).num(p.vy).num(p.angle).num(p.spin).num(p.soaked)
      h.bool(p.floating)
    }
    const f = this.flush
    h.int(f.phase).int(f.startTick).int(f.drainEndTick).int(f.refillTicks).int(f.endTick).int(f.need)
    h.int(f.refilled).num(f.acc).num(f.washAcc).int(f.side)
    const c = this.counters
    h.int(c.emittedParticles).int(c.droppedByCap).num(c.massIn).int(c.initialParticles)
    h.int(this.fx.length)
    for (const e of this.fx) h.int(FX_TYPES.indexOf(e.type)).num(e.x).num(e.y).num(e.strength)
    return h.digest()
  }

  // ---------------------------------------------------------------- diagnostics

  diagnostics(): MpmDiagnostics {
    const core = this.core
    const urineEmittedMl: Record<number, number> = {}
    for (const u of this.urine) {
      urineEmittedMl[u.index] = u.emitted * this.urineVol * SLAB_THICKNESS_CM
    }
    return {
      cellSizeCm: this.dx,
      substepsPerTick: this.substeps,
      gridWidth: core.nx,
      gridHeight: core.ny,
      particleCount: core.count,
      maxParticles: this.maxParticles,
      initialParticles: this.counters.initialParticles,
      emittedParticles: this.counters.emittedParticles,
      flushedParticles: core.drainedParticles,
      droppedByCap: this.counters.droppedByCap,
      massIn: this.counters.massIn,
      massOut: core.drainedMass,
      totalMass: core.totalMass(),
      kineticEnergy: core.kineticEnergy(),
      velocityFuseTrips: core.velocityFuseTrips,
      deformationResets: core.deformationResets,
      nonFiniteValues: core.countNonFinite(),
      urineEmittedMl,
      urineParticleAreaCm2: this.urineVol,
      slabThicknessCm: SLAB_THICKNESS_CM,
    }
  }
}

/**
 * Half-width of an extruded piece at distance `local` behind its head. Both ends are
 * rounded with a cap as long as the radius (or half the piece when it is shorter than
 * its diameter, which turns a pellet into an ellipse).
 */
export function rowHalfWidth(local: number, pieceLen: number, radius: number): number {
  const cap = Math.min(radius, 0.5 * pieceLen)
  if (!(cap > 0)) return radius
  const d = local < cap ? cap - local : local > pieceLen - cap ? local - (pieceLen - cap) : 0
  if (d <= 0) return radius
  const c = 1 - (d / cap) * (d / cap)
  return radius * Math.sqrt(c > 0 ? c : 0)
}

export function createMpmSolver(opts?: MpmSolverOptions): MpmSolver {
  return new MpmSolverImpl(opts)
}
