/**
 * CONTRACT: the 3D stage. A WebGL (three.js) renderer for the replay that is ALSO a Skin,
 * so the Player, the exporters (PNG, GIF, video, share card) and every test that drives a
 * Skin work with it unchanged.
 *
 * HOW IT FITS THE SEAM. script -> Solver -> Skin stays as it is. A Stage3D renders the
 * snapshot with WebGL into its own offscreen canvas and, inside Skin.draw(), copies that
 * image onto the 2D context it was handed (drawImage) and then draws any burned-in labels
 * in 2D on top. The host never touches the WebGL canvas.
 *
 * THE THIRD DIMENSION IS COSMETIC. The solvers are 2D (side-view section plane, cm, x to
 * the right, y up, origin at the centre of the resting water surface; see sim.ts). The
 * stage maps world (x, y) to three.js (x, y, 0) and builds the bowl by revolving
 * SceneGeometry.bowlOutline around the vertical axis. Any depth it gives to droplets,
 * pellets or ripples is presentation: a deterministic function of stable inputs (particle
 * index, body id, script.seed), never a measurement, and never shown as a number.
 *
 * DETERMINISM. The pixels of a frame are a pure function of (snapshot, geometry, script,
 * RenderOptions, camera pose, cutaway, quality, view size). No wall clock, no Math.random,
 * no state carried from earlier frames that a seek would not reproduce. Motion that needs
 * time (ripples, caustics, the flush swirl) reads snapshot.t and the snapshot's own fields.
 * Camera moves are host state: the host sets a pose, the stage draws it.
 *
 * HONESTY. Everything the Skin contract and script.ts require of a skin holds here: with
 * RenderOptions.burnLabels the frame carries script.disclaimer and, when script.demo, the
 * DEMO watermark; with RenderOptions.hud and burnLabels the HUD items are drawn into the
 * frame with their measured / derived / modeled badges (a placeholder text is never badged
 * measured; "(modeled)" is never truncated); no session id and no calendar date in pixels.
 * An interactive host that passes burnLabels = false shows the HUD and the demo indicator
 * in the DOM instead.
 */
import type { Skin } from './sim.ts'

/** Named camera positions. 'section' is the classic side-on cutaway view. */
export type CameraPreset = 'hero' | 'section' | 'top' | 'low' | 'trap'

/** Orbit camera around a target, in world cm and radians. */
export interface CameraPose {
  /** point the camera looks at, world cm */
  target: { x: number; y: number; z: number }
  /** distance from the target, cm */
  distance: number
  /** rotation around the vertical axis; 0 looks along -z at the section plane */
  azimuth: number
  /** angle above the horizontal; 0 is level, PI/2 looks straight down */
  elevation: number
  /** vertical field of view in degrees */
  fovDeg: number
}

export type StageQuality = 'low' | 'medium' | 'high'

export interface Stage3DOptions {
  /** start quality; default 'high'. The host may lower it when frames run slow. */
  quality?: StageQuality
  /** upper bound for the device pixel ratio used for the WebGL buffer; default 2 */
  maxDpr?: number
}

export interface Stage3D extends Skin {
  /** set a preset or an explicit pose; takes effect on the next draw */
  setCamera(view: CameraPreset | CameraPose): void
  getCamera(): CameraPose
  /**
   * 0 shows the whole bowl; 1 removes the near half so the section plane, the trapway and
   * everything in the water are visible. Default 1.
   */
  setCutaway(amount: number): void
  getCutaway(): number
  setQuality(q: StageQuality): void
  getQuality(): StageQuality
  /** true after the WebGL context was lost and not yet restored; draw() then paints a notice */
  readonly contextLost: boolean
  /** release every GPU resource and the WebGL context; the stage is unusable afterwards */
  dispose(): void
}

/**
 * Returns null when WebGL2 is unavailable (the host then falls back to a 2D skin and says
 * so). Must not throw for that case.
 */
export type CreateStage3DFn = (opts?: Stage3DOptions) => Stage3D | null
