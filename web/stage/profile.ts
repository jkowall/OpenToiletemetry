import type { SceneGeometry } from '../../src/contracts/sim.ts'

/** Each level passes through both supplied side-view walls, including an offset drain. */
export interface ProfileRing {
  x: number
  y: number
  r: number
  /** Lateral half-width of the wet interior, in centimetres. */
  zRadius?: number
  /** Superellipse exponent for the wet interior. */
  power?: number
}

export const SEAT_RISE = 1.6
export const DEPTH_SCALE = 0.8
export const BASE_BELOW_DRAIN_CM = 15.2

export function bowlDepth(ring: ProfileRing): number {
  return ring.zRadius ?? ring.r * DEPTH_SCALE
}

export function bowlPower(ring: ProfileRing): number {
  return ring.power ?? 2
}

/** Radial coordinate in centimetres, with the perimeter at ring.r. */
export function bowlRadius(ring: ProfileRing, dx: number, z: number): number {
  const a = Math.abs(dx), b = Math.abs(z) * ring.r / Math.max(.000001, bowlDepth(ring)), n = bowlPower(ring)
  if (n === 2) return Math.hypot(a, b)
  if (n === 4) return Math.sqrt(Math.sqrt(a ** 4 + b ** 4))
  return (a ** n + b ** n) ** (1 / n)
}

/** Half-depth at a fraction of the longitudinal radius. */
export function wallDepthAt(ring: ProfileRing, xFraction: number): number {
  const x = Math.min(1, Math.abs(xFraction)), n = bowlPower(ring)
  if (n === 2) return bowlDepth(ring) * Math.sqrt(1 - x*x)
  if (n === 4) return bowlDepth(ring) * Math.sqrt(Math.sqrt(1 - x ** 4))
  return bowlDepth(ring) * (1 - x ** n) ** (1 / n)
}

export function bowlProfile(geometry: SceneGeometry): ProfileRing[] {
  const outline = geometry.bowlOutline
  const rings: ProfileRing[] = []
  // Merge both walls' knot heights; other solvers need not sample the left and
  // right walls at identical heights or represent the drain by two vertices.
  const heights = [...new Set(outline.map(point => point.y))].sort((a, b) => a - b)
  for (const y of heights) {
    let left = Infinity
    let right = -Infinity
    for (let i = 1; i < outline.length; i++) {
      const a = outline[i - 1]!, b = outline[i]!
      if (y < Math.min(a.y, b.y) || y > Math.max(a.y, b.y)) continue
      if (a.y === b.y) {
        left = Math.min(left, a.x, b.x)
        right = Math.max(right, a.x, b.x)
      } else {
        const x = a.x + (b.x - a.x) * ((y - a.y) / (b.y - a.y))
        left = Math.min(left, x)
        right = Math.max(right, x)
      }
    }
    rings.push({ x: (left + right) / 2, y, r: (right - left) / 2 })
  }
  // The model supplies a longitudinal section. Loft a steep-sided lateral
  // basin inside the existing rim, keeping the inlet and seat registrations.
  const drain = rings[0]!, rim = rings[rings.length - 1]!
  const bottom = drain.r * DEPTH_SCALE, lip = rim.r * DEPTH_SCALE
  for (const ring of rings) {
    const height = (ring.y - drain.y) / Math.max(.001, rim.y - drain.y)
    ring.zRadius = Math.max(ring.r * DEPTH_SCALE, lip - (lip - bottom) * (1 - height) ** 7)
    // Open the wet shoulders from the elliptical inlet. Above the mirror,
    // blend reciprocal powers over the full dry wall. A late transition in
    // the exponent itself folds the shoulder back inward just under the rim.
    const rise = Math.min(1, height / .28)
    const wetPower = 2 + 2 * rise*rise * (3 - 2*rise)
    const shoulderY = Math.min(1.25, rim.y * .1)
    const dry = Math.max(0, Math.min(1, (ring.y - shoulderY) / Math.max(.001, rim.y - shoulderY)))
    ring.power = 1 / ((1 - dry) / wetPower + dry / 2)
  }
  return rings
}

/** Interpolate the same ruled surface we render. `out` is caller-owned scratch. */
export function ringAt(rings: readonly ProfileRing[], y: number, out: ProfileRing): ProfileRing {
  let lo = 0
  let hi = rings.length - 1
  while (hi - lo > 1) {
    const mid = (lo + hi) >>> 1
    if (rings[mid]!.y > y) hi = mid
    else lo = mid
  }
  const a = rings[lo]!
  const b = rings[hi]!
  const t = Math.min(1, Math.max(0, (y - a.y) / (b.y - a.y || 1)))
  out.x = a.x + (b.x - a.x) * t
  out.y = a.y + (b.y - a.y) * t
  out.r = a.r + (b.r - a.r) * t
  out.zRadius = bowlDepth(a) + (bowlDepth(b) - bowlDepth(a)) * t
  out.power = bowlPower(a) + (bowlPower(b) - bowlPower(a)) * t
  return out
}

/** Cross-section angle from +z. At 1 the visible endpoints are exactly the solver plane. */
export function sweepAngle(s: number, cutaway: number): number {
  return Math.PI * (cutaway * 0.5 + (2 - cutaway) * s)
}

/** Exterior dimensions and deck datum shared by the ceramic model and its camera fit. */
export function fixtureDimensions(rings: readonly ProfileRing[]) {
  const rim = rings[rings.length - 1]!
  const drain = rings[0]!
  const tankX = rim.x + rim.r + 4.9
  return { rim, drain, baseY: drain.y - BASE_BELOW_DRAIN_CM, tankX, deckY: rim.y + .15, tankH: 14.1, rearX: tankX + 6.35 }
}

export interface PassageRing extends ProfileRing {
  nx: number
  ny: number
  depth: number
}
