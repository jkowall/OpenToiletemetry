import { describe, expect, it, vi } from 'vitest'
import { InstancedMesh, Mesh, PerspectiveCamera, Vector3, type BufferAttribute, type Object3D } from 'three'
import { createKinematicSolver, FIXTURE_SCRIPTS } from '../../src/sim/index.ts'
import type { SimSnapshot } from '../../src/contracts/sim.ts'
import { cameraForScene, fixtureBounds, guardOrbit, guardZoom, placeCamera } from './camera.ts'
import { trapPassage } from './passage.ts'
import { createStage3D } from './index.ts'
import { createLabels } from './labels.ts'
import { createMatter } from './matter.ts'
import { createCeramics } from './porcelain.ts'
import { bowlProfile, ringAt, sweepAngle } from './profile.ts'
import { createPool } from './water.ts'

const script = FIXTURE_SCRIPTS[1]!
function fixture() {
  const solver = createKinematicSolver()
  solver.reset(script)
  return { solver, geometry: solver.geometry, rings: bowlProfile(solver.geometry) }
}

describe('side-view registration', () => {
  it('preserves both off-centre walls, even when sampled at different heights', () => {
    const { geometry } = fixture()
    geometry.bowlOutline = [{ x: -9, y: 10 }, { x: -7, y: 0 }, { x: 1, y: -4 }, { x: 5, y: -4 }, { x: 14, y: 10 }]
    const rings = bowlProfile(geometry)
    for (const p of geometry.bowlOutline) {
      const ring = ringAt(rings, p.y, { x: 0, y: 0, r: 0 })
      expect(Math.min(Math.abs(p.x - ring.x + ring.r), Math.abs(p.x - ring.x - ring.r))).toBeLessThan(1e-6)
    }
    expect(rings[0]).toEqual({ x: 3, r: 2, y: -4, zRadius: 1.6, power: 2 })
    expect(Math.cos(sweepAngle(.5, 1))).toBeCloseTo(-1)
  })
  it('fits each fixture preset above the bottom chrome and keeps the plan axes aligned', () => {
    const { geometry, rings } = fixture()
    const china = createCeramics()
    try {
      china.update(geometry, rings, 1, 32)
      for (const [aspect, inset] of [
        [390 / 844, .12], [1280 / 800, .12], [1200 / 630, 0], [1200 / 472, 0], [356 / 318, 0], [326 / 255, .12], [784 / 451, .12],
        [1019 / 576, 0], [1148 / 676, 0], [819 / 536, 0], [941 / 636, 0], [1.05, .1],
      ] as const) {
        for (const preset of ['hero', 'section', 'top'] as const) {
          const camera = new PerspectiveCamera()
          const pose = cameraForScene(preset, geometry, aspect, china.group, inset)
          placeCamera(camera, pose, aspect)
          let left = 1, right = -1, bottom = 1, top = -1
          let bowlBottom = 1, bowlTop = -1, bowlLeft = 1, bowlRight = -1
          const v = new Vector3()
          for (const child of china.group.children) {
            if (!child.visible) continue
            const xyz = (child as Mesh).geometry.getAttribute('position')
            for (let i = 0; i < xyz.count; i++) {
              v.fromBufferAttribute(xyz, i).applyMatrix4(child.matrixWorld).project(camera)
              left = Math.min(left, v.x); right = Math.max(right, v.x)
              bottom = Math.min(bottom, v.y); top = Math.max(top, v.y)
              if (child.name === 'Bowl' || child.name === 'Seat') {
                bowlLeft = Math.min(bowlLeft, v.x); bowlRight = Math.max(bowlRight, v.x)
                bowlBottom = Math.min(bowlBottom, v.y)
                bowlTop = Math.max(bowlTop, v.y)
              }
            }
          }
          expect(Math.max(-left, right)).toBeLessThan(.901)
          expect(top).toBeLessThan(.901)
          expect(bottom).toBeGreaterThan((preset === 'hero' ? -.901 : -.861) + 2 * inset)
          if (preset === 'hero' && aspect >= 1.05) {
            const sump = new Vector3(rings[0]!.x, 0, -.24 * rings.at(-1)!.r).project(camera)
            const cistern = china.group.getObjectByName('Cistern')!
            const tank = cistern.position.clone().add(new Vector3(0, 7, 0)).project(camera)
            expect(Math.abs(sump.x)).toBeLessThan(.24)
            expect(Math.abs(sump.y - inset)).toBeLessThan(.38)
            expect(tank.x - sump.x).toBeGreaterThan(.24)
            expect(tank.y - sump.y).toBeGreaterThan(.25)
            // Compare pixel extents in both axes. The front oblique view opens
            // the rim horizontally, especially on a card's wide image panel.
            expect(Math.max(bowlTop - bowlBottom, (bowlRight - bowlLeft) * aspect) / (2 * (1 - inset))).toBeGreaterThan(.63)
          }
          if (preset !== 'top') expect(Math.max(right - left, top - bottom + 2 * inset)).toBeGreaterThan(1.64)
          if (preset === 'top') {
            expect(camera.getWorldDirection(v).y).toBeCloseTo(-1, 12)

            expect(china.group.getObjectByName('Cistern')?.layers.isEnabled(0)).toBe(false)
            expect(china.group.getObjectByName('Deck')?.layers.isEnabled(0)).toBe(false)
            const a = new Vector3(2, 4, 0).project(camera), b = new Vector3(4, 4, 0).project(camera)
            expect(b.y).toBeGreaterThan(a.y)
            expect(b.x).toBeCloseTo(a.x, 12)
          }
        }
      }
    } finally { china.dispose() }
  })

  it('fits Low to the bowl and looks over the seat into the water in closed Hero', () => {
    const { geometry, rings } = fixture()
    const high = { ...geometry, urineOrigin: { x: -22, y: 68 } }
    const camera = new PerspectiveCamera()
    const china = createCeramics()
    china.update(high, rings, 1, 32)
    const point = new Vector3()
    for (const aspect of [.76, 1.12, 819 / 536, 941 / 636, 1148 / 676, 1019 / 576, 2.2]) {
      placeCamera(camera, cameraForScene('low', high, aspect), aspect)
      for (const name of ['Cistern', 'Beveled lid']) {
        const part = china.group.getObjectByName(name) as Mesh
        const xyz = part.geometry.getAttribute('position')
        let nearestEdge = Infinity
        for (let i = 0; i < xyz.count; i++) {
          point.fromBufferAttribute(xyz, i).applyMatrix4(part.matrixWorld).project(camera)
          if (Math.abs(point.z) < 1) nearestEdge = Math.min(nearestEdge, point.x)
        }
        expect(nearestEdge).toBeGreaterThan(1.02)
      }
      const flange = (china.group.getObjectByName('Base flange') as Mesh).geometry.getAttribute('position')
      let flangeTop = -Infinity
      for (let i = 0; i < flange.count; i++) flangeTop = Math.max(flangeTop, point.fromBufferAttribute(flange, i).project(camera).y)
      expect(flangeTop, 'complete base flange below Low').toBeLessThan(-1)
      const sump = new Vector3(rings[0]!.x, rings[0]!.y, 0).project(camera)
      expect((1 + sump.y) / 2).toBeCloseTo(.08, 6)
      const seat = (china.group.getObjectByName('Seat') as Mesh).geometry.getAttribute('position')
      let centreline = -Infinity
      for (let i = 0; i < seat.count; i++) {
        point.fromBufferAttribute(seat, i).project(camera)
        if (Math.abs(point.x) < .15) centreline = Math.max(centreline, point.y)
      }
      expect((1 - centreline) / 2).toBeGreaterThan(.065)
      expect((1 - centreline) / 2).toBeLessThan(.14)
    }
    china.dispose()
    const low = cameraForScene('low', high, 1.6)
    placeCamera(camera, low, 1.6)
    expect(new Vector3(-22, 68, -1.2).project(camera).y).toBeGreaterThan(1)
    const rims = high.bowlOutline.filter(p => p.y === high.rimY)
    const projected = rims.map(p => new Vector3(p.x, p.y, 0).project(camera))
    expect(Math.abs(projected[0]!.x - projected.at(-1)!.x)).toBeGreaterThan(.6)
    const closed = cameraForScene('hero', high, 1.6, undefined, 0, 0)
    placeCamera(camera, closed, 1.6)
    const atSeat = camera.position.clone().multiplyScalar((high.rimY + 2) / camera.position.y)
    expect(Math.hypot(atSeat.x, atSeat.z / .8)).toBeLessThan(16)
  })

  it('fits the Trap inlet reservoir, loaded pile envelope and flange with every rim vertex above the viewport', () => {
    const { geometry, rings } = fixture()
    const china = createCeramics()
    const passage = trapPassage(rings[0]!)
    try {
      china.update(geometry, rings, .85, 64)
      for (const aspect of [390 / 844, .76, 1.12, 1260 / 938, 1600 / 1000, 1019 / 576, 1148 / 676, 819 / 536, 941 / 636, 2.2]) {
        const camera = new PerspectiveCamera()
        placeCamera(camera, cameraForScene('trap', geometry, aspect), aspect)
        for (const y of [-9, -3, 1, 4]) {
          const reservoir = ringAt(rings, y, { x: 0, y: 0, r: 0 })
          for (const x of [reservoir.x - reservoir.r, reservoir.x + reservoir.r]) {
            const p = new Vector3(x, y, 0).project(camera)
            expect(Math.max(Math.abs(p.x), Math.abs(p.y))).toBeLessThan(.96)
          }
        }
        for (const ring of [passage.rings[0]!, passage.rings.at(-1)!]) {
          const p = new Vector3(ring.x, ring.y, 0).project(camera)
          expect(Math.max(Math.abs(p.x), Math.abs(p.y))).toBeLessThan(.92)
        }
        const p = new Vector3()
        for (const name of ['Rim', 'Seat']) {
          const part = china.group.getObjectByName(name) as Mesh
          const xyz = part.geometry.getAttribute('position')
          let lowest = Infinity
          for (let i = 0; i < xyz.count; i++) {
            lowest = Math.min(lowest, p.fromBufferAttribute(xyz, i).applyMatrix4(part.matrixWorld).project(camera).y)
          }
          expect(lowest, name + ' underside').toBeGreaterThan(1)
        }
      }
    } finally { china.dispose() }
  })

  it('keeps maximum zoom outside the porcelain after orbiting or panning any preset', () => {
    const { geometry, rings } = fixture()
    const bounds = fixtureBounds(rings)
    const ceramic = bounds.clone().expandByScalar(-1)
    const camera = new PerspectiveCamera()
    for (const preset of ['hero', 'section', 'trap', 'top', 'low'] as const) {
      const p = cameraForScene(preset, geometry)
      for (const azimuth of [0, .93, 1.74, Math.PI]) {
        const close = guardZoom({ ...p, azimuth, target: { ...p.target, x: p.target.x + 6 }, distance: 1 }, bounds)
        expect(Math.abs(guardOrbit(close, .01).azimuth)).toBeLessThanOrEqual(75 * Math.PI / 180)
        expect(guardOrbit(close, 0).azimuth).toBe(azimuth)
        placeCamera(camera, close, 1.5)
        expect(ceramic.containsPoint(camera.position)).toBe(false)
      }
    }
  })
  it('opens and closes the cap without replacing section buffers', () => {
    const { geometry, rings } = fixture()
    const china = createCeramics()
    try {
      china.update(geometry, rings, 1, 32)
      const shell = (china.group.children[0] as Mesh).geometry
      const xyz = shell.getAttribute('position') as BufferAttribute
      const section = xyz.array.slice()
      const cap = shell.groups[1]!
      expect(cap.count).toBeGreaterThan(0)
      for (let i = 0; i < xyz.count; i++) expect(xyz.getZ(i)).toBeLessThan(1e-6)
      const ix = shell.index!
      for (let i = cap.start; i < cap.start + cap.count; i++) expect(xyz.getZ(ix.getX(i))).toBeCloseTo(0)
      china.setCut(0)
      expect(cap.count).toBe(0)
      expect(xyz.getZ(0)).toBeGreaterThan(1)
      china.setCut(.4)
      china.setCut(1)
      expect(shell.getAttribute('position')).toBe(xyz)
      expect(xyz.array).toEqual(section)
    } finally { china.dispose() }
  })
})

describe('snapshot rendering data', () => {
  it('reconstructs the same swim surface after a flush and after a particle-pool frame', () => {
    const { solver, rings } = fixture()
    const pool = createPool()
    const snap = solver.snapshot()
    const draw = (s: SimSnapshot) => {
      pool.update(s, rings, 1)
      return (pool.mesh.geometry.getAttribute('position') as BufferAttribute).array.slice()
    }
    try {
      const before = draw(snap)
      expect(draw({ ...snap, t: 4, bowl: { ...snap.bowl, flush: .9, waterLevel: -4 } })).not.toEqual(before)
      draw({ ...snap, particlePool: true })
      expect(pool.mesh.visible).toBe(false)
      expect(draw(snap)).toEqual(before)
      expect(pool.mesh.visible).toBe(true)
    } finally { pool.dispose() }
  })
  it('places ripples and a localized plume at the liquid impact and clears them after a seek', () => {
    const solver = createKinematicSolver()
    solver.reset(FIXTURE_SCRIPTS[3]!)
    const pool = createPool(), rings = bowlProfile(solver.geometry)
    const still = structuredClone(solver.snapshot())
    try {
      while (solver.snapshot().t < 2.13) solver.step()
      pool.update(solver.snapshot(), rings, 1)
      const u = pool.mesh.material.uniforms
      expect(u.uLiquidHit!.value).toBeGreaterThan(.25)
      expect(u.uStreamPower!.value).toBeGreaterThan(.15)
      const hitX = u.uHit!.value.x
      expect(hitX).toBeGreaterThan(3)
      pool.update(still, rings, 1)
      expect(u.uLiquidHit!.value).toBe(0)
      expect(u.uStreamPower!.value).toBe(0)
      pool.update(solver.snapshot(), rings, 1)
      expect(u.uHit!.value.x).toBe(hitX)
    } finally { pool.dispose() }
  })

  it('recreates the active GPU buffers byte for byte after seeking between liquid, void and formed stool', () => {
    const matter = createMatter(), pool = createPool()
    const solver = createKinematicSolver()
    const camera = new PerspectiveCamera()
    // Copy only the live ranges. High-water allocation and unused buffer tails
    // do not reach the renderer after a seek to a smaller snapshot.
    const copyMesh = (obj: Mesh) => {
      const data: Uint8Array[] = []
      const bytes = (attr: BufferAttribute, count: number) => {
        data.push(new Uint8Array(attr.array.buffer, attr.array.byteOffset, count * attr.itemSize * attr.array.BYTES_PER_ELEMENT))
      }
      const geom = obj.geometry, ix = geom.index
      const count = Math.min(geom.drawRange.count, ix?.count ?? geom.attributes.position!.count)
      let vertices = count
      if (ix) {
        bytes(ix, count)
        vertices = 0
        for (let i = 0; i < count; i++) vertices = Math.max(vertices, ix.getX(i) + 1)
      }
      for (const attr of Object.values(geom.attributes)) bytes(attr as BufferAttribute, vertices)
      if (obj instanceof InstancedMesh) {
        bytes(obj.instanceMatrix, obj.count)
        if (obj.instanceColor) bytes(obj.instanceColor, obj.count)
      }
      return Buffer.concat(data)
    }
    function frame(index: number, t: number, cut: number) {
      const script = FIXTURE_SCRIPTS[index]!
      solver.reset(script)
      for (let k = 0; k < Math.round(t * 120); k++) solver.step()
      const geometry = solver.geometry, rings = bowlProfile(geometry), snap = solver.snapshot()
      const particles = pool.update(snap, rings, cut)
      placeCamera(camera, cameraForScene('hero', geometry, 1.5), 1.5)
      matter.update(snap, script, geometry, 'high', particles, cut, rings, pool.level, camera, 360)
      const result = new Map<string, Buffer>()
      const collect = (obj: Object3D) => {
        if (obj instanceof Mesh) result.set(obj.name, copyMesh(obj))
      }
      pool.mesh.traverseVisible(collect)
      matter.group.traverseVisible(collect)
      result.set('water uniforms', Buffer.from(JSON.stringify(pool.mesh.material.uniforms)))
      return result
    }
    try {
      const cases = [[3, 2.2], [1, 8], [1, 34]] as const
      const reference = cases.map(([index, t]) => frame(index, t, 1))
      frame(1, 45.5, .12)
      for (const i of [2, 0, 1]) {
        const [index, t] = cases[i]!
        const actual = frame(index, t, 1), expected = reference[i]!
        expect(new Set(actual.keys())).toEqual(new Set(expected.keys()))
        for (const [name, data] of expected) {
          expect(actual.get(name)!.equals(data), `${name} at tick ${Math.round(t * 120)}`).toBe(true)
        }
      }
    } finally { pool.dispose(); matter.dispose() }
  })

  it('reuses sweep buffers after seeking, with finite vertices and indices inside the live prefix', () => {
    const { solver, geometry } = fixture()
    const objects = createMatter()
    const event = script.events.find(e => e.kind === 'stool')!
    if (event.kind !== 'stool') throw new Error('stool fixture required')
    while (solver.snapshot().t < event.t0 + .8) solver.step()
    // Fluid typed arrays are borrowed and overwritten by subsequent ticks.
    const before = structuredClone(solver.snapshot())
    expect(before.bodies.length).toBeGreaterThan(0)
    const read = (snap: SimSnapshot) => {
      objects.update(snap, script, geometry, 'high', false)
      const mesh = objects.group.children[0] as Mesh
      const ix = mesh.geometry.index!
      const pos = mesh.geometry.getAttribute('position') as BufferAttribute
      const n = mesh.geometry.drawRange.count
      expect(n).toBeGreaterThan(6)
      const max = Math.max(...ix.array.slice(0, n))
      expect(max).toBeLessThan(pos.count)
      const vertices = pos.array.slice(0, (max + 1) * 3)
      expect(vertices.every(Number.isFinite)).toBe(true)
      return vertices
    }
    try {
      const initial = read(before)
      for (let step = 0; step < 45; step++) solver.step()
      expect(read(solver.snapshot())).not.toEqual(initial)
      expect(read(before)).toEqual(initial)
    } finally { objects.dispose() }
  })
})

it('draws export labels including boundary HUDs, the demo watermark and the full disclaimer', () => {
  const logged: string[] = []
  const ctx = {
    measureText: (s: string) => ({ width: s.length * 5.5 }),
    fillText: (s: string) => logged.push(s),
    fillRect: () => {},
  } as unknown as CanvasRenderingContext2D
  const scriptWithHud = { ...script, hud: [
    { id: 'guard', label: 'Duration', value: 'not measured', unit: '', kind: 'measured' as const, t0: 0, t1: 1 },
    { id: 'size', label: 'Length (modeled)', value: '12', unit: 'cm', kind: 'modeled' as const, t0: .5 },
  ] }
  const layer = createLabels()
  const draw = (t: number) => {
    logged.length = 0
    layer.prepare(ctx, 1280, 720, scriptWithHud, t, true)
    layer.paint(ctx, 1280, 720, true)
    return logged.join(' ')
  }
  const at = draw(1)
  expect(at).toContain('DEMO')
  expect(at).not.toMatch(/[DMP]  (?:derived|measured)/)
  expect(at).toContain('modeled')
  expect(at).toContain('not measured')
  expect(at).toContain('without a range')
  expect(at).toContain(script.disclaimer)
  expect(at).not.toContain(script.sessionId)
  expect(draw(1.01)).not.toContain('not measured')
  expect(draw(1)).toBe(at)
})

it('reports unavailable WebGL2 without trying to create a renderer', () => {
  vi.stubGlobal('document', { createElement: () => ({ getContext: () => null }) })
  try { expect(createStage3D()).toBeNull() }
  finally { vi.unstubAllGlobals() }
})

it('retains the seeded Bristol 7 cloud after release, clears it after flush, and reproduces it on rewind', () => {
  const script = FIXTURE_SCRIPTS[3]!, solver = createKinematicSolver(), pool = createPool()
  solver.reset(script)
  const rings = bowlProfile(solver.geometry), base = solver.snapshot()
  const cloud = (t: number, seed = script.seed, turbidity = .25) => {
    pool.update({ ...base, t, bowl: { ...base.bowl, turbidity } }, rings, 1, { ...script, seed }, solver.geometry)
    return pool.mesh.material.uniforms.uDispersion!.value.toArray() as number[]
  }
  try {
    expect(cloud(5, script.seed, 0)[3]).toBe(0)
    expect(cloud(5, script.seed, .0001)[3]).toBeGreaterThan(0)
    const after = cloud(5)
    expect(after[3]).toBeGreaterThan(0)
    expect(cloud(5, script.seed + 31)).not.toEqual(after)
    expect(cloud(script.durationS)[3]).toBe(0)
    expect(cloud(0)[3]).toBe(0)
    expect(cloud(5)).toEqual(after)
  } finally { pool.dispose() }
})

it('limits the cut seal optical path to the physical bore and localizes soft sediment to its inlet', () => {
  const { solver, rings, geometry } = fixture()
  const snap = solver.snapshot(), pool = createPool()
  const event = script.events.find(e => e.kind === 'stool')!
  const source = { ...script, events: [{ ...event, bristol: 5 }] }
  const sample = (t: number) => {
    pool.update({ ...snap, t, bowl: { ...snap.bowl, turbidity: .9 } }, rings, 1, source, geometry)
    return pool.mesh.material.uniforms.uSoftDeposit!.value
  }
  try {
    expect(sample(event.t0 - .1)).toBe(0)
    expect(sample(event.t1 + .1)).toBe(1)
    const trap = pool.mesh.getObjectByName('Trap water') as Mesh
    const path = trap.geometry.getAttribute('borePath'), xyz = trap.geometry.getAttribute('position')
    const thickness: number[] = []
    for (let i = 0; i < trap.geometry.drawRange.count; i++) {
      if (xyz.getY(i) < rings[0]!.y - 3) thickness.push(path.getX(i))
    }
    const bore = trapPassage(rings[0]!).rings
    expect(Math.max(...thickness)).toBeLessThanOrEqual(Math.max(...bore.map(r => r.r * r.depth)) + 1e-5)
    expect(Math.max(...thickness)).toBeGreaterThan(1.6)
    expect(Math.min(...thickness)).toBeLessThan(.1)
    expect(pool.mesh.material.uniforms.uSump!.value.x).toBe(rings[0]!.x)
    expect(sample(event.t0 - .1)).toBe(0)
  } finally { pool.dispose() }
})
