import * as T from 'three'
import { bowlDepth, bowlRadius, wallDepthAt, ringAt, type ProfileRing } from './profile.ts'

const capsuleSamples = [-1, -.86, -.5, 0, .5, 1] as const

// Erode an elliptical bowl section by the cross section of the capsule. Keep
// the solver's side-view position where it fits and reduce cosmetic depth first.
export function constrainCapsule(p: T.Vector3, radius: number, rings: readonly ProfileRing[], ring: ProfileRing) {
  if (p.y - radius > rings[rings.length - 1]!.y) return
  p.y = Math.max(p.y, rings[0]!.y + radius)
  for (let sample = 0; sample < capsuleSamples.length; sample++) {
    const fraction = capsuleSamples[sample]!
    ringAt(rings, p.y + fraction * radius, ring)
    const scale = bowlDepth(ring) / ring.r
    const extent = radius * Math.sqrt(1 - fraction * fraction) / Math.min(1, scale)
    const limit = Math.max(0, ring.r - extent)
    const rear = Math.min(radius * 1.12 / scale, limit)
    const horizontal = limit * wallDepthAt(ring, rear / Math.max(.001, limit)) / bowlDepth(ring)
    p.x = T.MathUtils.clamp(p.x, ring.x - horizontal, ring.x + horizontal)
    const dx = p.x - ring.x
    const room = limit / ring.r * wallDepthAt(ring, dx / Math.max(.001, limit))
    // A hard depth cutoff introduces kinks between nearby constrained knots.
    if (room > 1e-6 && p.z < -.80 * room) {
      p.z = -room * (.80 + .20 * Math.tanh((-p.z / room - .80) * 5))
    }
    p.z = Math.min(-rear * scale, Math.max(-room, p.z))
  }
}

const heights = [-1, -.98, -.92, -.83, -.72, -.58, -.43, -.26, 0] as const
const extents = heights.map(h => Math.sqrt(1 - h * h))
const ringClearance: number[] = [], marginScale: number[] = []

/** First supporting section of the ceramic for each latitude of a sphere.
 * Increasing the eroded radius can only move its first viable ring upward.
 * Compute each ring norm once and share it across all nine latitudes. */
export function wallHeight(rings: readonly ProfileRing[], p: { x: number; z: number }, r: number) {
  let y = -Infinity, ringIndex = 0, sampled = -1
  for (let i = 0; i < heights.length; i++) {
    const margin = r * extents[i]!
    let gap = 0
    for (;;) {
      const ring = rings[ringIndex]!
      if (ringIndex > sampled) {
        ringClearance[ringIndex] = .989 * ring.r - bowlRadius(ring, p.x - ring.x, p.z)
        marginScale[ringIndex] = Math.max(1, ring.r / bowlDepth(ring))
        sampled = ringIndex
      }
      gap = ringClearance[ringIndex]! - margin * marginScale[ringIndex]!
      if (gap >= 0) break
      if (++ringIndex === rings.length) return Infinity
    }
    let floor = rings[ringIndex]!.y
    if (ringIndex > 0) {
      const previous = ringClearance[ringIndex - 1]! - margin * marginScale[ringIndex - 1]!
      floor = T.MathUtils.lerp(rings[ringIndex - 1]!.y, floor, -previous / (gap - previous))
    }
    y = Math.max(y, floor - heights[i]! * r)
  }
  return y
}
