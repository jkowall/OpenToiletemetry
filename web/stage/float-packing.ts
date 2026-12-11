import { wallHeight } from './contact.ts'
import { noise01 } from './visual-pieces.ts'
import { bowlDepth, bowlPower, ringAt, type ProfileRing } from './profile.ts'

export interface SurfacePose {
  x: number
  z: number
  yaw: number
  pitch?: number
  turn: number
  lift: number
  floor: number
  fixed?: boolean
}

/** Erode every submerged latitude of the tube against the convex basin. The
 * support of a superellipse in a direction is the dual norm of that direction.
 * This gives actual normal clearance even at the broader lateral shoulders. */
function draftBoundary(rings: readonly ProfileRing[], r: number, draft: number) {
  const planes = [{ x: 0, z: 1, limit: -r - .104 }]
  const latitudes = [-1, -.98, -.92, -.83, -.72, -.58, -.43, -.26, 0].map(h => {
    const ring = ringAt(rings, draft + h * r, { x: 0, y: 0, r: 0 })
    const power = bowlPower(ring)
    return { x: ring.x, width: ring.r, depth: bowlDepth(ring), dual: power / (power - 1),
      margin: r * Math.sqrt(1 - h * h) }
  })
  for (let i = 0; i <= 48; i++) {
    const angle = Math.PI * i / 48, x = Math.cos(angle), z = -Math.sin(angle)
    let limit = Infinity
    for (const shell of latitudes) {
      const reach = (Math.abs(shell.width * x) ** shell.dual + Math.abs(shell.depth * z) ** shell.dual) ** (1 / shell.dual)
      limit = Math.min(limit, x * shell.x + .991 * reach - shell.margin)
    }
    planes.push({ x, z, limit })
  }
  return planes
}

/** Reserve a group of fixed-length arcs at the water surface before the first
 * piece arrives. Contact forces can only translate or rotate an entire arc, or
 * vary its uniform turn. They have no independent vertices to kink or pinch. */
interface Footprint { id: number; bristol: number; length: number; radius: number; draft: number; turnLimit: number; sinking?: boolean }
function solveSurface(rings: readonly ProfileRing[], pieces: readonly Footprint[], seed: number) {
  const { length, radius: r, draft } = pieces[0]!
  const water = ringAt(rings, draft, { x: 0, y: 0, r: 0 })
  const maxTurns = pieces.map(p => Math.min(p.turnLimit, p.length / (5.1 * p.radius)))
  const rows = pieces.length
  const intervals = Math.max(10, Math.ceil(length / (.72 * r)))
  const planes = pieces.map(p => draftBoundary(rings, p.radius, p.draft))
  const poses: SurfacePose[] = []
  const points = Array.from({ length: rows }, () => Array.from({ length: intervals + 1 }, () =>
    ({ x: 0, z: 0, yawX: 0, yawZ: 0, turnX: 0, turnZ: 0, fx: 0, fz: 0 })))
  for (let i = 0; i < rows; i++) {
    // Separate roughly by footprint before relaxation. Each ID owns its
    // heading, bend and centre offset, even with only two pieces on the water.
    const id = pieces[i]!.id
    const side = i % 2 ? 1 : -1
    const depth = Math.floor(i / 2)
    const clusterX = [.17, -.52, -.21, .57]
    const clusterZ = [.22, .44, .79, .64]
    const bearing = [.47, 1.09, -.57, -.02]
    const order = ((noise01(13,seed) < .5 ? -i : i) + Math.floor(noise01(331,seed)*4) + 4) % 4
    const two = rows === 2, flip = noise01(251,seed) > .5
    const z = -bowlDepth(water) * (rows === 4 ? clusterZ[order]! :
      two ? (i === Number(flip) ? .27 : .72) : .27 + .45 * depth)
    const x = water.x + water.r * (rows === 4 ? clusterX[order]! + .21 * (noise01(id+19,seed)-.5) :
      side * ((two ? .09 : .43) + .14 * noise01(id+19,seed)))
    const angle = rows === 4 ? bearing[order]! + .54 * (noise01(id+71,seed)-.5)
      : side * ((two ? .21 : .65) + .19 * noise01(id+71,seed))
    const turn = maxTurns[i]! * (.40 + .44 * noise01(id + 137,seed)) * (noise01(id + 181,seed) < .5 ? -1 : 1)
    poses.push({ x, z: z + (noise01(id + 229,seed)-.5)*2*r, yaw: angle, turn, lift: 0, floor: Infinity })
  }
  const angularForce = new Float64Array(rows)
  const keys = ['x', 'z', 'yaw', 'turn'] as const
  const rates = [.075, .075, .009, .027]
  const mean = new Float64Array(4 * rows), variance = new Float64Array(4 * rows)
  const gradient = new Float64Array(4 * rows)
  for (let pass = 0; pass < 350; pass++) {
    let worst = 0
    angularForce.fill(0)
    for (let i = 0; i < rows; i++) {
      const pose = poses[i]!, co = Math.cos(pose.yaw), si = Math.sin(pose.yaw), length = pieces[i]!.length
      const turn = Math.abs(pose.turn) < .00001 ? .00001 : pose.turn
      for (let j = 0; j <= intervals; j++) {
        const p = points[i]![j]!, u = j / intervals - .5, a = turn * u
        const x = length * Math.sin(a) / turn, z = length * 2 * Math.sin(a / 2) ** 2 / turn
        const tx = (length * u * Math.cos(a) - x) / turn, tz = (length * u * Math.sin(a) - z) / turn
        p.x = pose.x + co * x - si * z
        p.z = pose.z + si * x + co * z
        p.yawX = -(p.z - pose.z)
        p.yawZ = p.x - pose.x
        p.turnX = co * tx - si * tz
        p.turnZ = si * tx + co * tz
        p.fx = 0
        p.fz = 0
        for (const plane of planes[i]!) {
          const d = p.x * plane.x + p.z * plane.z - plane.limit
          if (d <= 0) continue
          // Give the wall enough weight for even a single tip contact to act.
          const force = 10 * d
          p.fx += force * plane.x
          p.fz += force * plane.z
          worst = Math.max(worst, d)
        }
      }
    }
    for (let i = 0; i < rows; i++) for (let k = 0; k < i; k++) {
      const gap = .96 * (pieces[i]!.radius + pieces[k]!.radius) + .035
      let near = false
      for (const a of points[i]!) for (const b of points[k]!) {
        const dx = a.x - b.x, dz = a.z - b.z, d2 = dx * dx + dz * dz
        if (d2 < (gap * 1.90) ** 2) near = true
        if (d2 >= gap * gap) continue
        const distance = Math.sqrt(Math.max(.000001, d2)), overlap = gap - distance
        const force = overlap / distance
        a.fx -= force * dx
        a.fz -= force * dz
        b.fx += force * dx
        b.fz += force * dz
        worst = Math.max(worst, overlap)
      }
      if (near || pieces.length === 2) {
        const delta = poses[i]!.yaw - poses[k]!.yaw
        const folded = Math.atan2(Math.sin(2*delta), Math.cos(2*delta)) / 2
        const angle = Math.abs(folded)
        const sign = Math.sign(folded) || 1
        const minimum = .47
        const error = angle < minimum ? angle - minimum : angle > 1.09 ? angle - 1.09 : 0
        angularForce[i] = angularForce[i]! + sign * error * 52
        angularForce[k] = angularForce[k]! - sign * error * 52
        worst = Math.max(worst, Math.abs(error))
      }
    }
    if (worst < .008) {
      for (const pose of poses) pose.floor = 0
      return poses
    }
    if (pass === 349) break
    const step = pass < 65 ? 1 : pass < 160 ? .70 : pass < 275 ? .48 : .20
    for (let i = 0; i < rows; i++) {
      const index = i * 4, pose = poses[i]!
      let dx = 0, dz = 0, dyaw = 0, dturn = 0
      for (const p of points[i]!) {
        dx += p.fx
        dz += p.fz
        dyaw += p.fx * p.yawX + p.fz * p.yawZ
        dturn += p.fx * p.turnX + p.fz * p.turnZ
      }
      gradient[index] = dx
      gradient[index + 1] = dz
      gradient[index + 2] = dyaw + angularForce[i]!
      gradient[index + 3] = dturn
      for (let k = 0; k < 4; k++) {
        const j = index + k, g = gradient[j]!
        mean[j] = .87 * mean[j]! + .13 * g
        variance[j] = .97 * variance[j]! + .03 * g * g
        pose[keys[k]!] -= rates[k]! * step * mean[j]! / (Math.sqrt(variance[j]!) + .0001)
      }
      pose.turn = Math.max(-maxTurns[i]!, Math.min(maxTurns[i]!, pose.turn))
    }
  }
  // Read the actual lower limit for each footprint back from the same wet
  // cross sections. A circle-in-superellipse radial estimate can overcharge
  // a lateral shoulder by more than one whole draft.
  for (let level = -15; level <= 45; level++) {
    const y = r * level / 15
    for (let i = 0; i < rows; i++) {
      const pose = poses[i]!
      if (Number.isFinite(pose.floor)) continue
      const boundary = draftBoundary(rings, pieces[i]!.radius, pieces[i]!.draft + y)
      const inside = points[i]!.every(p => boundary.every(n => p.x * n.x + p.z * n.z <= n.limit + .012))
      if (inside) pose.floor = y
    }
    if (poses.every(p => Number.isFinite(p.floor))) break
  }
  // A little immersion can absorb the last fraction of a radius between wet
  // neighbours. Distribute it above and below the draft instead of creating
  // an ever-higher stack in release order.
  const gaps: { low: SurfacePose
  high: SurfacePose
  distance: number }[] = []
  for (let i = 0; i < rows; i++) for (let k = 0; k < i; k++) {
    let closest = Infinity
    for (const a of points[i]!) for (const b of points[k]!) closest = Math.min(closest, (a.x - b.x) ** 2 + (a.z - b.z) ** 2)
    const gap = (.945 * (pieces[i]!.radius + pieces[k]!.radius)) ** 2 - closest
    if (gap <= 0) continue
    const below = i % 4 < 2
    gaps.push({ low: poses[below ? i : k]!, high: poses[below ? k : i]!, distance: Math.sqrt(gap) })
  }
  for (let pass = 0; pass < 16; pass++) {
    for (const p of poses) if (Number.isFinite(p.floor)) p.lift = Math.max(p.floor, p.lift)
    for (const { low, high, distance } of gaps) {
      const needed = Math.max(0, distance + low.lift - high.lift)
      const down = Math.min(needed / 2, Math.max(0, low.lift - low.floor))
      low.lift -= down
      high.lift += needed - down
    }
  }
  return poses
}

/** Search at the actual draft first. Reserving the longest footprints first
 * avoids the final piece being forced above the water by earlier arrivals. */
function flatArrangement(rings: readonly ProfileRing[], pieces: readonly Footprint[], seed: number, roomy: boolean) {
  if (pieces.length > 6) return
  const order = pieces.map((_, index) => index).sort((a, b) =>
    pieces[b]!.length * pieces[b]!.radius - pieces[a]!.length * pieces[a]!.radius)
  const water = ringAt(rings, 0, {x: 0, y: 0, r: 0})
  const depth = bowlDepth(water)
  const tiltOnFloor = pieces.length === 2 && pieces.every(p => p.bristol === 2 && p.sinking)
  const candidates = pieces.map((piece, index) => {
    const planes = draftBoundary(rings, piece.radius, piece.draft)
    const result: {pose: SurfacePose; points: {x: number; y: number; z: number}[]; section: number; hero: number; cost: number}[] = []
    const samples = tiltOnFloor ? 12000 : pieces.length === 2 ? 4200 : 2400
    for (let k = 0; k < samples; k++) {
      const seedForPiece = seed + piece.id
      const x = water.x + water.r * (tiltOnFloor ? .72 : 1) * (2 * noise01(7*k + 1, seedForPiece) - 1)
      const depthFraction = noise01(7*k + 2, seedForPiece)
      const z = -depth * (tiltOnFloor ? .1 + .67*depthFraction : depthFraction)
      const yaw = Math.PI * (noise01(7*k + 3, seedForPiece) - .5)
      const co = Math.cos(yaw), si = Math.sin(yaw)
      // Reserve a broadside component in Section and Hero respectively.
      if (roomy && (Math.abs(co) < .31 || Math.abs(.925*co + .38*si) < .32)) continue
      const turn = piece.turnLimit * (.36 + .6 * noise01(7*k + 4, seedForPiece)) * (k % 2 ? 1 : -1)
      if (Math.abs(si) < .26 && (-(rings[0]!.x-x)*si - z*co) * turn > 0) continue
      const pitch = tiltOnFloor ? .76*(noise01(7*k+5,seedForPiece)-.5) : 0
      const tilt = Math.cos(pitch), rise = Math.sin(pitch)
      const section = Math.atan2(.992*rise-.130*si*tilt,co*tilt)
      const hero = Math.atan2(.293*co*tilt+.637*rise-.713*si*tilt,(.925*co+.38*si)*tilt)
      const pose = {x, z, yaw, pitch, turn, floor: 0, lift: 0, fixed: true}
      const points = []
      for (let j = 0; j <= 12; j++) {
        const angle = (j / 12 - .5) * turn
        const along = piece.length * Math.sin(angle) / turn
        const side = 2 * piece.length * Math.sin(angle / 2)**2 / turn
        points.push({x: x + along*co*tilt - side*si, y: along*rise, z: z + along*si*tilt + side*co})
      }
      if (tiltOnFloor ? points.some(p => p.z > -piece.radius-.104) :
        !points.every(p => planes.every(n => p.x*n.x + p.z*n.z <= n.limit-.02))) continue
      if (piece.sinking) pose.floor = Math.max(...points.map(p => wallHeight(rings, p, piece.radius)-p.y))
      const upper = pose.floor + piece.radius + Math.abs(rise)*piece.length/2
      if (tiltOnFloor && upper > 1.25*piece.radius) continue
      // Sinkers collect on the descent to the sump. Floaters share a drift
      // direction, with stagger and individual bearings chosen below.
      const dx = rings[0]!.x - x, dz = -z
      const miss = piece.sinking ? (dx*si-dz*co)**2 / (dx*dx+dz*dz+.01) : si*si
      const basinCost = piece.sinking ? .22 * pose.floor + .20 * Math.hypot(dx,dz) : 0
      // Fill the front and left first. The aperture is at the rear right.
      // A later body then has a clear path to its reserved footprint.
      const downrange = (z / depth + 1) - .29*(x-water.x)/water.r
      const desired = .85 - .71*index/Math.max(1,pieces.length-1)
      const cost = 12 * Math.max(0, pose.floor-piece.draft) + basinCost + .82 * miss + 7*(downrange-desired)**2
      result.push({pose, points, section, hero, cost})
    }
    return result.sort((a, b) => a.cost - b.cost)
  })
  type Candidate = (typeof candidates)[number][number]
  const chosen: {index: number; candidate: Candidate}[] = []
  let visits = 0
  function place(slot: number): boolean {
    if (slot === order.length) return true
    const index = order[slot]!, piece = pieces[index]!
    let tried = 0
    for (const candidate of candidates[index]!) {
      if (++visits > 450000) return false
      const { pose, points } = candidate
      const closeAngles: number[] = []
      const si = Math.sin(pose.yaw), co = Math.cos(pose.yaw)
      let valid = true, left = false, right = false
      for (const previous of chosen) {
        const other = previous.candidate
        const sum = piece.radius + pieces[previous.index]!.radius
        if (tiltOnFloor && (Math.abs(Math.sin(candidate.section-other.section)) < .32 ||
          Math.abs(Math.sin(candidate.hero-other.hero)) < .32)) { valid=false; break }
        const downrange = (pose.z-other.pose.z) - .36*(pose.x-other.pose.x)
        const margin = pieces.length === 2 ? sum*.6 : -.4*sum
        if ((roomy || pieces.length === 2) && Math.sign(previous.index-index)*downrange < margin) { valid = false; break }
        if (pieces.length === 2) {
          const stagger = Math.abs((pose.x-other.pose.x)*co + (pose.z-other.pose.z)*si)
          if (!tiltOnFloor && stagger < .27*Math.min(piece.length,pieces[previous.index]!.length)) { valid = false; break }
          const ends = [points[0]!,points.at(-1)!], otherEnds = [other.points[0]!,other.points.at(-1)!]
          if (ends.some(p=>otherEnds.some(q=>Math.hypot(p.x-q.x,p.z-q.z) < 1.65*sum))) { valid = false; break }
        }
        const cosine = Math.abs(Math.cos(pose.yaw - other.pose.yaw))
        const badBearing = cosine > .90 || cosine < .43
        if (cosine > .946 || pieces.length === 2 && badBearing) { valid = false; break }
        const near = Math.hypot(pose.x-other.pose.x,pose.z-other.pose.z) <
          Math.max(piece.length,pieces[previous.index]!.length) + sum
        if (near && cosine < .27) { valid = false; break }
        const concaveSide = (other.pose.z-pose.z)*co - (other.pose.x-pose.x)*si
        if (Math.abs(si) < .26 && pose.turn > .16 && concaveSide*pose.turn > 0) { valid = false; break }
        const minDistance = (badBearing ? 1.91 : .981) * sum
        if (cosine > .938) closeAngles.push(other.pose.yaw)
        const dy = (pieces[previous.index]!.sinking ? other.pose.floor : pieces[previous.index]!.draft)
          - (piece.sinking ? pose.floor : piece.draft)
        for (let j = 0; j < other.points.length && valid; j++) {
          const p = other.points[j]!, tip = j === 0 || j === other.points.length-1
          for (const q of points) {
            const dx = p.x-q.x, dz = p.z-q.z, squared = dx*dx + dz*dz
            if (squared < minDistance*minDistance) { valid = false; break }
            // Check the reserved swept radii in the three-quarter view as well
            // as Top. A gap in plan can disappear at differing support heights.
            const sx = .925*dx + .38*dz, sy = .293*dx + .637*(dy+p.y-q.y) - .713*dz
            if (sx*sx + sy*sy < (roomy ? .98 : .60) * sum*sum) { valid = false; break }
            if (roomy && tip && (q === points[0] || q === points.at(-1)) &&
              Math.min(squared, sx*sx + sy*sy) < 2.25*sum*sum) { valid = false; break }
            if (tip && squared < 1.04*sum*sum) {
              const side = co*dz - si*dx
              left ||= side < 0
              right ||= side >= 0
            }
          }
        }
        if (!valid || left && right) { valid = false; break }
      }
      if (!valid || closeAngles.some((a, i) =>
        closeAngles.slice(0, i).some(b => Math.abs(Math.cos(a-b)) > .938))) continue
      chosen.push({index, candidate})
      if (place(slot + 1)) return true
      chosen.pop()
      if (++tried >= 14 && slot > 0) break
    }
    return false
  }
  if (place(0)) {
    const result: SurfacePose[] = []
    for (const {index, candidate} of chosen) result[index] = candidate.pose
    return result
  }
}

/** Resolve the occasional jam between converging shoulders using alternate
 * seeded starting poses. Retain the closest simultaneous water-surface fit. */
export function surfaceLayout(rings: readonly ProfileRing[], pieces: readonly Footprint[], seed: number) {
  for (let attempt=0; attempt<6; attempt++) {
    const flat = flatArrangement(rings,pieces,seed ^ Math.imul(attempt,31337), attempt<3)
    if (flat) return flat
  }
  let best: SurfacePose[] = [], bestCost = Infinity
  for (let attempt = 0; attempt < 6; attempt++) {
    const poses = solveSurface(rings, pieces, seed ^ Math.imul(attempt, 91771))
    const draftError = poses.reduce((n, p) => n + Math.max(Math.abs(p.lift), Math.max(0,p.floor)), 0)
    // A checkerboard of nearly parallel sticks is a local contact minimum.
    // Prefer both a varied first pair and distinct headings around the group.
    const headings = poses.map(p => p.yaw)
    let parallel = headings.length >= 2 ? Math.max(0, .48 - Math.abs(Math.sin(headings[0]! - headings[1]!))) : 0
    for (let i = 0; i < headings.length; i++) for (let j = 0; j < i; j++) {
      parallel += .1 * Math.max(0, .20 - Math.abs(Math.sin(headings[i]! - headings[j]!)))
    }
    // End-to-end contacts make a square or chain. Prefer a shoulder beside
    // another shoulder, allowing a loose cluster with staggered ends.
    const ends = poses.map((p,i) => [-.5,.5].map(u => {
      const length = pieces[i]!.length
      const turn = Math.abs(p.turn) < .00001 ? .00001 : p.turn
      const x = length * Math.sin(u*turn) / turn, z = length * 2 * Math.sin(u*turn/2)**2 / turn
      return { x: p.x + x*Math.cos(p.yaw) - z*Math.sin(p.yaw), z: p.z + x*Math.sin(p.yaw) + z*Math.cos(p.yaw) }
    }))
    for (let i=0; i<ends.length; i++) for (let j=0; j<i; j++) {
      for (const a of ends[i]!) for (const b of ends[j]!) {
        parallel += .6 * Math.max(0, 2.7 - Math.hypot(a.x-b.x,a.z-b.z)/pieces[i]!.radius)
      }
    }
    const cost = 100 * draftError + parallel
    if (!best.length || cost < bestCost) { best = poses; bestCost = cost }
    if (draftError < .001 && cost < .4) break
  }
  return best
}
