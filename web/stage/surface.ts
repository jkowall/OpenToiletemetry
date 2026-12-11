import * as T from 'three'
import { outletRecess } from './origin.ts'
import { bowlRadius, ringAt, type ProfileRing } from './profile.ts'

/** Reusable indexed triangles. Allocation only grows when a larger snapshot arrives. */
export class Surface {
  mesh: T.Mesh
  vertices = 0
  private indices = 0
  get indexCount() { return this.indices }
  private capacity = 0
  private geometry = new T.BufferGeometry()
  private position!: T.BufferAttribute
  private normal!: T.BufferAttribute
  private color!: T.BufferAttribute
  private finish!: T.BufferAttribute
  private crease?: T.BufferAttribute
  private readonly formed: boolean
  private index!: T.BufferAttribute
  private ranges = Array.from({ length: 6 }, () => ({ start: 0, count: 0 }))

  private interior?: readonly ProfileRing[]
  private ring = { x: 0, y: 0, r: 0 }

  // All decorative depth lives behind the solver plane. At the inlet, project the
  // expanded skin onto the inscribed ellipse of even the lowest-detail ceramic.
  setInterior(rings: readonly ProfileRing[]) { this.interior = rings }

  constructor(mat: T.Material) {
    this.formed = mat.userData.formedEarth === true
    this.mesh = new T.Mesh(this.geometry, mat)
    this.mesh.frustumCulled = false
  }
  begin(required: number): void {
    this.vertices = this.indices = 0
    if (required <= this.capacity) return
    this.capacity = 2 ** Math.ceil(Math.log2(Math.max(512, required)))
    this.geometry.dispose()
    this.geometry = this.mesh.geometry = new T.BufferGeometry()
    const float = (size: number) => new T.BufferAttribute(new Float32Array(this.capacity * size), size).setUsage(T.DynamicDrawUsage)
    this.position = float(3)
    this.normal = float(3)
    this.color = float(3)
    this.finish = float(4)
    this.index = new T.BufferAttribute(new Uint32Array(this.capacity * 6), 1).setUsage(T.DynamicDrawUsage)
    this.geometry.setAttribute('position', this.position)
    this.geometry.setAttribute('normal', this.normal)
    this.geometry.setAttribute('color', this.color)
    this.geometry.setAttribute('finish', this.finish)
    if (this.formed) {
      this.crease = float(2)
      this.geometry.setAttribute('crease',this.crease)
    }
    this.geometry.setIndex(this.index)
  }
  vertex(x: number, y: number, z: number, nx: number, ny: number, nz: number, color: T.Color,
    roughness: number, cracks = 0, length = 0, angle = 0): number {
    const i = this.vertices++
    this.position.setXYZ(i, x, y, z)
    this.normal.setXYZ(i, nx, ny, nz)
    this.color.setXYZ(i, color.r, color.g, color.b)
    this.finish.setXYZW(i, roughness, cracks, length, angle)
    this.crease?.setXY(i,0,0)
    return i
  }
  writeVectorVertex(point: T.Vector3, lighting: T.Vector3, color: T.Color, finish: T.Vector4, crackDistance = 0, crackMask = 0): void {
    const i = this.vertices++
    point.toArray(this.position.array, i * 3)
    lighting.toArray(this.normal.array, i * 3)
    color.toArray(this.color.array, i * 3)
    finish.toArray(this.finish.array, i * 4)
    this.crease?.setXY(i,crackDistance,crackMask)
  }
  boundsFrom(start: number, bounds: T.Box3): T.Box3 {
    bounds.makeEmpty()
    const point = new T.Vector3()
    for (let i = start; i < this.vertices; i++) bounds.expandByPoint(point.fromBufferAttribute(this.position, i))
    return bounds
  }
  lowerUnder(start: number, ceiling: number, port?: {x:number; z:number; radius:number}): void {
    let offset = 0
    // A smaller emerging lump can sit lower in the pocket behind the lip.
    const clearance = port ? .82 + .07*T.MathUtils.smoothstep(port.radius,.6,1.15) : 0
    for (let i = start; i < this.vertices; i++) {
      // Leave room for the triangles interpolating across the rounded recess.
      const recess = port ? outletRecess(this.position.getX(i)-port.x,this.position.getZ(i)-port.z) : 0
      const extra = recess > 0 ? clearance * recess : recess
      offset = Math.min(offset, ceiling + extra - this.position.getY(i))
    }
    if (!offset) return
    for (let i = start; i < this.vertices; i++) this.position.setY(i, this.position.getY(i) + offset)
  }
  triangle(a: number, b: number, c: number): void {
    const ix = this.index.array
    ix[this.indices++] = a
    ix[this.indices++] = b
    ix[this.indices++] = c
  }
  quad(a: number, b: number, c: number, d: number): void {
    this.triangle(a, b, c)
    this.triangle(a, c, d)
  }
  connect(a: number, b: number, sides: number): void {
    for (let i = 0; i < sides; i++) this.quad(a + i, b + i, b + i + 1, a + i + 1)
  }
  private confineVertices(): void {
    const rings = this.interior
    if (!rings) return
    const floor = rings[0]!.y + .015, rim = rings[rings.length - 1]!.y
    const pos = this.position.array
    for (let i = 0; i < this.vertices * 3; i += 3) {
      const y = Math.max(floor, pos[i + 1]!)
      pos[i + 1] = y
      let z = Math.min(-.005, pos[i + 2]!)
      if (y <= rim) {
        const ring = ringAt(rings, y, this.ring)
        const dx = pos[i]! - ring.x
        const radial = bowlRadius(ring, dx, z)
        const limit = ring.r * .991
        if (radial > limit) {
          pos[i] = ring.x + dx * limit / radial
          z *= limit / radial
        }
      }
      pos[i + 2] = z
    }
  }
  private upload(attr: T.BufferAttribute, channel: number, count: number): void {
    const range = this.ranges[channel]!
    range.count = attr.itemSize * count
    attr.updateRanges[0] = range
    attr.needsUpdate = true
  }
  end(inPassage = false): void {
    this.mesh.visible = this.indices > 0
    this.geometry.setDrawRange(0, this.indices)
    if (!this.mesh.visible) return
    if (!inPassage) this.confineVertices()
    this.upload(this.position, 0, this.vertices)
    this.upload(this.normal, 1, this.vertices)
    this.upload(this.color, 2, this.vertices)
    this.upload(this.finish, 3, this.vertices)
    this.upload(this.index, 4, this.indices)
    if (this.crease) this.upload(this.crease, 5, this.vertices)
  }
  dispose(): void { this.geometry.dispose() }
}

/** Dry compacted pigment, sampled in the piece's own coordinates. The grain
 * therefore follows the vertices through extrusion, landing and the flush. */
export function surfaceMaterial() {
  const mat = new T.MeshPhysicalMaterial({
    vertexColors: true, side: T.DoubleSide, roughness: .94,
    specularIntensity: .035, clearcoat: 0, sheen: 0, toneMapped: false,
  })
  mat.userData.formedEarth = true
  mat.onBeforeCompile = shader => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec4 finish; attribute vec2 crease; varying vec3 grainPosition; varying vec2 vCrease; varying float earthRoughness;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\ngrainPosition = finish.yzw; vCrease=crease; earthRoughness=finish.x;')
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
        varying vec3 grainPosition; varying vec2 vCrease; varying float earthRoughness;
        float earthHash(vec3 p) {
          p=fract(p*vec3(.1031,.11369,.13787));
          p+=dot(p,p.yzx+19.19);
          return fract((p.x+p.y)*p.z);
        }
        float earthNoise(vec3 p) {
          vec3 i=floor(p), w=fract(p);
          w=w*w*(3.-2.*w);
          vec3 a=vec3(1.,0.,0.);
          return mix(mix(mix(earthHash(i),earthHash(i+a.xyz),w.x),
                         mix(earthHash(i+a.zxy),earthHash(i+a.xyz+a.zxy),w.x),w.y),
                     mix(mix(earthHash(i+a.yzx),earthHash(i+a.yzx+a.xyz),w.x),
                         mix(earthHash(i+a.yzx+a.zxy),earthHash(i+1.),w.x),w.y),w.z);
        }`)
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor=earthRoughness;')
      .replace('#include <color_fragment>', `#include <color_fragment>
        vec3 p=grainPosition;
        // All bump octaves have the same pitch on all three axes. Rotate
        // the higher octaves so the interpolation grid leaves no preferred grain.
        mat3 rot=mat3(.36,.48,-.80, -.80,.60,0., .48,.64,.60);
        float broad=earthNoise(.84*p);
        float medium=earthNoise(2.9*(rot*p)+13.7);
        float clumps=smoothstep(.33,.72,broad+.24*(medium-.5));
        vec3 grains=4.2*(rot*p)+.42*vec3(medium,broad,1.-medium);
        float aggregate=earthNoise(grains);
        float pores=smoothstep(.64,.85,aggregate);
        vec3 grain=7.5*(rot*rot*p);
        float detail=1.-smoothstep(.45,1.4,length(fwidth(grain)));
        float fine=(earthNoise(grain)-.5)*detail;
        float edge=abs(vCrease.x+.14*(medium-.5));
        float aa=clamp(fwidth(edge),.035,.38);
        float crack=vCrease.y*(1.-smoothstep(.28-aa,.85+aa,edge));
        // Softer clumps have shallow pores and less contrast between aggregates.
        float coarseStrength=mix(.38,1.,smoothstep(.88,.94,earthRoughness));
        float pigment=(.52+.45*clumps+.24*(medium-.5)+.28*fine)*(1.-.38*pores);
        diffuseColor.rgb*=mix(.71,pigment,coarseStrength)*(1.-.68*crack);`)
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
        float bump=coarseStrength*(.045*broad+.069*medium+.037*fine-.045*pores);
        vec3 dx=dFdx(-vViewPosition), dy=dFdy(-vViewPosition);
        vec3 bx=cross(dy,normal), by=cross(normal,dx);
        float det=dot(dx,bx);
        vec3 slope=sign(det)*(dFdx(bump)*bx+dFdy(bump)*by)/max(.000001,abs(det));
        normal=normalize(normal-slope/max(1.,length(slope)*2.));`)
  }
  return mat
}
