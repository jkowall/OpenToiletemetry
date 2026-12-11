import { readFileSync } from 'node:fs'
import type { DerivedDataset } from '../../src/contracts/derived.ts'
import { createKinematicSolver } from '../../src/sim/index.ts'
import { compileForDataset } from '#source/ui-core/replay/compile.ts'
import { narrativeSolver } from '../lib/narrative-playback.ts'
import { narrativeScript } from '../lib/narrative.ts'
import { visualPieces } from './visual-pieces.ts'
import { createMatter } from './matter.ts'
import * as T from 'three'
import { expect, it } from 'vitest'
import { BodyArc, pieceDimensions } from './spine.ts'
import { createFormedWriter } from './stool-shape.ts'
import { Surface, surfaceMaterial } from './surface.ts'

const sides = 32, caps = 8, rows = 72
const highDetail = { sides, caps }
const fractions = [.1, .25, .4, .6, .8, 1]
const angles = Array.from({ length: 16 }, (_, j) => Math.PI * j / 16)
const seeds = [3, 31, 117, 719, 1541, 2711, 9013, 64177]

interface Row {
  radii: number[]
  mean: number
  widths: number[]
  at: number
  offAxis: number
}

// Inspect the actual Float32 upload. The axis provides a ruler for a bent
// body. It does not supply any radius or silhouette value to the assertions.
function profile(surface: Surface, arc: BodyArc, n: number, detail = highDetail): Row[] {
  const { sides, caps } = detail
  const pos = surface.mesh.geometry.getAttribute('position')
  const result: Row[] = []
  let first = 0
  const p = new T.Vector3(), t = new T.Vector3(), normal = new T.Vector3(), binormal = new T.Vector3()
  const previous = new T.Vector3(), turn = new T.Quaternion()
  const v = new T.Vector3()
  for (let k = -caps; k <= n + caps; k++) {
    const u = n ? T.MathUtils.clamp(k / n, 0, 1) : .5
    arc.point(u, p)
    arc.tangent(u, t)
    if (k === -caps) {
      normal.set(-t.y,t.x,0)
      if (normal.lengthSq() < .00001) normal.set(1,0,0)
      normal.normalize()
    } else normal.applyQuaternion(turn.setFromUnitVectors(previous, t))
    previous.copy(t)
    binormal.crossVectors(t, normal)
    const pole = k === -caps || k === n + caps, count = pole ? 1 : sides
    const x: number[] = [], y: number[] = []
    let at = 0
    for (let j = 0; j < count; j++) {
      v.fromBufferAttribute(pos, first++).sub(p)
      x.push(v.dot(normal))
      y.push(v.dot(binormal))
      at += v.dot(t) / count
    }
    const meanX = x.reduce((a,b) => a + b,0) / count, meanY = y.reduce((a,b) => a + b,0) / count
    const radii = x.map((value,j) => Math.hypot(value - meanX, y[j]! - meanY))
    const widths = angles.map(angle => {
      const projected = x.map((value, j) => value * Math.cos(angle) + y[j]! * Math.sin(angle))
      return Math.max(...projected) - Math.min(...projected)
    })
    result.push({ radii, widths, mean: radii.reduce((a,b) => a + b,0) / count,
      at: at + u * arc.length, offAxis: Math.hypot(meanX, meanY) })
  }
  return result
}

it.each([2, 3, 4])('exposes fixed material stations as the type %s extrusion grows', type => {
  const material = surfaceMaterial(), surface = new Surface(material), write = createFormedWriter()
  const arc = new BodyArc(), axialRows = 80
  const dims = pieceDimensions({ bristol: type, segments: 24, attached: false, r: Float32Array.of(1) }, 2, 20, 20)
  const first = 1 + (caps - 1) * sides
  function draw(fraction: number) {
    const axisLength = fraction * dims.hullLength
    arc.length = axisLength
    // In this frame material z is world x. Keep the leading shoulder fixed.
    arc.center.x = axisLength / 2
    surface.begin(2 + (axialRows + 2 * caps - 1) * sides)
    write(surface, type, 1, 933, sides, caps, axialRows, { ...dims, axisLength }, arc)
    surface.end(true)
    return ['position', 'color', 'finish', 'crease'].map(name => {
      const a = surface.mesh.geometry.getAttribute(name)
      return { size: a.itemSize, values: Float32Array.from(a.array) }
    })
  }
  try {
    const full = draw(1)
    for (const fraction of [.10, .25, .4, .6, .8, 1]) {
      const partial = draw(fraction)
      for (let channel = 0; channel < full.length; channel++) {
        const { size, values } = full[channel]!
        let error = 0
        for (let k = 0; k <= axialRows; k++) {
          const station = k * fraction
          // Compare only the material vertices represented in both uploads.
          if (Math.abs(station - Math.round(station)) > 1e-6) continue
          for (let v = 0; v < size * sides; v++) {
            const expected = values[size * (first + Math.round(station) * sides) + v]!
            const actual = partial[channel]!.values[size * (first + k * sides) + v]!
            error = Math.max(error, Math.abs(actual - expected))
          }
        }
        expect(error).toBeLessThan(.00001)
      }
    }
  } finally { surface.dispose(); material.dispose() }
})

it('uses one physical grain pitch across a formed side wall and both broken faces', () => {
  const material = surfaceMaterial(), surface = new Surface(material), write = createFormedWriter()
  const arc = new BodyArc()
  const dims = pieceDimensions({ bristol: 4, segments: 24, attached: false, r: Float32Array.of(1) }, 2, 15, 15)
  arc.length = dims.axisLength
  try {
    surface.begin(2 + (rows + 2 * caps - 1) * sides)
    write(surface, 4, 7, 5171, sides, caps, rows, dims, arc)
    surface.end(true)
    const xyz = surface.mesh.geometry.getAttribute('position')
    const grain = surface.mesh.geometry.getAttribute('finish')
    const ix = surface.mesh.geometry.index!
    let error = 0
    for (let i = 0; i < surface.mesh.geometry.drawRange.count; i++) {
      const a = ix.getX(i), b = ix.getX(i - i % 3 + (i + 1) % 3)
      const physical = Math.hypot(xyz.getX(a)-xyz.getX(b), xyz.getY(a)-xyz.getY(b), xyz.getZ(a)-xyz.getZ(b))
      const sample = Math.hypot(grain.getY(a)-grain.getY(b), grain.getZ(a)-grain.getZ(b), grain.getW(a)-grain.getW(b))
      error = Math.max(error, Math.abs(sample - physical))
    }
    expect(error).toBeLessThan(.00001)
  } finally { surface.dispose(); material.dispose() }
})

it('flattens soft matter vertically on contact without changing its footprint or pigment', () => {
  const material = surfaceMaterial(), surface = new Surface(material), write = createFormedWriter()
  const dims = pieceDimensions({ bristol: 5, segments: 9, attached: false, r: Float32Array.of(1) }, 3, 4.8, 4.8)
  const arc = new BodyArc()
  arc.length = dims.axisLength
  function draw(compression: number) {
    surface.begin(2 + (rows + 2 * caps - 1) * sides)
    write(surface, 5, 1, 337, sides, caps, rows, dims, arc, compression)
    surface.end(true)
    return {
      size: surface.boundsFrom(0, new T.Box3()).getSize(new T.Vector3()),
      colors: Float32Array.from(surface.mesh.geometry.getAttribute('color').array),
    }
  }
  try {
    const air = draw(0), soft = draw(.1)
    expect(soft.size.y / air.size.y).toBeCloseTo(.90, 5)
    expect(soft.size.x).toBe(air.size.x)
    expect(soft.size.z).toBe(air.size.z)
    expect(soft.colors).toEqual(air.colors)
  } finally { surface.dispose(); material.dispose() }
})

it('transports the settled underside and its normals with a rotating type 4 piece', () => {
  const material=surfaceMaterial(), surface=new Surface(material), write=createFormedWriter()
  const dims=pieceDimensions({bristol:4,segments:24,attached:false,r:Float32Array.of(1)},2,14,14)
  const arc=new BodyArc(), z=new T.Vector3(0,0,1)
  arc.length=dims.axisLength
  arc.turn=.37
  const frame=Object.assign(arc,{compressionUp:(out:T.Vector3)=>out.set(0,1,0).applyQuaternion(arc.frame)})
  function draw(angle:number) {
    arc.frame.setFromAxisAngle(z,angle)
    surface.begin(2+(rows+2*caps-1)*sides)
    write(surface,4,1,17,sides,caps,rows,dims,frame,.025)
    return ['position','normal'].map(name=>{
      const a=surface.mesh.geometry.getAttribute(name)
      return Array.from({length:surface.vertices},(_,i)=>new T.Vector3().fromBufferAttribute(a,i))
    })
  }
  try {
    const rest=draw(0), rotation=.82, moving=draw(rotation)
    for (let a=0;a<rest.length;a++) {
      let error=0
      for (const [i,p] of rest[a]!.entries()) error=Math.max(error,p.applyAxisAngle(z,rotation).distanceTo(moving[a]![i]!))
      expect(error).toBeLessThan(.00001)
    }
  } finally { surface.dispose(); material.dispose() }
})

it.each([2,3,4])('gives eight body ids independent geometry within a single type %s event', type => {
  const surface = new Surface(new T.MeshStandardMaterial()), write = createFormedWriter()
  const arc = new BodyArc()
  const dims = pieceDimensions({ bristol:type, segments:25, attached:false, r:Float32Array.of(1) },2,20,20)
  arc.length = dims.axisLength
  const shapes: number[][] = []
  try {
    for (let id=1; id<=8; id++) {
      surface.begin(2 + (rows + 2*caps - 1)*sides)
      write(surface,type,id,3,sides,caps,rows,dims,arc)
      surface.end(true)
      const xyz = Array.from(surface.mesh.geometry.getAttribute('position').array.slice(0,3*surface.vertices))
      for (const other of shapes) {
        const maxShift = xyz.reduce((largest, v, i) => Math.max(largest, Math.abs(v - other[i]!)), 0)
        expect(maxShift).toBeGreaterThan(.05 * dims.nominalRadius)
      }
      shapes.push(xyz)
    }
  } finally { surface.dispose() }
})

it.each([1,5])('gives type %s one irregular closed clump with asymmetric flanks', type => {
  const surface = new Surface(new T.MeshStandardMaterial()), write = createFormedWriter()
  try {
    for (const seed of seeds) for (const fraction of fractions) {
      const n = type === 1 ? 0 : 18
      const dims = pieceDimensions({bristol:type,segments:n ? 7 : 1, attached:true, r:Float32Array.of(1)},2,3,3*fraction)
      const arc = new BodyArc()
      arc.length = dims.axisLength
      surface.begin(2+(n+2*caps-1)*sides)
      write(surface,type,1,seed,sides,caps,n,dims,arc)
      surface.end(true)
      const rings = profile(surface,arc,n)
      const unequal = rings.slice(1,-1).map(row => (Math.max(...row.radii)-Math.min(...row.radii))/dims.nominalRadius)
      expect(Math.max(...unequal)).toBeGreaterThan(.075)
      // An ellipsoid has equal diametrically opposed radii at its centre.
      const equator = rings[caps]!
      const split = equator.radii.map((r,j) => Math.abs(r-equator.radii[(j+sides/2)%sides]!))
      expect(Math.max(...split)/dims.nominalRadius).toBeGreaterThan(.025)
      expect(rings[0]!.mean).toBe(0)
      expect(rings.at(-1)!.mean).toBe(0)
    }
  } finally { surface.dispose() }
})

// Full scene integration. This includes the physical-to-presentation clock,
// aggregation, packing, dynamic mesh upload and any post-sweep projection.
const sessionCases = [
  ['1b0a5df5', [5,8.8,12,30.9]], ['08ebde3a', [5,6.1,7,8.2,9.6,9.99,10.1,10.6,11,15.8,16.2,17.4]],
  ['46c980d7', [22.2,24,27,30,32.95,33.05,33.6,42.7,47.99,48.16,48.7]],
  ['2cad6bce', [5,6.5,8,9.99,10.04,10.3,10.8,15.9,31.3,32.1]],
  ['4c73cfdb', [22,24,25.6,26.99,27.06,32.5,42.7,48.7]],
  ['b21086de', [5,6.3,8,11.5,13.28,13.31,13.5,13.9,15.5]],
  ['e70bd75a', [5.1,6,7.6,9.53,9.6,10.25,23.49,29.36,30.5]],
  ['ebe92487', [5,6,6.7,9.4,15.5,32]], ['332b4a29',[22,24.5,28,30.4,42.7]],
] as const
const dataset = JSON.parse(readFileSync(new URL('../../fixtures/demo/derived.json', import.meta.url), 'utf8')) as DerivedDataset

// Measuring material-point chord lengths on the final mesh makes this
// independent of its orientation and catches any deformation by the basin.
function uploadedDiameters(mesh: T.Mesh, start: number, segments: number, capCount = caps, ringSides = sides) {
  const attr = mesh.geometry.getAttribute('position'), ringCount = (segments-1)*3 + 2*capCount-1
  const point = (i: number) => new T.Vector3().fromBufferAttribute(attr, i)
  const pole = point(start), widths: number[][] = [angles.map(() => 0)], distances = [0]
  let last = pole
  for (let i = 0; i < ringCount; i++) {
    const base = start + 1 + i*ringSides, center = new T.Vector3(), width = []
    for (let j = 0; j < ringSides/2; j++) {
      const a = point(base+j), b = point(base+j+ringSides/2)
      center.add(a).add(b)
      width.push(a.distanceTo(b))
    }
    center.divideScalar(ringSides)
    widths.push(width)
    distances.push(distances.at(-1)! + center.distanceTo(last))
    last = center
  }
  const end = start + 1 + ringCount*ringSides
  widths.push(angles.map(() => 0))
  distances.push(distances.at(-1)! + last.distanceTo(point(end)))
  return { widths, distances, next: end+1 }
}

it.each(sessionCases)('keeps final scene uploads free of end collars in session %s', (prefix, times) => {
  const visit = dataset.sessions.find(s => s.id.startsWith('SE-'+prefix))!
  const compiled = compileForDataset(visit, dataset)
  if (!compiled.ok) throw Error(compiled.error)
  const chart = narrativeScript(compiled.script, visit), source = chart.playback?.source ?? chart
  const physical = createKinematicSolver(), solver = narrativeSolver(physical, chart), matter = createMatter()
  const plan = visualPieces(source), previous = new Map<number, number[][]>()
  solver.reset(chart)
  let checked = 0, largestChange = 0, flattenedChange = 0, endIncrease = 0
  try {
    for (const time of times) {
      while (solver.snapshot().tick < Math.round(time*120)) solver.step()
      const snap = physical.snapshot()
      matter.update(snap,source,physical.geometry,'high',false)
      const mesh = matter.group.getObjectByName('Stool bodies') as T.Mesh
      let start = 0
      for (const {body,diameter,floats} of plan.frame(snap)) {
        const {widths,distances,next} = uploadedDiameters(mesh,start,body.segments)
        start = next
        const last = widths.length - 1
        for (const from of body.bristol === 1 || body.bristol === 5 ? [] : body.attached ? [0] : [0,last]) {
          const largest = angles.map(() => 0)
          for (let i=0; i<=last/2; i++) {
            const k = from ? last-i : i
            if (Math.abs(distances[k]! - distances[from]!) > 1.5 * diameter) break
            for (let j=0; j<angles.length; j++) {
              endIncrease = Math.max(endIncrease,(largest[j]! - widths[k]![j]!) / diameter)
              largest[j] = Math.max(largest[j]!,widths[k]![j]!)
            }
          }
        }
        // Full-length falling, settling and resting shells differ only in
        // pose. Include caps and fresh positions after intervening uploads.
        if (!body.attached && body.bristol >= 2 && body.bristol <= 4) {
          const reference = previous.get(body.id)
          if (reference?.length === widths.length) for (const [i,row] of widths.entries()) {
            for (let j=0;j<row.length;j++) {
              const change = Math.abs(row[j]!-reference[i]![j]!)/diameter
              if (body.bristol === 4 && !floats) flattenedChange = Math.max(flattenedChange,change)
              else largestChange = Math.max(largestChange,change)
            }
          }
          previous.set(body.id, widths)
        }
        checked++
      }
    }
    expect(checked).toBeGreaterThan(0)
    expect(endIncrease).toBeLessThan(.03)
    expect(largestChange).toBeLessThan(.001)
    // The supported flank of a sinking type 4 eases into 2.5% vertical compression.
    expect(flattenedChange).toBeLessThan(.031)
  } finally { matter.dispose() }
})

it.each([6,7])('inspects the attached loose stool presentation for Bristol %s at six release lengths', type => {
  const visit = dataset.sessions.find(s => s.stool?.bristol === type)!
  const compiled = compileForDataset(visit,dataset)
  if (!compiled.ok) throw Error(compiled.error)
  const chart = narrativeScript(compiled.script,visit), source = chart.playback?.source ?? chart
  const physical = createKinematicSolver(), solver = narrativeSolver(physical,chart), matter = createMatter()
  solver.reset(chart)
  const ev = chart.events.find(e=>e.kind==='stool')!
  let inspected = 0
  try {
    for (const fraction of [.1,.25,.4,.6,.8,.99]) {
      const tick = Math.round(120*(ev.t0 + fraction*(ev.t1 - ev.t0)))
      while (solver.snapshot().tick < tick) solver.step()
      const snap = physical.snapshot()
      matter.update(snap,source,physical.geometry,'high',false)
      const solid = matter.group.getObjectByName('Stool bodies') as T.Mesh
      expect(solid.visible).toBe(false)
      if (type === 7) {
        expect(snap.bodies).toHaveLength(0)
        expect(matter.group.getObjectByName('Liquid stool plume')!.visible).toBe(true)
      } else {
        const fragments = matter.group.getObjectByName('Loose stool fragments') as T.Mesh
        let offset = 0
        for (const body of snap.bodies) {
          const piece = uploadedDiameters(fragments,offset,body.segments,3,16)
          offset = piece.next
          if (!body.attached) continue
          const radii = piece.widths.map(ws=>ws.reduce((a,b)=>a+b,0)/(2*ws.length))
          let maximum = 0
          for (let i=0; i<Math.ceil(radii.length/2); i++) {
            if (piece.distances[i]! > 3*body.r[0]!) break
            expect(maximum-radii[i]!).toBeLessThan(.03*body.r[0]!)
            maximum=Math.max(maximum,radii[i]!)
          }
          inspected++
        }
      }
    }
    if (type === 6) expect(inspected).toBeGreaterThan(2)
  } finally { matter.dispose() }
})
