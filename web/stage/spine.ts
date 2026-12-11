import * as T from 'three'
import { noise01 as unit, type VisualBody } from './visual-pieces.ts'
import { wallHeight } from './contact.ts'
import { settlePellet, type PelletHull } from './pellet-packing.ts'
import { surfaceLayout, type SurfacePose } from './float-packing.ts'
import type { StoolBody } from '../../src/contracts/sim.ts'
import { bowlDepth, bowlRadius, ringAt, SEAT_RISE, type ProfileRing } from './profile.ts'

/** A unit-speed circular arc. The limiting zero-turn case is a straight line. */
export class BodyArc {
  center = new T.Vector3()
  frame = new T.Quaternion()
  length = 0
  turn = 0

  point(u: number, out: T.Vector3) {
    const s = (u - .5) * this.length
    if (Math.abs(this.turn) < .00001) return out.set(s, 0, 0).applyQuaternion(this.frame).add(this.center)
    const angle = (u - .5) * this.turn, r = this.length / this.turn
    return out.set(r * Math.sin(angle), r * 2 * Math.sin(angle / 2) ** 2, 0)
      .applyQuaternion(this.frame).add(this.center)
  }
  tangent(u: number, out: T.Vector3) {
    const a = (u - .5) * this.turn
    return out.set(Math.cos(a), Math.sin(a), 0).applyQuaternion(this.frame)
  }
}

interface Approach {
  heading: number
  side: number
  shift: number
  x: number
  z: number
}

interface Obstacle {
  radius: number
  minY: number
  maxY: number
  points: T.Vector3[]
}

interface Deposit {
  id: number
  arc: BodyArc
  radius: number
  points: T.Vector3[]
  floats: boolean
  direction: T.Vector3
  pellet?: PelletHull
  approach?: Approach
}

function support(p: T.Vector3, r: number, prior: Deposit[], rings: readonly ProfileRing[]) {
  let y = wallHeight(rings, p, r)
  for (const deposit of prior) {
    const clearance = r + deposit.radius
    for (const q of deposit.points) {
      const dx = p.x - q.x, dz = p.z - q.z
      const vertical = clearance * clearance - dx * dx - dz * dz
      if (vertical > 0) y = Math.max(y, q.y + Math.sqrt(vertical))
    }
  }
  return y
}

const axis = new T.Vector3(), bend = new T.Vector3(), across = new T.Vector3(), basis = new T.Matrix4()
function orientation(arc: BodyArc, yaw: number, roll: number, pitch: number) {
  axis.set(Math.cos(yaw) * Math.cos(pitch), Math.sin(pitch), Math.sin(yaw) * Math.cos(pitch))
  across.set(-Math.sin(yaw), 0, Math.cos(yaw))
  bend.crossVectors(across, axis).applyAxisAngle(axis, roll)
  arc.frame.setFromRotationMatrix(basis.makeBasis(axis, bend, across.crossVectors(axis, bend)))
}

function curvatureLimit(type: number, slot: number, id: number, seed: number, floats: boolean) {
  // A clod can sag on a support without tracing the outlet or the basin rim.
  const turn = type === 2 ? .24 : type === 3 ? .53 : .58
  return turn * (.65 + .35 * unit(id + 279 + slot, seed)) * (floats ? .9 : 1)
}

function sectionBearing(v: T.Vector3) {
  return Math.atan2(.992*v.y-.130*v.z,v.x)
}

function pack(prior: Deposit[], rings: readonly ProfileRing[], radius: number, length: number,
  floats: boolean, seed: number, id: number, draft: number, bristol: number, reach: number, groundedGroup: boolean, reserved?: SurfacePose): Deposit {
  const blob = bristol === 1 || bristol === 5
  const firm = !floats && bristol === 2
  const gentleBend = !floats && (bristol === 3 || bristol === 4)
  const trial = new BodyArc(), best = new BodyArc()
  trial.length = best.length = length
  // Uniform samples carry sphere clearance around both poles and along the axis.
  const extension = Math.max(0, reach - radius*.92)
  const intervals = Math.max(2, Math.ceil((length + 2*extension) / Math.max(.55, radius*.65)))
  const localDirection = new T.Vector3()
  function sample(arc: BodyArc, i: number, out: T.Vector3) {
    const d = i / intervals * (length + 2*extension) - extension
    const f = length > .001 ? T.MathUtils.clamp(d / length, 0, 1) : .5
    return arc.point(f, out).addScaledVector(arc.tangent(f, localDirection), d - f*length)
  }
  const points = Array.from({ length: intervals + 1 }, () => new T.Vector3())
  function finish(): Deposit {
    for (let i = 0; i <= intervals; i++) sample(best, i, points[i]!)
    return { id, arc: best, points, radius, floats, direction: best.tangent(.5, new T.Vector3()) }
  }
  const slot = prior.length
  const turnRange = blob ? .16 : curvatureLimit(bristol, slot, id, seed, floats)
  const limitTurn = Math.min(turnRange, length / (6.3 * radius))
  const water = ringAt(rings, 0, { x: 0, y: 0, r: 0 })
  const room = bowlDepth(water) - 2*radius
  const short = length < water.r
  // A grounded group can overlap in plan at different supporting heights.
  // Stagger its landing sites fore and aft so the first low piece does not
  // align each following piece along the same deep channel.
  const side = slot % 2 ? 1 : -1
  const seedSide = unit(271,seed) > .5 ? 1 : -1
  let preferredX = side * (short ? 4.6 : 1.0)
  let preferredZ = -radius - .1 - (short ? Math.floor(slot / 2) % 2 * 3.3 : slot % 4 * 1.65)
  let preferredYaw = slot ? side * (.39 + .24 * unit(id + 19, seed)) : .2
  let headingWeight = floats ? .16 : slot ? 1.4 : .16
  let positionWeight = floats ? .047 : .045
  const firmYaw = (slot % 2 ? -.69 : .85) + .44 * (unit(id + 73,seed) - .5)
  if (groundedGroup) {
    const target = slot % 4
    const yawTargets = [1.04,.30,-.87,-.32], foreAft = [.19,-.46,.34,-.17], depths = [.43,.64,.47,.35]
    preferredX = water.x + water.r * seedSide * (foreAft[target]! + .16 * (unit(id + 57,seed) - .5))
    preferredZ = -bowlDepth(water) * (depths[target]! + .12 * (unit(id + 77,seed) - .5))
    preferredYaw = seedSide * (yawTargets[target]! + .32 * (unit(id + 85,seed) - .5))
    headingWeight = 6.5
    positionWeight = .90
  } else if (firm) {
    const lane = .92 * (unit(id + 811,seed) - .5)
    preferredX = water.x + lane * water.r * .70
    preferredZ = -(slot % 2 ? .66 : .24) * bowlDepth(water)
    preferredYaw = firmYaw
    headingWeight = 1.4
    positionWeight = .80
  } else if (blob) {
    preferredX = water.x + 1.38 * water.r * (unit(id + 63,seed) - .5)
    preferredZ = -bowlDepth(water) * (.23 + .55 * unit(id + 997,seed))
    preferredYaw = Math.PI * (unit(id + 41,seed) - .5)
    if (!floats) headingWeight = 1.8
  }
  let bestScore = Infinity, bestYaw = 0, bestRoll = 0, bestPitch = 0
  const forbidden: number[] = [], nearHeadings: number[] = []
  let targetDraft = draft, reservedFloor: number | undefined
  let exactDraft = floats && blob, stack = false
  // For a fixed plan footprint each neighbour excludes a vertical interval.
  // Try the nearest unoccupied level on BOTH sides of the nominal draft. A
  // crowded surface can support a piece below its neighbour as well as above.
  function floatingHeight(floor: number) {
    const target = Math.max(targetDraft, floor)
    let up = target, down = target
    for (let j = 0; j < prior.length + 2; j++) {
      let nextUp = up, nextDown = down
      for (let i = 0; i < forbidden.length; i += 2) {
        const lo = forbidden[i]!, hi = forbidden[i+1]!
        if (up > lo && up < hi) nextUp = Math.max(nextUp, hi)
        if (down > lo && down < hi) nextDown = Math.min(nextDown, lo)
      }
      if (nextUp === up && nextDown === down) break
      up = nextUp; down = nextDown
    }
    return down >= floor && targetDraft - down < 2.4 * (up - targetDraft) ? down : up
  }
  function tryPose(x: number, z: number, yaw: number, pitch: number, roll: number, turn: number) {
    if (Math.abs(pitch) > .63) return
    if (firm && !stack && (Math.abs(pitch) > .35 || Math.abs(roll) < .95)) return
    if (gentleBend && Math.abs(roll) < 1.0) return
    if (!floats && slot && Math.abs(roll) < .88) return
    orientation(trial, yaw, roll, pitch)
    trial.turn = turn
    trial.center.set(x, 0, z)
    let maxZ = -Infinity
    for (let i = 0; i <= intervals; i++) maxZ = Math.max(maxZ, sample(trial, i, points[i]!).z)
    const dz = Math.max(0, maxZ + radius + .104)
    trial.center.z -= dz
    let y = -Infinity
    forbidden.length = 0
    for (const p of points) {
      p.z -= dz
      y = Math.max(y, (reservedFloor ?? wallHeight(rings, p, radius)) - p.y)
      if (!floats && y > bestScore + 1) return
      for (const deposit of prior) {
        let lo = Infinity, hi = -Infinity
        for (const q of deposit.points) {
          const dx = p.x - q.x, dz = p.z - q.z
          const clearance = (radius + deposit.radius) * (floats ? .948 : 1)
          const d2 = clearance * clearance - dx * dx - dz * dz
          if (d2 <= 0) continue
          const rise = Math.sqrt(d2)
          lo = Math.min(lo, q.y - p.y - rise)
          hi = Math.max(hi, q.y - p.y + rise)
        }
        if (hi === -Infinity) continue
        if (floats) forbidden.push(lo, hi)
        else y = Math.max(y, hi)
      }
    }
    if (!Number.isFinite(y)) return
    if (floats) y = floatingHeight(y)
    // An unusually dense basin can exhaust the offered planar orientations.
    // Try a supported upper layer for those inputs, still verifying the
    // ceramic and angular constraints before accepting its pose.
    if (stack) for (const deposit of prior) {
      const clearance = radius + deposit.radius
      for (const p of points) for (const q of deposit.points) {
        const vertical2 = clearance**2 - (p.x-q.x)**2 - (p.z-q.z)**2
        if (vertical2 > 0) y = Math.max(y, q.y + Math.sqrt(vertical2) - p.y)
      }
    }
    if (exactDraft && Math.abs(y - draft) > .001) return
    const top = y + Math.max(points[0]!.y, points[intervals]!.y) + radius
    const heightCost = floats ? (y >= draft ? 2.4 * (y - draft) : draft - y) : y + .45 * (top - y) + 14 * Math.max(0, top)
    // Avoid an arrival between two exposed ends. Test each end against the
    // nearest station on the candidate footprint and retain its side.
    let left = false, right = false
    if (!blob && prior.length > 1) {
      for (const neighbour of prior) {
        for (const tip of [neighbour.points[0]!, neighbour.points.at(-1)!]) {
          let nearest = Infinity, signed = 0
          for (const p of points) {
            const dx = tip.x - p.x, dz = tip.z - p.z, d = dx*dx + dz*dz
            if (d < nearest) { nearest = d; signed = axis.x*dz-axis.z*dx }
          }
          if (nearest < (radius + neighbour.radius)**2 && Math.abs(y-tip.y) < 2*radius) {
            left ||= signed < 0
            right ||= signed >= 0
          }
        }
        if (left && right) return
      }
    }
    // A horizontal arc with the inlet on its concave side forms a smile.
    if (!blob && turn > .16 && Math.abs(axis.z) < .26) {
      if ((rings[0]!.x-x)*bend.x - trial.center.z*bend.z > 0 ||
        prior.some(d => (d.arc.center.x-x)*bend.x + (d.arc.center.z-trial.center.z)*bend.z > 0)) return
    }
    let similar = 0, crossing = 0
    if (!blob) {
      nearHeadings.length = 0
      for (const neighbour of prior) {
        const cosine = Math.abs(neighbour.direction.dot(axis))
        const horizontal = Math.hypot(axis.x, axis.z) * Math.hypot(neighbour.direction.x, neighbour.direction.z)
        const planCos = Math.abs(axis.x * neighbour.direction.x + axis.z * neighbour.direction.z) / Math.max(.001,horizontal)
        const neighbor = neighbour.arc.center
        if (Math.hypot(neighbor.x-x,neighbor.z-trial.center.z) < Math.max(length,neighbour.arc.length)+radius &&
          (planCos > .96 || planCos < .27)) return
        if (!stack && !floats && prior.length === 1 && (planCos > .917 || planCos < .285)) return
        if (firm && !groundedGroup && Math.abs(Math.sin(sectionBearing(axis)-sectionBearing(neighbour.direction))) < .32) return
        if (planCos > .938) {
          const heading = Math.atan2(neighbour.direction.z, neighbour.direction.x)
          if (nearHeadings.some(other => Math.abs(Math.cos(other-heading)) > .938)) return
          nearHeadings.push(heading)
        }
        if (Math.max(cosine,planCos) > (floats ? .966 : .95) && ++similar >= 2 && !stack) return
        // Leave the middle of a settled piece visible from above. A yaw
        // difference alone still allows two midpoints to draw a large X.
        if (!floats) for (let i = 1; i < points.length-1; i++) {
          const p = points[i]!
          const interior = Math.sin(Math.PI * i / intervals)
          for (let j = 1; j < neighbour.points.length-1; j++) {
            const q = neighbour.points[j]!
            const overlap = radius + neighbour.radius - Math.hypot(p.x-q.x,p.z-q.z)
            crossing = Math.max(crossing, overlap * interior * Math.sin(Math.PI*j/(neighbour.points.length-1)))
          }
        }
        if (cosine < .905 && cosine > .425 && planCos < .905 && planCos > .425) continue
        const touch = 1.90 * (radius + neighbour.radius)
        for (const p of points) for (const q of neighbour.points) {
          if ((p.y + y - q.y)**2 + (p.x-q.x)**2 + (p.z-q.z)**2 < touch*touch) return
        }
      }
    }
    const score = heightCost + 45 * Math.max(0,similar - 1) + 4.5 * crossing
      + positionWeight * Math.abs(x - preferredX) + (groundedGroup ? .4 : .032) * Math.abs(trial.center.z - preferredZ)
      + headingWeight * Math.abs(yaw - preferredYaw)
    if (score >= bestScore) return
    bestScore = score
    bestYaw = yaw; bestRoll = roll; bestPitch = pitch
    best.center.copy(trial.center).y = y
    best.frame.copy(trial.frame)
    best.turn = trial.turn
  }
  if (reserved?.fixed) {
    // The simultaneous solution checked this entire footprint against the
    // eroded basin and every other reserved arc at their actual draft.
    best.center.set(reserved.x,draft,reserved.z)
    orientation(best,reserved.yaw,Math.PI/2 * Math.sign(reserved.turn),0)
    best.turn = Math.abs(reserved.turn)
    if (!floats) {
      best.center.y = 0
      orientation(best,reserved.yaw,Math.PI/2 * Math.sign(reserved.turn),reserved.pitch ?? 0)
      let lift = -Infinity
      for (let i=0;i<=intervals;i++) {
        const p = sample(best,i,points[i]!)
        lift = Math.max(lift,support(p,radius,prior,rings)-p.y)
      }
      best.center.y = lift
    }
    return finish()
  }
  if (floats && reserved && Number.isFinite(reserved.floor)) {
    reservedFloor = draft + reserved.floor
    targetDraft = draft + reserved.lift
    tryPose(reserved.x, reserved.z, reserved.yaw, 0, Math.PI / 2 * Math.sign(reserved.turn || 1), Math.abs(reserved.turn))
    if (bestScore < Infinity && best.center.y < rings.at(-1)!.y) {
      return finish()
    }
    targetDraft = draft
    reservedFloor = undefined
    bestScore = Infinity
  }
  if (groundedGroup) {
    for (const yaw of [-.23,0,.23]) for (const pitch of [-.25,-.1,.17]) for (const offset of [-1,0,1]) {
      tryPose(preferredX+offset, preferredZ-offset, preferredYaw+yaw, pitch, 1.42*seedSide, limitTurn*.81)
    }
  }
  if (groundedGroup && slot >= 2) {
    // Seek the reserved bearing across the width of the basin. Longer arcs
    // can also rest on a shoulder with one end higher than the other.
    for (let i = 0; i < 128; i++) {
      const x = water.x + (unit(i*71+id,seed)-.5)*1.3*water.r
      const z = -bowlDepth(water)*(.23+.58*unit(i*83+id,seed))
      const angle = preferredYaw + .82*(unit(i*107+id,seed)-.5)
      const pitch = .92*(unit(i*131+id,seed)-.5)
      tryPose(x,z,angle,pitch,(i%2 ? -1 : 1)*1.4,limitTurn * (.54+.44*unit(i*31+id,seed)))
    }
  }
  if (blob && prior.length) {
    // Deposit small irregular masses around a seeded previous arrival. Random
    // bearings and surface clearance produce a touching cluster without lanes.
    for (let i = 0; i < 64; i++) {
      const neighbour = prior[Math.floor(unit(id*89 + i, seed) * prior.length)]!
      const a = 2 * Math.PI * unit(id*139 + i, seed)
      const spacing = (radius + neighbour.radius) * (.96 + .13 * unit(id*59 + i, seed))
      const x = neighbour.arc.center.x + Math.cos(a) * spacing
      const z = neighbour.arc.center.z + Math.sin(a) * spacing
      const yaw = Math.PI * (unit(id*41 + i, seed) - .5)
      tryPose(x, z, yaw, floats ? 0 : .26 * (unit(id*17 + i, seed)-.5), 1.4, limitTurn)
      if (bristol === 5 && bestScore < Infinity && (floats || best.center.y < draft - radius)) return finish()
    }
  }
  if (floats && blob) {
    // Small ovoids have room along the shoulders as well as in the centre.
    // Scan the entire water mirror before accepting a different buoyant level.
    const phase = unit(id, seed)
    for (let i = 0; i < 96; i++) {
      const u = (phase + .61803398875 * i) % 1
      const v = (unit(id + 31, seed) + .41421356237 * i) % 1
      const x = water.x + (2 * u - 1) * (water.r - radius)
      const z = -radius - .045 - v * room
      const yaw = Math.PI * (unit(id * 31 + i, seed) - .5)
      tryPose(x, z, yaw, 0, Math.PI / 2, limitTurn)
      if (bestScore < Infinity && Math.abs(best.center.y - draft) < .001) {
        return finish()
      }
    }
    // Small spaces between earlier arrivals favour the same local heading.
    for (const neighbour of prior) {
      const tangent = neighbour.arc.tangent(.5, new T.Vector3())
      const yaw = Math.atan2(tangent.z, tangent.x)
      const spacing = radius + neighbour.radius + .04
      for (const side of [-1, 1]) for (const shift of [0, -.4, .4, -.8, .8]) {
        const x = neighbour.arc.center.x - side * spacing * tangent.z + shift * length * tangent.x
        const z = neighbour.arc.center.z + side * spacing * tangent.x + shift * length * tangent.z
        tryPose(x, z, yaw, 0, Math.PI / 2, limitTurn)
        if (bestScore < Infinity) {
          return finish()
        }
      }
    }
    exactDraft = false
  }
  if (firm) {
    for (const dx of [-radius, 0, radius]) for (const angle of [-.25, 0, .25]) {
      tryPose(preferredX + dx, -water.r * .55, firmYaw + angle, -.08, 1.3, limitTurn * .72)
    }
  }
  if (gentleBend && slot === 0) {
    // Keep a single gentle contour in elevation and in plan. With the entire
    // bend in elevation a top view sees two lit domes joined by a straight bar.
    for (const roll of [-1.4, -1.12, 1.12, 1.4]) for (const yaw of [-.51, -.30, 0, .30, .51]) {
      for (const z of [-.30,-.52,-.68]) tryPose(water.x, z * bowlDepth(water), yaw, 0, roll, limitTurn)
    }
  }
  if (!floats && !firm && !gentleBend && slot === 0) {
    for (const shift of [0, .6, 1.2, 1.8, 2.4]) {
      tryPose(shift, -radius - .04, 0, 0, 0, limitTurn)
      tryPose(shift, -radius - .04, 0, -.08, .25, limitTurn * .8)
    }
  }
  if (floats && short && !blob) {
    // The shallow front row can fit two opposed ends. The back pair follows
    // the converging sidewalls, allowing another piece at the same draft.
    const side = slot % 2 ? 1 : -1, back = Math.floor(slot / 2) % 2
    for (const dx of [.0, .35, .7]) for (const y of [0, .2, .4]) {
      const x = side * (.25 * length + 1.7 * radius + dx)
      const z = -radius - .05 - back * radius * 2.8
      tryPose(x, z, side * (back ? .65 + y : y), 0, (back ? 1 : -1) * Math.PI / 2, limitTurn)
    }
  }
  // Include deliberate offset lanes, then fan the pieces into the remaining
  // space. Independent seeds for yaw, pitch and offsets avoid parallel stacks.
  for (let k = 0; k < 168; k++) {
    const lane = k < 48
    const x = lane ? preferredX * (1 - Math.floor(k / 16) * .5) :
      (unit(k * 43 + id * 47, seed) - .5) * 12
    const z = lane ? -radius - .06 - (k % 8) * room / 7 :
      -radius - .06 - unit(k * 29 + id * 23, seed) * room
    const yaw = lane ? (Math.floor(k / 8) % 2 ? .24 : 0) * Math.sign(preferredX) :
      (unit(k * 59 + id * 67, seed) - .5) * Math.PI
    const roll = floats ? (k % 3 === 0 ? -1 : 1) * Math.PI / 2 : slot ?
      (k % 2 ? 1 : -1) * (1.02 + .54 * unit(k * 79 + id, seed)) :
      (unit(k * 79 + id, seed) - .5) * (short ? 2.4 : 2.0)
    const pitch = floats ? 0 : (unit(k * 13 + id, seed) - .55) * (slot ? .36 : .68)
    const turn = limitTurn * (.44 + .55 * unit(k * 11 + id, seed))
    tryPose(x, z, yaw, pitch, roll, turn)
  }
  if (!floats && !blob && (!Number.isFinite(bestScore) || best.center.y + radius > 2.5)) {
    for (let i=0;i<780;i++) {
      const x = water.x + (unit(5*i+1,seed+id)-.5)*1.55*water.r
      const z = -bowlDepth(water)*(.17+.64*unit(5*i+2,seed+id))
      const angle = (unit(5*i+3,seed+id)-.5)*Math.PI
      const pitch = .75*(unit(5*i+4,seed+id)-.5)
      tryPose(x,z,angle,pitch,i%2 ? 1.45 : -1.45,limitTurn*.64)
    }
  }
  if (!Number.isFinite(bestScore)) {
    exactDraft = false
    stack = true
    const phase = unit(id + 501, seed) * Math.PI
    for (let i = 0; i < 640; i++) {
      const x = water.x + (unit(5*i+161,seed+id)-.5)*water.r*1.31
      const z = -bowlDepth(water)*(.17+.63*unit(5*i+197,seed+id))
      tryPose(x,z,phase + i * Math.PI * .618,
        floats ? 0 : .56 * Math.sin(i * 2.4), Math.PI / 2, limitTurn * .93)
    }
  }
  // Refine promising positions. A few centimetres of sidewall clearance can
  // determine whether a long piece sits in the water or balances above it.
  for (let pass = 0; pass < 4; pass++) {
    const step = 1.4 / (pass + 1)
    for (const sign of [-1, 1]) {
      tryPose(best.center.x + sign * step, best.center.z, bestYaw, bestPitch, bestRoll, best.turn)
      tryPose(best.center.x, best.center.z + sign * step, bestYaw, bestPitch, bestRoll, best.turn)
      tryPose(best.center.x, best.center.z, bestYaw + sign * .21 * step, bestPitch, bestRoll, best.turn)
      tryPose(best.center.x, best.center.z, bestYaw, bestPitch, bestRoll,
        T.MathUtils.clamp(best.turn + sign * .45 * step, .1 * limitTurn, limitTurn))
      if (!floats) {
        tryPose(best.center.x, best.center.z, bestYaw, bestPitch + sign * .16 * step, bestRoll, best.turn)
        tryPose(best.center.x, best.center.z, bestYaw, bestPitch, bestRoll + sign * .26 * step, best.turn)
      }
    }
  }
  // Relax the sampled axis as a single arc, then recheck every station.
  // A small turn change can put an end beyond a steep bowl shoulder.
  const projected = new Float64Array(intervals + 1)
  let previousTurn = best.turn, previousHeight = best.center.y
  for (let pass = 0; !floats && pass < 3; pass++) {
    let lift = -Infinity
    for (let i = 0; i <= intervals; i++) {
      const p = sample(best,i,points[i]!)
      const floor = support(p,radius,prior,rings)
      projected[i] = Math.max(p.y,floor)
      lift = Math.max(lift,floor-p.y)
    }
    if (!Number.isFinite(lift)) {
      best.turn = previousTurn
      best.center.y = previousHeight
      break
    }
    best.center.y += Math.max(0,lift)
    if (length > .001 && intervals >= 4 && pass < 2) {
      previousTurn = best.turn
      previousHeight = best.center.y
      const i = Math.floor(intervals / 2)
      const mid = .25 * (projected[i-1]! + 2*projected[i]! + projected[i+1]!)
      const sag = .5 * (projected[0]! + projected[intervals]!) - mid
      best.turn = T.MathUtils.clamp(.99*best.turn + .08*sag/length,.1*limitTurn,limitTurn)
    }
  }
  return finish()
}

export interface PieceDimensions {
  nominalRadius: number
  capReach: number
  axisLength: number
  finishedCapReach: number
  finishedRadius: number
  hullLength: number
}

export function pieceDimensions(body: Pick<StoolBody,'bristol'|'segments'|'attached'|'r'>, diameter: number, full: number, visible: number): PieceDimensions {
  const pellet = body.bristol === 1
  const r = diameter / 2
  const reach = (len: number) => pellet ? len / 2 : body.bristol === 5 ? .46 * len : Math.min(.50 * r, len * .48)
  const capReach = body.segments === 1 ? visible / 2 : reach(visible)
  const nominalRadius = body.bristol === 5 && body.attached
    ? r*Math.max(.0001,visible/Math.max(.0001,full))
    : body.attached && !pellet ? Math.min(r, Math.max(.0001, visible / 1.35)) : r
  return { nominalRadius, capReach, axisLength: pellet ? 0 : Math.max(0, visible - 2 * capReach),
    finishedCapReach: reach(full), finishedRadius: r, hullLength: Math.max(0, full - 2 * reach(full)) }

}

export function createBodyPlacement() {
  let deposits: Deposit[] = []
  let reserved: SurfacePose[] = [], reservedCount = -1
  let profile: readonly ProfileRing[] | undefined, seedKey: number | undefined, planKey: readonly VisualBody[] | undefined
  const controlled = new BodyArc(), end = new T.Vector3(), center = new T.Vector3(), scratch = new T.Vector3()
  const extensionPose = new BodyArc(), original = new T.Quaternion(), yaw = new T.Quaternion()
  const occupied: Obstacle[] = []
  const pivot = new T.Vector3(), probe = new T.Vector3(), zAxis = new T.Vector3(0,0,1)
  const releaseFrame = new T.Quaternion(), bestFrame = new T.Quaternion()
  let occupiedCount = 0
  const vertical = new T.Vector3(0,1,0)
  const reverse = new T.Quaternion().setFromAxisAngle(vertical, Math.PI)
  const releaseHeading = -.60
  function rest(slot: number, id: number, bristol: number, dimensions: PieceDimensions,
    seed: number, floats: boolean, rings: readonly ProfileRing[], groupPlan: readonly VisualBody[]) {
    if (profile !== rings || seedKey !== seed || planKey !== groupPlan) {
      deposits = []
      reserved = []
      reservedCount = -1
      profile = rings
      seedKey = seed
      planKey = groupPlan
    }
    const { finishedRadius, hullLength } = dimensions
    const r = finishedRadius * (bristol === 1 ? 1.08 : bristol === 4 ? 1.09 : bristol === 3 ? 1.15 : 1.22)
    let deposit = deposits[slot]
    if (!deposit || deposit.radius !== r || deposit.arc.length !== hullLength || deposit.id !== id || deposit.floats !== floats) {
      deposits.length = Math.min(slot, deposits.length)
      if (bristol === 1 && deposits.every(d => d.pellet)) {
        const arc = new BodyArc()
        orientation(arc, Math.PI*(unit(id+419,seed)-.5), 0, .7*(unit(id+613,seed)-.5))
        const direction = arc.tangent(.5,new T.Vector3())
        const pellet = settlePellet(arc.center,direction,finishedRadius,dimensions.finishedCapReach,
          floats,id,seed,rings,deposits.map(d => d.pellet!))
        return deposits[slot] = {id,arc,radius:r,points:[arc.center],floats,direction,pellet}
      }
      if (groupPlan.length >= 2 && groupPlan.length <= 6 && reservedCount !== groupPlan.length) {
        const footprints = groupPlan.map((p,slot) => {
          const dims = pieceDimensions(p.body, p.diameter, p.length, p.length)
          return { id: p.body.id, bristol: p.body.bristol, length: dims.hullLength, radius: dims.finishedRadius * (p.body.bristol === 2 ? 1.22 : p.body.bristol === 4 ? 1.09 : 1.15), draft: (p.floats ? -.30 : -1.08) * dims.finishedRadius, sinking: !p.floats,
            turnLimit: curvatureLimit(p.body.bristol, slot, p.body.id, seed, p.floats) }
        })
        reserved = surfaceLayout(rings, footprints, seed)
        reservedCount = groupPlan.length
      }
      deposit = pack(deposits, rings, r, hullLength, floats, seed, id, -.30 * finishedRadius,
        bristol, dimensions.finishedCapReach, !floats && groupPlan.length >= 3, reserved[slot])
      // Either endpoint can lead into an undirected landing footprint. Keep
      // the tail on the same side as the port throughout the fall.
      if (deposit.direction.x * .925 + deposit.direction.z * .38 < 0) {
        deposit.arc.frame.multiply(reverse)
        deposit.direction.negate()
        deposit.points.reverse()
      }
      deposits[slot] = deposit
    }
    return deposit
  }
  function landingApproach(deposit: Deposit, body: StoolBody, dimensions: PieceDimensions, slot: number,
    seed: number, rings: readonly ProfileRing[], portZ: number, portX: number, groupPlan: readonly VisualBody[]): Approach {
    if (deposit.approach?.x === portX && deposit.approach.z === portZ) return deposit.approach
    const best = { heading: releaseHeading, side: 0, shift: 0, x: portX, z: portZ }
    deposit.approach = best
    if (!slot || dimensions.hullLength < 2*deposit.radius) return best

    // Score the actual constrained flight, including its wall contacts. A
    // straight chord through an unconstrained landing pose misses the bounce
    // caused by one end crossing the sloped bowl shoulder.
    const full = {...dimensions, axisLength:dimensions.hullLength, nominalRadius:dimensions.finishedRadius,
      capReach:dimensions.finishedCapReach}
    const released = {...body, attached:false}
    const obstacles = deposits.slice(0,slot).map(d=>({
      points:d.points, radius:d.radius, minY:Math.min(...d.points.map(p=>p.y))-d.radius,
      maxY:Math.max(...d.points.map(p=>p.y))+d.radius,
    }))
    const candidate = {...best}
    const at = new T.Vector3(), dir = new T.Vector3()
    let bestScore = Infinity
    for (const heading of [-.64,-.48,-.85,-1.08,-.32]) for(const side of [0,-2,2,-4,4,-7,7])
      for(const shift of [0,-2,2,-4,4]) {
        Object.assign(candidate,{heading,side,shift})
        let score = .002*(side*side+shift*shift) + .03*(heading-releaseHeading)**2
        let lastY = Infinity
        for(let k=0;k<=16 && score<bestScore;k++) {
          const u = k/16
          const arc = place(released,full,slot,seed,deposit.floats,u,0,rings,portZ,portX,groupPlan,candidate,obstacles)
          const tip = arc.point(1,at).addScaledVector(arc.tangent(1,dir),full.capReach).y
          score += 40*Math.max(0,tip-lastY)**2
          lastY=tip
          for(let m=0;m<=8;m++) {
            arc.point(m/8,at)
            for(const other of obstacles) for(const q of other.points) {
              const dx=at.x-q.x, dz=at.z-q.z, dy=at.y-q.y
              // Perspective correction relative to the centre of the bowl in
              // the three-quarter view, whose working distance is about 85 cm.
              const depth=-.248*dx+.771*dy+.589*dz
              const sx=.925*dx+.380*dz + depth*(.925*q.x+.380*q.z)/85
              const sy=.293*dx+.637*dy-.713*dz + depth*(.293*q.x+.637*q.y-.713*q.z)/85
              const gap=deposit.radius+other.radius-Math.hypot(sx,sy)
              if(gap>0) score+=gap*gap
            }
          }
        }
        if(score<bestScore) {bestScore=score; Object.assign(best,candidate)}
      }
    return best
  }
  function place(body: StoolBody, dimensions: PieceDimensions, slot: number, seed: number,
    floats: boolean, settle: number, level: number, rings: readonly ProfileRing[], portZ: number, portX: number,
    groupPlan: readonly VisualBody[], trial?: Approach, obstacles: readonly Obstacle[] = occupied): BodyArc {
    const { nominalRadius, axisLength } = dimensions
    const deposit = rest(slot, body.id, body.bristol, dimensions, seed, floats, rings, groupPlan)
    const r = deposit.radius
    const seatY = rings.at(-1)!.y + SEAT_RISE
    const overlap = Math.min(.12 * nominalRadius, .055 * (axisLength + 2 * dimensions.capReach))
    const inset = Math.min(.52, nominalRadius*.31) + (body.bristol === 5 ? 0 :
      .96*(1-T.MathUtils.smoothstep(axisLength,1.2*nominalRadius,4*nominalRadius)))
    const freeHeight = Math.max(1, seatY - inset - level - 1.8*r)
    const visibleLength = axisLength + 2*dimensions.capReach
    const fraction = visibleLength / Math.max(.01,dimensions.hullLength+2*dimensions.finishedCapReach)
    const compact = body.bristol === 5
    const launchSlope = compact ? .993 : slot ? .47 : .69
    const slope = T.MathUtils.lerp(.96,launchSlope,T.MathUtils.smoothstep(fraction,.15,.86))
    const pitch = Math.asin(Math.min(slope,freeHeight / Math.max(.01,visibleLength)))
    const approach = trial ?? landingApproach(deposit,body,dimensions,slot,seed,rings,portZ,portX,groupPlan)
    extensionPose.length = controlled.length = axisLength
    extensionPose.turn = Math.min(.22+.12*unit(body.id+217,seed), axisLength / (8 * r))
    orientation(extensionPose, approach.heading, .3, pitch)
    extensionPose.center.set(0,0,0)
    extensionPose.point(1,end).addScaledVector(extensionPose.tangent(1,scratch), dimensions.capReach - overlap)
    // The pose at release is the final attached pose. The solver's last
    // segment may already be on the floor when several chains are grouped.
    // Use the aperture, release time and reserved landing instead.
    const outletZ = compact ? portZ + .55 : portZ + .30 - 1.15*Math.max(0,nominalRadius-1.4)
      - .20*T.MathUtils.smoothstep(nominalRadius,1.6,1.9)
    const shoulderLift = body.bristol === 4 ? .62*T.MathUtils.smoothstep(nominalRadius,1.5,2.15) : 0
    extensionPose.center.set(portX, seatY - inset + shoulderLift, outletZ).sub(end)
    deposit.arc.tangent(.5,scratch)
    const landingYaw = Math.atan2(scratch.z,scratch.x)
    const yawDifference = Math.atan2(Math.sin(landingYaw-approach.heading),Math.cos(landingYaw-approach.heading))
    const landingPitch = Math.asin(T.MathUtils.clamp(scratch.y,-1,1))
    const landingBend = bend.set(0,1,0).applyQuaternion(deposit.arc.frame)
    const landingRoll = Math.atan2(-Math.sin(landingYaw)*landingBend.x + Math.cos(landingYaw)*landingBend.z,
      landingBend.y/Math.max(.01, Math.cos(landingPitch)))
    const bank = settle * (2-settle)
    controlled.turn = Math.min(T.MathUtils.lerp(extensionPose.turn,deposit.arc.turn,settle),axisLength/(6.3*r))
    orientation(controlled,approach.heading + yawDifference*settle, T.MathUtils.lerp(.3,landingRoll,bank),
      T.MathUtils.lerp(pitch,landingPitch,bank))
    const travel = 1-(1-settle)**2.7
    const fall = settle*(.18+.82*settle)
    center.copy(deposit.arc.center)
    if (floats) center.y += level
    controlled.center.copy(extensionPose.center).lerp(center, travel)
    controlled.center.x += approach.side * Math.sin(Math.PI*settle)
    controlled.center.z += approach.shift * Math.sin(Math.PI*settle)
    controlled.center.y = T.MathUtils.lerp(extensionPose.center.y, center.y, fall)
    if (settle === 1) controlled.frame.copy(deposit.arc.frame)
    if (!body.attached && settle < 1 && settle > .05) {
      // Contact changes the pose of the whole arc. It cannot introduce a joint
      // or alter its length, even during the first frame of impact.
      function footprint(u: number) {
        const p = controlled.point(u,end)
        const capExtension = Math.max(0,dimensions.capReach - r)
        if (capExtension > 0 && (u === 0 || u === 1)) {
          p.addScaledVector(controlled.tangent(u,scratch), u === 0 ? -capExtension : capExtension)
        }
        return p
      }
      const rim = rings.at(-1)!, ratio = bowlDepth(rim)/rim.r
      const usable = .985*rim.r - r*Math.max(1,1/ratio)
      original.copy(controlled.frame)
      let low = 0, high = 0
      function fitDepth(angle: number) {
        controlled.frame.copy(original).premultiply(yaw.setFromAxisAngle(vertical,angle))
        low = -Infinity; high = Infinity
        for (let i = 0; i <= 12; i++) {
          const p = footprint(i/12), dx = p.x-rim.x
          const rear = -ratio*Math.sqrt(Math.max(0,usable*usable - dx*dx))
          low = Math.max(low,rear - p.z)
          high = Math.min(high,-r-.104-p.z)
        }
        return low <= high
      }
      if (!fitDepth(0)) {
        // A turning airborne arc can span more depth than the opened section.
        // Yaw it just far enough to clear both walls before lowering it.
        const t = controlled.tangent(.5,scratch)
        let heading = Math.atan2(t.z,t.x)
        if (Math.abs(heading) > Math.PI/2) heading -= Math.sign(heading)*Math.PI
        let lo = 0, hi = 1
        for (let k = 0; k < 10; k++) {
          const mid = .5*(lo+hi)
          if (fitDepth(heading*mid)) hi = mid
          else lo = mid
        }
        fitDepth(heading*hi)
      }
      controlled.center.z += Math.min(high,Math.max(low,0))
      let lift = 0
      for (let i = 0; i <= 8; i++) {
        const p = footprint(i / 8)
        if (p.y < seatY - SEAT_RISE - r) {
          const floor = wallHeight(rings, p, r)
          if (Number.isFinite(floor)) lift = Math.max(lift, floor - p.y)
        }
      }
      controlled.center.y += lift
    }
    const obstacleCount = trial ? obstacles.length : occupiedCount
    if (settle < 1 && obstacleCount) {
      // Test the current snapshot's landed and moving capsules. A hanging
      // piece pivots at its seat. After release its rigid arc can ride over a
      // neighbour until the reserved landing footprint clears it.
      function liftToClear() {
        let lift = 0
        for (let k = 0; k <= 12; k++) {
          controlled.point(k / 12, probe)
          for (let j = 0; j < obstacleCount; j++) {
            const other = obstacles[j]!
            const gap = r + other.radius
            if (probe.y - r >= other.maxY || probe.y + r < other.minY) continue
            for (const q of other.points) {
              const dy = probe.y - q.y, dx = probe.x - q.x, dz = probe.z - q.z
              const vertical2 = gap * gap - dx * dx - dz * dz
              if (vertical2 > dy * dy) lift = Math.max(lift, Math.sqrt(vertical2) - dy)
            }
          }
        }
        return lift
      }
      let lift = liftToClear()
      if (body.attached && lift > .001) {
        releaseFrame.copy(controlled.frame)
        bestFrame.copy(controlled.frame)
        controlled.point(1,pivot).addScaledVector(controlled.tangent(1,scratch),dimensions.capReach - overlap)
        function anchor() {
          controlled.center.set(0,0,0)
          controlled.point(1,end).addScaledVector(controlled.tangent(1,scratch),dimensions.capReach-overlap)
          controlled.center.copy(pivot).sub(end)
        }
        for (let step = 1; lift > .001 && step <= 10; step++) for (const sign of [-1,1]) {
          for (const swing of [zAxis, vertical]) {
            controlled.frame.copy(releaseFrame).premultiply(yaw.setFromAxisAngle(swing,sign * .11 * step))
            anchor()
            const clearance = liftToClear()
            if (clearance < lift) { lift = clearance; bestFrame.copy(controlled.frame) }
          }
        }
        controlled.frame.copy(bestFrame)
        anchor()
      } else {
        // Clearing one lower support can put a falling piece into a higher
        // support that was previously outside the probe's vertical interval.
        for (let pass = 0; lift > .0001 && pass <= obstacleCount; pass++) {
          controlled.center.y += lift
          lift = liftToClear()
        }
      }
    }
    if (trial) return controlled
    const entry = occupied[occupiedCount] ?? (occupied[occupiedCount] = {
      radius: 0, minY: 0, maxY: 0, points: Array.from({ length: 17 }, () => new T.Vector3()),
    })
    entry.radius = r
    entry.minY = Infinity
    entry.maxY = -Infinity
    for (let k = 0; k < entry.points.length; k++) {
      const point = controlled.point(k / (entry.points.length - 1), entry.points[k]!)
      entry.minY = Math.min(entry.minY, point.y-r)
      entry.maxY = Math.max(entry.maxY, point.y+r)
    }
    occupiedCount++
    return controlled
  }
  return { place, rest, begin() { occupiedCount = 0 } }
}
