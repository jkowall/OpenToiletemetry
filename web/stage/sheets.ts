import { Color, DoubleSide, MathUtils, type Box3, MeshLambertMaterial, MeshStandardMaterial } from 'three'
import type { PaperBody } from '../../src/contracts/sim.ts'
import { bowlDepth, bowlPower, wallDepthAt, ringAt, type ProfileRing } from './profile.ts'
import { Surface } from './surface.ts'

const across = 24, along = 16
export const PAPER_VERTICES = (across + 1) * (along + 1)
const waterRing = { x: 0, y: 0, r: 0 }
const dry = new Color(0xeeeae3), soaked = new Color(0xbacbcc), pulp = new Color()

/** Wet tissue scatters light diffusely. Thin edges lose contrast as the sheet
 * turns edge-on. Soft corner coverage removes the sheet's rigid rectangular rim. */
export function createPaperMaterial() {
  const mat = new MeshLambertMaterial({ vertexColors: true, side: DoubleSide, transparent: true, opacity: .95 })
  mat.forceSinglePass = true
  mat.onBeforeCompile = shader => {
    shader.uniforms.uSoakedOpacity = { value: .59 }
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec4 finish; varying vec2 tissueUV; varying float tissueWet, tissuePhase, grazing;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\ntissueUV=finish.zw; tissueWet=finish.y; tissuePhase=finish.x;\n')
      .replace('#include <project_vertex>', `#include <project_vertex>
        grazing=abs(dot(normalize(normalMatrix*vec3(0.,1.,0.)),normalize(-mvPosition.xyz)));`)
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec2 tissueUV; varying float tissueWet,tissuePhase,grazing; uniform float uSoakedOpacity;')
      .replace('#include <color_fragment>', `#include <color_fragment>
        vec2 uv=tissueUV;
        // Shallow pressed channels in the dry pulp. Fade the pattern before
        // its period becomes a pixel and as water fills the channels.
        vec2 paperGrid=uv*vec2(6.,4.)+vec2(.25*sin(7.*uv.y+tissuePhase),tissuePhase);
        float embossed=cos(6.283*paperGrid.x)*cos(6.283*paperGrid.y);
        float resolved=1.-smoothstep(.16,.48,max(fwidth(paperGrid.x),fwidth(paperGrid.y)));
        diffuseColor.rgb*=1.-.13*pow(max(0.,embossed),2.)*resolved*(1.-tissueWet);`)
      .replace('#include <opaque_fragment>', `float edge=max(abs(uv.x),abs(uv.y));
        float fibre=sin(63.*uv.x+29.*uv.y+tissuePhase)+.6*sin(77.*uv.y-13.*uv.x);
        float border=1.-smoothstep(.94,.995,edge+.014*fibre);
        // Short breaks along a single perforated edge soften after soaking.
        float perforation=exp(-pow((uv.x+.84)*34.,2.))*smoothstep(.15,.72,sin(30.*uv.y));
        float grazingFade=smoothstep(.07,.30,grazing);
        diffuseColor.a=mix(diffuseColor.a,uSoakedOpacity,tissueWet)*border*grazingFade*(1.-.27*perforation*(1.-tissueWet));
        // Compress the strong studio lights on thin stock while retaining
        // the broad shading gradient across an actual fold.
        outgoingLight=diffuseColor.rgb*(.22+.70*outgoingLight/(outgoingLight+vec3(.75)));
        #include <opaque_fragment>`)
  }
  mat.depthWrite = false
  return mat
}

/** A single lamina. Its broad curl relaxes under the weight of absorbed water. */
export function writePaper(surface: Surface, p: PaperBody, seed: number, rings: readonly ProfileRing[], level: number, deposits: readonly Box3[] = []) {
  const rimY = rings[rings.length - 1]!.y
  const wet = Math.sqrt(p.soaked)
  const phase = (Math.imul(seed ^ p.id, 2654435761) >>> 0) / 4294967296
  const air = Math.min(1, Math.max(0, (p.y - level) / 3))
  const tilt = .014 + air * (.18 + .38 * Math.sin(p.angle))
  const yaw = (phase - .5) * 1.3
  const cy = Math.cos(yaw), sy = Math.sin(yaw)
  const center = p.y <= level ? p.y : level + (p.y - level) * (rimY - 3.8 - level) / (rimY + 6 - level)
  ringAt(rings, Math.min(level, center) - .80, waterRing)
  // As the interior narrows at the drain the sheet folds once about its long
  // axis. Fit its whole footprint before tessellation so the ceramic can
  // never squash several edge vertices onto the same point.
  const fold = MathUtils.smoothstep(waterRing.r, 2.9, 8)
  const width = 1.82 + .83 * fold, length = .61 + 1.04 * fold
  const curl = .29 + .23 * air - .07 * wet
  const drape = .18 + .09 * wet
  // Bound the actual waves and lean when choosing a landing patch. The edge
  // of a wet fold can hang below the sheet centre by more than half a cm.
  const rise = width * Math.abs(tilt) + curl + .12 + .085
  const drop = rise + drape
  const spanX = 1.04 * (width * cy + length * Math.abs(sy))
  const spanZ = 1.04 * (length * cy + width * Math.abs(sy))
  const maxX = Math.max(0, waterRing.r * .965 - spanX)
  const homeX = waterRing.x + MathUtils.clamp(.72 * (p.x - waterRing.x), -maxX, maxX)
  let score = Infinity, centerX = homeX, z = 0, lift = 0
  const centerY = Math.max(center, rings[0]!.y + .55)
  const azimuth = phase * Math.PI * 2
  for (let i = 0; i < (deposits.length ? 33 : 1); i++) {
    const distance = i === 0 ? 0 : 1.6 * Math.ceil(i / 8)
    const angle = azimuth + (i % 8) * Math.PI / 4
    const x = MathUtils.clamp(homeX + distance * Math.cos(angle), waterRing.x - maxX, waterRing.x + maxX)
    const far = .975 * wallDepthAt(waterRing, (Math.abs(x - waterRing.x) + spanX) / (.975 * waterRing.r))
    if (far < 2 * spanZ + .04 && i > 0) continue
    const reach = Math.max(0, far - 2 * spanZ - .04)
    const homeZ = -spanZ - .02 - (.31 + .59 * phase) * reach
    const depth = MathUtils.clamp(homeZ + distance * Math.sin(angle), -spanZ - .02 - reach, -spanZ - .02)
    let dy = 0, overlap = 0
    for (const body of deposits) {
      if (centerY - drop > body.max.y || centerY + rise < body.min.y) continue
      const dx = Math.min(x + spanX, body.max.x) - Math.max(x - spanX, body.min.x)
      const dz = Math.min(depth + spanZ, body.max.z) - Math.max(depth - spanZ, body.min.z)
      if (dx <= 0 || dz <= 0) continue
      overlap += dx * dz
      dy = Math.max(dy, body.max.y + drop + .015 - centerY)
    }
    const cost = distance + 6 * dy + 2 * overlap
    if (cost < score) { score = cost; centerX = x; z = depth; lift = Math.max(0, dy) }
  }
  const start = surface.vertices
  for (let j = 0; j <= along; j++) for (let i = 0; i <= across; i++) {
    const u = 2 * i / across - 1, v = 2 * j / along - 1
    const crease = 3.1 * u + 1.6 * v + phase * 5
    const ripple = 5.2*v - 2.3*u + phase*8
    const fiber = .94 + .05 * Math.sin(8 * v + 3 * u + phase) + .025 * Math.sin(23 * u - v)
    const height = width*tilt*u + curl*Math.cos(crease) + .12*Math.sin(ripple) - drape*v*v + .085*u*v
    const dx = tilt + (-3.1*curl*Math.sin(crease) - .276*Math.cos(ripple) + .085*v) / width
    const dz = (-1.6*curl*Math.sin(crease) + .624*Math.cos(ripple) - 2*drape*v + .085*u) / length
    const norm = 1 / Math.hypot(dx, 1, dz)
    // Tear back one corner and ruffle the broad edges independently. These
    // coordinates describe one continuous sheet even as the folds settle.
    const tear = .16 * Math.exp(-((v - .64 - .2 * phase) ** 2) / .15) * Math.max(0,u)**3
    const pu = width * (u * (.92 + .035*Math.sin(5*v+phase) + .018*Math.sin(11*v-phase)) - tear)
    const pv = length * v * (.90 + .046*Math.sin(4*u-phase) + .022*Math.sin(10*u+phase))
    pulp.copy(dry).lerp(soaked, wet).multiplyScalar(fiber)
    surface.vertex(centerX + pu * cy - pv * sy, centerY + lift + height, z + pu * sy + pv * cy,
      (-dx * cy + dz * sy) * norm, norm, (-dx * sy - dz * cy) * norm, pulp, phase, wet, u, v)
    if (i && j) {
      const b = start + j * (across + 1) + i
      surface.quad(b - across - 2, b - 1, b, b - across - 1)
    }
  }
}

/** Join the live extent of each flush emitter with one film on the interior wall.
 * The leading and trailing edges follow the snapshot's first and last parcels. */
export function createRimWash() {
  const mat = new MeshStandardMaterial({ color: 0xe6f0f1, transparent: true, opacity: .22,
    side: DoubleSide, roughness: .19, depthWrite: false })
  mat.forceSinglePass = true
  mat.onBeforeCompile = shader => {
    shader.vertexShader = shader.vertexShader.replace('#include <common>', '#include <common>\nattribute vec4 finish; varying vec2 film;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nfilm = finish.zw;')
    shader.fragmentShader = shader.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec2 film;')
      .replace('#include <opaque_fragment>', `float edge = 1.-smoothstep(.25,1.,abs(film.x));
        diffuseColor.a *= edge * smoothstep(0.,.10,film.y) * smoothstep(0.,.035,1.-film.y);
        #include <opaque_fragment>`)
  }
  const surface = new Surface(mat)
  surface.mesh.name = 'Rim wash'
  surface.mesh.renderOrder = 1
  const ring = { x: 0, y: 0, r: 0 }
  const white = new Color(0xffffff)
  const low = new Float64Array(2), high = new Float64Array(2)
  function begin() {
    low.fill(Infinity)
    high.fill(-Infinity)
  }
  function parcel(x: number, y: number, r: number, level: number, rimX: number) {
    if (y < level - .1) return
    const side = Number(x >= rimX)
    low[side] = Math.min(low[side]!, y - r)
    high[side] = Math.max(high[side]!, y + r)
  }
  function end(rings: readonly ProfileRing[], level: number, time: number, flush: number) {
    mat.opacity = .22 * flush
    const rim = rings[rings.length - 1]!
    const rows = 23, cols = 5
    surface.begin((Number(high[0]! > low[0]!) + Number(high[1]! > low[1]!)) * rows * cols)
    for (let side = 0; side < 2; side++) {
      // A single residual parcel near the pool cannot sustain a wall sheet.
      if (flush < .001 || high[side]! - Math.max(level, low[side]!) < 1) continue
      if (low[side]! < level + 2) low[side] = level - .08
      const start = surface.vertices, direction = side ? 1 : -1
      for (let j = 0; j < rows; j++) {
        const t = j / (rows - 1), y = low[side]! + (high[side]! - low[side]!) * t
        ringAt(rings, y, ring)
        const scale = bowlDepth(ring) / ring.r
        const fall = (rim.y - y) / Math.max(1, rim.y - level)
        const angle = 2.34 + .31 * fall + .02 * Math.sin(4 * fall - time * 2)
        // Convert the wet film width in cm to a sweep angle using the local
        // metric of this superellipse. Its lateral and fore-aft radii differ.
        const span = .008, lo = Math.sin(angle - span), hi = Math.sin(angle + span)
        const speed = Math.hypot(ring.r * (hi - lo), wallDepthAt(ring, hi) - wallDepthAt(ring, lo)) / (2 * span)
        const halfAngle = (.12 + .07 * Math.min(1, fall)) / Math.max(1, speed)
        for (let i = 0; i < cols; i++) {
          const u = 2 * i / (cols - 1) - 1
          const phi = direction * (angle + u * halfAngle)
          const sx = Math.sin(phi), sz = Math.sign(Math.cos(phi)) * wallDepthAt(ring, sx) / bowlDepth(ring)
          const n = bowlPower(ring) - 1
          surface.vertex(ring.x + .986 * ring.r * sx, y, .986 * bowlDepth(ring) * sz,
            -Math.sign(sx) * Math.abs(sx) ** n, .35, -Math.sign(sz) * Math.abs(sz) ** n / scale, white, .2, 0, u, t)
          if (i && j) {
            const v = start + j * cols + i
            if (side) surface.quad(v - cols - 1, v - 1, v, v - cols)
            else surface.quad(v - cols - 1, v - cols, v, v - 1)
          }
        }
      }
    }
    surface.end()
  }
  return { mesh: surface.mesh, material: mat, begin, parcel, end, dispose() { surface.dispose(); mat.dispose() } }
}
