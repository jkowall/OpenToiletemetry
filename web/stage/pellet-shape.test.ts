import { Vector3 } from 'three'
import { expect, it } from 'vitest'
import { BodyArc, pieceDimensions } from './spine.ts'
import { createFormedWriter } from './stool-shape.ts'
import { Surface, surfaceMaterial } from './surface.ts'

it('keeps each hard pellet compact with no second head or neck from eight azimuths', () => {
  const mat = surfaceMaterial(), mesh = new Surface(mat), write = createFormedWriter()
  const arc = new BodyArc()
  try {
    for (const seed of [3,31,117,719,1541,2711,9013,64177]) for (let id=1;id<=12;id++) {
      const diameter = 2
      const dims = pieceDimensions({bristol:1,segments:1,attached:false,r:Float32Array.of(1)},
        diameter, diameter, diameter)
      mesh.begin(512)
      write(mesh,1,id,seed,32,8,0,dims,arc)
      mesh.end(true)
      const geometry = mesh.mesh.geometry, pos = geometry.getAttribute('position'), ix = geometry.index!
      const crease = geometry.getAttribute('crease')
      let darkPoints = 0
      for(let i=0;i<mesh.vertices;i++) {
        if(crease.getY(i)>.20 && Math.abs(crease.getX(i))<1) darkPoints++
      }
      expect(darkPoints).toBeGreaterThan(0)
      expect(darkPoints/mesh.vertices).toBeLessThan(.08)
      const p = Array.from({length:mesh.vertices},(_,i)=>new Vector3().fromBufferAttribute(pos,i))
      for (let k=0;k<8;k++) {
        const azimuth = k*Math.PI/4
        const right = new Vector3(Math.cos(azimuth),0,Math.sin(azimuth))
        const up = new Vector3(-.42*Math.sin(azimuth),.9075,.42*Math.cos(azimuth)).normalize()
        const x = p.map(v=>right.dot(v)), y = p.map(v=>up.dot(v))
        const width = Math.max(...x)-Math.min(...x), bottom = Math.min(...y), height = Math.max(...y)-bottom
        expect(Math.max(width/height,height/width)).toBeLessThan(1.4)
        // Intersect the rendered triangle edges with parallel scanlines.
        // A detached-looking lobe produces an interior minimum in the widths.
        const lo = Array<number>(23).fill(Infinity), hi = Array<number>(23).fill(-Infinity)
        for(let j=0;j<mesh.indexCount;j+=3) for(let e=0;e<3;e++) {
          const a=ix.getX(j+e), b=ix.getX(j+(e+1)%3)
          const y0=(y[a]!-bottom)*24/height, y1=(y[b]!-bottom)*24/height
          if(Math.abs(y1-y0)<1e-6) continue
          for(let h=Math.max(1,Math.ceil(Math.min(y0,y1)));h<=Math.min(23,Math.max(y0,y1));h++) {
            const cross=x[a]!+(x[b]!-x[a]!)*(h-y0)/(y1-y0)
            lo[h-1]=Math.min(lo[h-1]!,cross)
            hi[h-1]=Math.max(hi[h-1]!,cross)
          }
        }
        const spans=hi.map((v,h)=>v-lo[h]!)
        for(let j=1;j<spans.length-1;j++) {
          const shoulder = Math.min(Math.max(...spans.slice(0,j)),Math.max(...spans.slice(j+1)))
          expect(shoulder-spans[j]!).toBeLessThan(.03*diameter)
        }
      }
    }
  } finally { mesh.dispose(); mat.dispose() }
})
