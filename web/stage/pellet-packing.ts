import { Vector3 } from 'three'
import { wallHeight } from './contact.ts'
import { createClumpRadius } from './pellet-shape.ts'
import { bowlDepth, ringAt, type ProfileRing } from './profile.ts'
import { noise01 } from './visual-pieces.ts'

export interface PelletHull {
  center: Vector3
  radius: number
  cluster: number
  reach(direction: Vector3): number
}

/** Settle along the ceramic until irregular radial shells touch. Each new
 * member joins its own group, so a gap between earlier groups stays open. */
export function settlePellet(center: Vector3, axis: Vector3, radius: number, cap: number, floats: boolean,
  id: number, seed: number, rings: readonly ProfileRing[], prior: readonly PelletHull[]): PelletHull {
  const shell = createClumpRadius(1, seed ^ Math.imul(313,id+1) ^ 1229)
  const normal = new Vector3(-axis.y,axis.x,0).normalize(), side = new Vector3().crossVectors(axis,normal)
  const size = 5 + Math.floor(3*noise01(193,seed))
  const cluster = Math.floor(prior.length / size) % 4
  const members = prior.filter(p => p.cluster === cluster)
  const hull = {center,radius,cluster,reach(direction: Vector3) {
    const x = normal.dot(direction)/radius, y = side.dot(direction)/radius, z = axis.dot(direction)/cap
    const scale = Math.hypot(x,y,z)
    return shell(x/scale,y/scale,z/scale)/scale
  }}
  const water = ringAt(rings, 0, {x:0,y:0,r:0})
  const a = 2.40 * cluster + 2*Math.PI*noise01(313,seed)
  const anchorX = water.x + .43*water.r*Math.cos(a)
  const anchorZ = -bowlDepth(water)*(.49 + .25*Math.sin(a))
  const p = new Vector3(), d = new Vector3(), best = center.clone()
  function gap(other: PelletHull) {
    d.subVectors(p,other.center)
    const distance = d.length()
    if (distance < .00001) return -2*radius
    d.multiplyScalar(1/distance)
    return distance - other.reach(d) - hull.reach(d.negate())
  }
  function height(x: number,z: number) {
    p.set(x, 0, z)
    p.y = Math.max(floats ? -.30*radius : -Infinity,wallHeight(rings,p,radius*1.06))
    return Number.isFinite(p.y) && p.z < -radius*1.05
  }
  let bestScore = Infinity
  for (let i = 0; i < 192; i++) {
    const bearing = 2*Math.PI*noise01(id*251+i*17,seed)
    const x = Math.cos(bearing), z = Math.sin(bearing)
    if (members.length) {
      const other = members[i%members.length]!
      // Bracket the position where the two uneven surfaces meet. Walking
      // down the bowl changes their separation in all three dimensions.
      let lo = 0, hi = 1.32*(radius+other.radius)
      for (let k = 0; k < 10; k++) {
        const t = (lo+hi)/2
        if (!height(other.center.x+t*x,other.center.z+t*z) || gap(other) > .014*radius) hi = t
        else lo = t
      }
      if (!height(other.center.x+hi*x,other.center.z+hi*z)) continue
    } else {
      const span = 3.8*radius*noise01(i*19+id,seed)
      if (!height(anchorX+span*x,anchorZ+span*z)) continue
    }
    let score = .36*p.y + Math.hypot(p.x-anchorX,p.z-anchorZ)
    if (floats) score += 10*Math.abs(p.y+.30*radius)
    for (let k = 0; k < prior.length; k++) {
      const other = prior[k]!
      const g = gap(other), minimum = other.cluster !== cluster ? 1.1*radius : -.006*radius
      score += 90*Math.max(0,minimum-g)
      // Reject a line of three almost touching pellets in plan, including
      // a new pellet added to an existing pair at either end.
      for (let j = 0; j < k; j++) {
        const third = prior[j]!, c = third.center
        const dx = other.center.x-p.x, dz = other.center.z-p.z
        const ex = c.x-p.x, ez = c.z-p.z
        const ab = Math.hypot(dx,dz), ac = Math.hypot(ex,ez), bc = Math.hypot(dx-ex,dz-ez)
        const closeAB = ab < 1.49*(radius+other.radius), closeAC = ac < 1.49*(radius+third.radius)
        const closeBC = bc < 1.49*(other.radius+third.radius)
        const dot = dx*ex+dz*ez
        if (closeAB && closeAC && dot < -.94*ab*ac ||
          closeAB && closeBC && ab*ab-dot < -.94*ab*bc ||
          closeAC && closeBC && ac*ac-dot < -.94*ac*bc) score += 150
      }
    }
    if (score < bestScore) { bestScore=score; best.copy(p) }
  }
  center.copy(best)
  return hull
}
