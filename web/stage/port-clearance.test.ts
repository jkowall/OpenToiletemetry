import { readFileSync } from 'node:fs'
import { Mesh, PerspectiveCamera, Ray, Raycaster, Triangle, Vector2, Vector3 } from 'three'
import { expect, it } from 'vitest'
import type { DerivedDataset } from '../../src/contracts/derived.ts'
import { compileForDataset } from '#source/ui-core/replay/compile.ts'
import { createKinematicSolver } from '../../src/sim/index.ts'
import { narrativeScript } from '../lib/narrative.ts'
import { cameraForScene, placeCamera } from './camera.ts'
import { createMatter } from './matter.ts'
import { createCeramics } from './porcelain.ts'
import { bowlProfile, SEAT_RISE } from './profile.ts'
import { visualPieces } from './visual-pieces.ts'

const data = JSON.parse(readFileSync(new URL('../../fixtures/demo/derived.json',import.meta.url),'utf8')) as DerivedDataset
const cases = ['08ebde3a','46c980d7','2cad6bce','4c73cfdb','b21086de','e70bd75a','62ef3061','060543bf','ebe92487','332b4a29']

// Index the actual seat triangles by their horizontal bounds. A vertical ray
// then tests all candidate faces, including the rear wall, for every vertex.
function undersideOf(seat: Mesh) {
  const positions = seat.geometry.getAttribute('position'), indices = seat.geometry.index!
  const bins = new Map<string,Triangle[]>()
  for (let i=0; i<indices.count; i+=3) {
    const points = [0,1,2].map(j=>new Vector3().fromBufferAttribute(positions,indices.getX(i+j)).applyMatrix4(seat.matrixWorld))
    const triangle = new Triangle(points[0],points[1],points[2])
    const xs=points.map(v=>Math.floor(v.x)), zs=points.map(v=>Math.floor(v.z))
    for(let x=Math.min(...xs); x<=Math.max(...xs); x++) for(let z=Math.min(...zs); z<=Math.max(...zs); z++) {
      const key=x+'/'+z, bin=bins.get(key)
      if(bin) bin.push(triangle)
      else bins.set(key,[triangle])
    }
  }
  const ray=new Ray(new Vector3(),new Vector3(0,1,0)), hit=new Vector3()
  return (point:Vector3) => {
    ray.origin.set(point.x,-100,point.z)
    let underside=Infinity
    for(const {a,b,c} of bins.get(Math.floor(point.x)+'/'+Math.floor(point.z)) ?? []) {
      if(ray.intersectTriangle(a,b,c,false,hit)) underside=Math.min(underside,hit.y)
    }
    return underside
  }
}

it.each(cases)('exposes a solid attached section below the seat on every %s piece',prefix => {
  const session = data.sessions.find(v=>v.id.startsWith('SE-'+prefix))!
  const compiled = compileForDataset(session,data)
  if (!compiled.ok) throw Error(compiled.error)
  const display = narrativeScript(compiled.script,session), script = display.playback?.source ?? display
  const solver = createKinematicSolver(), matter = createMatter(), ceramic = createCeramics()
  solver.reset(script)
  const rings = bowlProfile(solver.geometry), plan = visualPieces(script), sides = 32
  try {
    ceramic.update(solver.geometry,rings,1,48)
    ceramic.group.updateMatrixWorld(true)
    const camera = new PerspectiveCamera(), ray = new Raycaster()
    placeCamera(camera,cameraForScene('section',solver.geometry,1.6,ceramic.group),1.6)
    const fixtures = ['Seat','Rim','Bowl'].map(name=>ceramic.group.getObjectByName(name)!)
    const underside = plan.all.some(piece=>piece.body.bristol===5) ? undersideOf(fixtures[0] as Mesh) : undefined
    const views = (['hero','section','top','low','trap'] as const).map(preset=>{
      const eye = new PerspectiveCamera()
      placeCamera(eye,cameraForScene(preset,solver.geometry,1.6,ceramic.group,0,1),1.6)
      return {preset,eye}
    })
    for (const piece of plan.all) for (const fraction of [.35,.5,.65,.8,.95]) {
      while (solver.snapshot().t < piece.start+(piece.release-piece.start)*fraction) solver.step()
      const snap = solver.snapshot(), entries = plan.frame(snap)
      const entry = entries.find(v=>v.body.id===piece.body.id)!
      expect(entry.body.attached).toBe(true)
      matter.update(snap,script,solver.geometry,'high',false,1,rings)
      const pos = (matter.group.getObjectByName('Stool bodies') as Mesh).geometry.getAttribute('position')
      const rows = 3*(entry.body.segments-1)
      const start = entries.slice(0,entries.indexOf(entry)).reduce((n,v)=>n+2+sides*(3*(v.body.segments-1)+15),0)
      const vertex = (i:number) => new Vector3().fromBufferAttribute(pos,start+i)
      const cameraPoint = (v:Vector3) => {
        const q=v.clone().project(camera)
        return new Vector2(q.x*camera.aspect,q.y)
      }
      const clear = (v:Vector3) => {
        ray.set(camera.position,v.clone().sub(camera.position).normalize())
        ray.far=camera.position.distanceTo(v)-.001
        return !ray.intersectObjects(fixtures).length
      }
      const tip = vertex(0), tail = vertex(1+sides*(rows+15))
      const direction = cameraPoint(tail).sub(cameraPoint(tip)).normalize()
      const cross = new Vector2(-direction.y,direction.x)
      const compact = entry.body.bristol === 5
      const seatBottom = rings.at(-1)!.y+SEAT_RISE-2.87
      if(compact && underside) {
        for(const {preset,eye} of views) {
          ray.set(eye.position,tail.clone().sub(eye.position).normalize())
          ray.far=eye.position.distanceTo(tail)-.001
          expect(ray.intersectObjects(fixtures).length,preset+' exposed trailing clump apex, '+piece.body.id+' at '+fraction).toBeGreaterThan(0)
        }
        let intrusion = -Infinity
        for(let i=0; i<2+sides*(rows+15); i++) {
          const point=vertex(i)
          intrusion=Math.max(intrusion,point.y-underside(point))
        }
        expect(intrusion,'soft matter through the seat underside').toBeLessThanOrEqual(.001)
      }
      // Use the actual side-wall caliper of this asymmetric piece in Section.
      // Short partial extrusions may only reach the mouth with their front
      // closure. The one-diameter gauge applies as soon as a shaft row reaches it.
      const measured: number[] = []
      let faceVisible = false, nearest = Infinity, width = 0, obscured = false
      const targetY = seatBottom-entry.diameter
      for(let k=-7;k<=rows+7;k++) {
        const ring=Array.from({length:sides},(_,j)=>vertex(1+(7+k)*sides+j))
        const center=ring.reduce((v,p)=>v.add(p),new Vector3()).divideScalar(sides)
        const depth=-center.clone().applyMatrix4(camera.matrixWorldInverse).z
        const caliper=ring.map(p=>({at:cameraPoint(p).dot(cross),p})).sort((a,b)=>a.at-b.at)
        const left=caliper[0]!, right=caliper.at(-1)!
        const span=(right.at-left.at)*depth*Math.tan(camera.fov*Math.PI/360)
        const shaft=k>=0 && k<=rows
        if (shaft) measured.push(span)
        const atGauge = shaft && tip.y <= targetY && Math.abs(center.y-targetY)<nearest
        if (atGauge || !faceVisible) {
          const visibleLeft=clear(left.p), visibleRight=clear(right.p)
          faceVisible ||= visibleLeft || visibleRight || clear(ring[Math.floor(sides/2)]!)
          if (atGauge) {
            nearest=Math.abs(center.y-targetY)
            obscured=!(visibleLeft && visibleRight)
            width=span
          }
        }
      }
      const label=prefix+' piece '+piece.body.id+' at '+fraction
      expect(faceVisible,label+' visible volume').toBe(true)
      if(!compact && Number.isFinite(nearest)) {
        const diameter=measured.sort((a,b)=>a-b)[Math.floor(measured.length/2)]!
        expect(obscured,label+' blocked gauge').toBe(false)
        expect(width/diameter,label+' visible diameter').toBeGreaterThanOrEqual(.85)
        expect(width/diameter,label+' visible diameter').toBeLessThanOrEqual(1.15)
      }
    }
  } finally { matter.dispose(); ceramic.dispose() }
})
