import * as T from 'three'
import { FluidKind, type SceneGeometry, type SimSnapshot } from '../../src/contracts/sim.ts'
import { hasParticlePool, isPooledParticle, poolLevel } from '../../src/skins/shared/scene-info.ts'
import { wallDepthAt, ringAt, sweepAngle, type ProfileRing } from './profile.ts'
import { scriptFlushS } from '../../src/audio/index.ts'
import type { FlushScript } from '../../src/contracts/script.ts'
import type { StageQuality } from '../../src/contracts/stage3d.ts'
import type { createMatter } from './matter.ts'
import { maxFlightTime, urinePath } from './jet.ts'
import { createTrapWater } from './trap-water.ts'

const RADIAL = 18
const ANGULAR = 72
const VERTICAL = 26
const BINS = 64
const tau = Math.PI * 2

/** Dynamic polar surface and two ruled cross sections, all backed by persistent arrays. */
export function createPool() {
  const surfaceCount = (RADIAL + 1) * (ANGULAR + 1)
  const count = surfaceCount + 2 * (RADIAL + 1) * (VERTICAL + 1)
  const xyz = new T.BufferAttribute(new Float32Array(count * 3), 3).setUsage(T.DynamicDrawUsage)
  const section = new Float32Array(count)
  const contact = new Float32Array(count)
  for (let j = 0; j <= RADIAL; j++) {
    for (let i = 0; i <= ANGULAR; i++) contact[j * (ANGULAR + 1) + i] = j / RADIAL
  }
  const height = new Float32Array(count)
  for (let i = surfaceCount; i < count; i++) {
    contact[i] = ((i - surfaceCount) % (RADIAL + 1)) / RADIAL
    height[i] = (Math.floor((i - surfaceCount) / (RADIAL + 1)) % (VERTICAL + 1)) / VERTICAL
  }

  const geo = new T.BufferGeometry()
  geo.setAttribute('position', xyz)
  const indices: number[] = []
  const grid = (start: number, w: number, h: number) => {
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
      const a = start + j * (w + 1) + i
      indices.push(a, a + 1, a + w + 2, a, a + w + 2, a + w + 1)
    }
  }
  grid(0, ANGULAR, RADIAL)
  section.fill(1, surfaceCount)
  for (let side = 0; side < 2; side++) grid(surfaceCount + side * (VERTICAL + 1) * (RADIAL + 1), RADIAL, VERTICAL)
  geo.setIndex(indices)
  geo.setAttribute('contact', new T.BufferAttribute(contact, 1))
  geo.setAttribute('fillHeight', new T.BufferAttribute(height, 1))
  geo.setAttribute('slice', new T.BufferAttribute(section, 1))
  geo.setAttribute('borePath', new T.BufferAttribute(new Float32Array(count).fill(-1), 1))
  const uniforms = {
    uSoftDeposit: { value: 0 }, uSump: { value: new T.Vector2() },
    uDispersion: { value: new T.Vector4() },
    uTime: { value: 0 }, uFlush: { value: 0 }, uCloud: { value: 0 }, uLevel: { value: 0 },
    uTint: { value: new T.Color() }, uHit: { value: new T.Vector2() }, uBody: { value: new T.Vector2() },
    uBehind: { value: null as T.Texture | null }, uBuffer: { value: new T.Vector2(1, 1) },
    uPoolDepth: { value: 0 }, uStreamPower: { value: 0 }, uLiquidHit: { value: 0 }, uBodyPower: { value: 0 },
  }
  const material = new T.ShaderMaterial({
    uniforms, side: T.DoubleSide, transparent: true, forceSinglePass: true, blending: T.NormalBlending, depthWrite: false,
    vertexShader: `
      attribute float slice, contact, fillHeight, borePath;
      varying float vBorePath;
      varying vec3 vP;
      varying float vSlice, vContact, vHeight;
      void main() {
        vSlice=slice; vContact=contact; vHeight=fillHeight; vP=position; vBorePath=borePath;
        gl_Position=projectionMatrix * modelViewMatrix * vec4(position,1.);
      }`,
    fragmentShader: `
      varying vec3 vP;
      varying float vSlice, vContact, vHeight;
      varying float vBorePath;
      uniform float uSoftDeposit;
      uniform vec2 uSump;
      uniform vec3 uTint;
      uniform vec4 uDispersion;
      uniform vec2 uHit, uBody, uBuffer;
      uniform sampler2D uBehind;
      uniform float uPoolDepth;
      uniform float uTime,uLevel,uFlush,uCloud,uStreamPower,uLiquidHit,uBodyPower;
      vec2 ripple(vec2 p,float power,float rate) {
        float d=max(length(p),0.001);
        return (p/d)*cos(d*3.6 - uTime*rate) * exp(-d*.32) * power;
      }
      void main() {
        vec2 p=vP.xz;
        vec2 g=vec2(.012*cos(p.x*.53+uTime*.67),.016*sin(p.y*.77-uTime*.59));
        g+=ripple(p-uHit,uStreamPower,17.)+ripple(p-uBody,uBodyPower,10.);
        float d=max(length(p),.001);
        float spiral=sin(d*1.55+atan(p.y,p.x+.00001)*3.-uTime*8.);
        g+=uFlush*.24*spiral*(p/d);
        vec3 n=normalize(vec3(-g.x,1.,-g.y));
        vec3 v=normalize(cameraPosition-vP);
        float fresnel=.025+.88*pow(1.-clamp(dot(n,v),0.,1.),5.);
        float depth=max(uLevel-vP.y,0.);
        // Optical path to the far wall tapers to zero at the contact line.
        float path=mix(uPoolDepth*(1.-vContact*vContact),
          (.12+depth*.64)*(1.-.55*pow(vContact,3.)),vSlice);
        if(vBorePath>=0.) path=vBorePath;
        vec3 absorption=vec3(.085,.039,.031)+.055*(vec3(1.)-uTint);
        vec3 transmission=exp(-max(path,0.)*absorption);
        float phase=uTime*.23;
        float eddy=sin(.55*p.x+sin(.71*p.y+phase)+.39*vP.y);
        float cloudDensity=uCloud*(.86+.14*eddy);
        float plumeWidth=1.15+.32*depth;
        vec2 plume=(p-uHit-vec2(.32*sin(depth+2.3*uTime),0.))/plumeWidth;
        cloudDensity+=uLiquidHit*exp(-dot(plume,plume)-.16*depth);
        vec2 offset=(p-uDispersion.xy)/max(.7,uDispersion.z);
        float wisps=.70+.18*sin(2.8*offset.x+1.7*eddy+phase)+.12*cos(3.7*offset.y-eddy);
        float suspension=uDispersion.w*exp(-dot(offset,offset)*.7)*wisps;
        cloudDensity+=suspension;
        float scatter=1.-exp(-cloudDensity*(.4+.32*max(path,0.)));
        vec2 sumpOffset=(p-uSump)/vec2(5.4,4.1);
        float settled=exp(-dot(sumpOffset,sumpOffset));
        scatter=mix(scatter,.11*settled*(1.-exp(-cloudDensity*path*.30)),uSoftDeposit);

        // Refract the captured linear scene colour. Reduce bending to zero
        // against the wall.
        vec3 screenNormal=mat3(viewMatrix)*n;
        vec2 lens=mix(screenNormal.xy*.32+g*1.9,vec2(.38*g.x,.16+g.y),vSlice);
        vec2 delta=lens*(uBuffer.y*.009)*min(1.,.22*path)*(1.-smoothstep(.82,1.,vContact));
        vec2 uv=clamp((gl_FragCoord.xy+delta)/uBuffer,vec2(.0),vec2(1.));
        // At an opaque body's silhouette the optical path from the surface to
        // that body tends to zero. Refracting it by the full pool depth would
        // shear its silhouette in two at the waterline.
        vec4 direct=texture2D(uBehind,gl_FragCoord.xy/uBuffer);
        // The solid shader applies turbidity using its own submerged depth.
        // Preserve the original multisampled pixels at the free surface.
        vec4 refracted=texture2D(uBehind,uv);
        vec4 sampleBehind=mix(direct,refracted,direct.a*refracted.a);
        vec3 behind=sampleBehind.rgb;
        // Opaque stool writes a coverage mask in the capture target alpha.
        // Its shader has already applied absorption for its own submerged depth.
        float fixture=direct.a;
        transmission=mix(vec3(1.),transmission,fixture);
        vec3 waterColour=mix(vec3(.045,.175,.174),uTint*vec3(.33,.42,.39),.28);
        vec3 transmitted=behind*transmission+waterColour*(1.-transmission);
        vec3 suspended=mix(vec3(.24,.18,.116),uTint,.25)*(.92+.08*eddy);
        suspended=mix(suspended,vec3(.092,.044,.019),uSoftDeposit);
        suspended=mix(suspended,vec3(.084,.036,.013),clamp(suspension+uLiquidHit,0.,1.));
        transmitted=mix(transmitted,suspended,scatter*fixture);

        vec3 r=reflect(-v,n);
        float key=pow(max(0.,dot(r,normalize(vec3(-.58,.56,-.65)))),28.);
        float strip=exp(-abs(r.x+.31)*19.)*smoothstep(.0,.9,r.y);
        vec3 reflection=vec3(.23,.37,.40)+vec3(.88,.94,1.)*(key+strip*.64);
        vec3 colour=transmitted;
        colour=mix(colour,reflection,fresnel*fixture*(1.-vSlice));
        colour+=vec3(.57,.69,.69)*(key*.34+strip*.13)*fixture*(1.-vSlice);

        float dHit=length(p-uHit);
        float ridge=.5+.5*cos(dHit*4.3-uTime*13.);
        colour+=fixture*vec3(.45,.58,.55)*uStreamPower*pow(ridge,5.)*exp(-dHit*.36)*(1.-vSlice);
        colour+=fixture*vec3(.22,.32,.31)*uFlush*pow(max(0.,spiral),7.)*exp(-.05*d)*(1.-vSlice);
        float wall=smoothstep(1.-max(fwidth(vContact)*1.15,.022),1.,vContact);
        float meniscus=max(exp(-depth/max(.085,fwidth(depth)*.85)),smoothstep(1.-max(fwidth(vHeight),.008),1.,vHeight));
        float line=mix(wall,max(wall*.32,meniscus),vSlice)*fixture;
        gl_FragColor=vec4(colour+vec3(.15,.23,.22)*line*(1.-.48*scatter),fixture);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  })
  const mesh = new T.Mesh(geo, material)
  mesh.frustumCulled = false
  mesh.renderOrder = 3
  const trap = createTrapWater(material)
  mesh.add(trap.mesh)
  trap.mesh.layers.set(1)
  let samples = -1
  let behind: T.WebGLRenderTarget | undefined
  function render(renderer: T.WebGLRenderer, scene: T.Scene, camera: T.Camera, quality: StageQuality = 'high', jet?: ReturnType<typeof createMatter>['jetOptics']) {
    const size = renderer.getDrawingBufferSize(uniforms.uBuffer.value)
    const hasJet = jet?.mesh.visible === true
    if (mesh.visible || hasJet) {
      const scale = Math.min(1, 1600 / Math.max(size.x, size.y))
      const width = Math.max(1, Math.round(size.x * scale))
      const height = Math.max(1, Math.round(size.y * scale))
      const nextSamples = quality === 'low' ? 0 : 4
      if (!behind || nextSamples !== samples) {
        behind?.dispose()
        samples = nextSamples
        behind = new T.WebGLRenderTarget(width, height, {
          // RGBA8 is color-renderable with multisampling on WebGL2 implementations.
          type: T.UnsignedByteType, samples,
          minFilter: T.LinearFilter, magFilter: T.LinearFilter,
        })
        uniforms.uBehind.value = behind.texture
      } else if (width !== behind.width || height !== behind.height) {
        behind.setSize(width, height)
      }
      const previousTarget = renderer.getRenderTarget()
      const showPool = mesh.visible
      const showPaper = jet?.paper.visible ?? false
      // Render tissue once over the refracted pool. Putting a translucent
      // sheet in the opaque-body coverage mask paints white cutouts on blobs.
      if (jet) jet.paper.visible = false
      mesh.visible = false
      if (hasJet) jet.mesh.visible = false
      if (jet) jet.capture.value = true
      try {
        renderer.setRenderTarget(behind)
        renderer.render(scene, camera)
      } finally {
        if (jet) { jet.capture.value = false; jet.paper.visible = showPaper }
        renderer.setRenderTarget(previousTarget)
        mesh.visible = showPool
        if (hasJet) jet.mesh.visible = true
      }
    }
    if (jet) {
      jet.background.value = behind?.texture ?? null
      jet.buffer.value.copy(size)
    }
    renderer.render(scene, camera)
  }
  const rim = { x: 0, y: 0, r: 0 }
  const ring = { x: 0, y: 0, r: 0 }
  const topByBin = new Float32Array(BINS)
  const sin = new Float32Array(ANGULAR + 1)
  const cos = new Float32Array(ANGULAR + 1)
  const edgeZ = new Float32Array(ANGULAR + 1)
  let level = 0
  let oldCut = -1
  let oldTint = ''
  let oldLevel = NaN
  let oldRings: readonly ProfileRing[] | undefined
  let wasParticle = false
  let extentLeft = 0
  let extentWidth = 1
  function particleProfile(snap: SimSnapshot, rings: readonly ProfileRing[]): void {
    topByBin.fill(-Infinity)
    const topRing = rings[rings.length - 1]!
    extentWidth = topRing.r * 2
    extentLeft = topRing.x - topRing.r
    const f = snap.fluid
    for (let i = 0; i < f.count; i++) {
      if (!isPooledParticle(f.kind[i]!, f.y[i]!, level)) continue
      const x = f.x[i]!
      const y = f.y[i]!
      const r = f.r[i]! * 1.7
      const left = Math.max(0, Math.floor((x - r - extentLeft) * BINS / extentWidth))
      const right = Math.min(BINS - 1, Math.floor((x + r - extentLeft) * BINS / extentWidth))
      for (let k = left; k <= right; k++) {
        const dx = extentLeft + (k + 0.5) / BINS * extentWidth - x
        const top = y + Math.sqrt(Math.max(0, r * r - dx * dx))
        topByBin[k] = Math.max(topByBin[k]!, top)
      }
    }
  }
  function particleHeight(x: number, floor: number): number {
    const bin = Math.max(0, Math.min(BINS - 1, (x - extentLeft) * BINS / extentWidth - 0.5))
    const i = Math.floor(bin)
    const a = Math.max(floor, topByBin[i]!)
    const b = Math.max(floor, topByBin[Math.min(i + 1, BINS - 1)]!)
    return a + (bin - i) * (b - a)
  }

  function update(snap: SimSnapshot, rings: ProfileRing[], cut: number, script?: FlushScript, geometry?: SceneGeometry) {
    const { waterLevel, flush, turbidity, tintHex } = snap.bowl
    const particles = hasParticlePool(snap)
    level = particles ? poolLevel(snap) : waterLevel
    trap.update(rings[0]!, level, cut)
    const floor = rings[0]!.y
    const changedCut = cut !== oldCut
    if (changedCut) {
      for (let i = 0; i <= ANGULAR; i++) {
        const angle = sweepAngle(i / ANGULAR, cut)
        sin[i] = Math.sin(angle)
        cos[i] = Math.cos(angle)
      }
      if (cut === 1) cos[0] = cos[ANGULAR] = 0
      if (cut === 0) { sin[0] = sin[ANGULAR] = 0; cos[0] = cos[ANGULAR] = 1 }
    }
    if (particles) particleProfile(snap, rings)
    if (changedCut || particles || wasParticle || oldRings !== rings || waterLevel !== oldLevel || flush > 0 || uniforms.uFlush.value > 0) {
      let top = waterLevel
      if (particles) {
        top = floor
        for (let i = 0; i < BINS; i++) top = Math.max(top, topByBin[i]!)
      }
      mesh.visible = top > floor + 0.005
      ringAt(rings, top, rim)
      let v = 0
      for (let i = 0; i <= ANGULAR; i++) edgeZ[i] = Math.sign(cos[i]!) * wallDepthAt(rim, sin[i]!)
      for (let j = 0; j <= RADIAL; j++) {
        const f = j / RADIAL
        for (let i = 0; i <= ANGULAR; i++) {
          const x = rim.x + rim.r * f * sin[i]!
          const y = particles ? particleHeight(x, floor) : top - flush * 1.6 * (1 - f) ** 3
          xyz.setXYZ(v++, x, y + .11 * f ** 20, edgeZ[i]! * f)
        }
      }
      for (let side = 0; side < 2; side++) {
        const s = sin[side * ANGULAR]!
        const c = cos[side * ANGULAR]!
        for (let j = 0; j <= VERTICAL; j++) {
          const y = floor + (top - floor) * j / VERTICAL
          ringAt(rings, y, ring)
          const z = Math.sign(c) * wallDepthAt(ring, s)
          for (let i = 0; i <= RADIAL; i++) {
            const f = i / RADIAL
            const x = ring.x + ring.r * f * s
            const yp = particles ? Math.min(y, particleHeight(x, floor)) : y - flush * 1.6 * (1 - f) ** 3 * j / VERTICAL
            xyz.setXYZ(v++, x, yp + .11 * f ** 20 * j / VERTICAL, f * z)
          }
        }
      }
      geo.setDrawRange(0, cut > 0 ? indices.length : RADIAL * ANGULAR * 6)
      xyz.needsUpdate = true
    }
    wasParticle = particles
    oldLevel = waterLevel
    oldCut = cut
    oldRings = rings
    uniforms.uPoolDepth.value = Math.max(0, level - floor)
    uniforms.uLevel.value = level
    uniforms.uTime.value = snap.t
    uniforms.uFlush.value = flush
    uniforms.uCloud.value = turbidity
    uniforms.uSoftDeposit.value = Number(!!script && script.events.some(e => e.kind === 'stool' && e.bristol === 5 && snap.t >= e.t0)
      && !script.events.some(e => e.kind === 'stool' && e.bristol >= 6 && snap.t >= e.t0))
    uniforms.uSump.value.set(rings[0]!.x, 0)
    if (oldTint !== tintHex) {
      uniforms.uTint.value.set(tintHex)
      oldTint = tintHex
    }
    const plume = uniforms.uDispersion.value
    plume.set(0, 0, 1, 0)
    if (script && geometry) {
      // Age the deposited liquid from its event clock. The advected cloud persists
      // after the final particle and decays as the flush replaces the bowl water.
      const phase = (script.seed >>> 0) % 997 / 997 * tau
      for (const event of script.events) {
        if (event.kind === 'flush' && snap.t >= event.t) {
          plume.w *= Math.max(0, 1 - (snap.t - event.t) / Math.max(.1, scriptFlushS(script))) ** 2
        }
        if (event.kind !== 'stool' || event.bristol < 6 || turbidity <= 0) continue
        const age = snap.t - event.t0
        if (age < 0) continue
        // The solver adds turbidity on contact. Even the first deposited
        // particle colours a small patch. No accumulation across render calls.
        const deposited = Math.min(1, Math.sqrt(5 * turbidity))
        plume.set(geometry.stoolOrigin.x - Math.min(4, age) * .5 + .45 * Math.sin(phase + age * .4),
          -1.6 - Math.min(2, age * .35), Math.min(9, 1.4 + 2.2 * Math.sqrt(age)),
          Math.min(2, plume.w + .24 + deposited * (1.1 + .4 * Math.min(1, event.volumeMl / 150))))
      }
    }
    // Impact centres come from current particles and partially submerged bodies.
    const f = snap.fluid
    let lowest = Infinity
    uniforms.uHit.value.set(0, 0)
    uniforms.uBody.value.set(0, 0)
    uniforms.uStreamPower.value = 0
    uniforms.uLiquidHit.value = 0
    uniforms.uBodyPower.value = 0
    for (let i = 0; i < f.count; i++) {
      if (f.kind[i] !== FluidKind.liquidStool && (f.kind[i] !== FluidKind.urine || (script && geometry))) continue
      const dist = Math.abs(f.y[i]! - level)
      if (dist >= lowest || dist > 2.6) continue
      lowest = dist
      uniforms.uHit.value.set(f.x[i]!, f.kind[i] === FluidKind.liquidStool ? -1 : -.65)
      uniforms.uStreamPower.value = .58 * (1 - dist / 2.6)
      uniforms.uLiquidHit.value = f.kind[i] === FluidKind.liquidStool && turbidity > 0 ? .95 * (1 - dist / 2.6) : 0
    }
    if (script && geometry) for (const event of script.events) {
      if (event.kind !== 'urine' || snap.t < event.t0 || snap.t > event.t1 + maxFlightTime(geometry, level)) continue
      const path = urinePath(event, snap.t, script, geometry, level, rings)
      const hit = path.hit
      if (!hit) continue
      uniforms.uHit.value.set(hit.x, hit.z)
      uniforms.uStreamPower.value = Math.min(.94, .38 + hit.q / 28)
    }
    for (let i = 0; i < snap.bodies.length; i++) {
      const b = snap.bodies[i]!
      if (b.segments < 1 || b.submerged <= 0 || b.submerged >= 1) continue
      uniforms.uBody.value.set(b.x[0]!, 0)
      uniforms.uBodyPower.value = .14 * (.67 + .33 * Math.cos(snap.t * tau / 1.5))
      break
    }
    return particles
  }
  return { mesh, update, render, get level() { return level }, dispose() {
    behind?.dispose()
    trap.dispose(); geo.dispose(); material.dispose()
  } }
}
