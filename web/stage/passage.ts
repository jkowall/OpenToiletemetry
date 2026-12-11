import { BASE_BELOW_DRAIN_CM, DEPTH_SCALE, type PassageRing, type ProfileRing } from './profile.ts'

/** Tangent arcs give the cast passage a finite bend radius, including at the
 * crest. Its outside wall stays clear of the inside of each elbow in section. */
export function trapPassage(drain: ProfileRing) {
  // Clearance for a chord through a circular elbow grows with its length
  // squared. Use a long-sweep cast large enough for the full modeled solids.
  const bore = 4.85
  const bottomBend = Math.max(7.15, drain.r + 3.8)
  // Leave a broad inner elbow after accounting for the bore and cast wall.
  const topBend = 7.30
  const ascent = 1.47
  const baseY = drain.y - BASE_BELOW_DRAIN_CM
  let x = drain.x, y = drain.y, angle = -Math.PI / 2, length = 0
  const rings: PassageRing[] = []
  function ring() {
    const taper = Math.max(0, 1 - length / 4.0) ** 2
    rings.push({
      x, y, r: bore + (drain.r - bore) * taper, depth: 1 - (1 - DEPTH_SCALE) * taper,
      nx: -Math.sin(angle), ny: Math.cos(angle),
    })
  }
  function straight(distance: number, steps: number) {
    for (let i = 0; i < steps; i++) {
      const step = distance / steps
      x += step * Math.cos(angle)
      y += step * Math.sin(angle)
      length += step
      ring()
    }
  }
  function elbow(end: number, radius: number, steps: number) {
    // Integrate the unit tangent over a circular arc. At each joint the
    // radius direction is shared by both segments, without an inset collar.
    const start = angle, cx = x, cy = y
    const radiusWithSign = end > start ? radius : -radius
    for (let i = 1; i <= steps; i++) {
      angle = start + (end - start) * i / steps
      x = cx + radiusWithSign * (Math.sin(angle) - Math.sin(start))
      y = cy + radiusWithSign * (Math.cos(start) - Math.cos(angle))
      length += radius * Math.abs(end - start) / steps
      ring()
    }
  }
  ring()
  straight(1.5, 4)
  elbow(ascent, bottomBend, 24)
  const rise = bore - y - topBend * (1 - Math.cos(ascent))
  straight(rise / Math.sin(ascent), 14)
  elbow(0, topBend, 14)
  const weir = rings.length - 1
  elbow(-Math.PI / 2, topBend, 16)
  straight(y - baseY, 12)
  return { rings, weir }
}
