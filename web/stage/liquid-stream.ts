import { MathUtils, type Color } from 'three'
import type { Surface } from './surface.ts'

const SIDES = 10
const ROWS = 72
const directions = Array.from({length: SIDES}, (_,i) => {
  const angle = i * Math.PI * 2 / SIDES
  return {x: Math.cos(angle), z: Math.sin(angle)}
})
export const LIQUID_VERTICES = (ROWS + 1) * SIDES

function parcel(id: number, seed: number) {
  let bits = Math.imul(id ^ seed, 0x45d9f3b)
  bits = Math.imul(bits ^ bits >>> 16, 0x45d9f3b)
  return (bits >>> 0) / 4294967296
}

/** Reconstruct an upper liquid column from occupied solver heights. Advected
 * necks separate into droplets only after the liquid has fallen far enough. */
export function createLiquidStream() {
  const rows = Array.from({length: ROWS+1}, () => ({x:0,y:0,z:0,r:0}))
  return function draw(surface: Surface, color: Color, samples: readonly {x:number; y:number}[],
    first: number, end: number, origin: {x:number; y:number; z:number}, level: number,
    volume: number, time: number, seed: number) {
    const span = Math.max(1,origin.y-level)
    const top = samples[first]!.y, bottom = Math.max(level-.1,samples[end-1]!.y-.48)
    if (bottom >= top) return
    const steps = MathUtils.clamp(Math.ceil((top-bottom)/.30),8,ROWS)
    const baseRadius = MathUtils.clamp(Math.cbrt(volume/90),.68,1.35) * .68
    let sample = first
    for (let i=0; i<=steps; i++) {
      const row=rows[i]!, y=MathUtils.lerp(top,bottom,i/steps)
      while (sample+1<end-1 && samples[sample+1]!.y>y) sample++
      const a=samples[sample]!, b=samples[Math.min(end-1,sample+1)]!
      const x=MathUtils.lerp(a.x,b.x,MathUtils.clamp((a.y-y)/Math.max(.001,a.y-b.y),0,1))
      const fall=MathUtils.clamp((origin.y-y)/span,0,1)
      // Two neighbours suffice because a lobe never reaches more than one cell.
      const q=(origin.y-y-time*32)/3.25, cell=Math.floor(q)
      let lobe=-1, drift=0
      for (let j=cell-1; j<=cell+1; j++) {
        const centre=j+.5+.51*(parcel(j,seed)-.5)
        const width=.25+.25*parcel(j+73,seed)
        const d=(q-centre)/width
        const field=(1-d*d)*(.58+.90*parcel(j+131,seed))
        if (field>lobe) {
          lobe=field
          drift=parcel(j-173,seed)-.5
        }
      }
      const breakup=MathUtils.smoothstep(fall,.37,.70)
      const ripple=1 + .13*Math.sin(4.7*q+.7*Math.sin(q)) + .075*Math.cos(6.8*q+.11*(seed%19))
      const field=MathUtils.lerp((1.18-.42*fall)*ripple, lobe,breakup)
      row.x=x+.45*fall*breakup*drift
      row.y=y
      row.z=MathUtils.lerp(origin.z,-1.7,fall)+.40*fall*breakup*drift
      row.r=baseRadius*Math.sqrt(Math.max(0,field))
      if ((i===0 && first>0) || i===steps) row.r=0
    }
    let previous=-1, previousPole=false
    for (let i=0;i<=steps;i++) {
      const row=rows[i]!, above=rows[Math.max(0,i-1)]!, below=rows[Math.min(steps,i+1)]!
      const pole=row.r<.001
      if (pole && above.r<.001 && below.r<.001) { previous=-1; continue }
      const height=Math.max(.001,above.y-below.y), start=surface.vertices
      for (let j=0;j<(pole?1:SIDES);j++) {
        const {x,z}=directions[j]!
        const ny=((below.x-above.x)*x + (below.z-above.z)*z/.91 + below.r-above.r)/height
        const mag=Math.hypot(x,ny,z/.91)
        surface.vertex(row.x+x*row.r,row.y,row.z+z*row.r*.91,
          pole ? 0 : x/mag,pole ? (below.r>above.r ? 1 : -1) : ny/mag,pole ? 0 : z/(.91*mag),
          color,row.r)
      }
      if (previous>=0 && !(pole && previousPole)) for (let j=0;j<SIDES;j++) {
        const k=(j+1)%SIDES
        if (previousPole) surface.triangle(previous,start+k,start+j)
        else if (pole) surface.triangle(previous+j,previous+k,start)
        else surface.quad(previous+j,previous+k,start+k,start+j)
      }
      previous=start
      previousPole=pole
    }
  }
}
