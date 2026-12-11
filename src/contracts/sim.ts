/**
 * CONTRACT: simulation seam.  script -> Solver -> Skin, driven by a Player.
 *
 * DETERMINISM. For a given solver `id` + `revision`, the same script produces the same
 * state sequence on the same runtime. No Math.random, no Date, no frame-rate
 * dependence. Randomness comes only from makeRng(script.seed) (emission.ts). Emission
 * uses the helpers in emission.ts (urineVolumeInTick, urineSpeedCmS, stoolLengthAt,
 * stoolPiecesReleasedAt, startTick). This seam is what lets a real fluid solver (2D MPM)
 * replace the kinematic one without touching data mapping or rendering.
 *
 * WORLD SPACE. 2D side-view cutaway, centimetres, x to the right, y up. Origin (0,0) is
 * the centre of the RESTING bowl-water surface.
 *
 * TIME. See emission.ts: the state at sim time t is the state after tickForTime(t) steps.
 */
import type { FlushScript } from './script.ts'

export { SIM_DT, TICKS_PER_SECOND } from './emission.ts'

/** Static scene geometry in world cm for the loaded script. */
export interface SceneGeometry {
  /** open polyline of the bowl interior wall from the left rim, down around, to the right rim */
  bowlOutline: { x: number; y: number }[]
  /** y of the seat/rim plane = script.dropHeightCm */
  rimY: number
  /** half-width of the resting water surface */
  waterHalfWidth: number
  /** where urine leaves the body (depends on posture) */
  urineOrigin: { x: number; y: number }
  /** where stool leaves the body */
  stoolOrigin: { x: number; y: number }
  /** axis-aligned world bounds a skin should frame */
  bounds: { minX: number; minY: number; maxX: number; maxY: number }
}

export const FluidKind = { urine: 0, water: 1, splash: 2, liquidStool: 3 } as const

/** Particle fields as parallel arrays; only the first `count` entries are valid. */
export interface FluidParticles {
  count: number
  x: Float32Array
  y: Float32Array
  vx: Float32Array
  vy: Float32Array
  /** radius in cm */
  r: Float32Array
  /** one of FluidKind */
  kind: Uint8Array
  /**
   * index into script.events of the UrineEvent / StoolEvent that emitted the particle,
   * or -1 for bowl water and splash. Lets a skin colour each void with its own colorHex.
   */
  src: Int16Array
}

/** A stool body as a chain of circles; a pellet is a chain of length 1. */
export interface StoolBody {
  id: number
  /** index into script.events of the StoolEvent that produced it */
  eventIndex: number
  bristol: number
  /** segment centres, head (first out) first; only the first `segments` entries are valid */
  x: Float32Array
  y: Float32Array
  /** radius of each segment, cm */
  r: Float32Array
  segments: number
  /** still attached to the origin (being extruded) */
  attached: boolean
  /** 0 dry .. 1 fully submerged */
  submerged: number
}

export interface PaperBody {
  id: number
  x: number
  y: number
  angle: number
  /** 0 dry .. 1 soaked */
  soaked: number
}

/** One-shot effect raised by a single step. */
export interface SimFx {
  type: 'stream-hit' | 'plop' | 'splash' | 'paper-drop' | 'flush-start' | 'flush-end'
  x: number
  y: number
  /** 0..1 */
  strength: number
}

/**
 * An effect tagged with the tick whose step raised it. `tick` is the POST-step tick, i.e.
 * snapshot.tick of the first state in which the effect is visible.
 */
export interface TickFx extends SimFx {
  tick: number
}

/**
 * View of the current state. BORROWED: typed arrays and nested objects may be reused
 * and mutated by the next step(); copy anything you keep.
 */
export interface SimSnapshot {
  /** sim seconds = tick * SIM_DT */
  t: number
  /** number of steps since reset */
  tick: number
  fluid: FluidParticles
  bodies: StoolBody[]
  paper: PaperBody[]
  bowl: {
    /**
     * current water surface y in cm (rises with added volume, drops on flush). With
     * particlePool true this is the solver's nominal level; the particle surface can sit
     * above or below it locally, so skins take the particles as the truth for the pool.
     */
    waterLevel: number
    /** current mixed bowl colour '#rrggbb' */
    tintHex: string
    /** 0 clear .. 1 opaque */
    turbidity: number
    /** 0 idle .. 1 mid-flush */
    flush: number
  }
  /** urine emission rate over the most recent step, mL/s (0 when idle) */
  urineRate: number
  /**
   * true when the standing water itself is made of fluid particles (particle solvers), so
   * a skin must not draw a flat fill at waterLevel on top of them and should blend the
   * particles into one body. Absent or false: the pool is the analytic surface at
   * bowl.waterLevel and particles are only the stream, splashes and droplets.
   */
  particlePool?: boolean
  /** effects raised by the most recent step ONLY */
  fx: SimFx[]
}

export interface Solver {
  /** e.g. 'kinematic' or 'mpm2d' */
  readonly id: string
  /** bump whenever a change alters the state sequence; determinism is per id + revision */
  readonly revision: number
  /** load a script and return to tick 0 */
  reset(script: FlushScript): void
  readonly geometry: SceneGeometry
  /** advance exactly one tick (SIM_DT) */
  step(): void
  snapshot(): SimSnapshot
  /**
   * Deep copy of the COMPLETE solver state (including RNG state, event cursors and
   * anything else that affects future steps). The returned object is never mutated by
   * the solver afterwards.
   */
  save(): unknown
  /**
   * Restore from a value returned by save() for the SAME script. Must copy: the
   * checkpoint stays valid and reusable after any number of later steps.
   */
  restore(state: unknown): void
  /**
   * Hex hash of the complete state (everything save() captures), with floats quantised
   * to 1e-3. Required property, tested: for any tick k, running to k directly and
   * restoring an earlier checkpoint then stepping to k give the same hash.
   */
  hash(): string
}

export interface RenderOptions {
  /** show the measured/derived/modeled HUD */
  hud: boolean
  /** draw script.disclaimer and, when script.demo, the DEMO watermark into the frame */
  burnLabels: boolean
}

/**
 * A skin owns ALL drawing. Same snapshot, different art direction. Must not mutate inputs.
 * view.width and view.height are CSS pixels; the canvas backing store is width*dpr by
 * height*dpr and the skin applies setTransform(dpr, 0, 0, dpr, 0, 0) itself.
 * The DEMO watermark and disclaimer are drawn only when opts.burnLabels is true; an
 * interactive host that passes burnLabels=false must show its own demo indicator.
 */
export interface Skin {
  readonly id: string
  readonly name: string
  draw(
    ctx: CanvasRenderingContext2D,
    view: { width: number; height: number; dpr: number },
    snapshot: SimSnapshot,
    geometry: SceneGeometry,
    script: FlushScript,
    opts: RenderOptions,
  ): void
}

/**
 * Drives solver + skin against a canvas. Implemented by src/sim/player.ts.
 *
 * - Playback advances by wall clock but always lands on tickForTime(elapsed); it calls
 *   onFrame with the snapshot and EVERY effect raised by the ticks advanced since the
 *   previous frame, in order (so a plop between two rendered frames is not lost).
 * - seek() and renderFrame() are silent: onFrame fires with an empty fx list.
 * - Checkpoints are taken every second of sim time; seek restores the nearest one at or
 *   before the target tick and steps forward. Out-of-order requests are allowed.
 * - renderFrame() ALWAYS draws with burnLabels = true, whatever the interactive options,
 *   so exported frames always carry the disclaimer and DEMO watermark.
 */
export interface Player {
  readonly script: FlushScript
  readonly durationS: number
  /** current sim time */
  readonly time: number
  readonly playing: boolean
  play(): void
  pause(): void
  seek(t: number): void
  setSkin(skin: Skin): void
  setOptions(opts: Partial<RenderOptions>): void
  /** returns an unsubscribe function */
  onFrame(cb: (snapshot: SimSnapshot, fx: TickFx[]) => void): () => void
  /** draw exactly frame n at the given fps: the state at tickForFrame(n, fps, durationS) */
  renderFrame(n: number, fps: number): SimSnapshot
  destroy(): void
}

export type CreatePlayerFn = (
  canvas: HTMLCanvasElement,
  script: FlushScript,
  opts: { solver: Solver; skin: Skin; render?: Partial<RenderOptions> },
) => Player

/**
 * Headless helper implemented by src/sim: run a solver over a whole script and return
 * every effect with its tick. Used for the export audio track and for tests.
 */
export type CollectFxFn = (solver: Solver, script: FlushScript) => TickFx[]
