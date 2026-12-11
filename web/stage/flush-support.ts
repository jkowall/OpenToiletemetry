import { Vector3, MathUtils } from 'three'
import { bowlRadius, ringAt, type ProfileRing } from './profile.ts'
import type { Surface } from './surface.ts'

// All support coordinates are in centimetres. Search scores combine squared
// distances and squared angle violations, so their relative weights matter.
const CONTACT_GRID_CM = 0.2
const SUBMERGED_MARGIN_CM = 0.2
const PROJECTED_CROSSING_PENALTY = 340
const HEADING_PENALTY = 3500
const UNSUPPORTED_EXPOSURE_PENALTY = 35000

interface Layer {
  min: Float32Array
  max: Float32Array
  cells: number[]
  points: Vector3[]
  radius: number
}

/** Resolve each waiting piece against the triangles of the pieces admitted
 * before it. A column stores both surfaces so a denser piece can pass below
 * a floater. The complete queue is rebuilt from the requested snapshot. */
export function createFlushSupport() {
  const pitch = CONTACT_GRID_CM,
    layers: Layer[] = []
  let size = 0,
    originX = 0,
    originZ = 0,
    count = 0
  let lastProfile: readonly ProfileRing[] | undefined,
    floor = new Float32Array()
  function begin(rings: readonly ProfileRing[]) {
    count = 0
    if (rings === lastProfile) return
    lastProfile = rings
    const rim = rings.at(-1)!
    size = Math.ceil((2 * (rim.r + 3)) / pitch)
    originX = rim.x - rim.r - 3
    originZ = -rim.r - 3
    layers.length = 0
    floor = new Float32Array(size * size)
    const wall = { ...rings[0]! }
    for (let row = 0; row < size; row++)
      for (let col = 0; col < size; col++) {
        const x = originX + col * pitch,
          z = originZ + row * pitch
        // A dry shoulder can narrow above the broad wet basin. Search the
        // measured intervals first, then bisect the first viable interval.
        let top = 0
        while (top < rings.length && bowlRadius(rings[top]!, x - rings[top]!.x, z) > rings[top]!.r - 0.025)
          top++
        if (top === rings.length) {
          floor[row * size + col] = Infinity
          continue
        }
        let lo = rings[Math.max(0, top - 1)]!.y,
          hi = rings[top]!.y
        for (let j = 0; j < 9; j++) {
          const y = (lo + hi) / 2
          ringAt(rings, y, wall)
          if (bowlRadius(wall, x - wall.x, z) <= wall.r - 0.025) hi = y
          else lo = y
        }
        floor[row * size + col] = hi
      }
  }
  function raster(surface: Surface, face: number, layer: Layer) {
    const xyz = surface.mesh.geometry.getAttribute('position'),
      ix = surface.mesh.geometry.index!
    for (const c of layer.cells) {
      layer.min[c] = Infinity
      layer.max[c] = -Infinity
    }
    layer.cells.length = 0
    for (let i = face; i < surface.indexCount; i += 3) {
      const a = ix.getX(i),
        b = ix.getX(i + 1),
        c = ix.getX(i + 2)
      const ax = xyz.getX(a),
        ay = xyz.getY(a),
        az = xyz.getZ(a)
      const x = (ax - originX) / pitch,
        z = (az - originZ) / pitch
      const bx = (xyz.getX(b) - ax) / pitch,
        bz = (xyz.getZ(b) - az) / pitch
      const cx = (xyz.getX(c) - ax) / pitch,
        cz = (xyz.getZ(c) - az) / pitch
      const inv = 1 / (bx * cz - cx * bz)
      if (!Number.isFinite(inv)) continue
      const x0 = Math.max(0, Math.ceil(x + Math.min(0, bx, cx))),
        x1 = Math.min(size - 1, Math.floor(x + Math.max(0, bx, cx)))
      const z0 = Math.max(0, Math.ceil(z + Math.min(0, bz, cz))),
        z1 = Math.min(size - 1, Math.floor(z + Math.max(0, bz, cz)))
      for (let row = z0; row <= z1; row++)
        for (let col = x0; col <= x1; col++) {
          const u = ((col - x) * cz - (row - z) * cx) * inv,
            v = (bx * (row - z) - bz * (col - x)) * inv
          if (u < 0 || v < 0 || u + v > 1) continue
          const h = ay + u * (xyz.getY(b) - ay) + v * (xyz.getY(c) - ay),
            cell = row * size + col
          if (layer.min[cell] === Infinity) layer.cells.push(cell)
          layer.min[cell] = Math.min(h, layer.min[cell]!)
          layer.max[cell] = Math.max(h, layer.max[cell]!)
        }
    }
  }
  function place(
    surface: Surface,
    vertex: number,
    face: number,
    level: number,
    rings: readonly ProfileRing[],
    waiting: boolean,
    axis: Vector3[],
    radius: number,
    floats: boolean,
    preferred: Vector3,
    direction: Vector3,
    following: boolean,
    permitSupport: boolean
  ) {
    const layer = (layers[count] ??= {
      min: new Float32Array(size * size).fill(Infinity),
      max: new Float32Array(size * size).fill(-Infinity),
      cells: [],
      points: axis.map(() => new Vector3()),
      radius
    })
    layer.radius = radius
    raster(surface, face, layer)
    const pivot = axis[Math.floor(axis.length / 2)]!,
      heading = axis.at(-1)!.clone().sub(axis[0]!).normalize()
    const xyz = surface.mesh.geometry.getAttribute('position'),
      normals = surface.mesh.geometry.getAttribute('normal')
    let top = -Infinity
    for (let i = vertex; i < surface.vertices; i++) top = Math.max(top, xyz.getY(i))
    const baseX = preferred.x - pivot.x,
      baseZ = preferred.z - pivot.z
    const baseYaw = Math.atan2(heading.z, heading.x) - Math.atan2(direction.z, direction.x)
    const turns = [0, 0.2, -0.2, 0.4, -0.4, 0.63, -0.63, 0.84, -0.84, 1.05, -1.05, 1.28, -1.28, 1.55]
    for (let m = 0; m < count; m++) {
      const p = layers[m]!.points,
        h = p.at(-1)!.clone().sub(p[0]!)
      const delta = Math.atan2(heading.z, heading.x) - Math.atan2(h.z, h.x)
      for (const deg of [-61, -45, -29, 29, 45, 61])
        turns.push(Math.atan(Math.tan(delta - baseYaw + MathUtils.degToRad(deg))))
    }
    let best = Infinity,
      bestDX = 0,
      bestDZ = 0,
      bestYaw = 0,
      bestY = 0,
      valid = false
    const forbidden = Array.from({ length: count }, () => [Infinity, -Infinity]),
      trial = axis.map(() => new Vector3())
    const xs = following ? [0, -0.18, 0.18, -0.36, 0.36] : [0, -2, 2, -4, 4, -6, 6, -9, 9]
    const zs = following ? xs : [0, -2, 2, -4, 4, -7, 7, -10, 10]
    const trialHeading = new Vector3(),
      neighborHeading = new Vector3(),
      wall = { ...rings[0]! }
    function placementCost(dx: number, dz: number, yaw: number) {
      return (
        (following ? 20 : 1.2) * ((dx - baseX) ** 2 + (dz - baseZ) ** 2) +
        (following ? 300 : 14) * Math.sin(yaw - baseYaw) ** 2
      )
    }
    function fit(dx: number, dz: number, yaw: number, stride: number) {
      const cs = Math.cos(yaw),
        sn = Math.sin(yaw)
      for (const interval of forbidden) {
        interval[0] = Infinity
        interval[1] = -Infinity
      }
      let minimum = -Infinity
      for (let j = 0; j < layer.cells.length; j += stride) {
        const c = layer.cells[j]!,
          x = originX + (c % size) * pitch - pivot.x,
          z = originZ + Math.floor(c / size) * pitch - pivot.z
        const outX = pivot.x + dx + x * cs + z * sn,
          outZ = pivot.z + dz + z * cs - x * sn
        if (outZ > 0.12) return
        const col = Math.round((outX - originX) / pitch),
          row = Math.round((outZ - originZ) / pitch)
        if (col < 0 || col >= size || row < 0 || row >= size) return
        const cell = row * size + col
        minimum = Math.max(minimum, floor[cell]! - layer.min[c]!)
        for (let m = 0; m < count; m++) {
          const other = layers[m]!,
            interval = forbidden[m]!
          if (other.min[cell] === Infinity) continue
          interval[0] = Math.min(interval[0]!, other.min[cell]! - layer.max[c]! - 0.12)
          interval[1] = Math.max(interval[1]!, other.max[cell]! - layer.min[c]! + 0.12)
        }
      }
      if (!Number.isFinite(minimum)) return
      const draft = Math.max(minimum, Math.min(0, level - top - SUBMERGED_MARGIN_CM))
      const desired = Math.max(
        minimum,
        Math.min(level - top - SUBMERGED_MARGIN_CM - 0.01, preferred.y - pivot.y)
      )
      const elevations = [desired, draft, minimum, ...forbidden.flat().filter(Number.isFinite)]
      trialHeading.set(heading.x * cs + heading.z * sn, heading.y, heading.z * cs - heading.x * sn)
      for (let j = 0; j < axis.length; j++) {
        const p = axis[j]!,
          x = p.x - pivot.x,
          z = p.z - pivot.z
        trial[j]!.set(pivot.x + dx + x * cs + z * sn, p.y, pivot.z + dz + z * cs - x * sn)
      }
      for (const dy of elevations) {
        if (dy < minimum - 0.0001 || forbidden.some(([lo, hi]) => dy > lo! + 0.001 && dy < hi! - 0.001))
          continue
        const exposure = Math.max(0, top + dy - level + SUBMERGED_MARGIN_CM - 0.02)
        const supported =
          floats && permitSupport && forbidden.some((interval) => Math.abs(interval[1]! - dy) < 0.01)
        let physical = exposure < 0.01 || supported
        let score =
          placementCost(dx, dz, yaw) +
          (following ? 18 : 0.16) * (pivot.y + dy - preferred.y) ** 2 +
          (supported ? 60 : UNSUPPORTED_EXPOSURE_PENALTY) * exposure ** 2
        if (score >= best) continue
        for (let m = 0; m < count; m++) {
          const other = layers[m]!,
            reach = 1.2 * (radius + other.radius) + 2 * Math.min(radius, other.radius) + 0.55
          let closest = Infinity,
            crossing = 0
          for (let j = 0; j < trial.length; j += 2)
            for (let k = 0; k < other.points.length; k += 2) {
              const p = trial[j]!,
                q = other.points[k]!
              const plan = (p.x - q.x) ** 2 + (p.z - q.z) ** 2
              closest = Math.min(closest, plan + (p.y + dy - q.y) ** 2)
              // Keep two visible interiors from crossing in the overhead view,
              // even when their different depths clear each other physically.
              if (
                j > 1 &&
                k > 1 &&
                j < trial.length - 2 &&
                k < other.points.length - 2 &&
                q.y > rings[0]!.y
              ) {
                const overlap = radius + other.radius + 0.2 - Math.sqrt(plan)
                crossing = Math.max(crossing, overlap)
              }
            }
          score += PROJECTED_CROSSING_PENALTY * crossing * crossing
          if (closest > reach * reach) continue
          neighborHeading.subVectors(other.points.at(-1)!, other.points[0]!).normalize()
          const horizontal =
            Math.hypot(trialHeading.x, trialHeading.z) * Math.hypot(neighborHeading.x, neighborHeading.z)
          const planar =
            Math.abs(trialHeading.x * neighborHeading.x + trialHeading.z * neighborHeading.z) /
            Math.max(0.001, horizontal)
          for (const cosine of [planar, Math.abs(trialHeading.dot(neighborHeading))]) {
            const angle = (Math.acos(Math.min(1, cosine)) * 180) / Math.PI
            physical &&= angle >= 25.5 && angle <= 64.5
            score +=
              HEADING_PENALTY *
              Math.max(0, (following ? 26.5 : 30) - angle, angle - (following ? 63.5 : 60)) ** 2
          }
        }
        if (score < best) {
          best = score
          bestDX = dx
          bestDZ = dz
          bestY = dy
          bestYaw = yaw
          valid = physical
        }
      }
    }
    if (waiting && layer.cells.length) {
      for (const dz of zs)
        for (const dx of xs)
          for (const yaw of following ? [0, -0.06, 0.06, -0.13, 0.13] : turns) {
            if (placementCost(baseX + dx, baseZ + dz, baseYaw + yaw) >= best) continue
            fit(baseX + dx, baseZ + dz, baseYaw + yaw, Math.max(1, Math.floor(layer.cells.length / 85)))
          }
      if (following && !valid) {
        for (const dz of [0, -0.65, 0.65, -1.35, 1.35, -2.5, 2.5])
          for (const dx of [0, -0.65, 0.65, -1.35, 1.35, -2.5, 2.5])
            for (const turn of turns) {
              if (placementCost(baseX + dx, baseZ + dz, baseYaw + turn) >= best) continue
              fit(baseX + dx, baseZ + dz, baseYaw + turn, Math.max(1, Math.floor(layer.cells.length / 160)))
            }
      }
      // Refine the same material-space landing lane at decreasing step
      // sizes. This reduces switching between coarse neighbouring poses.
      for (const delta of following ? [0.19, 0.1, 0.05] : [0.75, 0.38, 0.19]) {
        const fineX = bestDX,
          fineZ = bestDZ,
          fineYaw = bestYaw
        best = Infinity
        for (const dx of [fineX, fineX - delta, fineX + delta])
          for (const dz of [fineZ, fineZ - delta, fineZ + delta]) {
            for (const turn of [fineYaw, fineYaw - 0.08 * delta, fineYaw + 0.08 * delta]) fit(dx, dz, turn, 1)
          }
      }
    }
    const cs = Math.cos(bestYaw),
      sn = Math.sin(bestYaw)
    for (let i = vertex; i < surface.vertices; i++) {
      const x = xyz.getX(i) - pivot.x,
        z = xyz.getZ(i) - pivot.z
      xyz.setXYZ(
        i,
        pivot.x + bestDX + x * cs + z * sn,
        xyz.getY(i) + bestY,
        pivot.z + bestDZ + z * cs - x * sn
      )
      const nx = normals.getX(i),
        nz = normals.getZ(i)
      normals.setXYZ(i, nx * cs + nz * sn, normals.getY(i), nz * cs - nx * sn)
    }
    if (waiting) {
      // Re-evaluate the exact wall and layer footprint after the rigid move.
      // The coarse search only chose the neighbourhood of the settled pose.
      // A rigid footprint at the outer shoulder can straddle the last
      // supported column. Slide the entire solid inward before raising it.
      const room = Math.max(0, level - 0.04 - top - bestY)
      for (let pass = 0; pass < 4; pass++) {
        let dx = 0,
          dz = 0,
          worst = 0
        for (let i = vertex; i < surface.vertices; i++) {
          const x = xyz.getX(i),
            z = xyz.getZ(i)
          const r = ringAt(rings, xyz.getY(i) + room, wall)
          const radial = bowlRadius(r, x - r.x, z)
          if (radial <= r.r - 0.022) continue
          const f = (r.r - 0.022) / Math.max(0.001, radial) - 1
          const sx = (x - r.x) * f,
            sz = z * f,
            d = sx * sx + sz * sz
          if (d > worst) {
            worst = d
            dx = sx
            dz = sz
          }
        }
        if (worst < 0.00001) break
        for (let i = vertex; i < surface.vertices; i++)
          xyz.setXYZ(i, xyz.getX(i) + dx, xyz.getY(i), xyz.getZ(i) + dz)
        bestDX += dx
        bestDZ += dz
      }
      let raise = 0
      for (let i = vertex; i < surface.vertices; i++) {
        const x = xyz.getX(i),
          y = xyz.getY(i),
          z = xyz.getZ(i)
        ringAt(rings, y + raise, wall)
        if (bowlRadius(wall, x - wall.x, z) <= wall.r - 0.01) continue
        let lo = y + raise,
          hi = rings.at(-1)!.y
        // The first supported ledge may be wider than the shoulder above.
        const ledge = rings.find((r) => r.y >= lo && bowlRadius(r, x - r.x, z) <= r.r - 0.01)
        if (!ledge) continue
        hi = ledge.y
        for (let j = 0; j < 12; j++) {
          const mid = (lo + hi) / 2
          ringAt(rings, mid, wall)
          if (bowlRadius(wall, x - wall.x, z) <= wall.r - 0.01) hi = mid
          else lo = mid
        }
        raise = Math.max(raise, hi - y)
      }
      if (raise > 0) {
        for (let i = vertex; i < surface.vertices; i++) xyz.setY(i, xyz.getY(i) + raise)
        bestY += raise
      }
      raster(surface, face, layer)
      // A rotated triangle footprint can enter a different raster column
      // from its search sample. Resolve the exact vertical exclusion
      // intervals once more before this body supports the next one.
      const intervals: [number, number][] = []
      let bottom = -Infinity
      for (const c of layer.cells) bottom = Math.max(bottom, floor[c]! - layer.min[c]!)
      for (let k = 0; k < count; k++) {
        const lower = layers[k]!
        let lo = Infinity,
          hi = -Infinity
        for (const c of layer.cells) {
          if (lower.min[c] === Infinity) continue
          lo = Math.min(lo, lower.min[c]! - layer.max[c]! - 0.025)
          hi = Math.max(hi, lower.max[c]! - layer.min[c]! + 0.025)
        }
        if (lo < hi) intervals.push([lo, hi])
      }
      const candidates = [0, bottom, ...intervals.flat()]
      const usable = candidates.filter(
        (v) => v >= bottom - 0.035 && intervals.every(([lo, hi]) => v <= lo || v >= hi)
      )
      const adjustment = usable.reduce((best, v) => (Math.abs(v) < Math.abs(best) ? v : best), Infinity)
      if (Number.isFinite(adjustment) && Math.abs(adjustment) > 0.001) {
        for (let i = vertex; i < surface.vertices; i++) xyz.setY(i, xyz.getY(i) + adjustment)
        for (const c of layer.cells) {
          layer.min[c]! += adjustment
          layer.max[c]! += adjustment
        }
        bestY += adjustment
      }
    }
    for (let i = 0; i < axis.length; i++) {
      const p = axis[i]!,
        x = p.x - pivot.x,
        z = p.z - pivot.z
      layer.points[i]!.set(
        pivot.x + bestDX + x * cs + z * sn,
        p.y + bestY,
        pivot.z + bestDZ + z * cs - x * sn
      )
    }
    count++
    return layer.points
  }
  return { begin, place }
}
