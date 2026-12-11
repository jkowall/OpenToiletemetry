import { BufferAttribute, BufferGeometry, DynamicDrawUsage, Mesh, Vector3, type Material } from 'three'
import { trapPassage } from './passage.ts'
import { sweepAngle, type PassageRing, type ProfileRing } from './profile.ts'

/** The visible water consists of two cut faces and the horizontal free surface.
 * Water against opaque porcelain emits no triangles, avoiding coplanar depth tests. */
export function createTrapWater(material: Material) {
  const geometry = new BufferGeometry()
  const mesh = new Mesh(geometry, material)
  mesh.name = 'Trap water'
  mesh.frustumCulled = false
  mesh.renderOrder = 2
  let drain: ProfileRing | undefined
  let passage: ReturnType<typeof trapPassage>
  let xyz: BufferAttribute, section: BufferAttribute, thickness: BufferAttribute
  let segmentA: PassageRing, segmentB: PassageRing
  let oldCut = NaN, oldLevel = NaN, vertices = 0
  const face = Array.from({ length: 4 }, () => new Vector3())
  const clipped = Array.from({ length: 6 }, () => new Vector3())
  function vertex(v: Vector3, slice: number) {
    xyz.setXYZ(vertices, v.x, v.y, v.z)
    // Optical path from the back of the bore to this cut surface. Depth
    // below the bowl waterline can be many times the actual width of the seal.
    const dx = segmentB.x - segmentA.x, dy = segmentB.y - segmentA.y
    const t = Math.max(0, Math.min(1, ((v.x - segmentA.x) * dx + (v.y - segmentA.y) * dy) / (dx*dx + dy*dy)))
    const r = segmentA.r + t * (segmentB.r - segmentA.r)
    const nz = segmentA.depth + t * (segmentB.depth - segmentA.depth)
    const offset = Math.hypot(v.x - segmentA.x - t * dx, v.y - segmentA.y - t * dy)
    thickness.setX(vertices, Math.max(0, v.z + nz * Math.sqrt(Math.max(0, r*r - offset*offset))))
    section.setX(vertices++, slice)
  }
  function triangle(a: Vector3, b: Vector3, c: Vector3, slice: number) {
    vertex(a, slice); vertex(b, slice); vertex(c, slice)
  }

  function cutFace(a: PassageRing, b: PassageRing, sin: number, cos: number, level: number) {
    face[0]!.set(a.x, a.y, 0)
    face[1]!.set(a.x + a.nx * a.r * sin, a.y + a.ny * a.r * sin, a.r * a.depth * cos)
    face[2]!.set(b.x + b.nx * b.r * sin, b.y + b.ny * b.r * sin, b.r * b.depth * cos)
    face[3]!.set(b.x, b.y, 0)
    // Clip the longitudinal quad against the waterline before triangulation.
    let count = 0
    let prev = face[3]!
    for (const p of face) {
      if ((prev.y <= level) !== (p.y <= level)) {
        clipped[count++]!.lerpVectors(prev, p, (level - prev.y) / (p.y - prev.y))
      }
      if (p.y <= level) clipped[count++]!.copy(p)
      prev = p
    }
    for (let i = 2; i < count; i++) triangle(clipped[0]!, clipped[i - 1]!, clipped[i]!, 1)
  }

  function chord(a: PassageRing, b: PassageRing, t: number, wedge: number, level: number, back: Vector3, front: Vector3) {
    const w = 1 - t
    const ry = w * a.r * a.ny + t * b.r * b.ny
    const f = ry ? Math.max(-1, Math.min(1, (level - w * a.y - t * b.y) / ry)) : 0
    const x = w * a.x + t * b.x + (w * a.r * a.nx + t * b.r * b.nx) * f
    const rz = w * a.r * a.depth + t * b.r * b.depth
    const z = rz * Math.sqrt(Math.max(0, 1 - f * f))
    back.set(x, level, -z)
    front.set(x, level, wedge > 0 ? Math.min(z, rz * Math.abs(f) / wedge) : z)
  }

  function freeSurface(a: PassageRing, b: PassageRing, wedge: number, level: number) {
    const lowA = a.y - Math.abs(a.r * a.ny), lowB = b.y - Math.abs(b.r * b.ny)
    const highA = 2 * a.y - lowA, highB = 2 * b.y - lowB
    if (Math.min(lowA, lowB) > level || Math.max(highA, highB) < level) return
    let lo = 0, hi = 1
    if (lowA > level) lo = (level - lowA) / (lowB - lowA)
    if (lowB > level) hi = (level - lowA) / (lowB - lowA)
    if (highA < level) lo = Math.max(lo, (level - highA) / (highB - highA))
    if (highB < level) hi = Math.min(hi, (level - highA) / (highB - highA))
    if (lo >= hi) return
    // Intersect each local ellipse with the horizontal plane, then keep only
    // the part of that chord outside the removed near-side wedge.
    chord(a, b, lo, wedge, level, face[0]!, face[1]!)
    chord(a, b, hi, wedge, level, face[3]!, face[2]!)
    triangle(face[0]!, face[1]!, face[2]!, 0)
    triangle(face[0]!, face[2]!, face[3]!, 0)
  }

  function update(nextDrain: ProfileRing, level: number, cut: number) {
    if (drain === nextDrain && oldCut === cut && oldLevel === level) return
    if (drain !== nextDrain) {
      drain = nextDrain
      passage = trapPassage(drain)
      if (!xyz) {
        // Two clipped faces (at most four triangles each) plus a waterline quad.
        const capacity = passage.weir * 30
        xyz = new BufferAttribute(new Float32Array(capacity * 3), 3).setUsage(DynamicDrawUsage)
        section = new BufferAttribute(new Float32Array(capacity), 1).setUsage(DynamicDrawUsage)
        thickness = new BufferAttribute(new Float32Array(capacity), 1).setUsage(DynamicDrawUsage)
        geometry.setAttribute('position', xyz)
        geometry.setAttribute('slice', section)
        geometry.setAttribute('borePath', thickness)
        geometry.setAttribute('contact', new BufferAttribute(new Float32Array(capacity), 1))
        geometry.setAttribute('fillHeight', new BufferAttribute(new Float32Array(capacity), 1))
      }
    }
    oldCut = cut; oldLevel = level; vertices = 0
    const phi = sweepAngle(0, cut), sin = Math.sin(phi), cos = cut === 1 ? 0 : Math.cos(phi)
    const wedge = cut === 1 ? Infinity : Math.tan(phi)
    for (let i = 1; i <= passage.weir; i++) {
      const a = passage.rings[i - 1]!, b = passage.rings[i]!
      segmentA = a; segmentB = b
      if (cut > 0) {
        cutFace(a, b, sin, cos, level)
        cutFace(a, b, -sin, cos, level)
      }
      freeSurface(a, b, wedge, level)
    }
    xyz.needsUpdate = section.needsUpdate = thickness.needsUpdate = true
    geometry.setDrawRange(0, vertices)
  }
  return { mesh, update, dispose: () => geometry.dispose() }
}
