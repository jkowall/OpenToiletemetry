/**
 * Parametric bowl cross-section for the kinematic solver.
 *
 * Side view, centimetres, x to the right, y up, origin at the centre of the resting
 * water surface. The front of the bowl (where a standing person faces it) is on the
 * left, the back with the trap is on the right.
 *
 * The interior wall is described analytically as a centre line cx(y) and a half-width
 * hw(y) between the floor (y = floorY) and the rim (y = rimY):
 *
 *   hw(y) = drainR + (rimHalfW - drainR) * s^p,   s = (y - floorY) / (rimY - floorY)
 *
 * with p chosen so that hw(0) equals the resting water half-width. With p < 1 the wall
 * is steep near the rim and turns horizontal at the floor, which gives a rounded bowl.
 * The analytic form lets every particle collide in O(1) without a polyline search.
 */
import type { FlushScript, Posture } from '../contracts/script.ts'
import type { SceneGeometry } from '../contracts/sim.ts'

export const DEFAULT_DROP_HEIGHT_CM = 18

/** Depth of the resting water at the deepest point, cm. */
export const WATER_DEPTH_CM = 10
/** Half-width of the resting water surface, cm. */
export const WATER_HALF_WIDTH_CM = 11
/** Half-width of the bowl opening at the rim, cm. */
export const RIM_HALF_WIDTH_CM = 18
/** Horizontal centre of the rim opening (front overhang), cm. */
export const RIM_CENTRE_X_CM = -1
/** Half-width of the flat floor in front of the trap inlet, cm. */
export const DRAIN_RADIUS_CM = 3
/** Horizontal centre of the floor / trap inlet (toward the back), cm. */
export const DRAIN_CENTRE_X_CM = 3.5
/** Width of the flat rim top on either side of the opening, cm. */
export const RIM_TOP_WIDTH_CM = 4
/**
 * Assumed plan-view area of the water surface, cm^2: an ellipse with the side-view
 * half-width and a narrower side-to-side half-width. Modeled, not measured.
 */
export const WATER_SURFACE_AREA_CM2 = Math.PI * WATER_HALF_WIDTH_CM * 8
/** Height of the trap weir above the resting surface: the level cannot rise past it. */
export const WEIR_HEIGHT_CM = 2.5

/** Launch direction of the urine stream in radians, measured from +x, y up. */
export const URINE_ANGLE_RAD: Record<Posture, number> = {
  // aimed forward and down into the bowl from in front of the rim
  standing: (-38 * Math.PI) / 180,
  // nearly straight down, very slightly toward the back
  seated: (-84 * Math.PI) / 180,
}

/** Extra state-independent geometry the solver needs besides the contract shape. */
export interface Bowl {
  geometry: SceneGeometry
  rimY: number
  floorY: number
  rimInnerLeft: number
  rimInnerRight: number
  drain: { x: number; y: number }
  /** exponent of the half-width profile */
  p: number
  posture: Posture
  /**
   * Conservative clearance table for resolveWall, one entry per horizontal band of the
   * interior between floor and rim: the rightmost the left wall gets in the band, the
   * leftmost the right wall gets, and the largest wall-normal stretch. A circle that
   * clears both by its radius times the stretch cannot touch a wall, so the exact test
   * (two powers) is skipped. Purely an early-out: results are identical with or without.
   */
  clearance: WallClearance
}

export interface WallClearance {
  /** bands per centimetre of height */
  invDy: number
  bands: number
  leftMax: Float64Array
  rightMin: Float64Array
  stretch: Float64Array
}

export interface WallSample {
  /** interior left wall x */
  left: number
  /** interior right wall x */
  right: number
  /** dx/dy of the left wall */
  dLeft: number
  /** dx/dy of the right wall */
  dRight: number
}

function finiteOr(v: unknown, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback
}

/** Rim height in cm for a script, tolerating missing or nonsensical values. */
export function rimHeightFor(script: Pick<FlushScript, 'dropHeightCm'>): number {
  const h = finiteOr(script.dropHeightCm, DEFAULT_DROP_HEIGHT_CM)
  return h > 2 ? h : DEFAULT_DROP_HEIGHT_CM
}

export function createBowl(script: Pick<FlushScript, 'dropHeightCm' | 'posture'>): Bowl {
  const rimY = rimHeightFor(script)
  const floorY = -WATER_DEPTH_CM
  const posture: Posture = script.posture === 'standing' ? 'standing' : 'seated'
  const ratio = (WATER_HALF_WIDTH_CM - DRAIN_RADIUS_CM) / (RIM_HALF_WIDTH_CM - DRAIN_RADIUS_CM)
  const p = Math.log(ratio) / Math.log(WATER_DEPTH_CM / (rimY + WATER_DEPTH_CM))

  const partial: Omit<Bowl, 'geometry' | 'clearance'> = {
    rimY,
    floorY,
    rimInnerLeft: RIM_CENTRE_X_CM - RIM_HALF_WIDTH_CM,
    rimInnerRight: RIM_CENTRE_X_CM + RIM_HALF_WIDTH_CM,
    drain: { x: DRAIN_CENTRE_X_CM, y: floorY },
    p,
    posture,
  }
  const clearance = buildClearance(partial)
  const bowlTmp = { ...partial, clearance } as Bowl

  // Outline: left rim down to the floor, then up the right wall. Sampled densely near
  // the floor where the curvature is.
  const N = 28
  const left: { x: number; y: number }[] = []
  const right: { x: number; y: number }[] = []
  for (let i = 0; i <= N; i++) {
    const u = 1 - i / N
    const s = u * u
    const y = floorY + s * (rimY - floorY)
    const w = wallsAt(bowlTmp, y)
    left.push({ x: w.left, y })
    right.push({ x: w.right, y })
  }
  right.reverse()
  const bowlOutline = [...left, ...right]

  const urineOrigin =
    posture === 'standing'
      ? // just in front of the front rim, at a typical standing height above it
        { x: partial.rimInnerLeft - 3, y: rimY + 45 }
      : // just below the seat plane, toward the front, pointing down
        { x: -9, y: rimY - 3 }
  const stoolOrigin = { x: 6, y: rimY - 2 }

  const minX = Math.min(partial.rimInnerLeft - RIM_TOP_WIDTH_CM, urineOrigin.x) - 6
  const maxX = partial.rimInnerRight + RIM_TOP_WIDTH_CM + 10
  const minY = floorY - 9
  const maxY = Math.max(rimY + 10, urineOrigin.y + 4, stoolOrigin.y + 4)

  const geometry: SceneGeometry = {
    bowlOutline,
    rimY,
    waterHalfWidth: WATER_HALF_WIDTH_CM,
    urineOrigin,
    stoolOrigin,
    bounds: { minX, minY, maxX, maxY },
  }
  return { ...partial, clearance, geometry }
}

/** Height of one clearance band, cm (wider for very tall bowls, see MAX_CLEARANCE_BANDS). */
const CLEARANCE_DY_CM = 0.25
const MAX_CLEARANCE_BANDS = 512

function buildClearance(bowl: Omit<Bowl, 'geometry' | 'clearance'>): WallClearance {
  const span = bowl.rimY - bowl.floorY
  const bands = Math.max(1, Math.min(MAX_CLEARANCE_BANDS, Math.ceil(span / CLEARANCE_DY_CM)))
  const dy = span / bands
  const leftMax = new Float64Array(bands)
  const rightMin = new Float64Array(bands)
  const stretch = new Float64Array(bands)
  // |d(centre)/dy| is one constant below the resting surface and another above it
  const centreSlope = Math.max(DRAIN_CENTRE_X_CM / WATER_DEPTH_CM, Math.abs(RIM_CENTRE_X_CM) / bowl.rimY)
  for (let i = 0; i < bands; i++) {
    const y0 = bowl.floorY + i * dy
    const y1 = i === bands - 1 ? bowl.rimY : bowl.floorY + (i + 1) * dy
    const a = wallsAt(bowl, y0)
    const b = wallsAt(bowl, y1)
    // The left wall is convex in y and the right wall concave on either side of y = 0
    // (a linear centre line plus or minus a concave half-width), so over a band their
    // extremes sit at its ends, or at y = 0 where the centre line has its kink.
    let left = Math.max(a.left, b.left)
    let right = Math.min(a.right, b.right)
    if (y0 < 0 && y1 > 0) {
      const mid = wallsAt(bowl, 0)
      left = Math.max(left, mid.left)
      right = Math.min(right, mid.right)
    }
    // The half-width slope is largest at the bottom of the band; wall slope magnitude is
    // at most the centre-line slope plus the half-width slope.
    const halfWidthSlope = Math.max((a.dRight - a.dLeft) / 2, (b.dRight - b.dLeft) / 2)
    leftMax[i] = left
    rightMin[i] = right
    stretch[i] = Math.sqrt(1 + (centreSlope + halfWidthSlope) ** 2) * (1 + 1e-9) + 1e-9
  }
  return { invDy: 1 / dy, bands, leftMax, rightMin, stretch }
}

/** Interior wall positions and slopes at height y (clamped to the bowl's span). */
export function wallsAt(bowl: Omit<Bowl, 'geometry' | 'clearance'>, y: number): WallSample {
  const { rimY, floorY, p } = bowl
  const span = rimY - floorY
  const yc = y < floorY ? floorY : y > rimY ? rimY : y
  const s = (yc - floorY) / span
  const sClamped = s < 0.02 ? 0.02 : s
  const k = RIM_HALF_WIDTH_CM - DRAIN_RADIUS_CM
  const hw = DRAIN_RADIUS_CM + k * Math.pow(s, p)
  const dhw = y > rimY ? 0 : (k * p * Math.pow(sClamped, p - 1)) / span
  let cx: number
  let dcx: number
  if (yc < 0) {
    cx = DRAIN_CENTRE_X_CM * (-yc / WATER_DEPTH_CM)
    dcx = -DRAIN_CENTRE_X_CM / WATER_DEPTH_CM
  } else {
    cx = RIM_CENTRE_X_CM * (yc / rimY)
    dcx = RIM_CENTRE_X_CM / rimY
  }
  return { left: cx - hw, right: cx + hw, dLeft: dcx - dhw, dRight: dcx + dhw }
}

/** Result of resolving a circle against the bowl; reused to avoid allocation. */
export interface Contact {
  hit: boolean
  x: number
  y: number
  /** unit normal pointing into the bowl interior */
  nx: number
  ny: number
}

export function makeContact(): Contact {
  return { hit: false, x: 0, y: 0, nx: 0, ny: 0 }
}

/**
 * Push a circle of radius r at (x, y) back inside the bowl interior. Only applies below
 * the rim; above the rim there is nothing to hit. Writes the corrected position and the
 * contact normal into `out`.
 */
export function resolveWall(bowl: Bowl, x: number, y: number, r: number, out: Contact): Contact {
  out.hit = false
  out.x = x
  out.y = y
  out.nx = 0
  out.ny = 0
  if (y > bowl.rimY) return out
  // Early-out: off the floor and clear of both walls by more than the radius can reach.
  if (y - r >= bowl.floorY) {
    const c = bowl.clearance
    let band = ((y - bowl.floorY) * c.invDy) | 0
    if (band >= c.bands) band = c.bands - 1
    const reach = r * c.stretch[band]!
    if (x - c.leftMax[band]! >= reach && c.rightMin[band]! - x >= reach) return out
  }
  let cx = x
  let cy = y
  // floor
  if (cy < bowl.floorY + r) {
    cy = bowl.floorY + r
    out.hit = true
    out.nx = 0
    out.ny = 1
  }
  const w = wallsAt(bowl, cy)
  // left wall: f = x - left(y) > 0 inside; gradient (1, -dLeft)
  {
    const gx = 1
    const gy = -w.dLeft
    const g = Math.sqrt(gx * gx + gy * gy)
    const dist = (cx - w.left) / g
    if (dist < r) {
      const push = r - dist
      const nx = gx / g
      const ny = gy / g
      cx += nx * push
      cy += ny * push
      out.hit = true
      out.nx = nx
      out.ny = ny
    }
  }
  // right wall: f = right(y) - x > 0 inside; gradient (-1, dRight)
  {
    const gx = -1
    const gy = w.dRight
    const g = Math.sqrt(gx * gx + gy * gy)
    const dist = (w.right - cx) / g
    if (dist < r) {
      const push = r - dist
      const nx = gx / g
      const ny = gy / g
      cx += nx * push
      cy += ny * push
      out.hit = true
      out.nx = nx
      out.ny = ny
    }
  }
  if (cy < bowl.floorY + r) cy = bowl.floorY + r
  if (cy > bowl.rimY) cy = bowl.rimY
  out.x = cx
  out.y = cy
  return out
}

/** Water surface half-extent [left, right] at a given level. */
export function waterSpanAt(bowl: Bowl, level: number): [number, number] {
  const w = wallsAt(bowl, level)
  return [w.left, w.right]
}
