/**
 * Bowl cross-section for the MPM solver: outline, signed distance and the
 * area-below-height table used to turn a fluid volume into a water level.
 *
 * Side view, centimetres, x right, y up, origin at the centre of the resting water
 * surface. The front of the bowl is on the left. The shape is symmetric: a parabolic
 * sump below the resting surface and a straight flare up to the rim. Above the rim the
 * cavity continues straight up as a containment wall, so a splash cannot leave the
 * scene sideways.
 */
import type { Posture } from '../contracts/script.ts'
import type { SceneGeometry } from '../contracts/sim.ts'
import { BOWL } from './params.ts'

export interface Point {
  x: number
  y: number
}

export interface Bowl {
  rimY: number
  floorY: number
  /** interior wall from the left rim, down around, to the right rim */
  outline: Point[]
  /** outline extended straight up on both sides; the collision boundary */
  wall: Point[]
  /** lowest point, where the flush drain sits */
  drain: Point
  /** half-width of the cavity at height y (clamped to the bowl's span) */
  halfWidthAt(y: number): number
  /** signed distance to the wall, positive inside the cavity */
  sdf(x: number, y: number): number
  /** cross-section area of the cavity below height y, cm^2 */
  areaBelow(y: number): number
  /** inverse of areaBelow */
  levelForArea(area: number): number
}

const SUMP_SEGMENTS = 14
const AREA_STEP_CM = 0.05
/** how far above the rim the containment wall extends */
const WALL_EXTENSION_CM = 400

export function createBowl(rimY: number): Bowl {
  const floorY = -BOWL.waterDepth
  const W = BOWL.waterHalfWidth
  const R = BOWL.rimHalfWidth

  // right half from the floor centre up to the rim, x increasing with y
  const right: Point[] = []
  for (let k = 0; k <= SUMP_SEGMENTS; k++) {
    const x = (W * k) / SUMP_SEGMENTS
    right.push({ x, y: floorY + BOWL.waterDepth * (x / W) * (x / W) })
  }
  right.push({ x: R, y: rimY })

  const outline: Point[] = []
  for (let k = right.length - 1; k >= 1; k--) outline.push({ x: -right[k]!.x, y: right[k]!.y })
  for (const p of right) outline.push({ x: p.x, y: p.y })

  const top = rimY + WALL_EXTENSION_CM
  const wall: Point[] = [{ x: -R, y: top }, ...outline, { x: R, y: top }]

  const halfWidthAt = (y: number): number => {
    if (y <= floorY) return 0
    if (y >= rimY) return R
    for (let k = 1; k < right.length; k++) {
      const a = right[k - 1]!
      const b = right[k]!
      if (y <= b.y) {
        const span = b.y - a.y
        return span <= 0 ? b.x : a.x + ((b.x - a.x) * (y - a.y)) / span
      }
    }
    return R
  }

  // cumulative area table from the floor to the rim (trapezoid rule)
  const steps = Math.ceil((rimY - floorY) / AREA_STEP_CM)
  const areaTable = new Float64Array(steps + 1)
  for (let i = 1; i <= steps; i++) {
    const y0 = floorY + (i - 1) * AREA_STEP_CM
    const y1 = Math.min(rimY, y0 + AREA_STEP_CM)
    areaTable[i] = areaTable[i - 1]! + (halfWidthAt(y0) + halfWidthAt(y1)) * (y1 - y0)
  }
  const rimArea = areaTable[steps]!

  const areaBelow = (y: number): number => {
    if (y <= floorY) return 0
    if (y >= rimY) return rimArea + 2 * R * (y - rimY)
    const u = (y - floorY) / AREA_STEP_CM
    const i = Math.floor(u)
    const a = areaTable[i]!
    const b = areaTable[Math.min(steps, i + 1)]!
    return a + (b - a) * (u - i)
  }

  const levelForArea = (area: number): number => {
    if (!(area > 0)) return floorY
    if (area >= rimArea) return rimY + (area - rimArea) / (2 * R)
    let lo = 0
    let hi = steps
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1
      if (areaTable[mid]! <= area) lo = mid
      else hi = mid
    }
    const a = areaTable[lo]!
    const b = areaTable[hi]!
    const f = b > a ? (area - a) / (b - a) : 0
    return Math.min(rimY, floorY + (lo + f) * AREA_STEP_CM)
  }

  const sdf = (x: number, y: number): number => {
    let best = Number.POSITIVE_INFINITY
    for (let k = 1; k < wall.length; k++) {
      const a = wall[k - 1]!
      const b = wall[k]!
      const ex = b.x - a.x
      const ey = b.y - a.y
      const len2 = ex * ex + ey * ey
      let t = len2 > 0 ? ((x - a.x) * ex + (y - a.y) * ey) / len2 : 0
      t = t < 0 ? 0 : t > 1 ? 1 : t
      const qx = a.x + t * ex - x
      const qy = a.y + t * ey - y
      const d2 = qx * qx + qy * qy
      if (d2 < best) best = d2
    }
    const dist = Math.sqrt(best)
    const inside = y > floorY && Math.abs(x) < (y >= rimY ? R : halfWidthAt(y))
    return inside ? dist : -dist
  }

  return {
    rimY,
    floorY,
    outline,
    wall,
    drain: { x: 0, y: floorY },
    halfWidthAt,
    sdf,
    areaBelow,
    levelForArea,
  }
}

/** Launch direction and position of an emitter. Direction is a unit vector. */
export interface Emitter {
  x: number
  y: number
  dirX: number
  dirY: number
}

/**
 * Where urine leaves the body. Standing: above the front half of the bowl, aimed down
 * and toward the back so that any flow rate from a dribble to a strong stream lands
 * inside the rim. Seated: just under the seat plane toward the front, aimed nearly
 * straight down. Modeled: the device knows neither posture nor anatomy.
 */
export function urineEmitter(bowl: Bowl, posture: Posture): Emitter {
  if (posture === 'standing') {
    // 62 degrees below horizontal, toward +x
    return { x: -12, y: bowl.rimY + 30, dirX: 0.4695, dirY: -0.8829 }
  }
  // 83 degrees below horizontal, toward -x
  return { x: -5, y: bowl.rimY - 1, dirX: -0.1219, dirY: -0.9925 }
}

/** Where stool leaves the body: under the seat plane toward the back, pointing down. */
export function stoolEmitter(bowl: Bowl): Emitter {
  return { x: 5, y: bowl.rimY - 1, dirX: 0, dirY: -1 }
}

export function createSceneGeometry(bowl: Bowl, posture: Posture): SceneGeometry {
  const urine = urineEmitter(bowl, posture)
  const stool = stoolEmitter(bowl)
  const R = BOWL.rimHalfWidth
  return {
    bowlOutline: bowl.outline.map((p) => ({ x: p.x, y: p.y })),
    rimY: bowl.rimY,
    waterHalfWidth: BOWL.waterHalfWidth,
    urineOrigin: { x: urine.x, y: urine.y },
    stoolOrigin: { x: stool.x, y: stool.y },
    bounds: {
      minX: -R - 6,
      minY: bowl.floorY - 6,
      maxX: R + 6,
      maxY: Math.max(bowl.rimY + 8, urine.y + 4),
    },
  }
}
