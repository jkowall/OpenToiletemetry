import { readFileSync } from 'node:fs'
import * as T from 'three'
import { describe, expect, it } from 'vitest'
import type { DerivedDataset } from '../../src/contracts/derived.ts'
import type { SimSnapshot } from '../../src/contracts/sim.ts'
import { createKinematicSolver } from '../../src/sim/index.ts'
import { compileForDataset } from '#source/ui-core/replay/compile.ts'
import { narrativeScript } from '../lib/narrative.ts'
import { narrativeSolver } from '../lib/narrative-playback.ts'
import { visualPieces } from './visual-pieces.ts'
import { createMatter } from './matter.ts'
import { bowlProfile, SEAT_RISE } from './profile.ts'
import { createCeramics } from './porcelain.ts'
import { cameraForScene, placeCamera } from './camera.ts'

const dataset = JSON.parse(readFileSync(new URL('../../fixtures/demo/derived.json', import.meta.url), 'utf8')) as DerivedDataset
function demo(prefix: string) {
  const session = dataset.sessions.find(s => s.id.startsWith('SE-' + prefix))!
  const compiled = compileForDataset(session, dataset)
  if (!compiled.ok) throw Error(compiled.error)
  const script = narrativeScript(compiled.script, session)
  const physical = createKinematicSolver()
  const solver = narrativeSolver(physical, script)
  solver.reset(script)
  return { script: script.playback?.source ?? script, solver, physical }
}

// Inspect the final uploaded Float32 positions. Opposite vertices cancel the
// symmetric relief, so this includes any last-minute confinement by the mesh.
function geometryOf(matter: ReturnType<typeof createMatter>, snap: SimSnapshot) {
  const mesh = matter.group.getObjectByName('Stool bodies') as T.Mesh
  const pos = mesh.geometry.getAttribute('position')
  let offset = 0
  const point = (i: number) => new T.Vector3().fromBufferAttribute(pos, i)
  return snap.bodies.map(b => {
    const rows = 3 * (b.segments - 1), sides = 32, capRows = 8
    const count = 2 + (rows + 2*capRows - 1)*sides
    const start = point(offset), end = point(offset + count - 1)
    const axis = Array.from({ length: rows + 1 }, (_, k) => {
      const row = offset + 1 + (capRows - 1 + k) * sides
      const c = new T.Vector3()
      for (let j = 0; j < sides; j++) c.add(point(row + j))
      return c.divideScalar(sides)
    })
    // Off-axis fracture tips extend along the axis. A diagonal from the tip
    // to the shoulder centre includes their deliberate lateral displacement.
    const normals = mesh.geometry.getAttribute('normal')
    const front = new T.Vector3().fromBufferAttribute(normals, offset)
    const back = new T.Vector3().fromBufferAttribute(normals, offset + count - 1)
    const length = Math.abs(start.clone().sub(axis[0]!).dot(front)) + Math.abs(end.clone().sub(axis.at(-1)!).dot(back)) +
      axis.reduce((distance, p, i) => distance + (i ? p.distanceTo(axis[i-1]!) : 0), 0)
    offset += count
    return { axis, length, start, end }
  })
}

const sessions = [
  ['b21086de', [12.3, 13.35, 13.58, 13.76, 13.97, 15.5]],
  ['08ebde3a', [13, 16.18, 17.5]],
  ['e70bd75a', [16, 23.49, 29.36, 29.76, 30.8]],
  ['2cad6bce', [25.6, 31.2, 32.4]],
  ['4c73cfdb', [38.4, 49.1]],
  ['ebe92487', [32.5]], ['332b4a29', [43.1]], ['1b0a5df5', [31.5]],
] as const

describe.each(sessions)('uploaded axes for %s', (id, times) => {
  it('preserves cap-to-cap length, signed curvature, bend radius and self-clearance', () => {
    const { script, solver, physical } = demo(id), matter = createMatter()
    let minBend = Infinity, minSign = 1, minClearance = Infinity
    try {
      for (const time of times) {
        while (solver.snapshot().tick < Math.round(time*120)) solver.step()
        const snap = physical.snapshot()
        for (const seed of [script.seed, script.seed ^ 7937]) {
          matter.update(snap, { ...script, seed }, solver.geometry, 'high', false)
          const pieces = visualPieces({ ...script, seed }).frame(snap)
          const shapes = geometryOf(matter, { ...snap, bodies: pieces.map(p => p.body) })
          for (const [k, piece] of pieces.entries()) {
            const {body} = piece, shape = shapes[k]!
            if (!body.attached) {
              for (const center of shape.axis) {
                expect(center.y).toBeLessThan(solver.geometry.rimY + SEAT_RISE + 1)
              }
            }
            const e = script.events[body.eventIndex]!
            if (e.kind !== 'stool') throw Error('Missing source stool event')
            const expected = piece.visible
            const error = Math.abs(shape.length / expected - 1)
            expect(error, `body ${body.id} at ${snap.t} s, seed ${seed}`).toBeLessThan(.02)
            const r = piece.diameter * .5, axis = shape.axis
            const plane = new T.Vector3()
            for (let i = 1; i + 1 < axis.length; i++) {
              const a = axis[i]!.clone().sub(axis[i-1]!), b = axis[i+1]!.clone().sub(axis[i]!)
              const cross = a.clone().cross(b)
              if (cross.length() < .00002) continue
              const span = axis[i+1]!.distanceTo(axis[i-1]!)
              const bendRadius = a.length()*b.length()*span/(2*cross.length()*r)
              minBend = Math.min(minBend, bendRadius)
              if (piece.floats && !body.attached && snap.t > piece.release + .75) {
                expect(bendRadius).toBeGreaterThanOrEqual(5)
              }
              cross.normalize()
              if (plane.lengthSq()) minSign = Math.min(minSign, plane.dot(cross))
              else plane.copy(cross)
            }
            for (let i = 0; i < axis.length; i++) for (let j = i+1; j < axis.length; j++) {
              const along = (j-i)/(axis.length-1) * (shape.length - shape.start.distanceTo(axis[0]!) - shape.end.distanceTo(axis.at(-1)!))
              if (along > 3*r) minClearance = Math.min(minClearance, axis[i]!.distanceTo(axis[j]!)/r)
            }
          }
        }
      }
      expect(minBend).toBeGreaterThanOrEqual(3)
      expect(minSign).toBeGreaterThan(.94)
      expect(minClearance).toBeGreaterThan(2)
    } finally { matter.dispose() }
  })
})

it('exposes a growing lower cap on every tick from the aperture opening', () => {
  for (const id of ['b21086de','08ebde3a']) {
    const { script, solver, physical } = demo(id), e = script.events.find(e => e.kind === 'stool')!, matter = createMatter()
    try {
      while (physical.snapshot().tick < Math.round(e.t0*120)) solver.step()
      let lastDepth = 0
      for (let i = 0; i < 100; i++) {
        solver.step()
        const snap = physical.snapshot()
        if (!snap.bodies.length) continue
        matter.update(snap, script, solver.geometry, 'high', false)
        const first = geometryOf(matter, { ...snap, bodies: visualPieces(script).frame(snap).map(p => p.body) })[0]!
        const depth = solver.geometry.rimY + SEAT_RISE - first.start.y
        expect(depth).toBeGreaterThan(0)
        expect(depth).toBeGreaterThanOrEqual(lastDepth - .003)
        lastDepth = depth
      }
      expect(lastDepth).toBeGreaterThan(.5)
    } finally { matter.dispose() }
  }
})

it.each(['08ebde3a', '2cad6bce', 'b21086de', 'ebe92487'])(
  'occludes the trailing break or clump apex with the fixture in every preset for %s', id => {
    const { script, physical } = demo(id)
    physical.reset(script)
    const geometry = physical.geometry, rings = bowlProfile(geometry)
    const ceramics = createCeramics(), matter = createMatter()
    const plan = visualPieces(script), first = plan.all[0]!
    try {
      ceramics.update(geometry, rings, 1, 32)
      ceramics.group.updateMatrixWorld(true)
      const outlet = ['Seat','Rim','Bowl'].map(name=>ceramics.group.getObjectByName(name)!)
      const presets = ['hero', 'section', 'top', 'low', 'trap'] as const
      const cameras = presets.map(preset => {
        const camera = new T.PerspectiveCamera()
        placeCamera(camera, cameraForScene(preset, geometry, 1.6, ceramics.group, 0, 1), 1.6)
        return { preset, camera }
      })
      const ray = new T.Raycaster(), point = new T.Vector3(), direction = new T.Vector3()
      for (const fraction of [.05, .5, .97]) {
        const time = first.start + fraction * (first.release - first.start)
        while (physical.snapshot().t < time) physical.step()
        const snap = physical.snapshot(), body = plan.frame(snap)[0]!.body
        expect(body.attached).toBe(true)
        matter.update(snap, script, geometry, 'high', false, 1, rings)
        const mesh = matter.group.getObjectByName('Stool bodies') as T.Mesh
        const positions = mesh.geometry.getAttribute('position')
        const sides = 32, rows = 3 * (body.segments - 1)
        const pole = 1 + sides * (rows + 15)
        // On a formed piece this ring lies on the torn face. On a compact
        // clump it is the exposed side wall. Its trailing apex meets the port.
        const samples = body.bristol === 5 ? [pole] :
          [pole, ...Array.from({ length: sides }, (_, j) => pole - 4*sides + j)]
        for (const { preset, camera } of cameras) {
          for (const index of samples) {
            point.fromBufferAttribute(positions, index)
            ray.set(camera.position, direction.subVectors(point, camera.position).normalize())
            ray.far = camera.position.distanceTo(point) - 1e-5
            expect(ray.intersectObjects(outlet).length, preset + ' at ' + time).toBeGreaterThan(0)
          }
        }
      }
    } finally {
      ceramics.dispose()
      matter.dispose()
    }
  },
)

it('keeps both floating Bristol 2 shoulders beneath the seat crown', () => {
  const { script, physical } = demo('46c980d7')
  physical.reset(script)
  const geometry = physical.geometry, rings = bowlProfile(geometry)
  const ceramics = createCeramics(), matter = createMatter(), plan = visualPieces(script)
  const top = geometry.rimY + SEAT_RISE
  const ray = new T.Raycaster(), origin = new T.Vector3(), down = new T.Vector3(0,-1,0)
  try {
    ceramics.update(geometry,rings,1,32)
    ceramics.group.updateMatrixWorld(true)
    const seat = ceramics.group.getObjectByName('Seat')!
    for (const piece of plan.all) for (const fraction of [.25,.55,.85,.98]) {
      const time = piece.start + fraction*(piece.release-piece.start)
      while (physical.snapshot().t < time) physical.step()
      const snap = physical.snapshot()
      matter.update(snap,script,geometry,'high',false,1,rings)
      const mesh = matter.group.getObjectByName('Stool bodies') as T.Mesh
      const positions = mesh.geometry.getAttribute('position')
      let count = 0
      for (const entry of plan.frame(snap)) count += 2 + 32*(3*(entry.body.segments-1)+15)
      let checked = 0, clearance = Infinity
      for (let i=0;i<count;i++) {
        if (positions.getY(i) < top-1.9) continue
        origin.set(positions.getX(i),top+10,positions.getZ(i))
        ray.set(origin,down)
        const hit = ray.intersectObject(seat)[0]
        if (!hit) continue
        clearance = Math.min(clearance,hit.point.y-positions.getY(i))
        checked++
      }
      expect(checked).toBeGreaterThan(0)
      expect(clearance,'seat crown above the attached shoulder').toBeGreaterThan(0)
    }
  } finally { ceramics.dispose(); matter.dispose() }
})

it('levels the last floating piece at water contact during the second evacuation', () => {
  const { script, solver, physical } = demo('e70bd75a')
  while (solver.snapshot().tick < Math.round(29.36 * 120)) solver.step()
  const snap = physical.snapshot()
  expect(snap.bodies).toHaveLength(4)
  const matter = createMatter()
  try {
    matter.update(snap, script, physical.geometry, 'high', false)
    for (const [i, shape] of geometryOf(matter, snap).entries()) {
      const body = snap.bodies[i]!
      const event = script.events[body.eventIndex]!
      if (event.kind !== 'stool') throw Error('Missing source stool event')
      expect(body.attached).toBe(false)
      const heights = [shape.start, ...shape.axis, shape.end].map(point => point.y)
      const radius = event.diameterCm / 2
      expect(Math.max(...heights) - Math.min(...heights)).toBeLessThan(.65 * radius)
    }
  } finally { matter.dispose() }
})

it('invalidates a reserved footprint when a later evacuation changes on the same seed', () => {
  const { script, solver, physical } = demo('e70bd75a')
  while (solver.snapshot().t < 16) solver.step()
  const snap = physical.snapshot(), matter = createMatter(), fresh = createMatter()
  const later = script.events.find(e => e.kind === 'stool' && e.evacuationIndex === 1)!
  const shorter = { ...script, events: script.events.filter(e => e !== later) }
  try {
    matter.update(snap, script, solver.geometry, 'high', false)
    matter.update(snap, shorter, solver.geometry, 'high', false)
    fresh.update(snap, shorter, solver.geometry, 'high', false)
    expect(geometryOf(matter,snap)).toEqual(geometryOf(fresh,snap))
    const reduced = { ...snap, bodies: snap.bodies.slice(1) }
    fresh.update(reduced, shorter, solver.geometry, 'high', false)
    matter.update(reduced, shorter, solver.geometry, 'high', false)
    expect(geometryOf(matter,reduced)).toEqual(geometryOf(fresh,reduced))
  } finally { fresh.dispose(); matter.dispose() }
})

it('carries the full released piece toward the inlet after solver segments disappear', () => {
  const { script, solver, physical } = demo('b21086de'), matter = createMatter()
  try {
    while (solver.snapshot().t < 16) solver.step()
    const snap = physical.snapshot()
    matter.update(snap,script,solver.geometry,'high',false)
    const before = geometryOf(matter,snap)[0]!
    const start = script.events.find(e => e.kind === 'flush')!.t
    const captured = { ...snap, t: start + 1.05, bodies: [], bowl: { ...snap.bowl, flush: .62 } }
    matter.update(captured,script,solver.geometry,'high',false)
    const retained = visualPieces(script).frame(captured)
    expect(retained).toHaveLength(1)
    const after = geometryOf(matter, { ...captured, bodies: retained.map(p => p.body) })[0]!
    expect(after.length).toBeGreaterThan(.93 * before.length)
    expect(after.axis[0]!.distanceTo(before.axis[0]!)).toBeGreaterThan(1)
    matter.update(snap,script,solver.geometry,'high',false)
    expect(geometryOf(matter,snap)[0]).toEqual(before)
  } finally { matter.dispose() }
})
