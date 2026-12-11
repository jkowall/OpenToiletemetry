import { readFileSync } from 'node:fs'
import { Mesh, PerspectiveCamera, Vector2, Vector3 } from 'three'
import { expect, it } from 'vitest'
import type { DerivedDataset } from '../../src/contracts/derived.ts'
import { compileForDataset } from '#source/ui-core/replay/compile.ts'
import { createKinematicSolver } from '../../src/sim/index.ts'
import { cameraForScene, placeCamera } from './camera.ts'
import { createMatter } from './matter.ts'
import { createCeramics } from './porcelain.ts'
import { bowlProfile } from './profile.ts'
import { visualPieces } from './visual-pieces.ts'

const data = JSON.parse(readFileSync(new URL('../../fixtures/demo/derived.json', import.meta.url), 'utf8')) as DerivedDataset
const cases = ['e70bd75a','62ef3061','2cad6bce','b21086de','060543bf','4c73cfdb','08ebde3a','46c980d7']
const sides = 32, caps = 8
it.each(cases)('sweeps every %s release in Hero, Section and Top at 30 ms intervals', prefix => {
  const visit = data.sessions.find(s => s.id.startsWith('SE-' + prefix))!
  const compiled = compileForDataset(visit,data)
  if (!compiled.ok) throw Error(compiled.error)
  const script = compiled.script, solver = createKinematicSolver(), matter = createMatter(), ceramics = createCeramics()
  solver.reset(script)
  const plan = visualPieces(script), rings = bowlProfile(solver.geometry)
  try {
    ceramics.update(solver.geometry,rings,1,32)
    ceramics.group.updateMatrixWorld(true)
    const cameras = (['hero','section','top'] as const).map(name => {
      const camera = new PerspectiveCamera()
      placeCamera(camera,cameraForScene(name,solver.geometry,1.6,ceramics.group),1.6)
      return camera
    })
    for (const piece of plan.all) {
      let lastDirection: Vector3 | undefined
      let trailingHeight = Infinity
      let checked = 0
      for (let sample = 0; sample <= 14; sample++) {
        const time = piece.release + sample*.03
        while (solver.snapshot().t < time) solver.step()
        const snap = solver.snapshot(), visible = plan.frame(snap)
        matter.update(snap,script,solver.geometry,'high',false,1,rings)
        const mesh = matter.group.getObjectByName('Stool bodies') as Mesh
        const pos = mesh.geometry.getAttribute('position')
        const prior: { spine: Vector3[]; diameter: number }[] = []
        let start = 0
        for (const entry of visible) {
          const rows = (entry.body.segments-1)*3, count = 2+(rows+2*caps-1)*sides
          const stations = Array.from({length: rows+2*caps-1},(_,k) =>
            Array.from({length:sides},(_,j) => new Vector3().fromBufferAttribute(pos,start+1+k*sides+j)))
          const centres = stations.map(r => r.reduce((sum,p) => sum.add(p),new Vector3()).divideScalar(sides))
          const spine = centres.slice(caps-1,caps+rows)
          if (entry.body.id !== piece.body.id) {
            prior.push({spine,diameter:entry.diameter})
            start += count
            continue
          }
          checked++
          const tipHeight = pos.getY(start+count-1)
          expect(tipHeight-trailingHeight,'tail rising after release').toBeLessThan(.05*piece.diameter)
          trailingHeight = tipHeight
          const direction = spine.at(-1)!.clone().sub(spine[0]!).normalize()
          if (lastDirection) expect(direction.angleTo(lastDirection), 'turn over 30 ms').toBeLessThan(.53)
          lastDirection = direction
          const low = Math.min(...stations.map(row => Math.min(...row.map(p=>p.y))))
          if (low < snap.bowl.waterLevel) expect(Math.abs(direction.y),'inclination at water contact').toBeLessThan(.708)
          // Project the actual emitted centerlines through the fixture-framed
          // Hero camera. Overlapping projected ends can look joined even
          // when the bodies have ample physical clearance.
          const hero = cameras[0]!
          function projectedSpine(points: Vector3[], diameter: number) {
            return points.map(p => {
              const depth = -p.clone().applyMatrix4(hero.matrixWorldInverse).z
              const point = p.clone().project(hero)
              return { x: point.x*hero.aspect, y: point.y,
                radius: diameter / (2*depth*Math.tan(hero.fov*Math.PI/360)) }
            })
          }
          const currentProjection = projectedSpine(spine,piece.diameter)
          for (const neighbour of prior) {
            const previousProjection = projectedSpine(neighbour.spine,neighbour.diameter)
            let clearance = Infinity
            for (const p of currentProjection) for (const q of previousProjection) {
              clearance = Math.min(clearance, Math.hypot(p.x-q.x,p.y-q.y)/(p.radius+q.radius))
            }
            expect(clearance,'incoming silhouette crosses a previously landed body in Hero').toBeGreaterThan(.88)
            const contact = (piece.diameter+neighbour.diameter)*.52
            if (spine.some(p=>neighbour.spine.some(q=>p.distanceToSquared(q)<contact*contact))) {
              expect(Math.abs(direction.y),'inclination at pile contact').toBeLessThan(.708)
            }
          }
          for (let k=1;k<spine.length-1;k++) {
            const a=spine[k-1]!, b=spine[k]!, c=spine[k+1]!
            const ab=b.clone().sub(a), bc=c.clone().sub(b)
            const twiceArea=ab.clone().cross(bc).length()
            if (twiceArea > 1e-6) expect(ab.length()*bc.length()*a.distanceTo(c)/(2*twiceArea*piece.diameter)).toBeGreaterThan(2.97)
          }
          for (const camera of cameras) {
            const tail=spine.at(-1)!
            const tangent=tail.clone().sub(spine.at(-2)!).normalize()
            const eye=camera.position.clone().sub(tail).normalize()
            if (sample>0 && sample*.03 < (piece.floats ? .24 : .36)) {
              expect(tangent.dot(eye),'trailing cap facing the camera during the fall').toBeLessThan(.93)
            }
            // Width perpendicular to each projected station's tangent. Undo
            // perspective magnification at that station before comparing it
            // with an equally wide station nearer or farther from the camera.
            const projection = centres.map(p=>p.clone().project(camera))
            const rawWidths: number[] = []
            const widths = stations.map((ring,k) => {
              const a = projection[Math.max(caps-1,Math.min(caps+rows-2,k-1))]!
              const b = projection[Math.max(caps,Math.min(caps+rows-1,k+1))]!
              const normal = new Vector2(-(b.y-a.y),(b.x-a.x)*1.6).normalize()
              const across = ring.map(p=>{
                const q=p.clone().project(camera)
                return q.x*1.6*normal.x+q.y*normal.y
              })
              const depth = -centres[k]!.clone().applyMatrix4(camera.matrixWorldInverse).z
              const raw = Math.max(...across)-Math.min(...across)
              rawWidths.push(raw)
              return raw*depth
            })
            const centre = Math.floor(widths.length/2)
            const halfDiameter = Math.max(1,Math.round(rows*piece.diameter/(2*piece.length)))
            const limit = Math.min(Math.floor(rows/2), Math.floor(rows*(2*piece.diameter)/(piece.length-1.3*piece.diameter/2)))+caps-1
            function checkWidths(samples: number[]) {
              const mid = Math.max(...samples.slice(centre-halfDiameter,centre+halfDiameter+1))
              for (const end of [samples.slice(0,limit+1),samples.slice(-limit-1).reverse()]) {
                let largest=0
                for (const width of end) {
                  expect(width, 'end wider than the middle').toBeLessThan(mid*1.03)
                  expect(largest-width, `concavity behind the end, body ${piece.body.id}, time ${snap.t}, preset ${cameras.indexOf(camera)}`).toBeLessThan(mid*.03)
                  largest=Math.max(largest,width)
                }
              }
            }
            checkWidths(widths)
            checkWidths(rawWidths)
          }
          break
        }
      }
      expect(checked).toBe(15)
    }
  } finally { ceramics.dispose(); matter.dispose() }
})
