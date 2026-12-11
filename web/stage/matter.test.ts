import * as T from 'three'
import { readFileSync } from 'node:fs'
import type { DerivedDataset } from '../../src/contracts/derived.ts'
import { compileForDataset } from '#source/ui-core/replay/compile.ts'
import { narrativeScript } from '../lib/narrative.ts'
import { narrativeSolver } from '../lib/narrative-playback.ts'
import { describe, expect, it } from 'vitest'
import type { SimSnapshot, StoolBody } from '../../src/contracts/sim.ts'
import { createKinematicSolver, FIXTURE_SCRIPTS } from '../../src/sim/index.ts'
import { visualPieces } from './visual-pieces.ts'
import { seatPort } from './origin.ts'
import { createMatter } from './matter.ts'
import { createCeramics } from './porcelain.ts'
import { BowlContacts } from './bowl-contacts.ts'
import { bowlRadius, bowlProfile, SEAT_RISE, ringAt } from './profile.ts'

function fixture(index: number, t = 0) {
  const script = FIXTURE_SCRIPTS[index]!
  const solver = createKinematicSolver()
  solver.reset(script)
  for (let tick = 0; tick < Math.round(t * 120); tick++) solver.step()
  return { script, snap: solver.snapshot(), geometry: solver.geometry }
}

function sinkingDemo() {
  const data: DerivedDataset = JSON.parse(readFileSync(new URL('../../fixtures/demo/derived.json', import.meta.url), 'utf8'))
  const session = data.sessions.find(s => s.stool?.bristol === 4 && s.stool.activeEvacuationS === 187)!
  const compiled = compileForDataset(session, data)
  if (!compiled.ok) throw Error(compiled.error)
  const script = narrativeScript(compiled.script, session)
  const solver = narrativeSolver(createKinematicSolver(), script)
  solver.reset(script)
  return { script, solver }
}

function mesh(group: T.Group, name: string) {
  const obj = group.getObjectByName(name)
  if (!(obj instanceof T.Mesh)) throw new Error(`Missing mesh: ${name}`)
  return obj
}

function livePositions(m: T.Mesh) {
  const ix = m.geometry.index!
  const pos = m.geometry.getAttribute('position')
  const last = Math.max(...ix.array.slice(0, m.geometry.drawRange.count))
  return Array.from({ length: last + 1 }, (_, i) => new T.Vector3().fromBufferAttribute(pos, i))
}

function checkWinding(m: T.Mesh) {
  const pos = livePositions(m), index = m.geometry.index!, normals = m.geometry.getAttribute('normal')
  const expected = new T.Vector3(), tmp = new T.Vector3()
  for (let i = 0; i < m.geometry.drawRange.count; i += 3) {
    const a = index.getX(i), b = index.getX(i + 1), c = index.getX(i + 2)
    const face = pos[b]!.clone().sub(pos[a]!).cross(tmp.copy(pos[c]!).sub(pos[a]!))
    if (face.lengthSq() < .000000001) continue
    expected.fromBufferAttribute(normals, a).add(tmp.fromBufferAttribute(normals, b)).add(tmp.fromBufferAttribute(normals, c))
    expect(face.normalize().dot(expected.normalize()), `${m.name}, triangle ${i / 3}`).toBeGreaterThan(0)
  }
}

describe('formed stool', () => {
  it('casts only the settled sinking spines and clears their shadows on rewind or flush', () => {
    const { script, snap, geometry } = fixture(1, 34)
    const contacts = new BowlContacts(), matter = createMatter(contacts)
    try {
      const draw = (frame: SimSnapshot, current = script) => matter.update(frame, current, geometry, 'high', false)
      draw(snap)
      const count = contacts.count.value
      expect(count).toBeGreaterThan(0)
      const expected = contacts.starts.value.slice(0, count * 4)
      const vertices = livePositions(mesh(matter.group, 'Stool bodies'))
      const first = vertices.slice(1+7*32,1+8*32).reduce((sum,p) => sum.add(p), new T.Vector3()).divideScalar(32)
      expect(new T.Vector3().fromArray(expected).distanceTo(first)).toBeLessThan(.001)
      for (const altered of [
        { ...snap, bodies: [] },
        { ...snap, bodies: snap.bodies.map(body => ({ ...body, attached: true })) },
        { ...snap, bodies: snap.bodies.map(body => ({ ...body, bristol: 6 })) },
        { ...snap, bowl: { ...snap.bowl, flush: .4 } },
      ]) {
        draw(altered)
        expect(contacts.count.value).toBe(0)
      }
      draw(snap, { ...script, events: script.events.map(e => e.kind === 'stool' ? { ...e, pieceDensity: [.96] } : e) })
      expect(contacts.count.value).toBe(0)
      draw(snap)
      expect(contacts.count.value).toBe(count)
      expect(contacts.starts.value.slice(0, count * 4)).toEqual(expected)
    } finally { matter.dispose() }
  })

  it('releases a gently curved closed tube through the seat despite sharp solver joints', () => {
    const { script, snap, geometry } = fixture(1)
    const body: StoolBody = {
      id: 5, bristol: 4, eventIndex: 0, segments: 5, attached: true, submerged: .5,
      x: Float32Array.of(2, 3, 6, 6, 6), y: Float32Array.of(-2, -1, 1, 7, 15), r: Float32Array.of(.8, 1, 1, 1, 1),
    }
    const matter = createMatter()
    try {
      matter.update({ ...snap, bodies: [body] }, script, geometry, 'high', false)
      const m = mesh(matter.group, 'Stool bodies')
      checkWinding(m)
      const pos = livePositions(m)
      const finish = m.geometry.getAttribute('finish')
      const centers: T.Vector3[] = []
      for (let i = 0; i < body.segments; i++) {
        const ring = 1 + (7 + i * 3) * 32
        const center = pos[ring + 8]!.clone().lerp(pos[ring + 24]!, .5)
        if (i > 0) expect(center.y).toBeGreaterThan(centers.at(-1)!.y)
        if (i > 1) {
          const previous = centers[i - 1]!.clone().sub(centers[i - 2]!)
          expect(previous.angleTo(center.clone().sub(centers[i - 1]!))).toBeLessThan(.18)
        }
        centers.push(center)
      }
      expect(m.material.clippingPlanes).toBeNull()
      const ceramics = createCeramics()
      try {
        ceramics.update(geometry, bowlProfile(geometry), 1, 32)
        const pole = pos.at(-1)!
        const ray = new T.Raycaster(new T.Vector3(pole.x, pole.y + 10, pole.z), new T.Vector3(0,-1,0))
        const seat = ceramics.group.getObjectByName('Seat')!
        expect(ray.intersectObject(seat).some(hit => hit.point.y > pole.y)).toBe(true)
      } finally { ceramics.dispose() }
      expect(centers.at(-1)!.z).toBeLessThan(centers[0]!.z)
      // Both poles are a single indexed vertex. Every mesh edge has exactly
      // two incident faces, including the seam and the joins to the caps.
      const ix = m.geometry.index!, faces = new Map<string,number>()
      for (let j=0; j<m.geometry.drawRange.count; j+=3) {
        for (let k=0; k<3; k++) {
          const a=ix.getX(j+k), b=ix.getX(j+(k+1)%3)
          const key=[Math.min(a,b),Math.max(a,b)].join('/')
          faces.set(key,(faces.get(key) ?? 0)+1)
        }
      }
      expect(new Set(faces.values())).toEqual(new Set([2]))
      for (let i = 0; i < pos.length; i++) expect(finish.getX(i)).toBeGreaterThanOrEqual(.85)
    } finally { matter.dispose() }
  })

  it('constrains the capsule and modeled lobes to the tapered inlet before skinning', () => {
    const { script, snap, geometry } = fixture(1)
    const rings = bowlProfile(geometry), ring = { x: 0, y: 0, r: 0 }
    const body: StoolBody = {
      id: 3, bristol: 2, eventIndex: 0, segments: 3, attached: false, submerged: 1,
      x: Float32Array.of(7.8, 8.2, 9.3), y: Float32Array.of(-9.8, -8, -6), r: Float32Array.of(1.4, 1.4, 1.4),
    }
    const matter = createMatter()
    try {
      matter.update({ ...snap, bodies: [body] }, script, geometry, 'high', false, 1, rings)
      for (const p of livePositions(mesh(matter.group, 'Stool bodies'))) {
        ringAt(rings, p.y, ring)
        expect(p.y).toBeGreaterThanOrEqual(rings[0]!.y)
        expect(bowlRadius(ring, p.x - ring.x, p.z)).toBeLessThanOrEqual(ring.r + 1e-5)
      }
      expect(body.x[0]).toBeCloseTo(7.8)
    } finally { matter.dispose() }
  })

  it('gives the same chain distinct lumpy profiles for 2, 5 and 6, and grooves for 3', () => {
    const { script, geometry, snap } = fixture(1, 26.75)
    const matter = createMatter()
    try {
      const traces: string[] = []
      for (const type of [2, 3, 4, 5, 6]) {
        const body = { ...snap.bodies[0]!, bristol: type }
        matter.update({ ...snap, bodies: [body] }, script, geometry, 'high', false)
        const m = mesh(matter.group, type === 6 ? 'Loose stool fragments' : 'Stool bodies')
        const vertices = livePositions(m), sides = type === 6 ? 16 : 32
        const radii: number[] = []
        let widestRelief = 0
        // The axial span of a compact type 5 lump fits inside its two
        // shoulders. Measure every complete latitude between the two poles.
        for (let start=1; start+sides<vertices.length; start+=sides) {
          const ring = vertices.slice(start, start + sides)
          const center = ring.reduce((v,p) => v.add(p),new T.Vector3()).divideScalar(ring.length)
          const section = ring.map(p => p.distanceTo(center))
          widestRelief = Math.max(widestRelief, Math.max(...section) - Math.min(...section))
          radii.push(...section)
        }
        if ([2,5,6].includes(type)) expect(widestRelief).toBeGreaterThan(.1 * body.r[1]!)
        if (type <= 5) expect(m.geometry.getAttribute('finish').getX(100)).toBeGreaterThanOrEqual(.85)
        traces.push(radii.map(r => r.toFixed(2)).join(' '))
      }
      expect(new Set(traces).size).toBe(5)
    } finally { matter.dispose() }
  })
})

it('keeps triangle winding aligned with lit normals at tube ends, the docking bend and the settled coil', () => {
  const matter = createMatter()
  try {
    for (const [index, time] of [[0, 4], [1, 34], [1, 35.65], [1, 44.5], [3, 2.2]] as const) {
      const { script, snap, geometry } = fixture(index, time)
      matter.update(snap, script, geometry, 'high', false)
      for (const name of ['Stool bodies', 'Urine jet', 'Liquid stool plume', 'Splash crown']) {
        const obj = mesh(matter.group, name)
        if (obj.visible) checkWinding(obj)
      }
    }
  } finally { matter.dispose() }
})

describe('fluid and paper', () => {
  it('draws a continuous upper stream and a broken, reproducible liquid tail', () => {
    const { script, geometry, snap } = fixture(3, 2.13)
    const matter = createMatter()
    try {
      matter.update(snap, script, geometry, 'high', false)
      const jet = mesh(matter.group, 'Liquid stool plume')
      const pos = livePositions(jet)
      expect(jet.material.transparent).toBe(true)
      expect(jet.material.opacity).toBeGreaterThan(.7)
      expect(jet.material).toBe(mesh(matter.group, 'Loose stool fragments').material)
      expect(mesh(matter.group, 'Stool bodies').visible).toBe(false)
      // Index ranges are appended in triangle order. Adjacent ranges of
      // connected triangles are one continuous portion of the stream.
      const parts: {first: number; last: number}[] = []
      const faces = jet.geometry.index!
      for (let i = 0; i < jet.geometry.drawRange.count; i += 3) {
        const lo = Math.min(faces.getX(i), faces.getX(i+1), faces.getX(i+2))
        const hi = Math.max(faces.getX(i), faces.getX(i+1), faces.getX(i+2))
        const previous = parts.at(-1)
        if (!previous || lo > previous.last) parts.push({first:lo,last:hi})
        else previous.last = Math.max(previous.last, hi)
      }
      const heights = parts.map(p => pos[p.first]!.y - pos[p.last]!.y)
      expect(parts.length).toBeGreaterThan(1)
      expect(heights[0]).toBeGreaterThan(.48 * (geometry.rimY + SEAT_RISE - snap.bowl.waterLevel))
      expect(heights[0]).toBeGreaterThan(2.5 * Math.max(...heights.slice(1)))
      expect(new Set(heights.slice(1).map(h => h.toFixed(1))).size).toBeGreaterThan(1)
      expect(Math.max(...pos.map(p => p.y))).toBeCloseTo(geometry.rimY + SEAT_RISE, 1)
      expect(Math.min(...pos.map(p => p.y))).toBeLessThan(snap.bowl.waterLevel + 1.5)
      matter.update(snap, { ...script, seed: script.seed + 1 }, geometry, 'high', false)
      expect(livePositions(jet)).not.toEqual(pos)
      matter.update({ ...snap, t: snap.t + .02 }, script, geometry, 'high', false)
      expect(livePositions(jet)).not.toEqual(pos)
      // Particle order can change when the solver compacts a pool.
      const flipped = structuredClone(snap)
      const f = flipped.fluid
      for (const array of [f.x, f.y, f.vx, f.vy, f.kind, f.r, f.src]) array.subarray(0, f.count).reverse()
      matter.update(flipped, script, geometry, 'high', false)
      expect(livePositions(jet)).toEqual(pos)
    } finally { matter.dispose() }
  })

  it('tapers the urine jet as it accelerates and breaks it into droplets above impact', () => {
    const { script, geometry, snap } = fixture(0, 15)
    const matter = createMatter()
    try {
      // Isolate the stream from the real solver's splash particles.
      const f = structuredClone(snap.fluid)
      const urine = Array.from({ length: f.count }, (_, i) => i).filter(i => f.kind[i] === 0)
      const fluid = { count: urine.length, x: f.x, y: f.y, vx: f.vx, vy: f.vy, kind: f.kind, r: f.r, src: f.src }
      for (const key of ['x','y','vx','vy','kind','r','src'] as const) fluid[key].set(urine.map(i => f[key][i]!))
      matter.update({ ...snap, fluid }, script, geometry, 'high', false)
      const pos = livePositions(mesh(matter.group, 'Urine jet'))
      // Opposite points span the depth diameter independent of cosmetic offset.
      const finish = mesh(matter.group, 'Urine jet').geometry.getAttribute('finish')
      const last = pos.findLastIndex((_, i) => finish.getZ(i) === 0)
      expect(finish.getX(0)).toBeGreaterThan(finish.getX(last) * 1.2)
      expect(mesh(matter.group, 'Water droplets').visible).toBe(true)
      const lowFlow = { ...script, events: script.events.map(e => e.kind === 'urine' ? {
        ...e, curve: e.curve.map(p => ({ ...p, q: p.q / 4 })),
      } : e) }
      matter.update({ ...snap, fluid }, lowFlow, geometry, 'high', false)
      const narrow = livePositions(mesh(matter.group, 'Urine jet'))
      expect(narrow[2]!.distanceTo(narrow[6]!)).toBeLessThan(pos[2]!.distanceTo(pos[6]!))
    } finally { matter.dispose() }
  })

  it('keeps a resolvable refractive urine ribbon across camera distances and FOVs', () => {
    const { script, geometry, snap } = fixture(0, 15)
    const matter = createMatter()
    try {
      for (const [height, distance, fov] of [[240, 150, 48], [500, 90, 34]] as const) {
        const camera = new T.PerspectiveCamera(fov, 1, .1, 600)
        camera.position.z = distance
        camera.updateMatrixWorld()
        matter.update(snap, script, geometry, 'low', false, 1, undefined, snap.bowl.waterLevel, camera, height)
        const jet = mesh(matter.group, 'Urine jet')
        const vertices = livePositions(jet)
        for (const start of [0, 9, 18, 99, 189]) {
          const a = vertices[start]!.clone().project(camera), b = vertices[start + 4]!.clone().project(camera)
          expect(Math.hypot(a.x - b.x, a.y - b.y) * height / 2).toBeGreaterThanOrEqual(3)
        }
        expect(jet.material.opacity).toBeLessThan(1)
        expect(jet.material.transparent).toBe(true)
        expect(mesh(matter.group, 'Splash crown').visible).toBe(true)
      }
    } finally { matter.dispose() }
  })

  it('drapes a near-white, translucent sheet on the water and preserves the two-sided winding', () => {
    const { script, snap, geometry } = fixture(1)
    const matter = createMatter(), rings = bowlProfile(geometry)
    const draw = (y: number, soaked: number) => {
      const paper = [{ id: 4, x: 1, y, angle: .4, soaked }]
      matter.update({ ...snap, paper }, script, geometry, 'low', false, 1, rings)
      const sheet = mesh(matter.group, 'Paper sheets')
      checkWinding(sheet)
      return { sheet, pos: livePositions(sheet), light: sheet.geometry.getAttribute('color').getX(0) }
    }
    try {
      const dry = draw(geometry.rimY + 6, 0)
      expect(Math.max(...dry.pos.map(p => p.y))).toBeLessThan(geometry.rimY)
      const wet = draw(-.3, 1), mat = wet.sheet.material as T.MeshLambertMaterial
      expect(mat.isMeshLambertMaterial).toBe(true)
      expect(mat.side).toBe(T.DoubleSide)
      expect(mat.transparent && mat.opacity < 1).toBe(true)
      expect(wet.light).toBeLessThan(.75 * dry.light)
      const colors = wet.sheet.geometry.getAttribute('color')
      for (let i = 0; i < wet.pos.length; i++) {
        expect(colors.getY(i)).toBeGreaterThan(colors.getX(i))
        expect(colors.getZ(i)).toBeGreaterThanOrEqual(colors.getY(i))
      }
      const shader = { ...T.ShaderLib.lambert, uniforms: { ...T.ShaderLib.lambert.uniforms } }
      mat.onBeforeCompile(shader as Parameters<typeof mat.onBeforeCompile>[0],{} as T.WebGLRenderer)
      expect(Number(shader.uniforms.uSoakedOpacity!.value)).toBeLessThan(.7)
      expect(shader.fragmentShader).toContain('perforation')
      expect(shader.fragmentShader).toContain('embossed')
      // One continuous sheet of paper has a boundary and one height per planar point.
      expect(new Set(wet.pos.map(p => p.x + '/' + p.z)).size).toBe(wet.pos.length)
      const box = new T.Box3().setFromPoints(wet.pos), size = box.getSize(new T.Vector3())
      expect(size.y).toBeLessThan(.4 * Math.min(size.x, size.z))
      expect(size.y).toBeGreaterThan(.45)
      expect(box.max.z).toBeLessThan(0)
      expect(box.max.y).toBeLessThan(.2)
    } finally { matter.dispose() }
  })

  it('joins the live flush water into one wall film per emitter and clears it on rewind', () => {
    const { script, snap, geometry } = fixture(1), matter = createMatter()
    const rings = bowlProfile(geometry)
    const fluid = { count: 4, x: Float32Array.of(-10, -8, 10, 8), y: Float32Array.of(14, 1, 15, 2),
      r: new Float32Array(4).fill(.25), vx: new Float32Array(4), vy: new Float32Array(4),
      kind: new Uint8Array(4).fill(1), src: new Int16Array(4).fill(-1) }
    try {
      const active = { ...snap, fluid, bowl: { ...snap.bowl, flush: .8 } }
      matter.update(active, script, geometry, 'low', false, 1, rings)
      const film = mesh(matter.group, 'Rim wash')
      expect(film.visible).toBe(true)
      expect((film.material as T.MeshStandardMaterial).opacity).toBeCloseTo(.22 * .8)
      checkWinding(film)
      expect(mesh(matter.group, 'Water droplets').visible).toBe(false)
      const pos = livePositions(film)
      const sides = [pos.filter(p => p.x < 0), pos.filter(p => p.x > 0)]
      for (const points of sides) {
        const heights = [...new Set(points.map(p => p.y))].sort((a,b) => a-b)
        expect(heights.length).toBeGreaterThan(8)
        expect(heights.at(-1)! - heights[0]!).toBeGreaterThan(10)
        expect(points.every(p => p.z < 0)).toBe(true)
        for (const y of heights) {
          const across = points.filter(p => p.y === y)
          const width = Math.max(...across.flatMap(a => across.map(b => a.distanceTo(b))))
          expect(width).toBeGreaterThan(.18)
          expect(width).toBeLessThan(.39)
        }
        const ring = { x: 0, y: 0, r: 0 }
        for (const p of points) {
          ringAt(rings, p.y, ring)
          expect(bowlRadius(ring, p.x - ring.x, p.z) / ring.r).toBeCloseTo(.986, 3)
        }
      }
      matter.update({ ...active, fluid: { ...fluid, count: 1 } }, script, geometry, 'low', false, 1, rings)
      expect(film.geometry.drawRange.count).toBe(0)
      matter.update({ ...active, bowl: { ...snap.bowl, flush: 0 } }, script, geometry, 'low', false, 1, rings)
      expect(film.visible).toBe(false)
    } finally { matter.dispose() }
  })
})

it('anchors the soft aperture to the seat and shares it across drawing modes', () => {
  const { script, geometry, snap } = fixture(3)
  const event = script.events.find(e => e.kind === 'stool')!
  const matter = createMatter()
  try {
    for (const t of [event.t1, event.t0, event.t0 - .1, (event.t0 + event.t1) / 2]) {
      const frame = { ...snap, t }
      matter.update(frame, script, geometry, 'medium', false)
      const marker = mesh(matter.group, 'Seat aperture')
      expect(marker.visible).toBe(event.t0 <= t && t < event.t1)
      if (marker.visible) {
        expect(marker.position.x).toBe(geometry.stoolOrigin.x)
        expect(marker.material.depthTest).toBe(true)
        expect(marker.material.transparent).toBe(true)
        const port = seatPort(bowlProfile(geometry).at(-1)!, geometry.stoolOrigin.x)
        expect(marker.position.z).toBe(port.z)
        expect(marker.position.y - port.y).toBeLessThan(.3)
        expect(marker.geometry.type).toBe('PlaneGeometry')
        expect(marker.material.fragmentShader).toContain('alpha=.15*')
      }
    }
  } finally { matter.dispose() }
})

describe('retained bowl volume', () => {
  it('keeps every live triangle and droplet in the retained half at every detail level', () => {
    const matter = createMatter()
    const seen = new Set<string>()
    const matrix = new T.Matrix4(), point = new T.Vector3(), ring = { x: 0, y: 0, r: 0 }
    try {
      for (const [fixtureId, t] of [[0, 2.25], [0, 15], [0, FIXTURE_SCRIPTS[0]!.events.find(e => e.kind === 'urine')!.t1 + .04], [1, 34], [1, 44.5], [1, 45.8], [2, 7], [3, 2.2]] as const) {
        const { script, snap, geometry } = fixture(fixtureId, t)
        const rings = bowlProfile(geometry)
        for (const quality of ['low', 'medium', 'high'] as const) {
          matter.update(snap, script, geometry, quality, false, 1, rings)
          for (const obj of matter.group.children) {
            if (!(obj instanceof T.Mesh) || !obj.visible || obj.name === 'Seat aperture') continue
            // Flushed solids keep their unscaled CPU mesh as it crosses the
            // floor. The GPU clips it to the wet bore and the open cut plane.
            if (snap.bowl.flush && (obj.name === 'Stool bodies' || obj.name === 'Trap contents section')) {
              const shader = { ...T.ShaderLib.standard, uniforms: { ...T.ShaderLib.standard.uniforms } }
              ;(obj.material as T.Material).onBeforeCompile(shader as Parameters<T.Material['onBeforeCompile']>[0], {} as T.WebGLRenderer)
              expect(shader.uniforms.uFlushMask!.value).toBe(true)
              expect(shader.uniforms.uFlushPipe!.value.length).toBeGreaterThan(8)
              continue
            }
            const pos = obj.geometry.getAttribute('position')
            const ix = obj.geometry.index!
            const end = Math.min(ix.count, obj.geometry.drawRange.count)
            const instances = obj instanceof T.InstancedMesh ? obj.count : 1
            let nearest = -Infinity, overflow = -Infinity, bottom = Infinity
            for (let instance = 0; instance < instances; instance++) {
              if (obj instanceof T.InstancedMesh) obj.getMatrixAt(instance, matrix)
              else matrix.identity()
              for (let i = 0; i < end; i++) {
                point.fromBufferAttribute(pos, ix.getX(i)).applyMatrix4(matrix)
                nearest = Math.max(nearest, point.z)
                bottom = Math.min(bottom, point.y)
                if (point.y > geometry.rimY) continue
                ringAt(rings, point.y, ring)
                overflow = Math.max(overflow, bowlRadius(ring, point.x - ring.x, point.z) - .995 * ring.r)
              }
            }
            expect(nearest, `${obj.name} fixture ${fixtureId} time ${t} quality ${quality}`).toBeLessThanOrEqual(0)
            expect(bottom, obj.name).toBeGreaterThanOrEqual(rings[0]!.y)
            expect(overflow, `${obj.name} fixture ${fixtureId} time ${t} quality ${quality}`).toBeLessThanOrEqual(1e-5)
            seen.add(obj.name)
          }
        }
      }
      expect(seen).toEqual(new Set(['Stool bodies', 'Paper sheets', 'Urine jet', 'Liquid stool plume',
        'Splash crown', 'Water droplets', 'Urine droplets', 'Rim wash']))
    } finally { matter.dispose() }
  })

  it('preserves one disconnected closed mesh per hard pellet and uses fluid alone for type seven', () => {
    const matter = createMatter()
    try {
      const pellets = fixture(2, 7)
      expect(pellets.snap.bodies.length).toBeGreaterThan(1)
      matter.update(pellets.snap, pellets.script, pellets.geometry, 'high', false)
      const solid = mesh(matter.group, 'Stool bodies')
      const faces = solid.geometry.index!
      const pelletVertices = 2 + 15 * 32
      const parts = new Set<number>()
      for (let i = 0; i < solid.geometry.drawRange.count; i += 3) {
        const part = Math.floor(faces.getX(i) / pelletVertices)
        expect(Math.floor(faces.getX(i + 1) / pelletVertices)).toBe(part)
        expect(Math.floor(faces.getX(i + 2) / pelletVertices)).toBe(part)
        parts.add(part)
      }
      expect(parts.size).toBe(pellets.snap.bodies.length)
      const liquid = fixture(3, 2.2)
      matter.update(liquid.snap, liquid.script, liquid.geometry, 'high', false)
      expect(solid.visible).toBe(false)
      expect(mesh(matter.group, 'Liquid stool plume').visible).toBe(true)
    } finally { matter.dispose() }
  })

  it('draws a falling front, a detached tail and finite dribble on both sides of a pause and at the end', () => {
    const { script, snap, geometry } = fixture(0)
    const event = script.events.find(e => e.kind === 'urine')!
    const release = { ...event, t0: 1, t1: 5, curve: [
      { t: 1, q: 0 }, { t: 1.2, q: 12 }, { t: 2, q: 0 },
      { t: 3, q: 0 }, { t: 3.2, q: 12 }, { t: 5, q: 0 },
    ] }
    const matter = createMatter(), story = { ...script, events: [release] }
    const jet = mesh(matter.group, 'Urine jet')
    const crown = mesh(matter.group, 'Splash crown')
    const drops = mesh(matter.group, 'Urine droplets') as T.InstancedMesh
    function draw(t: number) {
      matter.update({ ...snap, t, tick: Math.round(t * 120) }, story, geometry, 'medium', false)
      return jet.visible ? livePositions(jet) : []
    }
    try {
      for (const start of [1, 3]) {
        const front = draw(start + .05)
        expect(front.length).toBeGreaterThan(0)
        expect(Math.min(...front.map(p => p.y))).toBeGreaterThan(snap.bowl.waterLevel + 10)
        expect(crown.visible).toBe(false)
        draw(start + .6)
        expect(crown.visible).toBe(true)
      }
      for (const stop of [2, 5]) {
        const tail = draw(stop + .04)
        expect(tail.length).toBeGreaterThan(0)
        expect(Math.max(...tail.map(p => p.y))).toBeLessThan(geometry.rimY + SEAT_RISE - .5)
        expect(mesh(matter.group, 'Seat aperture').visible).toBe(false)
        expect(drops.count).toBe(3)
        expect(draw(stop + .5)).toEqual([])
        expect(drops.count).toBe(0)
        expect(crown.visible).toBe(false)
        expect(draw(stop + .04)).toEqual(tail)
      }
    } finally { matter.dispose() }
  })
})

it('renders a continuous column to impact for positive flow below the particle quantum', () => {
  const { script, snap, geometry } = fixture(0, 15)
  const event = script.events.find(e => e.kind === 'urine')!
  const trickle = { ...script, events: [{ ...event, curve: [
    { t: event.t0, q: 0 }, { t: snap.t, q: .022 }, { t: event.t1, q: 0 },
  ] }] }
  const frame = { ...snap, urineRate: .022, fluid: { ...snap.fluid, count: 0 } }
  const matter = createMatter()
  try {
    matter.update(frame, trickle, geometry, 'high', false)
    const jet = mesh(matter.group, 'Urine jet')
    expect(jet.visible).toBe(true)
    checkWinding(jet)
    const points = livePositions(jet)
    const finish = jet.geometry.getAttribute('finish')
    const film = points.map((point, i) => ({ point, runoff: finish.getZ(i), across: finish.getW(i) }))
      .filter(v => v.runoff === 1)
    expect(film.length).toBeGreaterThan(7)
    expect(film[0]!.across).toBe(-1)
    expect(film[6]!.across).toBe(1)
    expect(film.at(-1)!.point.y).toBeCloseTo(snap.bowl.waterLevel)
    const ys = points.map(p => p.y)
    expect(Math.max(...ys)).toBeCloseTo(geometry.rimY + SEAT_RISE, 1)
    expect(Math.min(...ys)).toBeLessThanOrEqual(snap.bowl.waterLevel + .01)
    expect(mesh(matter.group, 'Splash crown').visible).toBe(true)
    expect(frame.urineRate).toBe(.022)
    expect(frame.fluid.count).toBe(0)
  } finally { matter.dispose() }
})

it('keeps the compact Bristol 5 shell facing outward while the flush moves it towards the intake', () => {
  const data = JSON.parse(readFileSync(new URL('../../fixtures/demo/derived.json', import.meta.url), 'utf8')) as DerivedDataset
  const visit = data.sessions.find(s => s.id.startsWith('SE-ebe92487'))!
  const result = compileForDataset(visit, data)
  if (!result.ok) throw Error(result.error)
  const replay = narrativeScript(result.script, visit), physical = createKinematicSolver()
  const solver = narrativeSolver(physical, replay), matter = createMatter()
  solver.reset(replay)
  try {
    for (const seconds of [36.9, 37.3]) {
      while (solver.snapshot().tick < Math.round(seconds * 120)) solver.step()
      const snap = physical.snapshot()
      expect(snap.bowl.flush).toBeGreaterThan(0)
      matter.update(snap, replay.playback?.source ?? replay, physical.geometry, 'high', false)
      const blobs = mesh(matter.group, 'Stool bodies')
      expect(blobs.visible).toBe(true)
      checkWinding(blobs)
    }
  } finally { matter.dispose() }
})

it('reuses settled buffers and notices in-place changes to borrowed chains and paper', () => {
  const { script, snap, geometry } = fixture(1, 44.5)
  const matter = createMatter()
  try {
    matter.update(snap, script, geometry, 'high', false)
    const body = mesh(matter.group, 'Stool bodies').geometry.getAttribute('position') as T.BufferAttribute
    const sheet = mesh(matter.group, 'Paper sheets').geometry.getAttribute('position') as T.BufferAttribute
    const bodyVersion = body.version, sheetVersion = sheet.version
    matter.update({ ...snap, t: snap.t + .02 }, script, geometry, 'high', false)
    expect(body.version).toBe(bodyVersion)
    expect(sheet.version).toBe(sheetVersion)
    // The rigid display body has its own settled pose. A borrowed solver
    // knot can drift without changing it, but a pin-state change moves it.
    snap.bodies[0]!.x[0] = snap.bodies[0]!.x[0]! + .04
    matter.update(snap, script, geometry, 'high', false)
    expect(body.version).toBe(bodyVersion)
    snap.bodies[0]!.attached = true
    snap.paper[0]!.angle += .02
    matter.update(snap, script, geometry, 'high', false)
    expect(body.version).toBeGreaterThan(bodyVersion)
    expect(sheet.version).toBeGreaterThan(sheetVersion)
    expect(mesh(matter.group, 'Stool bodies').geometry.getAttribute('position')).toBe(body)
    expect(mesh(matter.group, 'Paper sheets').geometry.getAttribute('position')).toBe(sheet)
  } finally { matter.dispose() }
})

it('reproduces each solid surface after switching seeds, including its crack coordinates', () => {
  const { script, snap, geometry } = fixture(1, 26.75)
  const alternate = { ...script, seed: script.seed ^ 9871 }
  const matter = createMatter()
  try {
    for (const bristol of [1, 2, 3, 4, 5, 6]) {
      const body = { ...snap.bodies[0]!, bristol }
      if (bristol === 1) body.segments = 1
      const frame = { ...snap, bodies: [body] }
      matter.update(frame, script, geometry, 'medium', false)
      const solid = mesh(matter.group, bristol === 6 ? 'Loose stool fragments' : 'Stool bodies'), expected = livePositions(solid)
      expect(expected.every(p => p.toArray().every(Number.isFinite)), `Bristol ${bristol} positions`).toBe(true)
      const finish = solid.geometry.getAttribute('finish').array.slice(0, expected.length * 4)
      matter.update(frame, alternate, geometry, 'medium', false)
      expect(livePositions(solid), `Bristol ${bristol} seed variation`).not.toEqual(expected)
      matter.update(frame, script, geometry, 'medium', false)
      expect(livePositions(solid)).toEqual(expected)
      expect(solid.geometry.getAttribute('finish').array.slice(0, expected.length * 4)).toEqual(finish)
    }
  } finally { matter.dispose() }
})

it('attenuates all matter materials using their per-fragment world depth, including instances', () => {
  const { script, snap, geometry } = fixture(3, 2.2)
  const matter = createMatter()
  try {
    matter.update(snap, script, geometry, 'high', false)
    for (const obj of matter.group.children) {
      if (!(obj instanceof T.Mesh) || obj.name === 'Seat aperture') continue
      const mat = obj.material as T.Material
      const template = mat.type === 'MeshLambertMaterial' ? T.ShaderLib.lambert : T.ShaderLib.standard
      const shader = { ...template, uniforms: { ...template.uniforms } }
      mat.onBeforeCompile(shader as Parameters<typeof mat.onBeforeCompile>[0], {} as T.WebGLRenderer)
      expect(shader.fragmentShader, obj.name).toContain('exp(-immersion')
      expect(shader.uniforms.uMatterLevel!.value, obj.name).toBe(snap.bowl.waterLevel)
      if (obj.name === 'Stool bodies') {
        expect(shader.uniforms.uStoolCloud!.value).toBe(snap.bowl.turbidity)
        expect(shader.fragmentShader).toContain('draft=smoothstep(')
        const coefficients = /exp\(-immersion\*vec3\(([^)]+)\)\)/.exec(shader.fragmentShader)![1]!.split(',').map(Number)
        expect(coefficients[0]).toBeGreaterThan(coefficients[2]!)
        expect(coefficients.every(k => Math.exp(-10 * k) >= .85)).toBe(true)
        expect(shader.fragmentShader).not.toMatch(/caustic/i)
      }
      if (obj instanceof T.InstancedMesh) expect(shader.vertexShader).toContain('point=instanceMatrix*point')
      // Above-water surfaces must keep their depth in the water refraction pass.
      expect(mat.depthWrite, obj.name).toBe(!['Rim wash','Paper sheets'].includes(obj.name))
    }
  } finally { matter.dispose() }
})

it('keeps floating fragments at the waterline on first contact, independent of seek history', () => {
  const { script, geometry, snap } = fixture(1)
  const event = script.events.find(e => e.kind === 'stool')!
  const materialize = (density: number) => ({ ...script, events: [
    { ...event, bristol: 6, preset: 'mushy' as const, pieceDensity: [density] },
  ] })
  const bodies = [1, 2, 3, 4, 5].map((id): StoolBody => ({
    id, eventIndex: 0, segments: 1, bristol: 6, attached: false, submerged: 1,
    x: Float32Array.of(2), y: Float32Array.of(-4), r: Float32Array.of(.7),
  }))
  const matter = createMatter()
  const draw = (density: number) => {
    matter.update({ ...snap, bodies }, materialize(density), geometry, 'high', false)
    return livePositions(mesh(matter.group, 'Loose stool fragments'))
  }
  try {
    const first = draw(.89)
    const bounds = bodies.map((_, i) => new T.Box3().setFromPoints(first.slice(i * 82, (i + 1) * 82)))
    expect(bounds.every(box => box.max.y > snap.bowl.waterLevel && box.min.y < snap.bowl.waterLevel)).toBe(true)
    expect(new Set(bounds.map(box => box.getSize(new T.Vector3()).length().toFixed(1))).size).toBeGreaterThan(2)
    expect(new Set(bounds.map(box => box.getCenter(new T.Vector3()).z.toFixed(1))).size).toBeGreaterThan(2)
    expect(Math.max(...draw(1.1).map(p => p.y))).toBeLessThan(-2)
    expect(draw(.89)).toEqual(first)
  } finally { matter.dispose() }
})

it('conserves scripted pole-to-pole arc length and diameter during extrusion, landing and rest', () => {
  const matter = createMatter()
  try {
    const { script, solver } = sinkingDemo()
    const geometry = solver.geometry, plan = visualPieces(script)
    for (const time of [11.5, 12.3, 13, 13.4, 13.6, 13.8, 14.2, 14.5, 15.2, 16, 16.7]) {
      while (solver.snapshot().tick < Math.round(time * 120)) solver.step()
      const snap = solver.snapshot()
      const body = snap.bodies[0]!
      const piece = plan.frame(snap)[0]!
      matter.update({ ...snap, bodies: [body] }, script, geometry, 'high', false)
      const pos = livePositions(mesh(matter.group, 'Stool bodies'))
      let actual = 0, girth = 0, nominal = 0
      let previous = pos[0]!
      for (let k = 0; k <= 3 * (piece.body.segments - 1); k++) {
        const start = 1 + (7 + k) * 32
        const center = pos[start]!.clone().lerp(pos[start + 16]!, .5)
        actual += center.distanceTo(previous)
        previous = center
        if (k % 3 !== 0 || k === 0) continue
        const i = k / 3
        if (i < piece.body.segments - 1) {
          girth += pos[start]!.distanceTo(pos[start+16]!)
          nominal += piece.diameter
        }
      }
      actual += previous.distanceTo(pos.at(-1)!)
      if (time >= 14.2 && !snap.bowl.flush) {
        expect(Math.max(...pos.map(p => p.y))).toBeLessThan(snap.bowl.waterLevel)
        if (snap.paper.length && time <= 16) {
          const sheets = livePositions(mesh(matter.group, 'Paper sheets'))
          const box = new T.Box3().setFromPoints(pos)
          expect(sheets.every(p => !box.containsPoint(p))).toBe(true)
        }
      }
      if (time >= 14.5) {
        const profile = bowlProfile(geometry), ring = { x: 0, y: 0, r: 0 }
        // Vertices flattened onto the wall still satisfy a simple inside/outside
        // check. Require clearance around the curved end, including its pole.
        for (const point of pos.slice(-8 * 32 - 1)) {
          ringAt(profile, point.y, ring)
          const radial = bowlRadius(ring, point.x - ring.x, point.z)
          expect(.991 * ring.r - radial, 'tail clearance').toBeGreaterThan(.015)
        }
      }
      if (time === 14.5) {
        const profile = bowlProfile(geometry), ring = { x: 0, y: 0, r: 0 }
        const gaps = pos.map(point => {
          ringAt(profile, point.y, ring)
          return .991 * ring.r - bowlRadius(ring, point.x - ring.x, point.z)
        })
        // A broad body bridges the sump on the sloping walls.
        expect(Math.min(...gaps)).toBeLessThan(1)
      }
      if (!snap.bowl.flush) {
        const emitted = piece.visible
        expect(Math.abs(actual / emitted - 1), String(time)).toBeLessThan(.02)
      }
      expect(Math.abs(girth / nominal - 1), String(time)).toBeLessThan(.1)
    }
  } finally { matter.dispose() }
})

it('leans the seated ribbon away from its aperture and connects it to the pool', () => {
  const { script, geometry, snap } = fixture(1, 10)
  const matter = createMatter()
  try {
    matter.update(snap, script, geometry, 'high', false)
    const pos = livePositions(mesh(matter.group, 'Urine jet'))
    const top = pos[0]!.clone().lerp(pos[4]!, .5)
    const bottom = pos.reduce((p, q) => q.y < p.y ? q : p)
    const marker = mesh(matter.group, 'Seat aperture')
    expect(marker.visible).toBe(true)
    expect(marker.position.y).toBeGreaterThan(top.y)
    expect(top.x - bottom.x).toBeGreaterThan(1.4)
    const remaining = (bottom.y - snap.bowl.waterLevel) / (top.y - snap.bowl.waterLevel)
    expect(Math.abs(remaining)).toBeLessThan(.04)
  } finally { matter.dispose() }
})

it('keeps the port over a released cap until the cap clears the seat plane', () => {
  const { script, solver } = sinkingDemo()
  const release = script.events.find(e => e.kind === 'stool')!
  const matter = createMatter(), geometry = solver.geometry
  let underneath = false, cleared = false
  try {
    for (let tick = 0; tick <= Math.ceil((release.t1 + .22) * 120); tick++) {
      const snap = solver.snapshot()
      if (snap.t > release.t1 && snap.bodies.length) {
        matter.update(snap, script, geometry, 'high', false)
        const top = Math.max(...livePositions(mesh(matter.group, 'Stool bodies')).map(p => p.y))
        const port = mesh(matter.group, 'Seat aperture')
        if (top >= geometry.rimY + SEAT_RISE - .72) {
          expect(port.visible).toBe(true)
          underneath = true
        } else if (!port.visible) cleared = true
      }
      solver.step()
    }
    expect(underneath && cleared).toBe(true)
  } finally { matter.dispose() }
})

it('retains complete Low cap rings and axial diversity on the irregular fracture faces', () => {
  const { script, geometry, snap } = fixture(1)
  const body: StoolBody = { id: 2, eventIndex: 0, segments: 1, bristol: 4, attached: false, submerged: 0,
    x: Float32Array.of(0), y: Float32Array.of(8), r: Float32Array.of(1) }
  const matter = createMatter()
  try {
    matter.update({ ...snap, bodies: [body] }, script, geometry, 'low', false)
    const solid = mesh(matter.group, 'Stool bodies')
    const normal = solid.geometry.getAttribute('normal'), pos = livePositions(solid)
    const angles = new Set<number>(), equator = new Set<number>()
    const count = livePositions(solid).length
    const pole = new T.Vector3().fromBufferAttribute(normal, count - 1).normalize()
    const x = new T.Vector3(0, 1, 0).cross(pole).normalize()
    const z = pole.clone().cross(x)
    for (let i = 0; i < count; i++) {
      const n = new T.Vector3().fromBufferAttribute(normal, i)
      const axial = n.dot(pole)
      angles.add(Math.round(Math.asin(T.MathUtils.clamp(axial, -1, 1)) * 180 / Math.PI))
      if (i >= 121 && i < 145) {
        const center = pos.slice(121,145).reduce((a,b) => a.add(b), new T.Vector3()).divideScalar(24)
        const radial = pos[i]!.clone().sub(center)
        equator.add(Math.round(Math.atan2(radial.dot(z), radial.dot(x)) * 180 / Math.PI))
      }
    }
    const largestGap = (values: Set<number>) => {
      const sorted = [...values].sort((a, b) => a - b)
      return Math.max(...sorted.slice(1).map((v, i) => v - sorted[i]!))
    }
    expect(angles.size).toBeGreaterThan(20)
    expect(largestGap(equator)).toBeLessThanOrEqual(32)
  } finally { matter.dispose() }
})
