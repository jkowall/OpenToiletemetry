import { Matrix4, MathUtils, Quaternion, Vector2, Vector3, Vector4, type Material } from 'three'
import { trapPassage } from './passage.ts'
import { bowlDepth, bowlPower, bowlRadius, ringAt, type PassageRing, type ProfileRing } from './profile.ts'
import type { BodyArc } from './spine.ts'
import { createFlushSupport } from './flush-support.ts'
import type { Surface } from './surface.ts'

export interface FlushPose {
  center: Vector3
  direction: Vector3
}

/** Entrain each deposited solid with a single rotation and translation. All
 * collision corrections move its centre of mass. Neither a tip nor an axis
 * station can acquire a separate trajectory at the lip or the weir. */
export function createFlushMotion() {
  let profile: readonly ProfileRing[]
  let pipe: PassageRing[] = [],
    distance: number[] = [],
    crest = 0
  let level = 0,
    phase = 0,
    count = 0
  let plan: ReadonlyMap<number, FlushPose> | undefined,
    guiding = false
  const support = createFlushSupport()
  const previous: { points: Vector3[]; radius: number }[] = []
  function begin(
    rings: readonly ProfileRing[],
    nextLevel: number,
    time: number,
    slots: number,
    poses?: ReadonlyMap<number, FlushPose>,
    reference = false
  ) {
    if (profile !== rings) {
      profile = rings
      const path = trapPassage(rings[0]!)
      pipe = path.rings
      distance = [0]
      for (let i = 1; i < pipe.length; i++) {
        const a = pipe[i - 1]!,
          b = pipe[i]!
        distance.push(distance[i - 1]! + Math.hypot(b.x - a.x, b.y - a.y))
      }
      crest = distance[path.weir]!
    }
    level = nextLevel
    phase = time
    count = Math.max(slots, 1)
    plan = poses
    guiding = reference
    previous.length = 0
    if (slots > 1) support.begin(rings)
  }

  function place(
    rest: BodyArc,
    radius: number,
    slot: number,
    floats: boolean,
    capReach: number,
    bristol = 4,
    id = slot,
    _seed = 0
  ) {
    const formed = bristol >= 2 && bristol <= 4
    const drain = pipe[0]!,
      outlet = pipe.at(-1)!,
      pipeLength = distance.at(-1)!
    const half = rest.length / 2
    const a = rest.point(0, new Vector3()),
      b = rest.point(1, new Vector3())

    const direction = new Vector3(),
      centre = rest.center.clone(),
      spin = new Quaternion()
    const halfSpan = half + capReach
    const headway = 23
    const approach = 16
    // Let the predecessor clear the line of sight through the inlet before
    // the next end approaches it. Overlapping pieces form a false shoulder
    // in plan even when their physical surfaces are far apart down the bore.
    const separation = formed ? 8 : 0
    const travel = MathUtils.smoothstep(phase, 0.005, 0.61) * (approach + crest + (count + 1) * headway)
      + MathUtils.smoothstep(phase, 0.51, 0.74) * (count - 1) * separation
    const advance = Math.max(0, travel - slot * (headway + separation))
    const progress = advance - approach - halfSpan
    const transit = progress + (pipeLength - crest) * MathUtils.smoothstep(progress, crest, crest + headway)
    if (transit > pipeLength + halfSpan + radius) return null
    const align = MathUtils.smoothstep(advance, 0, approach)
    const clearance = Math.max(radius * 1.19, capReach)
    const inletZ = -0.12
    // The curved feed lives behind the opened section. A pair of guide
    // samples determines the whole body's heading, never its local bend.
    const upstream = new Vector3(-0.98, 0, -0.19).normalize()
    const feedRadius = Math.min(6.2, Math.max(3.5, level - drain.y - clearance - 1.2))
    function guide(d: number, out: Vector3) {
      if (d < 0) {
        const angle = Math.min(Math.PI / 2, -d / feedRadius)
        const span = feedRadius * (1 - Math.cos(angle)) + Math.max(0, -d - (Math.PI / 2) * feedRadius)
        return out
          .copy(upstream)
          .multiplyScalar(span)
          .add(new Vector3(drain.x, drain.y + feedRadius * Math.sin(angle), inletZ))
      }
      if (d >= pipeLength) return out.set(outlet.x, outlet.y - (d - pipeLength), inletZ)
      let lo = 0,
        hi = distance.length - 1
      while (hi - lo > 1) {
        const mid = (lo + hi) >>> 1
        if (distance[mid]! <= d) lo = mid
        else hi = mid
      }
      const f = (d - distance[lo]!) / (distance[hi]! - distance[lo]!)
      const l = pipe[lo]!,
        h = pipe[hi]!
      return out.set(MathUtils.lerp(l.x, h.x, f), MathUtils.lerp(l.y, h.y, f), inletZ)
    }
    const high = Math.max(a.y, b.y, centre.y)
    centre.y += Math.min(floats ? level : 0, level - high - clearance - 0.24)
    if (align > 0) {
      const station = Math.max(-halfSpan, transit)
      const central = guide(station, new Vector3())
      const left = guide(station - Math.max(0.1, halfSpan), new Vector3())
      const right = guide(station + Math.max(0.1, halfSpan), new Vector3())
      // Use the end already pointing along the approach. Choosing solely by
      // distance to the mouth can swing a crosswise piece through 180 degrees.
      const entryDirection = guide(0, new Vector3()).sub(guide(-2 * Math.max(0.1, halfSpan), new Vector3()))
      const sign = rest.tangent(0.5, new Vector3()).dot(entryDirection) < 0 ? -1 : 1
      direction.subVectors(right, left).normalize().multiplyScalar(sign)
      // Bisect the chord sagitta. This places equal clearance on the
      // concave and convex sides of a rigid piece rounding a circular bore.
      central.lerp(left.lerp(right, 0.5), 0.57)
      centre.lerp(central, align)
      // Align the arc's original bend plane with the sweep of the casting.
      // A freely rolling arc seen nearly end-on can hide its middle while
      // its two ends project beside one another.
      // Roll from the oblique basin feed into the plane of the casting over
      // the length of the solid. This keeps the end-on outline continuous.
      const footprint = (halfSpan / radius) * Math.hypot(direction.x, direction.z)
      const feedWeight =
        (1 - MathUtils.smoothstep(station, 0, 2 * halfSpan)) *
        MathUtils.lerp(-0.24, 1, MathUtils.smoothstep(footprint, 0.7, 1.0))
      const across = new Vector3(upstream.z * feedWeight, 0, -upstream.x).normalize()
      const depositedAcross = new Vector3(0, 0, 1).applyQuaternion(rest.frame)
      if (depositedAcross.z < 0) across.negate()
      const bend = new Vector3().crossVectors(across, direction).normalize()
      across.crossVectors(direction, bend)
      const aim = new Quaternion().setFromRotationMatrix(new Matrix4().makeBasis(direction, bend, across))
      spin.slerp(aim.multiply(rest.frame.clone().invert()), align)
    }
    function point(u: number, out: Vector3) {
      return rest.point(u, out).sub(rest.center).applyQuaternion(spin).add(centre)
    }
    function tangent(u: number, out: Vector3) {
      return rest.tangent(u, out).applyQuaternion(spin)
    }
    function initialNormal(out: Vector3) {
      rest.tangent(0, out)
      out.set(-out.y, out.x, 0)
      if (out.lengthSq() < 0.00001) out.set(1, 0, 0)
      return out.normalize().applyQuaternion(spin)
    }
    function compressionUp(out: Vector3) {
      return out.set(0, 1, 0).applyQuaternion(spin)
    }
    const samples = Array.from({ length: 17 }, (_, i) => point(i / 16, new Vector3()))
    // Project into the union of basin and passage. At the entry a single
    // support sphere can belong to either. Test both before choosing the
    // smallest displacement. Correct the complete rigid transform.
    const push = new Vector3(),
      correction = new Vector3(),
      delta = new Vector3()
    const shell = formed ? radius * 1.17 : Math.max(radius * 1.16, capReach * 1.01)
    const waiting = progress + halfSpan < -0.35 * radius
    const shellRing = { ...drain }
    function basinGap(p: Vector3) {
      const ring = ringAt(profile, p.y, shellRing)
      return Math.max(drain.y - p.y, bowlRadius(ring, p.x - ring.x, p.z) - ring.r)
    }
    function wall(p: Vector3, out: Vector3, envelope = shell) {
      let best = Infinity
      if (p.y >= drain.y - envelope) {
        const gap = basinGap(p)
        if (!envelope && gap <= -0.025) return out.setScalar(0)
        const eps = 0.015
        p.x += eps
        const gx = (basinGap(p) - gap) / eps
        p.x -= eps
        p.y += eps
        const gy = (basinGap(p) - gap) / eps
        p.y -= eps
        p.z += eps
        const gz = (basinGap(p) - gap) / eps
        p.z -= eps
        const norm = Math.max(0.001, Math.hypot(gx, gy, gz))
        const intrusion = gap / norm + envelope + 0.025
        if (intrusion <= 0) return out.setScalar(0)
        best = intrusion
        out.set(gx, gy, gz).multiplyScalar(-intrusion / norm)
      }
      if (p.y < outlet.y) return out.setScalar(0)
      for (let j = 1; j < pipe.length; j++) {
        const l = pipe[j - 1]!,
          h = pipe[j]!,
          dx = h.x - l.x,
          dy = h.y - l.y
        const f = MathUtils.clamp(((p.x - l.x) * dx + (p.y - l.y) * dy) / (dx * dx + dy * dy), 0, 1)
        const r = MathUtils.lerp(l.r, h.r, f),
          depth = MathUtils.lerp(l.depth, h.depth, f)
        const x = l.x + f * dx - p.x,
          y = l.y + f * dy - p.y,
          z = -p.z
        const d = Math.hypot(x, y, z / depth),
          intrusion = d - r + envelope / depth + 0.035
        if (intrusion <= 0) return out.setScalar(0)
        if (intrusion >= best) continue
        best = intrusion
        out.set(x, y, z).multiplyScalar(intrusion / Math.max(0.0001, d))
      }
      return out
    }
    const contact = new Vector3(),
      lever = new Vector3(),
      torque = new Vector3(),
      rotation = new Quaternion()
    function keep(p: Vector3, correction: Vector3) {
      if (correction.lengthSq() <= push.lengthSq()) return
      push.copy(correction)
      contact.copy(p)
    }
    for (let pass = 0; pass < 36; pass++) {
      push.setScalar(0)
      for (const p of samples) {
        wall(p, correction)
        keep(p, correction)
        const inPool = p.x < drain.x + drain.r * 2 && p.y > drain.y - 0.4 * shell
        if (inPool && p.y + shell > level - 0.09) keep(p, correction.set(0, level - p.y - shell - 0.09, 0))
        const behind = MathUtils.smoothstep(-transit, 0.48 * halfSpan, halfSpan)
        const plane = (waiting ? 1 : behind) * (shell + 0.1)
        if (inPool && p.z + plane > 0) keep(p, correction.set(0, 0, -p.z - plane))
        if (!waiting && transit >= 0) continue
        for (const n of previous)
          for (const q of n.points) {
            delta.subVectors(p, q)
            const d = delta.length(),
              depth = shell + n.radius - d
            if (depth > 0) keep(p, correction.copy(delta).multiplyScalar(depth / Math.max(0.001, d)))
          }
      }
      if (push.lengthSq() < 0.0001) break
      lever.subVectors(contact, centre)
      torque.crossVectors(lever, push)
      const magnitude = torque.length()
      if (magnitude > 1e-6) {
        const turn = Math.min(0.09, (0.62 * magnitude) / (half * half + shell * shell))
        rotation.setFromAxisAngle(torque.divideScalar(magnitude), turn)
        spin.premultiply(rotation)
        for (const p of samples) p.sub(centre).applyQuaternion(rotation).add(centre)
      }
      push.multiplyScalar(0.64)
      centre.add(push)
      for (const p of samples) p.add(push)
    }

    function settleSurface(surface: Surface, vertex: number, face: number) {
      let moved = samples
      if (!waiting || count === 1) {
        // Check the actual flanks and broken faces after the broad phase.
        // Each correction is one rigid transform, including its normals.
        const xyz = surface.mesh.geometry.getAttribute('position')
        const normals = surface.mesh.geometry.getAttribute('normal')
        const scan = new Vector3()
        let stride = Math.max(1, Math.floor((surface.vertices - vertex) / 145))
        for (let pass = 0; pass < 40; pass++) {
          // The waterline is a soft constraint. When the far corner of a
          // long solid is caught on the ledge, finish against the hard cast
          // using the complete mesh and allow that corner its freeboard.
          if (pass === 20) stride = 1
          push.setScalar(0)
          for (let i = vertex; i < surface.vertices; i += stride) {
            scan.fromBufferAttribute(xyz, i)
            wall(scan, correction, 0)
            keep(scan, correction)
            if (pass < 20 && scan.x < drain.x + drain.r * 2 && scan.y >= level - 0.035 && transit < halfSpan)
              keep(scan, correction.set(0, level - 0.035 - scan.y, 0))
          }
          if (push.lengthSq() < 0.00008) {
            if (stride === 1) break
            stride = 1
            continue
          }
          lever.subVectors(contact, centre)
          torque.crossVectors(lever, push)
          const strength = torque.length()
          rotation.identity()
          if (strength > 0.000001)
            rotation.setFromAxisAngle(
              torque.divideScalar(strength),
              Math.min(0.09, (0.6 * strength) / (half * half + shell * shell))
            )
          push.multiplyScalar(0.73)
          for (let i = vertex; i < surface.vertices; i++) {
            scan.fromBufferAttribute(xyz, i).sub(centre).applyQuaternion(rotation).add(centre).add(push)
            xyz.setXYZ(i, scan.x, scan.y, scan.z)
            scan.fromBufferAttribute(normals, i).applyQuaternion(rotation)
            normals.setXYZ(i, scan.x, scan.y, scan.z)
          }
          for (const p of samples) p.sub(centre).applyQuaternion(rotation).add(centre).add(push)
          centre.add(push)
          spin.premultiply(rotation)
        }
      }
      if (formed && count > 1) {
        const preferred = centre.clone()
        const aim = tangent(0.5, new Vector3())
        const target = plan?.get(id)
        if (target) {
          const weight = guiding ? 1 - align : 1 - MathUtils.smoothstep(advance, approach * 0.7, approach)
          preferred.lerp(target.center, weight)
          aim.lerp(target.direction, weight).normalize()
        }
        moved = support.place(
          surface,
          vertex,
          face,
          level,
          profile,
          waiting,
          samples,
          radius,
          floats,
          preferred,
          aim,
          !!target && !guiding,
          phase < 0.22
        )
      }
      previous.push({ points: moved, radius: shell })
      return { center: moved[8]!.clone(), direction: moved.at(-1)!.clone().sub(moved[0]!).normalize() }
    }
    return { point, tangent, initialNormal, compressionUp, settleSurface }
  }
  return { begin, place }
}

/** Finish the opened section at the porcelain boundary and the outlet plane.
 * The actual fitted mesh carries the material through the passage. */
export function createFlushMask(material: Material) {
  const toCrest = 24,
    toOutlet = 9,
    spans = toCrest + toOutlet
  const pipe = { value: Array.from({ length: spans + 1 }, () => new Vector4()) }
  const shell = { value: Array.from({ length: 17 }, () => new Vector4()) }
  const limits = { value: new Vector2() }
  const active = { value: false }
  let profile: readonly ProfileRing[] | undefined
  const prepare = material.onBeforeCompile.bind(material)
  material.onBeforeCompile = (shader, renderer) => {
    prepare(shader, renderer)
    Object.assign(shader.uniforms, {
      uFlushPipe: pipe,
      uFlushShell: shell,
      uFlushLimits: limits,
      uFlushMask: active
    })
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform bool uFlushMask; uniform vec2 uFlushLimits;
        uniform vec4 uFlushPipe[${spans + 1}], uFlushShell[17];`
      )
      .replace(
        '#include <clipping_planes_fragment>',
        `#include <clipping_planes_fragment>
        if (uFlushMask) {
          float h=clamp((vMatter.y-uFlushLimits.x)*uFlushLimits.y,0.,15.99999);
          int i=int(h);
          vec4 ring=mix(uFlushShell[i],uFlushShell[i+1],fract(h));
          vec2 q=abs(vec2((vMatter.x-ring.x)/ring.y,vMatter.z/ring.z));
          bool insideBasin=vMatter.y>=uFlushLimits.x && pow(q.x,ring.w)+pow(q.y,ring.w)<.996;
          if (!insideBasin) {
            bool insideBore=false;
            for (int j=0;j<${spans};j++) {
              vec4 a=uFlushPipe[j],b=uFlushPipe[j+1]; vec2 ab=b.xy-a.xy;
              float f=clamp(dot(vMatter.xy-a.xy,ab)/max(.00001,dot(ab,ab)),0.,1.);
              vec4 c=mix(a,b,f);
              if (length(vec3(vMatter.xy-c.xy,vMatter.z/c.w))<=c.z-.012) { insideBore=true; break; }
            }
            if (!insideBore || vMatter.y<uFlushPipe[${spans}].y) discard;
          }
        }`
      )
  }
  return function update(rings: readonly ProfileRing[], on: boolean) {
    active.value = on
    if (profile === rings) return
    profile = rings
    const drain = rings[0]!,
      rim = rings.at(-1)!,
      passage = trapPassage(drain)
    for (let i = 0; i < pipe.value.length; i++) {
      const index =
        i <= toCrest
          ? (i * passage.weir) / toCrest
          : passage.weir + ((i - toCrest) * (passage.rings.length - 1 - passage.weir)) / toOutlet
      const r = passage.rings[Math.round(index)]!
      pipe.value[i]!.set(r.x, r.y, r.r, r.depth)
    }
    limits.value.set(drain.y, 16 / (rim.y - drain.y))
    for (let i = 0; i < shell.value.length; i++) {
      const r = ringAt(rings, MathUtils.lerp(drain.y, rim.y, i / 16), { x: 0, y: 0, r: 0 })
      shell.value[i]!.set(r.x, r.r, bowlDepth(r), bowlPower(r))
    }
  }
}
