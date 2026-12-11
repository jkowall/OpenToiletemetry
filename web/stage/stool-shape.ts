import { Color, MathUtils, Quaternion, Vector3, Vector4 } from 'three'
import { noise01 } from './visual-pieces.ts'
import { createClumpRadius } from './pellet-shape.ts'
import { pieceAlbedo } from './stool-material.ts'
import type { Surface } from './surface.ts'
import type { PieceDimensions } from './spine.ts'

const TAU = 2 * Math.PI
interface Axis {
  point(u: number, out: Vector3): Vector3
  tangent(u: number, out: Vector3): Vector3
  initialNormal?(out: Vector3): Vector3
  compressionUp?(out: Vector3): Vector3
  fitBore?(extent: number): number
}
interface Section {
  xyz: Float32Array
  normals: Float32Array
  shade: Float32Array
  crease: Float32Array
  extent: number
}

/** Material coordinates are centimetres measured from the first-out shoulder.
 * Extrusion exposes more of the same field. Only the cut inside the port moves. */
function materialSurface(type: number, key: number, sides: number, caps: number,
  rows: number, { nominalRadius: r, capReach: reach, axisLength: length, hullLength, finishedRadius: fullR, finishedCapReach }: PieceDimensions): Section {
  const count = 2 + (rows + 2 * caps - 1) * sides
  const xyz = new Float32Array(3 * count), normals = new Float32Array(3 * count)
  const shade = new Float32Array(count), crease = new Float32Array(2*count)
  const lobed = type === 2 ? new Float32Array(count) : undefined
  const rand = (i: number) => noise01(i, key)
  const phase = TAU * rand(83), twist = TAU * rand(199)
  const particulate = type === 1 || type === 5
  const angles = Array.from({ length: sides }, (_, j) => {
    const a = TAU * j / sides
    // The low angular harmonics set the uncompressed cross-section.
    let section = 1.032 + .078 * Math.cos(2*a + phase) + .067 * Math.sin(3*a + twist)
      + .022 * Math.cos(4*a + phase - twist)
    if (type === 2) {
      // Three broad faces meet at softened edges. Their offsets and unequal
      // bearings keep the unbroken shoulder from looking extruded on a lathe.
      const unpressed=section
      section += .09
      for (const [bearing,d] of [[phase+.29,.94], [phase+2.03,.95], [phase+4.08,.965]] as const) {
        const dot=Math.cos(a-bearing)
        if (dot<=0) continue
        const plane=d/dot, blend=Math.max(0,.036-Math.abs(plane-section))
        section=Math.min(plane,section)-blend*blend/.144
      }
      section=MathUtils.lerp(unpressed,section,.26)
    }
    if (type === 4) {
      // Unequal pressure on the flanks leaves broad rounded facets. They
      // remain readable looking down the axis of a short exposed body.
      section += .021 + .035*Math.sin(3*a+twist)
      for (const [bearing, offset] of [[phase+.43,.929], [phase+2.32,.949], [phase+3.66,.965], [phase+5.06,.963]] as const) {
        const dot = Math.cos(a-bearing)
        const plane = dot > 0 ? offset/dot : 2
        const blend = Math.max(0,.07-Math.abs(plane-section))
        section = Math.min(plane,section)-blend*blend/.28
      }
      section += .029*(1-MathUtils.smoothstep(section,.94,1.018))
    }
    return { a, co: Math.cos(a), si: Math.sin(a), section }
  })
  if (type === 2) {
    // Unequal faces shift the radial centroid. Remove the first harmonic so
    // a plain shoulder and the calipered barrel use the same material frame.
    const mean=angles.reduce((s,v)=>s+v.section,0)/sides
    const x=2*angles.reduce((s,v)=>s+v.section*v.co,0)/sides
    const y=2*angles.reduce((s,v)=>s+v.section*v.si,0)/sides
    for (const v of angles) v.section+=1.032-mean-x*v.co-y*v.si
  }
  const nominalMean = angles.reduce((sum,v) => sum+v.section,0)/sides
  // Measure breadth at fixed directions even when the uploaded mesh has
  // fewer vertices. A change in quality must preserve the end silhouette.
  const bearings = Array.from({ length: 16 }, (_, i) => {
    const co = Math.cos(i * Math.PI / 16), si = Math.sin(i * Math.PI / 16)
    const base = angles.map(v => v.section*(v.co*co+v.si*si))
    return { co,si, width: Math.max(...base)-Math.min(...base) }
  })
  function balanceSection(first: number, targetRadius: number) {
    let cx=0, cy=0
    for (let i=first;i<first+sides;i++) { cx+=xyz[3*i]!; cy+=xyz[3*i+1]! }
    let mean=0
    for (let i=first;i<first+sides;i++) {
      xyz[3*i]! -= cx/sides
      xyz[3*i+1]! -= cy/sides
      mean += Math.hypot(xyz[3*i]!,xyz[3*i+1]!)/sides
    }
    const scale=targetRadius/mean
    for (let i=first;i<first+sides;i++) { xyz[3*i]!*=scale; xyz[3*i+1]!*=scale }
  }
  const ends = [0,1].map(i => {
    const angle = TAU * rand(33+i), offset = .12 + .10 * rand(21+i)
    return { x: offset*Math.cos(angle), y: offset*Math.sin(angle), twist: TAU*rand(74+i),
      pitch: TAU*rand(98+i), ripple: .095+.023*rand(94+i) }
  })
  const features: { center: number; angle: number; breadth: number; halfLength: number; height: number; skew: number }[] = []
  const protectedEnd = 4*fullR + hullLength / Math.max(1,rows)
  const margin = Math.max(0, protectedEnd - finishedCapReach)
  const usable = hullLength - 2*margin
  const lengthCm = hullLength + 2 * finishedCapReach
  const middleRoom = MathUtils.smoothstep(lengthCm, 15 * fullR, 16 * fullR)
  if ((type === 2 || type === 3) && usable > 0) {
    // Count features over the complete piece, then distribute them around
    // the legal middle. Broad and narrow clods occupy alternating flanks.
    const number = type === 2 ? Math.ceil(lengthCm * (.45+.032*rand(721))) : Math.max(4, Math.ceil(lengthCm*.34))
    let angle = (type === 2 ? -.42 : .12) + .63 * rand(88)
    for (let i = 0; i < number; i++) {
      const pad = type === 2 ? Math.min(.22*fullR,.12*usable) : 0
      const center = margin + pad + (i + .5 + .23 * (rand(301 + i) - .5)) * (usable-2*pad) / number
      if (i) angle += type === 2 ? 1.6 + .2 * rand(411 + i) : 2.03 + .38 * rand(411 + i)
      const breadth = type === 2 ? (i % 2 ? .57 : .69) + .12 * rand(500 + i) : .64 + .21 * rand(500 + i)
      // On a short body the caliper removes more of the outward relief.
      // Move material into these flanks, easing the gain at the central clod.
      const flank = MathUtils.smoothstep(Math.abs(center - hullLength / 2), .4 * fullR, 1.7 * fullR)
      const clodHeight = MathUtils.lerp(.36 + .035 * flank, .26, middleRoom)
      features.push({
        center, angle, breadth,
        halfLength: type === 2 ? fullR * breadth * (1.22 + .55 * rand(600 + i)) : fullR * (.32 + .07 * rand(600 + i)),
        height: type === 2 ? clodHeight + .025 * rand(700 + i) : -.104 - .005 * rand(700 + i),
        skew: (i % 2 ? -1 : 1) * (.24 + .26 * rand(800 + i)),
      })
    }
  }

  const lumpRadius = particulate ? createClumpRadius(type,key) : undefined
  const taperFromHead = rand(31) > .5
  // Either shoulder can be nearer the camera during the fall. Narrow both
  // gradually, reserving the remaining taper budget for one seeded end.
  const shoulderTaper = type === 2 ? .071 : type === 4 ? .052 : .039
  const shoulderLength = hullLength / 2
  const taper = .079 + .02 * rand(211)
  function taperAtStation(station: number) {
    const at = taperFromHead ? station : hullLength - station
    const interior = MathUtils.smoothstep(Math.min(station,hullLength-station),0,shoulderLength)
    return .982 + shoulderTaper * interior + taper * MathUtils.smoothstep(at,0,Math.max(3.35*fullR,hullLength*.67))
  }
  let index = 0
  for (let k = -caps; k <= rows + caps; k++) {
    const row = MathUtils.clamp(k, 0, rows), u = rows ? row / rows : .5, s = u * length
    const sign = k < 0 ? -1 : 1
    const endSign = k === 0 || s < hullLength/2 ? -1 : 1
    const end = ends[Number(endSign > 0)]!
    const q = Math.abs(k-row) / caps, pole = q === 1, beta = q*Math.PI/2
    const endDistance = finishedCapReach + Math.min(s, hullLength-s)
    const strength = MathUtils.smoothstep(endDistance,protectedEnd,protectedEnd+.28*fullR)
    const base = taperAtStation(s)
    const first = index
    let cx = 0, cy = 0
    for (let j = 0; j < (pole ? 1 : sides); j++,index++) {
      const { a, co, si, section } = angles[j]!
      let x: number, y: number, z: number
      let pigment = 1, distance = 9, mask = 0
      if (lumpRadius) {
        const lat = sign * beta, dx = co*Math.cos(lat), dy = si*Math.cos(lat), dz = Math.sin(lat)
        const rho = lumpRadius(dx,dy,dz)
        if (type === 1) {
          // Two short drying cracks sit on separate faces. They taper before
          // the outline and never join into the old cellular pattern.
          const opposite = Math.cos(a-phase) < 0
          const center = phase + (opposite ? Math.PI+.24 : 0)
          const along = Math.atan2(Math.sin(a-center),Math.cos(a-center))
          const track = (opposite ? -.36 : .28) + .25*along + .063*Math.sin(5*along+twist)
          distance = (lat-track)/.075
          mask = .57*(1-MathUtils.smoothstep(Math.abs(along),.25,.86))
        }
        x = r*dx*rho
        y = r*dy*rho
        z = s + reach*dz*rho
      } else {
        let relief = 0, slope = 0, raised = 0, hollow = 0
        if (strength) for (const f of features) {
          const along = (s-f.center)/f.halfLength
          if (Math.abs(along) > (type === 3 ? 9 : 1)) continue
          const direction = Math.atan2(Math.sin(a-f.angle),Math.cos(a-f.angle))
          if (type === 2) {
            // One shifted clod raises a short flank while compacting the opposite
            // flank. Conserving breadth here prevents an annular waist or collar.
            const opposite = Math.abs(direction) > Math.PI/2
            const delta = (opposite ? direction-Math.sign(direction)*Math.PI : direction)/f.breadth
            if (Math.abs(delta) >= 1) continue
            const lengthWeight = (1-along*along)**1.6
            const bump = lengthWeight*Math.cos(Math.PI*delta/2)**2
            const amplitude = (opposite ? -1 : 1)*f.height
            if (opposite) hollow = Math.min(hollow,amplitude*bump)
            else {
              raised = Math.max(raised,amplitude*bump)
              lobed![index] = Math.max(lobed![index]!,strength*bump)
            }
            slope -= amplitude*lengthWeight*.5*Math.PI/f.breadth*Math.sin(Math.PI*delta)
            if (!opposite) {
              const join = MathUtils.smoothstep(bump,.06,.35)*MathUtils.smoothstep(along+.32*delta,-.24,.58)
              pigment *= 1+.09*bump-.78*join*(1-.48*bump)
            }
          } else if (Math.abs(direction) < f.breadth) {
            const track = f.center + fullR*(f.skew*direction + .11*Math.sin(4.2*direction+f.angle)
              + .037*Math.sin(9*direction+twist))
            const across = Math.abs(s-track)/f.halfLength
            const groove = MathUtils.smoothstep(1-across,0,.80)*MathUtils.smoothstep(1-Math.abs(direction)/f.breadth,0,.36)
            relief += f.height*groove
            const weathered = MathUtils.smoothstep(1-across/1.65,0,.8)*MathUtils.smoothstep(1-Math.abs(direction)/f.breadth,0,.36)
            pigment -= .32*weathered
            if (across < Math.abs(distance)) {
              distance = (s-track)/f.halfLength
              mask = strength*MathUtils.smoothstep(1-Math.abs(direction)/f.breadth,0,.30)*MathUtils.smoothstep(1-across/3,0,.4)
            }
          }
        }
        if (type === 2) relief = raised + hollow*(1-.85*Math.min(1,raised/.22))
        if (type === 4) relief = .015*Math.cos(a+s/(2.4*fullR)+phase)
        // A short rounded edge turns onto a broad, torn face. Two unequal
        // crests on that face reach different depths around its perimeter.
        // The irregular shear continues into the shoulder so there is no
        // circular seam between the break and the side wall.
        const bevel = 4.8+.66*Math.cos(a-end.twist)+.42*Math.sin(3*a+end.pitch)
        const belt = (1-q**bevel)*(type === 4 ? 1-.044*q/(.14+q) : 1)
        const scale = base*section+strength*relief
        const compactCrest = type === 2 && hullLength+2*finishedCapReach <= 13.2*fullR
          ? 1-MathUtils.smoothstep(Math.abs(s-hullLength/2),0,1.2*fullR) : 0
        slope *= (.12+.12*middleRoom)*(1-Math.max(compactCrest, MathUtils.smoothstep(endDistance,5.9*fullR,6.25*fullR)))
        const offset = 1 - belt
        x = r*(belt*(co*scale-si*strength*slope) + offset*end.x)
        y = r*(belt*(si*scale+co*strength*slope) + offset*end.y)
        const shoulder = 1 - MathUtils.smoothstep(Math.min(s,hullLength-s),0,1.7*fullR)
        const diagonal = .94*Math.cos(a-end.pitch) + .58*Math.sin(3*a+end.twist)
        const cleft = Math.sin(q*Math.PI)*(.88*Math.cos(2*a+end.twist+3*q) + .48*Math.sin(3*a-end.pitch))
        // Shear the break plane across both flanks. The ragged displacement
        // rides on that plane, with no shoulder ridge or flared lip.
        const cut = MathUtils.smoothstep(Math.cos(a-end.pitch),-.55,.76)
        const shear = type === 3 ? 0 : -(type === 2 ? .26 : .20)*cut*4*belt*offset
        const displacement = shear + end.ripple * (belt * diagonal + cleft)
        z = s + endSign * (reach*(1-(1-q)**7) + shoulder * r * displacement)
        pigment = MathUtils.lerp(1,pigment,strength)
        if (type === 4) {
          const smear = Math.max(0,Math.cos(3*a + twist + .31*Math.sin(s/(2*r)+phase)))
          pigment *= 1-.055*smear**3*(.5+.5*Math.cos(s/(2.9*r)+phase))
        }
        if (type === 2) {
          // Pigment follows the three broad faces of the end clod. It fades
          // across the plain shoulder, without making a raised band there.
          const side = Math.min(s,hullLength-s)/fullR
          // The shadow is local in angle and station. Shift the bearing of
          // successive planes independently to avoid striped or banded grain.
          const face = Math.cos(2*a+end.twist+.72*Math.sin(1.17*side+phase))
          const flank = Math.cos(a-end.pitch-.37*side)
          const pocket = face + .92*Math.cos(1.64*side + 1.2*flank + end.twist)
          const depth = .24*MathUtils.smoothstep(face,-.58,.70)
            + .50*MathUtils.smoothstep(pocket,.28,1.12)
          pigment *= 1-depth*(1-MathUtils.smoothstep(side,2.35,4.65))
        }
        const tornFace = MathUtils.smoothstep(q,0,.36)
        pigment *= 1-tornFace*(.13+.19*MathUtils.smoothstep(cleft,-.4,.7))
      }
      xyz[3*index] = x
      xyz[3*index+1] = y
      xyz[3*index+2] = z
      shade[index] = Math.max(.17,pigment)
      crease[index*2] = MathUtils.clamp(distance,-3,3)
      crease[index*2+1] = mask
      cx += x; cy += y
    }
    // Keep the azimuthal centroid on the mechanical contact axis.
    if (!q && !particulate) for (let i=first;i<index;i++) {
      xyz[3*i]! -= cx/sides
      xyz[3*i+1]! -= cy/sides
    }
    if (type === 4) {
      const roll = (.11+.035*rand(91))*Math.sin(2.2*s/Math.max(.0001,hullLength)+phase)
      const co = Math.cos(roll), si = Math.sin(roll)
      for (let i=first;i<index;i++) {
        const x=xyz[3*i]!, y=xyz[3*i+1]!
        xyz[3*i]=co*x-si*y
        xyz[3*i+1]=si*x+co*y
      }
    }
    if ((type === 2 || type === 3) && !q && strength) {
      let mean = 0
      for (let i=first;i<index;i++) mean += Math.hypot(xyz[3*i]!,xyz[3*i+1]!)/sides
      const correction = base*r*nominalMean/mean
      for (let i=first;i<index;i++) { xyz[3*i]! *= correction; xyz[3*i+1]! *= correction }
      for (let iteration=0; iteration<4; iteration++) {
        if (endDistance < 6.5*fullR) {
          // Caliper limits commute with translation. Preserve the location of
          // the clod in each projected outline while controlling its breadth.
          // A short middle strip can widen into its central clod progressively.
          const summit = features[Math.floor(features.length/2)]
          const middle = Math.min(6.35*fullR, hullLength/2+finishedCapReach)
          const crest = type === 2 && summit ? .07*r*MathUtils.smoothstep(endDistance,4*fullR,middle) : 0
          const tolerance = ((type === 3 ? .009 : .013) + .20*MathUtils.smoothstep(endDistance,6.17*fullR,6.5*fullR))*r
          for (let pass=0;pass<12;pass++) {
            let largest = 0
            for (const b of bearings) {
              const support = summit ? Math.abs(b.co*Math.cos(summit.angle)+b.si*Math.sin(summit.angle))**4 : 0
              const target = base*r*b.width+crest*support
              let low=Infinity, high=-Infinity
              for (let i=first;i<index;i++) {
                const at=xyz[3*i]!*b.co+xyz[3*i+1]!*b.si
                low=Math.min(low,at); high=Math.max(high,at)
              }
              const width=high-low, mid=(low+high)/2
              const delta = width-MathUtils.clamp(width,target-tolerance,target+tolerance)
              largest=Math.max(largest,Math.abs(delta))
              if (Math.abs(delta)<.001*r) continue
              for (let i=first;i<index;i++) {
                const x=xyz[3*i]!, y=xyz[3*i+1]!, at=x*b.co+y*b.si
                const side=(at-mid)/(.5*width)
                const pinned = type === 3 ? crease[2*i+1]! * Math.max(0,1-Math.abs(crease[2*i]!)) : 0
                const shift=.51*delta*side**9*(1-.82*pinned)
                xyz[3*i]=x-shift*b.co
                xyz[3*i+1]=y-shift*b.si
              }
            }
            if (largest<.001*r) break
          }
        }
        // Limit each flank relative to its own unbroken, tapered section.
        // Recentering can change the achieved depth, hence alternating the
        // two corrections on the strongly lobed body.
        for (let pass=0; pass<(type === 2 ? 6 : 1); pass++) {
          for (let i=first;i<index;i++) {
            const x=xyz[3*i]!, y=xyz[3*i+1]!, radius=Math.hypot(x,y)
            const baseRadius=base*r*angles[i-first]!.section
            const depth=(radius-baseRadius)/r
            const trough=crease[2*i+1]! * MathUtils.smoothstep(1-Math.abs(crease[2*i]!),.32,.76)
            const summit=lobed ? MathUtils.smoothstep(lobed[i]!,.28,.70) : 0
            const limit=type === 2 ? MathUtils.clamp(depth,MathUtils.lerp(-.105,.12,summit),.134) :
              MathUtils.clamp(depth,-.096,MathUtils.lerp(.11,-.071,trough))
            const scale=(baseRadius+r*limit)/radius
            xyz[3*i]=scale*x
            xyz[3*i+1]=scale*y
          }
          balanceSection(first,base*r*nominalMean)
        }
      }
    }
  }
  // A fissure that hits a silhouette edge can make the preceding station
  // look like a lip. Track the actual projected breadth through each end.
  // A shortfall displaces the untouched flank, preserving a visible trough.
  if (type === 2 || type === 3) for (const reverse of [false,true]) {
    const widest = new Float64Array(bearings.length)
    for (let k=0;k<=rows/2;k++) {
      const distance = k*length/rows + reach
      if (distance > 6.15*fullR) break
      const row = reverse ? rows-k : k, first = 1+(caps-1+row)*sides
      const target=taperAtStation(row*length/rows)*r*nominalMean
      let converged=distance<=protectedEnd
      for (let pass=0;pass<=8;pass++) {
        let adjusted=false
        const record=pass===8 || converged
        for (let j=0;j<bearings.length;j++) {
          const {co,si}=bearings[j]!
          let low=Infinity, high=-Infinity, lowPoint=first, highPoint=first
          for (let i=first;i<first+sides;i++) {
            const at=xyz[3*i]!*co + xyz[3*i+1]!*si
            if (at<low) { low=at; lowPoint=i }
            if (at>high) { high=at; highPoint=i }
          }
          const width=high-low
          if (record) { widest[j]=Math.max(widest[j]!,width); continue }
          const deficit=widest[j]!-.030*fullR-width
          if (deficit<.001*fullR) continue
          const weight=(i: number) => 1-.94*crease[2*i+1]! * Math.max(0,1-Math.abs(crease[2*i]!))
          const negative=weight(lowPoint), positive=weight(highPoint)
          for (let i=first;i<first+sides;i++) {
            const across=2*(xyz[3*i]!*co + xyz[3*i+1]!*si-low)/width-1
            const delta=deficit*across**7*(across<0 ? negative : positive)/(negative+positive)
            xyz[3*i]! += delta*co
            xyz[3*i+1]! += delta*si
          }
          adjusted=true
        }
        if (record) break
        if (adjusted) balanceSection(first,target)
        else converged=true
      }
    }
  }
  const around = new Vector3(), along = new Vector3(), tmp = new Vector3()
  for (let i = 1; i < count-1; i++) {
    const j = (i-1)%sides, ring = i-j
    around.fromArray(xyz, 3*(ring+(j+1)%sides)).sub(tmp.fromArray(xyz,3*(ring+(j+sides-1)%sides)))
    along.fromArray(xyz,3*Math.min(count-1,i+sides)).sub(tmp.fromArray(xyz,3*Math.max(0,i-sides)))
    around.cross(along).normalize().toArray(normals,3*i)
  }
  normals[2] = -1
  normals[3*count-1] = 1
  let extentSq = 0
  for (let i=0;i<xyz.length;i+=3) {
    const x = xyz[i]!, y = xyz[i+1]!, beyond = Math.max(0,-xyz[i+2]!,xyz[i+2]!-length)
    extentSq = Math.max(extentSq,x*x+y*y+beyond*beyond)
  }
  return { xyz,normals,shade,crease,extent:Math.sqrt(extentSq) }
}

export function createFormedWriter() {
  const cache = new Map<number, { signature: string; shape: Section }>()
  const p = new Vector3(), tangent = new Vector3(), normal = new Vector3(), binormal = new Vector3()
  const compactCenter = new Vector3(), compactHeading = new Vector3()
  const compressionUp = new Vector3()
  const previous = new Vector3(), turn = new Quaternion()
  const point = new Vector3(), light = new Vector3(), finish = new Vector4(), color = new Color(), pigment = new Color()
  return (surface: Surface, type: number, id: number, seed: number, sides: number, caps: number,
    rows: number, dimensions: PieceDimensions, arc: Axis, compression = 0) => {
    const { nominalRadius, axisLength, capReach } = dimensions
    const fixed = type >= 2 && type <= 4
    const geometry = fixed ? { ...dimensions, nominalRadius: dimensions.finishedRadius,
      axisLength: dimensions.hullLength, capReach: dimensions.finishedCapReach } : dimensions
    const signature = [type,seed,sides,caps,rows,geometry.nominalRadius,geometry.axisLength,geometry.capReach].join('/')
    let entry = cache.get(id)
    if (entry?.signature !== signature) {
      entry = { signature, shape: materialSurface(type, seed ^ Math.imul(313, id + 1) ^ Math.imul(1229, type), sides, caps, rows, geometry) }
      cache.set(id, entry)
    }
    const { xyz, normals, shade, crease } = entry.shape
    const fit = arc.fitBore?.(entry.shape.extent) ?? 1
    // A type 5 piece consists almost entirely of its end caps. The contact
    // curve can turn sharply across its sub-centimetre core. Transport both
    // caps with a common pose so the equatorial triangles cannot fold over.
    const compactFlush = type === 5 && !!arc.fitBore
    if (compactFlush) {
      arc.point(.5, compactCenter)
      arc.point(1, compactHeading).sub(arc.point(0, p))
      if (compactHeading.lengthSq() < 1e-8) arc.tangent(.5, compactHeading)
      compactHeading.normalize()
    }
    if (compression) {
      arc.point(.5, compactCenter)
      if (arc.compressionUp) arc.compressionUp(compressionUp).normalize()
      else compressionUp.set(0,1,0)
    }
    pieceAlbedo(id, seed, pigment)
    // Softer aggregate and the walls beside a fissure show less coarse grain.
    const roughness = type === 5 ? .88 : type === 3 ? .911 : .94
    const grainZ = 31 * noise01(id + 331, seed), grainX = 31 * noise01(id + 487, seed),
      grainY = 31 * noise01(id + 619, seed)
    let last = -1, i = 0
    for (let k = -caps; k <= rows + caps; k++) {
      const u = rows ? MathUtils.clamp(k / rows, 0, 1) : .5
      if (compactFlush) {
        tangent.copy(compactHeading)
        p.copy(compactCenter).addScaledVector(tangent, (u - .5) * axisLength)
      } else {
        arc.point(u, p)
        arc.tangent(u, tangent).normalize()
      }
      if (k === -caps) {
        if (arc.initialNormal) arc.initialNormal(normal)
        else normal.set(-tangent.y, tangent.x, 0)
        if (normal.lengthSq() < .00001) normal.set(1, 0, 0)
        normal.normalize()
      } else normal.applyQuaternion(turn.setFromUnitVectors(previous, tangent))
      previous.copy(tangent)
      binormal.crossVectors(tangent, normal).normalize()
      const pole = k === -caps || k === rows + caps, start = surface.vertices
      // Slide a sampling plane along one immutable, closed material mesh.
      // Previously each new partial length authored a different set of clods.
      const sample = fixed && k>=0 && k<=rows ? Math.min(rows,k*axisLength/Math.max(.000001,geometry.axisLength)) : k
      const row = Math.floor(sample)
      const source = pole ? i : 1+(caps-1+row)*sides
      const blend = sample-row, xyScale = nominalRadius/geometry.nominalRadius
      const zScale = capReach/Math.max(.000001,geometry.capReach)
      for (let j = 0; j < (pole ? 1 : sides); j++, i++) {
        const v = source+j, next = blend>0 ? v+sides : v, a=3*v, b=3*next
        const x=xyScale*MathUtils.lerp(xyz[a]!,xyz[b]!,blend), y=xyScale*MathUtils.lerp(xyz[a+1]!,xyz[b+1]!,blend)
        const rawZ=MathUtils.lerp(xyz[a+2]!,xyz[b+2]!,blend)
        const z=k<0 ? zScale*rawZ : k>rows ? axisLength+zScale*(rawZ-geometry.axisLength) : rawZ
        point.copy(p).addScaledVector(normal, fit * x).addScaledVector(binormal, fit * y).addScaledVector(tangent, fit * (z - u * axisLength))
        light.copy(normal).multiplyScalar(MathUtils.lerp(normals[a]!,normals[b]!,blend))
          .addScaledVector(binormal, MathUtils.lerp(normals[a+1]!,normals[b+1]!,blend))
          .addScaledVector(tangent, MathUtils.lerp(normals[a+2]!,normals[b+2]!,blend)).normalize()
        if (compression) {
          const height = point.dot(compressionUp)-compactCenter.dot(compressionUp)
          point.addScaledVector(compressionUp,-compression*height)
          light.addScaledVector(compressionUp,light.dot(compressionUp)*compression/(1-compression)).normalize()
        }
        finish.set(roughness, z + grainZ, x + grainX, y + grainY)
        color.copy(pigment).multiplyScalar(MathUtils.lerp(shade[v]!,shade[next]!,blend))
        surface.writeVectorVertex(point, light, color, finish, MathUtils.lerp(crease[2*v]!,crease[2*next]!,blend),
          MathUtils.lerp(crease[2*v+1]!,crease[2*next+1]!,blend))
      }
      if (last >= 0) for (let j = 0; j < sides; j++) {
        const next = (j + 1) % sides
        if (k === 1 - caps) surface.triangle(start + j, last, start + next)
        else if (pole) surface.triangle(start, last + j, last + next)
        else surface.quad(start + j, last + j, last + next, start + next)
      }
      last = start
    }
  }
}
