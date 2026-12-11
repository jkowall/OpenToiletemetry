import { Vector3, Box3, PerspectiveCamera, Raycaster, Scene, type WebGLRenderTarget, type Mesh, type MeshStandardMaterial, type Vector2, type WebGLRenderer } from 'three'
import { expect, it, vi } from 'vitest'
import { createKinematicSolver, FIXTURE_SCRIPTS } from '../../src/sim/index.ts'
import { trapPassage } from './passage.ts'
import { createCeramics } from './porcelain.ts'
import { bowlDepth, bowlPower, bowlProfile, DEPTH_SCALE, fixtureDimensions, ringAt, sweepAngle } from './profile.ts'
import { createPool } from './water.ts'

function fixture() {
  const solver = createKinematicSolver()
  solver.reset(FIXTURE_SCRIPTS[0]!)
  const rings = bowlProfile(solver.geometry)
  return { solver, rings, ...fixtureDimensions(rings) }
}

it('joins both outlet rings, encloses the trapway at the floor and seats the cistern on its deck', () => {
  const { solver, rings, baseY, drain } = fixture()
  const ceramics = createCeramics()
  try {
    ceramics.update(solver.geometry, rings, 0, 32)
    const get = (name: string) => ceramics.group.getObjectByName(name)! as Mesh
    const base = new Box3().setFromObject(get('Pedestal'))
    const trap = new Box3().setFromObject(get('Trapway'))
    expect(base.min.y).toBeCloseTo(baseY, 3)
    expect(base.min.x).toBeLessThan(trap.min.x)
    expect(base.max.x).toBeGreaterThan(trap.max.x)
    expect(base.min.z).toBeLessThan(trap.min.z)
    expect(base.max.z).toBeGreaterThan(trap.max.z)
    const tank = new Box3().setFromObject(get('Cistern'))
    const deck = new Box3().setFromObject(get('Deck'))
    expect(tank.min.y).toBeCloseTo(deck.max.y, 3)
    expect(deck.max.x).toBeGreaterThan(tank.max.x)
    const chrome = get('Flush plate').material as MeshStandardMaterial
    expect(chrome.metalness).toBeGreaterThan(.5)
    expect(chrome.color.r).toBeGreaterThan(.6)
    const lid = new Box3().setFromObject(get('Beveled lid'))
    for (const name of ['Flush button', 'Small flush button']) {
      const button = new Box3().setFromObject(get(name))
      expect(button.min.y).toBeGreaterThan(lid.max.y)
      expect(button.max.x).toBeLessThan(lid.max.x)
    }
    for (const cut of [0, .55, 1]) {
      ceramics.setCut(cut)
      const atOutlet = (name: string) => {
        const xyz = get(name).geometry.getAttribute('position')
        const points = new Set<string>()
        for (let i = 0; i < xyz.count; i++) {
          if (Math.abs(xyz.getY(i) - drain.y) < 1e-5) points.add(key(xyz.getX(i), xyz.getZ(i)))
        }
        return points
      }
      const bowl = atOutlet('Bowl'), pipe = atOutlet('Trapway')
      for (const radius of [drain.r, drain.r + .92]) for (let j = 0; j <= 32; j++) {
        const p = sweepAngle(j / 32, cut)
        const point = key(drain.x + Math.sin(p) * radius, Math.cos(p) * radius * DEPTH_SCALE)
        expect(bowl.has(point) && pipe.has(point)).toBe(true)
      }
    }
  } finally { ceramics.dispose() }
})

it('keeps the full water mirror inside the sectional basin and the glazed basin inside its casting', () => {
  const { solver, rings, rim, drain } = fixture(), ceramics = createCeramics(), pool = createPool()
  const ray = new Raycaster(), origin = new Vector3(), direction = new Vector3(0, 0, 1)
  ray.layers.enableAll()
  try {
    ceramics.update(solver.geometry, rings, 1, 64)
    const bowl = ceramics.group.getObjectByName('Bowl')!, casting = ceramics.group.getObjectByName('Pedestal')!
    const snap = solver.snapshot(), level = snap.bowl.waterLevel
    pool.update(snap, rings, 1)
    const mirror = ringAt(rings, level, { x: 0, y: 0, r: 0 })
    expect(bowlDepth(mirror)).toBeGreaterThan(13.7)
    expect(bowlPower(mirror)).toBe(4)
    expect(bowlPower(rim)).toBe(2)
    expect(bowlPower(drain)).toBe(2)
    expect(bowlDepth(rim)).toBeCloseTo(rim.r * DEPTH_SCALE)
    expect(bowlDepth(drain)).toBeCloseTo(drain.r * DEPTH_SCALE)
    const water = pool.mesh.geometry.getAttribute('position'), slice = pool.mesh.geometry.getAttribute('slice')
    let back = 0
    for (let i = 0; i < water.count; i++) {
      if (slice.getX(i)) continue
      back = Math.min(back, water.getZ(i))
      const x = Math.abs((water.getX(i) - mirror.x) / mirror.r), z = Math.abs(water.getZ(i) / bowlDepth(mirror))
      expect(x ** 4 + z ** 4).toBeLessThanOrEqual(1.00001)
    }
    expect(back).toBeCloseTo(-bowlDepth(mirror), 4)
    // Trace through the actual outer casting, glaze exterior and wet inner
    // wall. The broader water mirror must fit at every intermediate height.
    for (let y = drain.y + .2; y < rim.y - 1; y += .9) {
      const ring = ringAt(rings, y, { x: 0, y: 0, r: 0 })
      for (const fraction of [-.85, -.45, .05, .45, .85]) {
        ray.set(origin.set(ring.x + fraction * ring.r, y, -50), direction)
        const body = ray.intersectObject(casting), glaze = ray.intersectObject(bowl)
        expect(body.length).toBeGreaterThan(0)
        expect(glaze.length).toBeGreaterThanOrEqual(2)
        expect(glaze[0]!.distance - body[0]!.distance).toBeGreaterThan(0)
        expect(glaze[1]!.distance - glaze[0]!.distance).toBeGreaterThan(.6)
        if (y > rim.y * .35) {
          // A rapid inward fold in the dry shoulder casts a triangular
          // reflection under the seat. Sample the real wall at fixed x.
          origin.y += .2
          ray.set(origin, direction)
          const higher = ray.intersectObject(bowl)
          expect((higher[1]!.distance - glaze[1]!.distance) / .2).toBeLessThan(.11)
        }
      }
    }
  } finally { pool.dispose(); ceramics.dispose() }
})

function key(x: number, z: number) { return [Math.round(x * 1000), Math.round(z * 1000)].join(',') }

it.each([32, 64, 96])('welds each cut face to its shell without reversed cap triangles at %i segments', steps => {
  const { solver, rings } = fixture()
  const ceramics = createCeramics()
  try {
    ceramics.update(solver.geometry, rings, 1, steps)
    const priorities = new Set<number>()
    for (const obj of ceramics.group.children) {
      const shell = obj as Mesh
      if (!Array.isArray(shell.material)) continue
      const geo = shell.geometry, positions = geo.getAttribute('position'), ix = geo.index!
      const cap = geo.groups[1]!
      expect(shell.material[1]?.type).toBe('MeshBasicMaterial')
      expect(shell.material[1]?.polygonOffset).toBe(true)
      const bias = shell.material[1]!.polygonOffsetUnits
      expect(priorities.has(bias)).toBe(false)
      priorities.add(bias)
      const edge = new Set<string>()
      function point(i: number) { return [positions.getX(i), positions.getY(i), positions.getZ(i)].join(',') }
      for (let i = 0; i < cap.start; i++) {
        const j = ix.getX(i)
        if (positions.getZ(j) === 0) edge.add(point(j))
      }
      for (let i = cap.start; i < cap.start + cap.count; i += 3) {
        const a = ix.getX(i), b = ix.getX(i + 1), c = ix.getX(i + 2)
        if (!edge.has(point(a)) || !edge.has(point(b)) || !edge.has(point(c))) {
          throw new Error('Detached cut triangle in ' + shell.name)
        }
        const twiceArea = (positions.getX(b) - positions.getX(a)) * (positions.getY(c) - positions.getY(a))
          - (positions.getX(c) - positions.getX(a)) * (positions.getY(b) - positions.getY(a))
        if (twiceArea < 0) throw new Error('Folded section face in ' + shell.name)
      }
    }
    ceramics.setCut(0)
    const bowl = ceramics.group.getObjectByName('Bowl') as Mesh
    const position = bowl.geometry.getAttribute('position'), normal = bowl.geometry.getAttribute('normal')
    for (let i = 0; i < rings.length; i++) {
      const a = i * (steps + 1), b = a + steps
      for (const attr of [position, normal]) {
        expect([attr.getX(a), attr.getY(a), attr.getZ(a)]).toEqual([attr.getX(b), attr.getY(b), attr.getZ(b)])
      }
    }
  } finally { ceramics.dispose() }
})

it('keeps the inner crest regular and joins the rear outlet to the base casting', () => {
  const { solver, rings, drain, baseY } = fixture()
  const passage = trapPassage(drain), china = createCeramics()
  try {
    china.update(solver.geometry, rings, 1, 64)
    const geo = (china.group.getObjectByName('Trapway') as Mesh).geometry
    const xyz = geo.getAttribute('position'), normals = geo.getAttribute('normal'), row = 65
    const n = passage.rings.length, sample = new Vector3(), next = new Vector3()
    for (const start of [passage.weir, 2*n - 1 - passage.weir]) {
      for (let i = start - 5; i < start + 5; i++) for (let j = 0; j < row; j++) {
        const a = i * row + j, b = a + row
        expect(sample.fromBufferAttribute(xyz, a).distanceTo(next.fromBufferAttribute(xyz, b))).toBeGreaterThan(.12)
        expect(sample.fromBufferAttribute(normals, a).dot(next.fromBufferAttribute(normals, b))).toBeGreaterThan(.97)
      }
    }
    const foot = (china.group.getObjectByName('Base flange') as Mesh).geometry.getAttribute('position')
    const outlet = passage.rings.at(-1)!
    let rear = -Infinity
    for (let i = 0; i < foot.count; i++) {
      if (Math.abs(foot.getY(i) - baseY) < 1e-4 && foot.getZ(i) === 0) rear = Math.max(rear, foot.getX(i))
    }
    expect(rear).toBeCloseTo(outlet.x + outlet.r + .92, 3)
  } finally { china.dispose() }
})

it('refracts one fresh background per draw and releases its texture on resize and disposal', () => {
  const pool = createPool()
  const scene = new Scene(), camera = new PerspectiveCamera()
  const size = { w: 360, h: 280 }
  const draws: { visible: boolean; target: WebGLRenderTarget | null }[] = []
  let active: WebGLRenderTarget | null = null
  const renderer = {
    extensions: { has: () => true },
    getRenderTarget: () => active,
    setRenderTarget: (target: WebGLRenderTarget | null) => { active = target },
    getDrawingBufferSize: (out: Vector2) => out.set(size.w, size.h),
    render() { draws.push({ visible: pool.mesh.visible, target: active }) },
  } as unknown as WebGLRenderer
  pool.render(renderer, scene, camera)
  pool.render(renderer, scene, camera)
  expect(draws.map(d => d.visible)).toEqual([false, true, false, true])
  const target = draws[0]!.target!
  expect(draws[2]!.target).toBe(target)
  expect(draws[3]!.target).toBeNull()
  expect(target.texture).toBe(pool.mesh.material.uniforms.uBehind!.value)
  expect(target.samples).toBe(4)
  const release = vi.fn()
  target.addEventListener('dispose', release)
  size.w = 2048
  pool.render(renderer, scene, camera)
  expect(release).toHaveBeenCalledOnce()
  expect(target.width).toBe(1600)
  expect(draws[4]!.target).toBe(target)
  pool.mesh.visible = false
  pool.render(renderer, scene, camera)
  expect(draws.slice(6)).toEqual([{ visible: false, target: null }])
  pool.mesh.visible = true
  pool.render(renderer, scene, camera, 'low')
  expect(draws.at(-2)?.target).not.toBeNull()
  expect(draws.at(-2)?.target?.samples).toBe(0)
  expect(draws.at(-2)?.target?.width).toBe(1600)
  expect(draws.at(-1)?.target).toBeNull()
  pool.dispose()
  expect(release).toHaveBeenCalledTimes(2)
})

it('fills the shared siphon to the weir, exposes its meniscus and restores level and turbidity on seek', () => {
  const { solver, rings, drain } = fixture()
  const snap = solver.snapshot()
  const pool = createPool()
  const trap = pool.mesh.getObjectByName('Trap water')! as Mesh
  try {
    const frame = (level: number) => {
      pool.update({ ...snap, bowl: { ...snap.bowl, waterLevel: level } }, rings, 1)
      const geo = trap.geometry
      const xyz = geo.getAttribute('position')
      const points: number[] = []
      for (let i = 0; i < geo.drawRange.count; i++) {
        const j = i
        points.push(xyz.getX(j), xyz.getY(j), xyz.getZ(j))
      }
      return points
    }
    const wet = frame(0)
    expect(wet.length).toBeGreaterThan(0)
    const { rings: passage, weir } = trapPassage(drain)
    const atSurface = wet.filter((_, i) => i % 3 === 0 && Math.abs(wet[i + 1]!) < .002)
    expect(Math.max(...atSurface)).toBeGreaterThan(passage[weir]!.x - 1)
    expect(Math.max(...wet.filter((_, i) => i % 3 === 2))).toBeCloseTo(0, 5)
    // A closed trap behind opaque porcelain needs only the air/water surface.
    pool.update(snap, rings, 0)
    const closed = trap.geometry.getAttribute('position')
    const sliced = trap.geometry.getAttribute('slice')
    for (let i = 0; i < trap.geometry.drawRange.count; i++) {
      expect(sliced.getX(i)).toBe(0)
      expect(closed.getY(i)).toBeCloseTo(0)
    }
    const flushed = frame(-6)
    expect(flushed.length).toBeLessThan(wet.length)
    expect(Math.max(...flushed.filter((_, i) => i % 3 === 1))).toBeCloseTo(-6, 5)
    const contact = pool.mesh.geometry.getAttribute('contact')
    expect(contact.getX(0)).toBe(0)
    expect(contact.getX(contact.count - 1)).toBe(1)
    pool.update({ ...snap, bowl: { ...snap.bowl, turbidity: .85, tintHex: '#643e26' } }, rings, .4)
    expect(pool.mesh.material.uniforms.uCloud!.value).toBe(.85)
    expect(pool.mesh.material.uniforms.uTint!.value.getHex()).toBe(0x643e26)
    expect(frame(0)).toEqual(wet)
    expect(pool.mesh.material.uniforms.uCloud!.value).toBe(snap.bowl.turbidity)
  } finally { pool.dispose() }
})
