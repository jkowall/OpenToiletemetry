import { readFileSync } from 'node:fs'
import * as T from 'three'
import { describe, expect, it } from 'vitest'
import type { DerivedDataset } from '../../src/contracts/derived.ts'
import type { SimSnapshot } from '../../src/contracts/sim.ts'
import { createKinematicSolver } from '../../src/sim/index.ts'
import { compileForDataset } from '#source/ui-core/replay/compile.ts'
import { narrativeSolver } from '../lib/narrative-playback.ts'
import { narrativeScript } from '../lib/narrative.ts'
import { visualPieces } from './visual-pieces.ts'
import { createMatter } from './matter.ts'
import { bowlProfile, bowlRadius, ringAt } from './profile.ts'
import { flushWindowTicks } from '../../src/script/tail.ts'
import { cameraForScene, placeCamera } from './camera.ts'

const demo = JSON.parse(readFileSync(new URL('../../fixtures/demo/derived.json', import.meta.url), 'utf8')) as DerivedDataset

// Decode each closed component of the actual High-tier draw buffer. Test both
// directions since a small component may sit wholly inside a larger component.
function solids(mesh: T.Mesh, snap: SimSnapshot) {
  const pos = mesh.geometry.getAttribute('position'), ix = mesh.geometry.index!
  let first = 0, faceOffset = 0
  return snap.bodies.map(body => {
    const rows = (body.segments - 1) * 3 + 15
    const count = 2 + 32 * rows
    const vertices = Array.from({ length: count }, (_, i) => new T.Vector3().fromBufferAttribute(pos, first + i))
    const bounds = new T.Box3().setFromPoints(vertices)
    const triangles: T.Triangle[] = []
    while (faceOffset < mesh.geometry.drawRange.count && ix.getX(faceOffset) < first + count) {
      const a = ix.getX(faceOffset++) - first, b = ix.getX(faceOffset++) - first, c = ix.getX(faceOffset++) - first
      triangles.push(new T.Triangle(vertices[a]!, vertices[b]!, vertices[c]!))
    }
    first += count
    const centers: T.Vector3[] = []
    for (let i = 0; i < rows; i++) {
      const row = 1 + 32 * i
      if (i < 7 || i >= rows - 7) continue
      const center = new T.Vector3()
      for (let k = 0; k < 32; k++) center.add(vertices[row+k]!)
      centers.push(center.divideScalar(32))
    }

    return { bounds, vertices, triangles, centers }
  })
}

type Solid = ReturnType<typeof solids>[number]

function penetration(source: Solid, target: Solid) {
  if (!source.bounds.intersectsBox(target.bounds)) return 0
  const direction = new T.Vector3(1, .02371, .01659).normalize()
  const ray = new T.Ray(new T.Vector3(), direction), hit = new T.Vector3()
  let deepest = 0
  for (const p of source.vertices) {
    if (!target.bounds.containsPoint(p)) continue
    ray.origin.copy(p)
    let crossings = 0
    for (const tri of target.triangles) {
      if (ray.intersectTriangle(tri.a, tri.b, tri.c, false, hit)) crossings++
    }
    if (crossings % 2 === 0) continue
    let distance = Infinity
    for (const tri of target.triangles) {
      distance = Math.min(distance, tri.closestPointToPoint(p, hit).distanceToSquared(p))
    }
    deepest = Math.max(deepest, Math.sqrt(distance))
  }
  return deepest
}

/** Narrow phase for the heading audit. A bounding-sphere estimate falsely
 * counts nearby end faces and arcs passing above a submerged neighbour. */
function closeSurfaces(a: Solid, b: Solid, gap: number) {
  const box = a.bounds.clone().expandByScalar(gap)
  if (!box.intersectsBox(b.bounds)) return false
  const probe = new T.Vector3()
  for (const t of b.triangles) {
    box.setFromPoints([t.a,t.b,t.c]).expandByScalar(gap)
    for (const p of a.vertices) {
      if (box.containsPoint(p) && t.closestPointToPoint(p,probe).distanceToSquared(p) <= gap*gap) return true
    }
  }
  return false
}

const cases = [
  ['08ebde3a', false], ['e70bd75a', true], ['2cad6bce', false], ['4c73cfdb', true],
  ['46c980d7', true], ['332b4a29', true], ['ebe92487', false], ['1b0a5df5', false],
] as const

describe.each(cases)('settled components for %s', (prefix, floating) => {
  it.each([0, 7937])('limits penetration and keeps floaters at their draft with seed offset %i', seedOffset => {
    const visit = demo.sessions.find(s => s.id.startsWith('SE-' + prefix))!
    const compiled = compileForDataset(visit, demo)
    if (!compiled.ok) throw Error(compiled.error)
    const chart = narrativeScript(compiled.script, visit)
    const source = chart.playback?.source ?? chart
    const script = { ...source, seed: source.seed ^ seedOffset }
    const solver = createKinematicSolver(), matter = createMatter()
    solver.reset(script)
    const events = script.events.filter(e => e.kind === 'stool')
    let maximumDepth = 0, maximumTilt = 0, inspected = 0
    try {
      for (const release of events) {
        while (solver.snapshot().t < release.t1 + .75) solver.step()
        const snap = solver.snapshot()
        matter.update(snap, script, solver.geometry, 'high', false)
        const drawn = visualPieces(script).frame(snap)
        const parts = solids(matter.group.getObjectByName('Stool bodies') as T.Mesh, { ...snap, bodies: drawn.map(p => p.body) })
        if (release === events.at(-1)) {
          if (release.bristol === 2) {
            expect(parts).toHaveLength(2)
            const ends = parts.map(p => [p.vertices[0]!,p.vertices.at(-1)!])
            const pitch = (drawn[0]!.diameter+drawn[1]!.diameter)/2
            for (const a of ends[0]!) for (const b of ends[1]!) {
              expect(Math.hypot(a.x-b.x,a.z-b.z),'converging exposed tips in Top')
                .toBeGreaterThan(1.35*pitch)
            }
            if (!floating) {
              const view = new T.PerspectiveCamera(), aspect = 1.65
              placeCamera(view,cameraForScene('section',solver.geometry,aspect),aspect)
              const slopes = parts.map(part => {
                const start = part.centers[0]!.clone().project(view)
                const end = part.centers.at(-1)!.clone().project(view)
                return Math.atan2(end.y-start.y,aspect*(end.x-start.x))
              })
              expect(Math.abs(Math.sin(slopes[0]!-slopes[1]!)),'parallel stack in Section').toBeGreaterThan(.25)
            }
          }
          if (release.bristol === 3) expect(parts).toHaveLength(4)
          if (release.bristol === 5) expect(parts).toHaveLength(floating ? 8 : 10)
        }
        for (let i = 0; i < parts.length; i++) {
          const a = parts[i]!, body = drawn[i]!.body, radius = body.r[Math.floor(body.segments / 2)]!
          expect(a.bounds.max.y).toBeLessThan(solver.geometry.rimY)
          if (body.bristol === 2) {
            expect(drawn[i]!.diameter).toBeGreaterThanOrEqual(release.diameterCm * .90)
            expect(a.vertices[0]!.distanceTo(a.vertices.at(-1)!) / drawn[i]!.diameter).toBeLessThan(7.5)
          }
          if (body.bristol === 5) {
            const aspect = a.vertices[0]!.distanceTo(a.vertices.at(-1)!) / drawn[i]!.diameter
            expect(aspect).toBeGreaterThanOrEqual(.88)
            expect(aspect).toBeLessThanOrEqual(1.50)
          }
          if (!floating && body.bristol === 2) {
            const length = a.centers.slice(1).reduce((distance, point, j) => distance + point.distanceTo(a.centers[j]!), 0)
            // A shallow single arc keeps several firm pieces from tracing a ring.
            expect(a.centers[0]!.distanceTo(a.centers.at(-1)!) / length).toBeGreaterThan(.94)
          }
          if (floating) {
            const ys = a.centers.map(p => p.y)
            maximumTilt = Math.max(maximumTilt, (Math.max(...ys) - Math.min(...ys)) / radius)
            const draft = snap.bowl.waterLevel - ys[Math.floor(ys.length / 2)]!
            const nominal = drawn[i]!.diameter / 2
            expect(draft / nominal).toBeCloseTo(.30, 1)
          }
          for (let j = 0; j < parts.length; j++) {
            if (i === j) continue
            maximumDepth = Math.max(maximumDepth, penetration(a, parts[j]!) / radius)
            inspected++
          }
        }
      }
      expect(inspected).toBeGreaterThan(0)
      expect(maximumDepth).toBeLessThanOrEqual(.15)
      expect(maximumTilt).toBeLessThan(.02)
    } finally { matter.dispose() }
  })
})

it.each([0,7937])('packs pellet shells into two to four touching groups without collinear triples, seed offset %i', offset => {
  const visit = demo.sessions.find(s => s.id.startsWith('SE-1b0a5df5'))!
  const compiled = compileForDataset(visit,demo)
  if (!compiled.ok) throw Error(compiled.error)
  const script = {...compiled.script, seed: compiled.script.seed ^ offset}
  const solver = createKinematicSolver(), matter = createMatter()
  solver.reset(script)
  try {
    const end = script.events.filter(e=>e.kind==='stool').at(-1)!.t1 + .6
    while (solver.snapshot().t < end) solver.step()
    const snap=solver.snapshot(), drawn=visualPieces(script).frame(snap)
    matter.update(snap,script,solver.geometry,'high',false)
    const parts=solids(matter.group.getObjectByName('Stool bodies') as T.Mesh,{...snap,bodies:drawn.map(p=>p.body)})
    const centres=parts.map(p=>p.centers[Math.floor(p.centers.length/2)]!)
    const size=Math.max(...drawn.map(p=>p.diameter))
    expect(Math.max(...centres.map(p=>p.x))-Math.min(...centres.map(p=>p.x))).toBeGreaterThan(2*size)
    expect(Math.max(...centres.map(p=>p.z))-Math.min(...centres.map(p=>p.z))).toBeGreaterThan(2*size)
    // Connected components of surfaces within a tenth of the smaller radius.
    const groups: number[][] = []
    const pending = new Set(parts.keys())
    while (pending.size) {
      const group = [pending.values().next().value!]
      pending.delete(group[0]!)
      for (const i of group) for (const j of pending) {
        const gap = .05*Math.min(drawn[i]!.diameter,drawn[j]!.diameter)
        if (!closeSurfaces(parts[i]!,parts[j]!,gap)) continue
        group.push(j)
        pending.delete(j)
      }
      groups.push(group)
    }
    expect(groups.length).toBeGreaterThanOrEqual(2)
    expect(groups.length).toBeLessThanOrEqual(4)
    expect(groups.every(group => group.length >= 2)).toBe(true)
    let nearby = 0
    for (let i=0;i<centres.length;i++) {
      const a=centres[i]!
      const neighbours=centres.filter((p,j)=>j!==i && Math.hypot(p.x-a.x,p.z-a.z)<.72*(drawn[i]!.diameter+drawn[j]!.diameter))
      nearby += neighbours.length
      for (let j=0;j<neighbours.length;j++) for (let k=0;k<j;k++) {
        const b=neighbours[j]!, c=neighbours[k]!
        const cosine=((b.x-a.x)*(c.x-a.x)+(b.z-a.z)*(c.z-a.z)) /
          (Math.hypot(b.x-a.x,b.z-a.z)*Math.hypot(c.x-a.x,c.z-a.z))
        expect(cosine,'collinear pellet triple').toBeGreaterThan(-.97)
      }
    }
    expect(nearby).toBeGreaterThan(0)
  } finally { matter.dispose() }
})

it.each(['2cad6bce','4c73cfdb'])('separates the settled %s pieces in Hero and Top', prefix => {
  const visit = demo.sessions.find(s => s.id.startsWith('SE-'+prefix))!
  const compiled = compileForDataset(visit,demo)
  if (!compiled.ok) throw Error(compiled.error)
  const chart = narrativeScript(compiled.script,visit), script = chart.playback?.source ?? chart
  const solver = createKinematicSolver(), matter = createMatter()
  solver.reset(script)
  try {
    const end = script.events.filter(e=>e.kind==='stool').at(-1)!.t1+.9
    while (solver.snapshot().t<end) solver.step()
    const snap = solver.snapshot(), drawn = visualPieces(script).frame(snap)
    matter.update(snap,script,solver.geometry,'high',false)
    const parts = solids(matter.group.getObjectByName('Stool bodies') as T.Mesh,{...snap,bodies:drawn.map(p=>p.body)})
    for (const preset of ['hero','top'] as const) {
      const aspect = 1.65, camera = new T.PerspectiveCamera()
      placeCamera(camera,cameraForScene(preset,solver.geometry,aspect),aspect)
      const stations = parts.map((part,i) => part.centers.map(p => {
        const depth = -p.clone().applyMatrix4(camera.matrixWorldInverse).z
        const projected = p.clone().project(camera)
        const r = drawn[i]!.diameter*.5/(depth*Math.tan(camera.fov*Math.PI/360))
        return {x:aspect*projected.x,y:projected.y,r}
      }))
      for (const spine of stations) {
        const joined = stations.filter(other => other!==spine && spine.some(p =>
          other.some(q => Math.hypot(q.x-p.x,q.y-p.y) < p.r+q.r)))
        expect(joined.length,`three connected projections in ${preset}`).toBeLessThan(2)
      }
    }
  } finally { matter.dispose() }
})

it.each(['08ebde3a','46c980d7','2cad6bce','4c73cfdb','e70bd75a'])(
  'keeps hanging and landing pieces clear of earlier arrivals in %s', prefix => {
    const visit = demo.sessions.find(s => s.id.startsWith('SE-' + prefix))!
    const compiled = compileForDataset(visit, demo)
    if (!compiled.ok) throw Error(compiled.error)
    const chart = narrativeScript(compiled.script, visit)
    const script = chart.playback?.source ?? chart
    const plan = visualPieces(script), solver = createKinematicSolver(), matter = createMatter()
    solver.reset(script)
    try {
      for (const release of plan.all.slice(1)) {
        for (const offset of [-.08, .06, .13, .21, .32, .45]) {
          while (solver.snapshot().t < release.release + offset) solver.step()
          const snap = solver.snapshot(), drawn = plan.frame(snap)
          matter.update(snap, script, solver.geometry, 'high', false)
          const parts = solids(matter.group.getObjectByName('Stool bodies') as T.Mesh, { ...snap, bodies: drawn.map(p => p.body) })
          const index = drawn.findIndex(p => p.body.id === release.body.id)
          expect(index).toBeGreaterThan(0)
          for (let j = 0; j < index; j++) {
            const depth = Math.max(penetration(parts[index]!, parts[j]!), penetration(parts[j]!, parts[index]!))
            expect(depth, `arrival ${index}, prior ${j}, time ${snap.t}`).toBeLessThanOrEqual(.15 * release.diameter / 2)
          }
        }
      }
    } finally { matter.dispose() }
  })

it('seeds the first pair of floating type four pieces with distinct headings and curvature', () => {
  const visit = demo.sessions.find(s => s.id.startsWith('SE-e70bd75a'))!
  const compiled = compileForDataset(visit,demo)
  if (!compiled.ok) throw Error(compiled.error)
  const chart = narrativeScript(compiled.script,visit), script = chart.playback?.source ?? chart
  const solver = createKinematicSolver(), matter = createMatter()
  solver.reset(script)
  try {
    while (solver.snapshot().t < script.events.find(e => e.kind === 'stool')!.t1 + .75) solver.step()
    const snap = solver.snapshot()
    const angles = []
    for (const seed of [script.seed, script.seed ^ 731]) {
      matter.update(snap, { ...script, seed }, solver.geometry,'high',false)
      const parts = solids(matter.group.getObjectByName('Stool bodies') as T.Mesh,snap)
      expect(parts).toHaveLength(2)
      const headings = parts.map(p => {
        const chord = p.centers.at(-1)!.clone().sub(p.centers[0]!)
        return Math.atan2(chord.z,chord.x)
      })
      expect(Math.abs(Math.sin(headings[0]! - headings[1]!))).toBeGreaterThan(.15)
      angles.push(headings)
    }
    expect(angles[0]).not.toEqual(angles[1])
  } finally { matter.dispose() }
})

it.each([2, 3, 4])('keeps near type %i axes between 25 and 65 degrees at three diameters and eight seeds', bristol => {
  const visit = demo.sessions.find(s => s.id.startsWith('SE-2cad6bce'))!
  const compiled = compileForDataset(visit, demo)
  if (!compiled.ok) throw Error(compiled.error)
  const source = compiled.script
  let neighbours = 0
  for (const diameter of [1.5, 2.75, 4]) for (let i = 0; i < 8; i++) {
    const script = { ...source, seed: source.seed ^ Math.imul(i+1, 4787),
      events: source.events.map(e => e.kind === 'stool' ? { ...e, bristol, diameterCm: diameter } : e) }
    const solver = createKinematicSolver(), matter = createMatter()
    try {
      solver.reset(script)
      const end = script.events.filter(e => e.kind === 'stool').at(-1)!.t1 + .8
      while (solver.snapshot().t < end) solver.step()
      const snap = solver.snapshot(), drawn = visualPieces(script).frame(snap)
      matter.update(snap, script, solver.geometry, 'high', false)
      const parts = solids(matter.group.getObjectByName('Stool bodies') as T.Mesh, { ...snap, bodies: drawn.map(p => p.body) })
      for (const part of parts) expect(part.bounds.max.y, 'pile above rim').toBeLessThan(solver.geometry.rimY)
      const headings = parts.map(part => {
        const chord = part.centers.at(-1)!.clone().sub(part.centers[0]!)
        return Math.atan2(chord.z,chord.x)
      })
      for (let i = 0; i < headings.length; i++) for (let j = 0; j < i; j++) for (let k = 0; k < j; k++) {
        const angle = (a: number, b: number) => Math.abs(Math.sin(headings[a]! - headings[b]!))
        expect(Math.max(angle(i,j),angle(i,k),angle(j,k)), `three projected nearly parallel arcs, seed ${script.seed} / diameter ${diameter} / ${headings}`)
          .toBeGreaterThan(Math.sin(Math.PI / 9))
      }
      for (let j = 0; j < parts.length; j++) for (let k = 0; k < j; k++) {
        const a = parts[j]!, b = parts[k]!
        const span = Math.max(a.centers[0]!.distanceTo(a.centers.at(-1)!), b.centers[0]!.distanceTo(b.centers.at(-1)!))
        const center = (p: Solid) => p.centers[Math.floor(p.centers.length/2)]!
        if (center(a).distanceTo(center(b)) < span) {
          const delta = Math.acos(Math.min(1,Math.abs(Math.cos(headings[j]!-headings[k]!))))
          expect(T.MathUtils.radToDeg(delta),`pair at one piece length, seed ${script.seed}`).toBeGreaterThanOrEqual(15)
          expect(T.MathUtils.radToDeg(delta),`pair at one piece length, seed ${script.seed}`).toBeLessThanOrEqual(75)
        }
        const sum = (drawn[j]!.diameter + drawn[k]!.diameter) / 2
        const gap = Math.min(drawn[j]!.diameter, drawn[k]!.diameter)
        const near = a.centers.some(p => b.centers.some(q => p.distanceToSquared(q) < (1.18*sum+gap)**2))
        if (!near || !(closeSurfaces(a,b,gap) || closeSurfaces(b,a,gap))) continue
        const chord = a.centers.at(-1)!.clone().sub(a.centers[0]!).normalize()
        const other = b.centers.at(-1)!.clone().sub(b.centers[0]!).normalize()
        const degrees = T.MathUtils.radToDeg(Math.acos(Math.min(1, Math.abs(chord.dot(other)))))
        expect(degrees, `seed ${script.seed}, diameter ${diameter}`).toBeGreaterThanOrEqual(25)
        expect(degrees, `seed ${script.seed}, diameter ${diameter}, pair ${j}/${k}`).toBeLessThanOrEqual(65)
        neighbours++
      }
    } finally { matter.dispose() }
  }
  expect(neighbours).toBeGreaterThan(0)
}, 60_000)

it.each(['08ebde3a', '46c980d7', '2cad6bce', '4c73cfdb', 'e70bd75a', '62ef3061'])(
  'keeps the generated %s solids separate through intake and discharge', prefix => {
    const visit = demo.sessions.find(s => s.id.startsWith('SE-' + prefix))!
    const compiled = compileForDataset(visit,demo)
    if (!compiled.ok) throw Error(compiled.error)
    const script = compiled.script, solver = createKinematicSolver(), matter = createMatter()
    const window = flushWindowTicks(script), plan = visualPieces(script)
    solver.reset(script)
    const rings = bowlProfile(solver.geometry), wall = { ...rings[0]! }
    let pairs = 0, draftChecks = 0
    try {
      for (const offset of [6, 8, 11, 12, 15, 22, 29, 36, 40, 43, 44, 49, 55, 64, 69, 72, 85, 96, 105, 120, 127, 147, 149, 176, 218]) {
        while (solver.snapshot().tick < window.startTick + offset) solver.step()
        const snap = solver.snapshot(), drawn = plan.frame(snap)
        matter.update(snap, script, solver.geometry, 'high', false, 1, rings)
        const mesh = matter.group.getObjectByName('Stool bodies') as T.Mesh
        // The intake retires leading components in queue order. Decode only
        // the live suffix, even when the physics snapshot still lists them all.
        let vertices = 0, first = drawn.length
        const indices = mesh.geometry.index!
        for (let i=0;i<mesh.geometry.drawRange.count;i++) vertices=Math.max(vertices,indices.getX(i)+1)
        while (vertices > 0 && first > 0) {
          const rows = (drawn[--first]!.body.segments - 1) * 3 + 15
          vertices -= 2 + 32 * rows
        }
        expect(vertices).toBe(0)
        const active = drawn.slice(first)
        const parts = solids(mesh, { ...snap, bodies: active.map(p => p.body) })
        for (let i = 0; i < parts.length; i++) {
          const part = parts[i]!, radius = active[i]!.diameter / 2
          for (let j = 0; j < i; j++) {
            const other = parts[j]!
            const amount = Math.max(penetration(part,other), penetration(other,part))
            expect(amount, `tick ${offset}, bodies ${i}/${j}`).toBeLessThanOrEqual(.15 * Math.min(radius, active[j]!.diameter / 2))
            const gap=2*Math.min(radius,active[j]!.diameter/2)
            if (Math.min(part.bounds.min.y,other.bounds.min.y)>rings[0]!.y &&
                (closeSurfaces(part,other,gap) || closeSurfaces(other,part,gap))) {
              const a=part.centers.at(-1)!.clone().sub(part.centers[0]!).normalize()
              const b=other.centers.at(-1)!.clone().sub(other.centers[0]!).normalize()
              const degrees=T.MathUtils.radToDeg(Math.acos(Math.min(1,Math.abs(a.dot(b)))))
              expect(degrees, `near headings at ${offset}, ${i}/${j}`).toBeGreaterThanOrEqual(25)
              expect(degrees, `near headings at ${offset}, ${i}/${j}`).toBeLessThanOrEqual(65)
            }
            pairs++
          }
          if (prefix !== 'e70bd75a') continue
          draftChecks++
          // The freeboard of an arriving floater falls away at immersion.
          // Later exposed vertices in the basin require a lower solid.
          const freeboard = offset < 45 ? .9 * radius : .01
          const exposed = part.vertices.some(v => {
            if (v.y <= snap.bowl.waterLevel + freeboard || v.y < rings[0]!.y || v.z > 0) return false
            ringAt(rings, v.y, wall)
            return bowlRadius(wall, v.x - wall.x, v.z) <= .99 * wall.r
          })
          if (!exposed) continue
          const lower = parts.slice(0,i).some(other => other.bounds.min.y < part.bounds.min.y && closeSurfaces(part,other,.20*radius))
          expect(lower, `floating piece ${i} exposed without support at tick ${offset}`).toBe(true)
        }
      }
      expect(pairs).toBeGreaterThan(0)
      if (prefix === 'e70bd75a') expect(draftChecks).toBeGreaterThan(30)
    } finally { matter.dispose() }
  }, 30_000)

it('keeps the wet paper surface outside floating type five pieces through the flush', () => {
  const visit = demo.sessions.find(s => s.id.startsWith('SE-332b4a29'))!
  const compiled = compileForDataset(visit,demo)
  if (!compiled.ok) throw Error(compiled.error)
  const chart = narrativeScript(compiled.script,visit)
  const script = chart.playback?.source ?? chart
  const physics = createKinematicSolver(), player = narrativeSolver(physics,chart)
  const plan = visualPieces(script), matter = createMatter()
  player.reset(chart)
  try {
    for (const second of [44,45.3,46.2,46.8]) {
      while (player.snapshot().t < second) player.step()
      const snap = physics.snapshot(), drawn = plan.frame(snap)
      matter.update(snap,script,physics.geometry,'high',false)
      const parts = solids(matter.group.getObjectByName('Stool bodies') as T.Mesh, { ...snap, bodies: drawn.map(v => v.body) })
      const paper = (matter.group.getObjectByName('Paper sheets') as T.Mesh).geometry
      const positions = paper.getAttribute('position'), faces = paper.index!
      const samples: T.Vector3[] = []
      for (let i = 0; i < paper.drawRange.count; i += 3) {
        const a = new T.Vector3().fromBufferAttribute(positions,faces.getX(i))
        const b = new T.Vector3().fromBufferAttribute(positions,faces.getX(i+1))
        const c = new T.Vector3().fromBufferAttribute(positions,faces.getX(i+2))
        samples.push(a,b,c,a.clone().add(b).add(c).divideScalar(3))
      }
      expect(samples.length).toBeGreaterThan(0)
      expect(parts).toHaveLength(8)
      const sheet = { vertices: samples, bounds: new T.Box3().setFromPoints(samples), triangles: [], centers: [] }
      for (const part of parts) expect(penetration(sheet,part)).toBe(0)
    }
  } finally { matter.dispose() }
})
