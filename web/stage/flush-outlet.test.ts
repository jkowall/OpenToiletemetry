import { readFileSync } from 'node:fs'
import {
  type BufferAttribute,
  Box3,
  Ray,
  Triangle,
  type Mesh,
  MeshStandardMaterial,
  ShaderLib,
  PerspectiveCamera,
  Vector3,
  type Vector4,
  type WebGLRenderer
} from 'three'
import { expect, it } from 'vitest'
import type { DerivedDataset } from '../../src/contracts/derived.ts'
import { flushWindowTicks } from '../../src/script/tail.ts'
import { createKinematicSolver } from '../../src/sim/index.ts'
import { compileForDataset } from '#source/ui-core/replay/compile.ts'
import { createMatter } from './matter.ts'
import { trapPassage } from './passage.ts'
import { bowlProfile, bowlRadius, ringAt } from './profile.ts'
import { createBodyPlacement, pieceDimensions } from './spine.ts'
import { cameraForScene, placeCamera } from './camera.ts'
import { Surface } from './surface.ts'
import { createFormedWriter } from './stool-shape.ts'
import { visualPieces } from './visual-pieces.ts'

const data = JSON.parse(
  readFileSync(new URL('../../fixtures/demo/derived.json', import.meta.url), 'utf8')
) as DerivedDataset
function setup(prefix: string) {
  const visit = data.sessions.find((session) => session.id.startsWith('SE-' + prefix))!
  const compiled = compileForDataset(visit, data)
  if (!compiled.ok) throw Error(compiled.error)
  const script = compiled.script,
    solver = createKinematicSolver(),
    matter = createMatter()
  solver.reset(script)
  return { script, solver, matter }
}

it('carries the B3 section across the waterline, over the weir and down to the flange', () => {
  const { script, solver, matter } = setup('2cad6bce')
  try {
    const rings = bowlProfile(solver.geometry),
      passage = trapPassage(rings[0]!)
    const crest = passage.rings[passage.weir]!,
      outlet = passage.rings.at(-1)!
    const { startTick } = flushWindowTicks(script)
    const mesh = matter.group.getObjectByName('Stool bodies') as Mesh
    const checkpoints = [crest, { x: outlet.x, y: (crest.y + outlet.y) / 2 }, outlet]
    const seen: number[] = []
    // Capture speed is a property of the intake. Inspect the actual mesh at
    // 25 ms intervals for an ordered crest, discharge leg and flange exit.
    for (let tick = 3; tick <= 300 && seen.length < checkpoints.length; tick += 3) {
      while (solver.snapshot().tick < startTick + tick) solver.step()
      const snap = solver.snapshot(),
        target = checkpoints[seen.length]!
      matter.update(snap, script, solver.geometry, 'high', false, 1, rings)
      const xyz = mesh.geometry.getAttribute('position'),
        faces = mesh.geometry.index!
      for (let i = 0; i < mesh.geometry.drawRange.count; i += 3) {
        const vertex = faces.getX(i),
          x = xyz.getX(vertex),
          y = xyz.getY(vertex),
          z = xyz.getZ(vertex)
        if (z > 0 || y < outlet.y || (!seen.length && y <= snap.bowl.waterLevel + 0.1)) continue
        if (Math.hypot(x - target.x, y - target.y, z) < 0.94 * outlet.r) {
          seen.push(tick)
          break
        }
      }
    }
    expect(seen).toHaveLength(3)
    expect(seen[2]! - seen[0]!).toBeLessThan(60)

    // Both the guide and the clipping volume used to stop at the crest.
    const material = mesh.material as MeshStandardMaterial
    const shader = { ...ShaderLib.standard, uniforms: { ...ShaderLib.standard.uniforms } }
    material.onBeforeCompile(shader as Parameters<typeof material.onBeforeCompile>[0], {} as WebGLRenderer)
    const clipPassage = shader.uniforms.uFlushPipe!.value as Vector4[]
    expect(clipPassage.at(-1)!.toArray()).toEqual([outlet.x, outlet.y, outlet.r, outlet.depth])
  } finally {
    matter.dispose()
  }
})

const flushTicks = Array.from({ length: 289 }, (_, i) => (i + 12) / 120)
it.each([
  ['1b0a5df5', [0.6, 0.825]],
  ['08ebde3a', flushTicks],
  ['46c980d7', flushTicks],
  ['2cad6bce', flushTicks],
  ['4c73cfdb', flushTicks],
  ['b21086de', flushTicks],
  ['e70bd75a', flushTicks],
  ['ebe92487', [0.475, 0.75, 1.1, 1.875, 1.95, 2.1]],
  ['332b4a29', [0.48, 0.825, 100 / 120, 0.94, 1.5]],
  ['060543bf', flushTicks],
  ['62ef3061', flushTicks]
] as const)(
  'keeps the actual %s surface inside the intake, weir and discharge leg',
  (id, times) => {
    const { script, solver, matter } = setup(id)
    try {
      const rings = bowlProfile(solver.geometry),
        drain = rings[0]!,
        wall = { ...drain }
      const path = trapPassage(drain).rings,
        floor = path.at(-1)!.y
      const mesh = matter.group.getObjectByName('Stool bodies') as Mesh
      const { startTick } = flushWindowTicks(script)
      const boreSegments = path.slice(1).map((b, i) => {
        const a = path[i]!,
          r = Math.max(a.r, b.r) + 1
        return {
          a,
          b,
          dx: b.x - a.x,
          dy: b.y - a.y,
          left: Math.min(a.x, b.x) - r,
          right: Math.max(a.x, b.x) + r,
          bottom: Math.min(a.y, b.y) - r,
          top: Math.max(a.y, b.y) + r
        }
      })
      let checks = 0,
        worst = -Infinity
      let worstFrame = 0
      const location = new Vector3()
      for (const time of times) {
        while (solver.snapshot().tick < startTick + Math.round(120 * time)) solver.step()
        matter.update(solver.snapshot(), script, solver.geometry, 'high', false, 1, rings)
        const xyz = mesh.geometry.getAttribute('position'),
          indices = mesh.geometry.index!
        let vertices = 0
        for (let i = 0; i < mesh.geometry.drawRange.count; i++)
          vertices = Math.max(vertices, indices.getX(i) + 1)
        for (let i = 0; i < vertices; i++) {
          const x = xyz.getX(i),
            y = xyz.getY(i),
            z = xyz.getZ(i)
          if (y < floor) continue
          let gap = Infinity
          if (y >= drain.y) {
            ringAt(rings, y, wall)
            gap = bowlRadius(wall, x - wall.x, z) - wall.r
            if (gap <= 0) continue
          }
          for (const { a, b, dx, dy, left, right, bottom, top } of boreSegments) {
            if (x < left || x > right || y < bottom || y > top) continue
            const t = Math.min(1, Math.max(0, ((x - a.x) * dx + (y - a.y) * dy) / (dx * dx + dy * dy)))
            const r = a.r + (b.r - a.r) * t,
              depth = a.depth + (b.depth - a.depth) * t
            gap = Math.min(gap, Math.hypot(x - a.x - t * dx, y - a.y - t * dy, z / depth) - r)
            if (gap <= 0) break
          }
          if (gap > worst) {
            worstFrame = time
            location.set(x, y, z)
          }
          worst = Math.max(worst, gap)
          checks++
        }
      }
      expect(checks).toBeGreaterThan(0)
      // The mixed pile's second sweep grazes the inlet at tick 72. Derive its
      // threshold from the smallest drawn radius in the group.
      const limit =
        id === '62ef3061'
          ? 0.15 * Math.min(...visualPieces(script).all.map((piece) => piece.diameter / 2))
          : 0.13
      expect(worst, `wall intrusion at flush +${worstFrame} s, at ${location.toArray()}`).toBeLessThan(limit)
    } finally {
      matter.dispose()
    }
  },
  60000
)

// Ray-test only overlapping world-space boxes. Index each target face in its
// YZ cells so testing every vertex at 120 Hz does not scan a full second mesh.
function contactDepth(
  source: Float32Array,
  target: Float32Array,
  topology: Uint32Array,
  sourceBox: Box3,
  targetBox: Box3,
  allowed: number
) {
  if (!sourceBox.intersectsBox(targetBox)) return 0
  const cell = 1,
    stride = Math.ceil(targetBox.max.z - targetBox.min.z) + 5
  const key = (y: number, z: number) =>
    Math.floor((y - targetBox.min.y) / cell) * stride + Math.floor((z - targetBox.min.z) / cell)
  const grid = new Map<number, Triangle[]>()
  const represented: Triangle[] = []
  const verts: Vector3[] = []
  for (let k = 0; k < target.length; k += 3) verts.push(new Vector3().fromArray(target, k))
  for (let k = 0; k < topology.length; k += 3) {
    const a = verts[topology[k]!]!,
      b = verts[topology[k + 1]!]!,
      c = verts[topology[k + 2]!]!
    const tri = new Triangle(a, b, c)
    represented.push(tri)
    const y0 = Math.floor((Math.min(a.y, b.y, c.y) - targetBox.min.y) / cell)
    const y1 = Math.floor((Math.max(a.y, b.y, c.y) - targetBox.min.y) / cell)
    const z0 = Math.floor((Math.min(a.z, b.z, c.z) - targetBox.min.z) / cell)
    const z1 = Math.floor((Math.max(a.z, b.z, c.z) - targetBox.min.z) / cell)
    for (let y = y0; y <= y1; y++)
      for (let z = z0; z <= z1; z++) {
        const index = y * stride + z
        let faces = grid.get(index)
        if (!faces) grid.set(index, (faces = []))
        faces.push(tri)
      }
  }
  const p = new Vector3(),
    hit = new Vector3(),
    ray = new Ray(p, new Vector3(1, 0, 0))
  let worst = 0
  for (let k = 0; k < source.length; k += 3) {
    p.fromArray(source, k)
    if (!targetBox.containsPoint(p)) continue
    // Avoid measuring a shared projected edge twice with the positive-X ray.
    p.y += 1.7e-8
    p.z += 2.9e-8
    let crossings = 0
    for (const f of grid.get(key(p.y, p.z)) ?? [])
      if (ray.intersectTriangle(f.a, f.b, f.c, false, hit)) crossings++
    if (crossings % 2 === 0) continue
    // Stop at the first witness within the contact tolerance. Only a failing
    // vertex needs the exact global minimum for the regression message.
    const z0 = Math.floor((p.z - allowed - targetBox.min.z) / cell)
    const z1 = Math.floor((p.z + allowed - targetBox.min.z) / cell)
    const y0 = Math.floor((p.y - allowed - targetBox.min.y) / cell)
    const y1 = Math.floor((p.y + allowed - targetBox.min.y) / cell)
    let grazes = false
    for (let y = y0; y <= y1 && !grazes; y++)
      for (let z = z0; z <= z1 && !grazes; z++)
        for (const f of grid.get(y * stride + z) ?? [])
          if (f.closestPointToPoint(p, hit).distanceToSquared(p) <= allowed * allowed) {
            grazes = true
            break
          }
    if (grazes) continue
    let nearest = Infinity
    for (const f of represented)
      nearest = Math.min(nearest, f.closestPointToPoint(p, hit).distanceToSquared(p))
    worst = Math.max(worst, Math.sqrt(nearest))
  }
  return worst
}

// Project the actual indexed shell into the Top camera. Measure the two end
// regions in the direction across the projected shaft. A localized curl or
// hinged piece affects this outline even with identical per-ring radii.
it.each(['08ebde3a', '46c980d7', '2cad6bce', '4c73cfdb', 'b21086de', 'e70bd75a', '62ef3061', '060543bf'])(
  'transports each %s mesh intact at every flush tick',
  (id) => {
    const { script, solver, matter } = setup(id)
    const rings = bowlProfile(solver.geometry)
    const plan = visualPieces(script)
    const placement = createBodyPlacement()
    const material = new MeshStandardMaterial(),
      surface = new Surface(material),
      write = createFormedWriter()
    const camera = new PerspectiveCamera(),
      aspect = 16 / 9
    placeCamera(camera, cameraForScene('top', solver.geometry, aspect), aspect)
    const clock = flushWindowTicks(script)
    const sides = 32,
      caps = 8
    const p = new Vector3(),
      q = new Vector3(),
      screen = new Vector3()
    let worstFrame = ''
    let maxWidthRatio = 0,
      maxDistortion = 0,
      samples = 0
    try {
      // Replay the actual draw loop, including water elevation, queue planning
      // and both contact passes. Pieces leave the ordered queue at the flange.
      const mesh = matter.group.getObjectByName('Stool bodies') as Mesh
      const frames: Map<number, Float32Array>[] = []
      const topologies = new Map<number, Uint32Array>()
      for (let tick = 12; tick <= 300; tick++) {
        while (solver.snapshot().tick < clock.startTick + tick) solver.step()
        matter.update(solver.snapshot(), script, solver.geometry, 'high', false, 1, rings)
        const frame = new Map<number, Float32Array>()
        frames[tick] = frame
        if (!mesh.visible) continue
        const position = mesh.geometry.getAttribute('position') as BufferAttribute
        const index = mesh.geometry.index!
        let faces = mesh.geometry.drawRange.count
        let offset = position.updateRanges[0]!.count / 3
        let changed = 0
        for (let slot = plan.all.length - 1; slot >= 0 && offset; slot--) {
          const rowCount = 3 * (plan.all[slot]!.body.segments - 1)
          const vertices = 2 + (rowCount + 2 * caps - 1) * sides
          offset -= vertices
          const corners = 6 * (vertices - 2)
          faces -= corners
          expect(Math.min(faces, offset)).toBeGreaterThanOrEqual(0)
          const topology = topologies.get(slot)
          if (!topology)
            topologies.set(
              slot,
              Uint32Array.from(index.array.slice(faces, faces + corners), (v) => v - offset)
            )
          else for (let i = 0; i < corners; i++) changed |= (index.getX(faces + i) - offset) ^ topology[i]!
          frame.set(slot, new Float32Array(position.array.slice(3 * offset, 3 * (offset + vertices))))
        }
        const solids = Array.from(frame, ([slot, xyz]) => ({ slot, xyz, box: new Box3().setFromArray(xyz) }))
        for (let i = 0; i < solids.length; i++)
          for (let j = 0; j < i; j++) {
            const a = solids[i]!,
              b = solids[j]!
            if (!a.box.intersectsBox(b.box)) continue
            const limit = 0.075 * Math.min(plan.all[a.slot]!.diameter, plan.all[b.slot]!.diameter)
            const deep = Math.max(
              contactDepth(a.xyz, b.xyz, topologies.get(b.slot)!, a.box, b.box, limit),
              contactDepth(b.xyz, a.xyz, topologies.get(a.slot)!, b.box, a.box, limit)
            )
            expect(deep, `penetration at +${tick} ticks, pieces ${a.slot}/${b.slot}`).toBeLessThanOrEqual(
              limit
            )
          }
        expect(faces).toBe(0)
        expect(changed).toBe(0)
      }
      for (const [slot, piece] of plan.all.entries()) {
        const body = piece.body
        const dims = pieceDimensions(body, piece.diameter, piece.length, piece.length)
        const rest = placement.rest(
          slot,
          body.id,
          body.bristol,
          dims,
          script.seed,
          piece.floats,
          rings,
          plan.groupPlan
        ).arc
        const rows = 3 * (body.segments - 1)
        const count = 2 + (rows + 2 * caps - 1) * sides
        surface.begin(count)
        write(
          surface,
          body.bristol,
          body.id,
          script.seed,
          sides,
          caps,
          rows,
          dims,
          rest,
          body.bristol === 4 && !piece.floats ? 0.025 : 0
        )
        const xyz = surface.mesh.geometry.getAttribute('position')
        const baseline = Array.from({ length: count }, (_, i) => new Vector3().fromBufferAttribute(xyz, i))
        const ix = surface.mesh.geometry.index!
        const topology = Array.from(ix.array.slice(0, surface.indexCount))
        expect(Array.from(topologies.get(slot)!)).toEqual(topology)
        const labels = Array.from({ length: count }, (_, i) => i)
        function root(i: number): number {
          while (labels[i] !== i) i = labels[i]!
          return i
        }
        for (let i = 0; i < topology.length; i += 3) {
          const first = root(topology[i]!)
          labels[root(topology[i + 1]!)] = first
          labels[root(topology[i + 2]!)] = first
        }
        expect(new Set(labels.map(root)).size).toBe(1)
        const edges = new Set<number>()
        for (let face = 0; face < topology.length; face += 3)
          for (let j = 0; j < 3; j++) {
            const a = topology[face + j]!,
              b = topology[face + ((j + 1) % 3)]!
            edges.add(Math.min(a, b) * count + Math.max(a, b))
          }
        const pairs = Array.from(edges, (e) => [Math.floor(e / count), e % count] as const)
        const along = new Float64Array(count),
          across = new Float64Array(count)
        const bins = 64,
          lower = new Float64Array(bins),
          upper = new Float64Array(bins)
        const stride = Math.max(1, Math.floor(count / 41))
        // The measured rigid-transport invariant below carries this centreline
        // curvature bound to every rendered orientation, including the bends.
        for (let k = 1; k <= 8; k++) {
          const turn = rest.tangent((k - 1) / 8, p).angleTo(rest.tangent(k / 8, q))
          expect(turn).toBeLessThanOrEqual(dims.axisLength / (64 * dims.nominalRadius) + 1e-6)
        }
        for (let tick = 12; tick <= 300; tick++) {
          const placed = frames[tick]!.get(slot)
          if (!placed) continue
          xyz.array.set(placed)
          for (const anchor of [0, 1 + caps * sides, count - 1]) {
            p.fromBufferAttribute(xyz, anchor)
            for (let j = 0; j < count; j += stride) {
              const length = p.distanceTo(q.fromBufferAttribute(xyz, j))
              maxDistortion = Math.max(
                maxDistortion,
                Math.abs(length - baseline[j]!.distanceTo(baseline[anchor]!))
              )
            }
          }
          // Occlusion removes material in a full scene, so audit the entire
          // isolated outline up to the instant the piece leaves the basin.
          const ring = { ...rings[0]! }
          let inBasin = false
          for (let i = 0; i < count && !inBasin; i++) {
            p.fromBufferAttribute(xyz, i)
            if (p.y < rings[0]!.y) continue
            ringAt(rings, p.y, ring)
            inBasin = bowlRadius(ring, p.x - ring.x, p.z) <= ring.r
          }
          if (!inBasin) continue
          const project = (v: Vector3) => {
            v.project(camera)
            v.x *= aspect
            return v
          }
          function rowCenter(out: Vector3, row: number) {
            out.setScalar(0)
            const start = 1 + (caps - 1 + row) * sides
            for (let j = 0; j < sides; j++) out.add(screen.fromBufferAttribute(xyz, start + j))
            return out.divideScalar(sides)
          }
          const first = project(rowCenter(p, 0)),
            last = project(rowCenter(q, rows))
          const dx = last.x - first.x,
            dy = last.y - first.y,
            len = Math.hypot(dx, dy)
          if (len < 1e-6) continue
          // Scan-convert the projected triangles at fixed screen columns.
          // Interpolate the actual crossing edges, including both cap poles.
          // A knot bent back over the shaft increases the union's width here.
          let left = Infinity,
            right = -Infinity
          for (let i = 0; i < count; i++) {
            project(screen.fromBufferAttribute(xyz, i))
            along[i] = (dx * screen.x + dy * screen.y) / len
            across[i] = (-dy * screen.x + dx * screen.y) / len
            left = Math.min(left, along[i]!)
            right = Math.max(right, along[i]!)
          }
          const pitch = (right - left) / bins
          lower.fill(Infinity)
          upper.fill(-Infinity)
          for (const [a, b] of pairs) {
            const x0 = along[a]!,
              x1 = along[b]!
            if (x0 === x1) continue
            const lo = Math.max(0, Math.ceil((Math.min(x0, x1) - left) / pitch - 0.5))
            const hi = Math.min(bins - 1, Math.floor((Math.max(x0, x1) - left) / pitch - 0.5))
            for (let bin = lo; bin <= hi; bin++) {
              const f = (left + (bin + 0.5) * pitch - x0) / (x1 - x0)
              const y = across[a]! + f * (across[b]! - across[a]!)
              lower[bin] = Math.min(lower[bin]!, y)
              upper[bin] = Math.max(upper[bin]!, y)
            }
          }
          const widths = Array.from(upper, (v, i) => v - lower[i]!)
          const middle = widths.slice(22, 42).sort((a, b) => a - b)
          const median = middle[Math.floor(middle.length / 2)]!
          const end = Math.min(bins / 2, Math.ceil((1.5 * median) / pitch))
          const ends = [...widths.slice(0, end), ...widths.slice(-end)]
          const ratio = Math.max(...ends) / median
          if (ratio > maxWidthRatio) worstFrame = [slot, tick, len / (median || 1), rest.turn].join(' / ')
          maxWidthRatio = Math.max(maxWidthRatio, ratio)
          samples++
        }
      }
      expect(maxDistortion).toBeLessThan(0.00003)
      expect(samples).toBeGreaterThan(20)
      expect(maxWidthRatio, worstFrame).toBeLessThanOrEqual(1.1)
    } finally {
      material.dispose()
      surface.dispose()
      matter.dispose()
    }
  },
  60_000
)
