import * as T from 'three'
import { createLiquidStream, LIQUID_VERTICES } from './liquid-stream.ts'
import { constrainCapsule } from './contact.ts'
import { createOrigin, seatPort } from './origin.ts'
import { dribbleWindows, maxFlightTime, urinePath } from './jet.ts'
import type { FlushScript, StoolEvent, UrineEvent } from '../../src/contracts/script.ts'
import { flushWindowTicks } from '../../src/script/tail.ts'
import { TICKS_PER_SECOND } from '../../src/contracts/emission.ts'
import { createFlushMask, createFlushMotion } from './flush-motion.ts'
import { createFlushPlan } from './flush-plan.ts'
import { visualPieces, type VisualBody } from './visual-pieces.ts'
import { createBodyPlacement, pieceDimensions, type PieceDimensions } from './spine.ts'
import { emitting } from '../lib/narrative.ts'
import { FluidKind, type SceneGeometry, type SimSnapshot, type StoolBody } from '../../src/contracts/sim.ts'
import type { StageQuality } from '../../src/contracts/stage3d.ts'
import { isPooledParticle } from '../../src/skins/shared/scene-info.ts'
import { bowlDepth, bowlRadius, wallDepthAt, bowlProfile, SEAT_RISE, ringAt, type ProfileRing } from './profile.ts'
import { createPaperMaterial, createRimWash, PAPER_VERTICES, writePaper } from './sheets.ts'
import { Surface, surfaceMaterial } from './surface.ts'
import { createFormedWriter } from './stool-shape.ts'
import type { BowlContacts } from './bowl-contacts.ts'

const TAU = Math.PI * 2
function capResolution(bristol: number, quality: StageQuality) {
  if (bristol <= 5) return quality === 'high' ? 8 : 6
  return quality === 'high' ? 3 : 5
}
const FORMED_SIDES = { low: 24, medium: 28, high: 32 } as const
const FRAGMENT_SIDES = { low: 12, medium: 12, high: 16 } as const
const splash = new T.Color(0x9ccfd5)
const aerated = new T.Color(0xd8ede7)
const liquidBrown = new T.Color(0x51331c)
const tint = new T.Color()

function length2(x: number, y: number): number { return Math.sqrt(x * x + y * y) }

function depth(id: number, seed: number): number {
  let bits = Math.imul(id ^ seed, 0x45d9f3b)
  bits = Math.imul(bits ^ (bits >>> 16), 0x45d9f3b)
  return ((bits >>> 0) / 4294967296 - 0.5) * 1.7
}

// A tileable noise field around the circumference, continuous along the chain.
// Changing the seed moves individual shoulders and hollows, including on pellets.
function grain(u: number, a: number, period: number, seed: number) {
  const i = Math.floor(u), j = Math.floor(a)
  const w = T.MathUtils.smoothstep(u - i, 0, 1), v = T.MathUtils.smoothstep(a - j, 0, 1)
  const j0 = (j % period + period) % period, j1 = (j0 + 1) % period
  return T.MathUtils.lerp(T.MathUtils.lerp(depth(i * 31 + j0, seed), depth(i * 31 + j1, seed), v),
    T.MathUtils.lerp(depth((i + 1) * 31 + j0, seed), depth((i + 1) * 31 + j1, seed), v), w)
}

function fragmentRadius(u: number, angle: number, seed: number) {
  return 1 + .29 * grain(u * .71 + .39, angle * 4 / TAU + .27, 4, seed)
    + .19 * grain(u * 1.1 + .3, angle * 7 / TAU, 7, seed - 1)
}

/** Sweep the registered capsule chain, adding deterministic depth to the hanging strand and supported coil. */
function createSweeper(placement: ReturnType<typeof createBodyPlacement>, flushMotion: ReturnType<typeof createFlushMotion>, contacts?: BowlContacts) {
  const writeFormed = createFormedWriter()
  const knots: T.Vector3[] = []
  const curves = new Map<number, T.CatmullRomCurve3>()
  const shapes = new Map<number, { seed: number; bristol: number; sides: number; rows: number; data: Float64Array }>()
  function sampledRelief(b: StoolBody, seed: number, sides: number, rows: number) {
    let shape = shapes.get(b.id)
    if (!shape || shape.seed !== seed || shape.bristol !== b.bristol || shape.sides !== sides) {
      shape = { seed, bristol: b.bristol, sides, rows: 0, data: new Float64Array(0) }
      shapes.set(b.id, shape)
    }
    const needed = rows * sides * 2
    if (needed > shape.data.length) {
      const data = new Float64Array(2 ** Math.ceil(Math.log2(needed)))
      data.set(shape.data)
      shape.data = data
    }
    // The cross section is attached to the material. Reuse its seeded relief
    // and circumferential derivative as the physical strand bends and falls.
    for (let i = shape.rows; i < rows; i++) {
      for (let j = 0; j < sides; j++) {
        const angle = TAU * j / sides, offset = 2 * (i * sides + j)
        shape.data[offset] = fragmentRadius(i / 3, angle, seed)
        shape.data[offset + 1] = (fragmentRadius(i / 3, angle + .02, seed)
          - fragmentRadius(i / 3, angle - .02, seed)) / .04
      }
    }
    shape.rows = Math.max(shape.rows, rows)
    return shape.data
  }
  const ring = { x: 0, y: 0, r: 0 }
  const p = new T.Vector3(), t = new T.Vector3()
  const normal = new T.Vector3(), across = new T.Vector3(), previous = new T.Vector3()
  const turnFrame = new T.Quaternion()
  const incoming = new T.Vector3(), outgoing = new T.Vector3()
  const radial = new T.Vector3(), lighting = new T.Vector3(), finish = new T.Vector4()
  return function sweepBody(surface: Surface, b: StoolBody, seed: number, sides: number, capRows: number, originY: number, level: number, rings: readonly ProfileRing[], floats: boolean, contactWeight: number, portZ: number, portX: number, slot: number, dimensions: PieceDimensions, flush: number, groupPlan: readonly VisualBody[]) {
    const n = b.segments
    if (!n) return
    const { nominalRadius, capReach } = dimensions
    const resting = b.bristol <= 5 && flush ? placement.rest(slot, b.id, b.bristol, dimensions, seed, floats, rings, groupPlan) : undefined
    const airborne = !flush && b.bristol <= 5 ? placement.place(b, dimensions, slot, seed, floats,
      contactWeight, level, rings, portZ, portX, groupPlan) : undefined
    const captured = resting ? flushMotion.place(resting.arc, nominalRadius, slot, floats, capReach, b.bristol, b.id, seed) : null
    const controlled = captured ?? airborne
    if (resting && !controlled) return
    if (contacts && airborne && !floats && !b.attached && contactWeight > .55) {
      contacts.add(airborne, nominalRadius, T.MathUtils.smoothstep(contactWeight, .55, 1))
    }
    if (controlled) {
      const firstVertex = surface.vertices, firstFace = surface.indexCount
      writeFormed(surface, b.bristol, b.id, seed, sides, capRows, 3 * (n - 1), dimensions, controlled,
        (b.bristol === 5 || b.bristol === 4 && !floats) && !b.attached
          ? (b.bristol === 5 ? .055 : .025)*T.MathUtils.smoothstep(contactWeight,.65,1) : 0)
      if (airborne && contactWeight < 1) {
        // Translate the complete lump below the return on the seat underside.
        // Clipping the first rows here turns a short emerging piece into a flap.
        const seatY = rings.at(-1)!.y + SEAT_RISE
        surface.lowerUnder(firstVertex, b.bristol === 5 ? seatY - .72 - 2.15 : seatY + .52,
          b.bristol === 5 ? {x:portX,z:portZ,radius:nominalRadius} : undefined)
      }
      captured?.settleSurface(surface, firstVertex, firstFace)
      return
    }
    const phase = depth(b.id, seed) * Math.PI
    const shapeSeed = seed ^ Math.imul(b.id + 1, 313)
    let curve = curves.get(n)
    if (!curve) {
      for (let i = knots.length; i < n; i++) knots.push(new T.Vector3())
      curve = new T.CatmullRomCurve3(knots.slice(0, n))
      curves.set(n, curve)
    }
    const fragmentScale = b.bristol === 6 ? .96 + .43 * depth(b.id + 11, seed) : 1
    t.set(0, 1, 0)
    {
      let coreRadius = 0, highest = -Infinity
      for (let i = 0; i < n; i++) {
        coreRadius += b.r[i]! / n
        highest = Math.max(highest, b.y[i]! + b.r[i]!)
      }
      const seatY = rings[rings.length - 1]!.y + SEAT_RISE
      const atSeat = T.MathUtils.smoothstep(highest, level + coreRadius, originY)
      const baseZ = -coreRadius * 1.13 - .13
      const tilt = atSeat * Math.atan2(portZ - baseZ, seatY - level)
      const sinTilt = Math.sin(tilt), cosTilt = Math.cos(tilt)
      const originLift = (seatY - originY + coreRadius * .8) * atSeat
      const floatLift = floats && !b.attached ? Math.max(0, level + .48 * coreRadius - highest) : 0
      for (let i = 0; i < n; i++) {
        const y = b.y[i]!, fall = Math.max(0, originY - y)
        const supported = T.MathUtils.smoothstep(level + 2 - y, 0, 5)
        const airBow = Math.min(2.8, fall * .20) * Math.sin(fall * .14 + phase)
        const curl = Math.min(2.2, .65 * (n - 1)) * Math.sin(i * .50 + phase)
        const z = n === 1 ? phase * .32 : T.MathUtils.lerp(airBow, curl, supported)
        const rear = b.r[i]! * 1.45 + (n === 1 ? .95 : Math.min(2.8, fall * .20) + .4)
        const spread = T.MathUtils.smoothstep(fall, 0, Math.max(1, originY - level))
        const knot = knots[i]!.set(b.x[i]! + depth(b.id + 17, seed) * 6.2 * spread,
          y + floatLift + originLift, z - rear - (1 + depth(b.id + 31, seed)) * 4.0 * spread)
        if (atSeat > 0) {
          const dy = knot.y - seatY, dz = knot.z - baseZ
          knot.y = seatY + dy * cosTilt - dz * sinTilt
          knot.z = baseZ + atSeat * (portZ - baseZ) + dy * sinTilt + dz * cosTilt
        }
        constrainCapsule(knot, b.r[i]! * fragmentScale * 1.4, rings, ring)
      }
    }
    const axial = (n - 1) * 3
    const shape = sampledRelief(b, shapeSeed, sides, axial + 1)
    const contact = b.attached && n > 2 && b.y[0]! - b.r[0]! <= level
    const bendSign = Math.sin(phase) < 0 ? -1 : 1
    let last = -1
    for (let k = -capRows; k <= axial + capRows; k++) {
      const row = Math.max(0, Math.min(axial, k))
      const u = row / 3
      const i = Math.floor(u)
      let radius = fragmentScale * T.MathUtils.lerp(b.r[i]!, b.r[Math.min(i + 1, n - 1)]!, u - i)
      if (n > 1) {
        curve.getPoint(u / (n - 1), p)
        curve.getPoint(Math.max(0, u - .65) / (n - 1), incoming)
        curve.getPoint(Math.min(n - 1, u + .65) / (n - 1), outgoing)
        t.subVectors(outgoing, incoming).normalize()
        incoming.subVectors(p, incoming)
        outgoing.sub(p)
        const span = (incoming.length() + outgoing.length()) / 2
        if (incoming.lengthSq() > .00001 && outgoing.lengthSq() > .00001) {
          const turn = incoming.normalize().distanceTo(outgoing.normalize())
          if (turn > .001) radius = Math.min(radius, .66 * span / turn)
        }
        // Unsupported spans droop between knots. Sag scales with the horizontal
        // span, vanishes at the knots, and fades in the supporting water.
        if (i + 1 < n) {
          const a = knots[i]!, b = knots[i + 1]!, f = u - i
          const span = length2(a.x - b.x, a.z - b.z)
          const sag = Math.min(radius * .18, span * .13) * T.MathUtils.smoothstep(p.y - level, 0, 2)
          p.y -= 4 * f * (1 - f) * sag
        }
      } else p.copy(knots[0]!)
      if (t.lengthSq() < .00001) t.set(0, 1, 0)
      if (k === -capRows) {
        normal.set(-t.y, t.x, 0)
        if (normal.lengthSq() < .00001) normal.set(1, 0, 0)
        normal.normalize()
      } else normal.applyQuaternion(turnFrame.setFromUnitVectors(previous, t))
      previous.copy(t)
      across.crossVectors(t, normal).normalize()
      const latitude = (k < 0 ? k : Math.max(0, k - axial)) * Math.PI / (2 * capRows)
      const cap = Math.sin(latitude), belt = Math.cos(latitude)
      p.addScaledVector(t, radius * cap)
      const loaded = contact ? T.MathUtils.smoothstep(level + 3 * radius - p.y, 0, 4 * radius) : 0
      const buckle = loaded * .66 * bendSign * Math.cos((level - p.y) / Math.max(.9, 1.85 * radius))
      if (contact && k < 0) p.addScaledVector(normal, bendSign * loaded * cap * cap * radius * .58)
      const start = surface.vertices
      const pole = k === -capRows || k === axial + capRows
      for (let j = 0; j < (pole ? 1 : sides); j++) {
        const angle = TAU * j / sides, co = Math.cos(angle), si = Math.sin(angle)
        const offset = 2 * (row * sides + j)
        const scale = shape[offset]! + buckle * co
        const slope = (shape[offset + 1]! - buckle * si) / scale
        const alongNormal = (co + si * slope) * belt, alongAcross = (si - co * slope) * belt
        const along = cap
        lighting.set(normal.x * alongNormal + across.x * alongAcross + t.x * along,
          normal.y * alongNormal + across.y * alongAcross + t.y * along,
          normal.z * alongNormal + across.z * alongAcross + t.z * along).normalize()
        const r = radius * belt * scale
        radial.set(p.x + (normal.x * co + across.x * si) * r, p.y + (normal.y * co + across.y * si) * r,
          p.z + (normal.z * co + across.z * si) * r)
        finish.set(radius, 1, 1.6 * co + u * .64 + phase, 1.6 * si + u * .24 - phase)
        surface.writeVectorVertex(radial, lighting, liquidBrown, finish)
      }
      if (last >= 0) for (let j = 0; j < sides; j++) {
        const next = (j + 1) % sides
        if (k === 1 - capRows) surface.triangle(start + j, last, start + next)
        else if (pole) surface.triangle(start, last + j, last + next)
        else surface.quad(start + j, last + j, last + next, start + next)
      }
      last = start
    }
  }
}

interface Sample { x: number; y: number; count: number; smoothed: number }

// Height bins persist at their high-water mark. Only cells touched this frame
// contribute. Scanning down the column also orders the samples without a sort.
class StreamBins {
  private cells = new Map<number, Sample>()
  private low = Infinity
  private high = -Infinity
  readonly rows: Sample[] = [{ x: 0, y: 0, count: 1, smoothed: 0 }]
  size = 0

  add(fluid: SimSnapshot['fluid'], index: number) {
    const x = fluid.x[index]!, y = fluid.y[index]!
    const k = Math.floor(y / .72)
    let cell = this.cells.get(k)
    if (!cell) {
      cell = { x: 0, y: 0, count: 0, smoothed: 0 }
      this.cells.set(k, cell)
    }
    if (!cell.count) {
      this.low = Math.min(this.low, k)
      this.high = Math.max(this.high, k)
      cell.x = cell.y = 0
      this.size++
    }
    cell.x += x; cell.y += y; cell.count++
  }

  take() {
    let end = 1
    for (let k = this.high; k >= this.low; k--) {
      const cell = this.cells.get(k)
      if (!cell?.count) continue
      cell.x /= cell.count; cell.y /= cell.count
      cell.count = 0
      this.rows[end++] = cell
    }
    for (let i = 1; i < end; i++) {
      const p = this.rows[i]!
      let sum = 0, weight = 0
      for (let j = Math.max(1, i - 2); j <= Math.min(end - 1, i + 2); j++) {
        const q = this.rows[j]!
        const w = Math.max(0, 2.15 - Math.abs(q.y - p.y))
        sum += q.x * w; weight += w
      }
      p.smoothed = sum / weight
    }
    for (let i = 1; i < end; i++) this.rows[i]!.x = this.rows[i]!.smoothed
    this.size = 0; this.low = Infinity; this.high = -Infinity
    return end
  }
}

/** Solvers may emit several particles next to one another in one tick. Average each
 * cross section before stitching the stream. Launch order is not a centreline. */
const STREAM_SIDES = 8

function createTubeWriter() {
  const point = new T.Vector3(), normal = new T.Vector3(), finish = new T.Vector4(.22, 0, 0, 0)
  const cos = new Float64Array(STREAM_SIDES + 1), sin = new Float64Array(STREAM_SIDES + 1)
  for (let j = 0; j <= STREAM_SIDES; j++) {
    cos[j] = Math.cos(TAU * j / STREAM_SIDES)
    sin[j] = Math.sin(TAU * j / STREAM_SIDES)
  }
  return function tubeRing(surface: Surface, x: number, y: number, z: number,
    dx: number, dy: number, dz: number, r: number, color: T.Color, ceiling: number) {
    // Horizontal sections stay ordered even at launch and at an interpolated
    // water crossing. Their normals follow the tangent of the curved column.
    const start = surface.vertices
    for (let j = 0; j <= STREAM_SIDES; j++) {
      const nx = cos[j]!, nz = sin[j]!
      point.set(x + r * nx, Math.min(ceiling, y), z + r * nz)
      normal.set(nx, (dx * nx + dz * nz) / Math.max(.001, -dy), nz).normalize()
      finish.x = r
      surface.writeVectorVertex(point, normal, color, finish)
    }
    return start
  }
}

function droplets(group: T.Group, sphere: T.BufferGeometry, mat: T.Material, name: string) {
  let mesh: T.InstancedMesh
  let count = 0
  const ring = { x: 0, y: 0, r: 0 }
  let interior: readonly ProfileRing[] = []
  const matrices = { start: 0, count: 0 }, colours = { start: 0, count: 0 }
  function allocate(capacity: number) {
    mesh = new T.InstancedMesh(sphere, mat, capacity)
    mesh.name = name
    mesh.renderOrder = 1
    mesh.instanceMatrix.setUsage(T.DynamicDrawUsage)
    mesh.frustumCulled = false
    group.add(mesh)
  }
  allocate(128)
  return {
    begin(maximum: number, rings: readonly ProfileRing[]) {
      interior = rings
      count = 0
      if (maximum <= mesh.instanceMatrix.count) return
      group.remove(mesh)
      mesh.dispose()
      allocate(2 ** Math.ceil(Math.log2(maximum)))
    },
    add(x: number, y: number, z: number, r: number, stretch: number, angle: number, color: T.Color) {
      const extent = r * Math.max(1, stretch)
      z = Math.min(-r - .015, z)
      if (interior.length && y - extent <= interior[interior.length - 1]!.y) {
        // Inscribe the entire rotated ellipsoid, including its deepest cross-section.
        y = Math.max(y, interior[0]!.y + extent + .015)
        ringAt(interior, y - extent, ring)
        const scale = bowlDepth(ring) / ring.r
        const limit = Math.max(0, .988 * ring.r - extent / Math.min(1, scale))
        const dx = x - ring.x, radial = bowlRadius(ring, dx, z)
        if (radial > limit) {
          x = ring.x + dx * limit / radial
          z *= limit / radial
        }
        z = Math.min(-r - .015, z)
      }
      // Rz(angle) * scale, followed by translation. The other entries of
      // these pooled identity matrices are constant for every droplet.
      const out = mesh.instanceMatrix.array, i = count * 16
      const co = Math.cos(angle), si = Math.sin(angle)
      out[i] = co * r
      out[i + 1] = si * r
      out[i + 4] = -si * r * stretch
      out[i + 5] = co * r * stretch
      out[i + 10] = r
      out[i + 12] = x
      out[i + 13] = y
      out[i + 14] = z
      mesh.setColorAt(count++, color)
    },
    end() {
      mesh.count = count
      mesh.visible = count > 0
      if (!count) return
      matrices.count = count * 16
      mesh.instanceMatrix.updateRanges[0] = matrices
      mesh.instanceMatrix.needsUpdate = true
      if (mesh.instanceColor) {
        colours.count = count * 3
        mesh.instanceColor.updateRanges[0] = colours
        mesh.instanceColor.needsUpdate = true
      }
    },
    dispose() { mesh.dispose(); mat.dispose() },
  }
}

function flowMaterial(liquid: boolean, background: { value: T.Texture | null }, buffer: { value: T.Vector2 }) {
  const material = new T.MeshPhysicalMaterial({
    vertexColors: true, transparent: true, opacity: liquid ? .87 : .52, depthWrite: true,
    roughness: liquid ? .58 : .10, clearcoat: liquid ? .08 : .65,
  })
  material.onBeforeCompile = shader => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec4 finish; varying vec2 vRunoff; varying float vRadius;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvRunoff = finish.zw; vRadius = finish.x;')
    shader.uniforms.uJetBehind = background
    shader.uniforms.uJetBuffer = buffer
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform sampler2D uJetBehind; uniform vec2 uJetBuffer; varying vec2 vRunoff; varying float vRadius;')
      .replace('#include <opaque_fragment>', `
        float facing = clamp(abs(dot(normal, normalize(vViewPosition))), 0., 1.);
        ${liquid ? `float chord=max(.03,2.*vRadius*facing);
             float mottle=.5+.5*sin(2.1*vMatter.y+1.2*sin(2.4*vMatter.x)+1.7*vMatter.z);
             float absorbed=1.-exp(-chord*(1.5+.7*mottle));
             vec3 brown=diffuseColor.rgb*mix(1.14,.75,absorbed);
             float wetLight=pow(max(0.,dot(normal,normalize(vec3(-.38,.68,.63)))),7.);
             outgoingLight=brown*(.84+.30*mottle+.14*wetLight);
             diffuseColor.a=.42+.50*absorbed;`
          : `float fresnel=pow(1.-facing, 2.5);
             vec2 uv=(gl_FragCoord.xy+normal.xy*3.5)/uJetBuffer;
             vec3 back=texture2D(uJetBehind,clamp(uv,0.,1.)).rgb;
             float pulse=.07*sin(vMatter.y*.48+uMatterTime*7.);
             float across=normal.x+.23+pulse;
             float spread=length(vec2(.16, .62*fwidth(across)));
             float strip=.16/spread*exp(-across*across/(spread*spread));
             vec3 straw=diffuseColor.rgb;
             float chord=2.*vRadius*facing;
             vec3 absorption=mix(vec3(.065,.37,1.30),-log(clamp(straw,.035,.98)),.13);
             vec3 transmitted=exp(-absorption*(.30+1.48*chord));
             vec3 refracted=back*transmitted;
             // Studio light refracted toward the viewer is warm even against the dark floor.
             vec3 glint=vec3(1.,.94,.72)*(.43*strip+.82*fresnel);
             outgoingLight=refracted + vec3(.19,.141,.060)*(.38+.72*facing) + glint;
             diffuseColor.a=.61+.17*facing+.12*fresnel;
             if(vRunoff.x > .5) {
               float v=vRunoff.y;
               float thickness=1.-smoothstep(.10,1.,abs(v));
               float rivulet=.5+.5*cos(15.*v+.75*sin(vMatter.y*1.2+uMatterTime*5.));
               outgoingLight=mix(back,refracted,.42*thickness)
                 + (.085+.27*pow(rivulet,5.))*thickness*vec3(1.,.91,.65);
               diffuseColor.a=thickness*(.40+.32*rivulet);
               if(diffuseColor.a<.025) discard;
             }`}
        #include <opaque_fragment>`)
  }
  material.customProgramCacheKey = () => liquid ? 'dispersion' : 'refracted-jet'
  return material
}

function minimumJetRadius(camera: T.PerspectiveCamera, height: number, x: number, y: number, z: number) {
  const m = camera.matrixWorldInverse.elements
  const depth = -(m[2]! * x + m[6]! * y + m[10]! * z + m[14]!)
  return Math.max(0, depth) * Math.tan(camera.fov * Math.PI / 360) * 3.25 / (height * Math.cos(Math.PI / 8))
}

export function createMatter(contacts?: BowlContacts) {
  const group = new T.Group()
  const waterline = { value: 0 }
  const time = { value: 0 }
  const waterTint = { value: new T.Color() }
  let lastTint = ''
  const clipAtSeat = new T.Plane(new T.Vector3(0, -1, 0))
  // Apply optical depth to the object itself. It remains visibly immersed even
  // when a grazing camera sees the retained water through the open section.
  function wetMaterial<M extends T.Material>(mat: M): M {
    const prepare = mat.onBeforeCompile.bind(mat)
    const key = mat.customProgramCacheKey()
    mat.customProgramCacheKey = () => key + '/immersion'
    mat.onBeforeCompile = (shader, renderer) => {
      prepare(shader, renderer)
      shader.uniforms.uMatterLevel = waterline
      shader.uniforms.uMatterTint = waterTint
      shader.uniforms.uMatterTime = time
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vMatter;')
        .replace('#include <project_vertex>', `#include <project_vertex>
          vec4 point=vec4(transformed,1.);
          #ifdef USE_INSTANCING
          point=instanceMatrix*point;
          #endif
          vMatter=(modelMatrix*point).xyz;`)
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', `#include <common>
          varying vec3 vMatter; uniform float uMatterLevel, uMatterTime; uniform vec3 uMatterTint;`)
        .replace('#include <opaque_fragment>', `float immersion=max(0.,uMatterLevel-vMatter.y);
          vec3 transmission=exp(-immersion*vec3(.006,.004,.003));
          vec3 scatter=mix(vec3(.055,.18,.19),uMatterTint*.23,.30);
          outgoingLight=outgoingLight*transmission+(1.-transmission)*scatter*.24;
          #include <opaque_fragment>`)
    }
    return mat
  }
  const material = wetMaterial(surfaceMaterial())
  // The full rounded pole enters the opaque seat band. A clipping plane here
  // would expose a cross section from an elevated camera.
  const capture = { value: false }
  const turbidity = { value: 0 }
  const prepareStool = material.onBeforeCompile.bind(material)
  material.onBeforeCompile = (shader, renderer) => {
    prepareStool(shader, renderer)
    shader.uniforms.uStoolCapture = capture
    shader.uniforms.uStoolCloud = turbidity
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform bool uStoolCapture; uniform float uStoolCloud;')
      .replace('#include <opaque_fragment>', `float draft=smoothstep(-.48,.88,uMatterLevel-vMatter.y);
        // Keep the pigment visible through the short optical path to its surface.
        // A neutral attenuation preserves its hue in the cool studio fill.
        float lightRatio=dot(outgoingLight,vec3(.2126,.7152,.0722))
                        / max(.001,dot(diffuseColor.rgb,vec3(.2126,.7152,.0722)));
        float veil=1.-exp(-.09*immersion*uStoolCloud);
        outgoingLight=diffuseColor.rgb*clamp(lightRatio,.58,1.65)*(1.-.10*draft-.09*veil);
        #include <opaque_fragment>
        if (uStoolCapture) gl_FragColor.a=0.;`)
  }
  const placement = createBodyPlacement()
  const updateFlushMask = createFlushMask(material)
  const flushMotion = createFlushMotion()
  const flushPlan = createFlushPlan()
  const sweepBody = createSweeper(placement, flushMotion, contacts), tubeRing = createTubeWriter()
  const surface = new Surface(material)
  surface.mesh.name = 'Stool bodies'
  const background = { value: null as T.Texture | null }, buffer = { value: new T.Vector2(1,1) }
  const urineMat = wetMaterial(flowMaterial(false, background, buffer))
  const liquidMat = wetMaterial(flowMaterial(true, background, buffer))
  liquidMat.clippingPlanes = [clipAtSeat]
  const fragments = new Surface(liquidMat)
  fragments.mesh.name = 'Loose stool fragments'
  fragments.mesh.renderOrder = 1
  const urine = new Surface(urineMat), plume = new Surface(liquidMat)
  urine.mesh.name = 'Urine jet'
  plume.mesh.name = 'Liquid stool plume'
  urine.mesh.renderOrder = plume.mesh.renderOrder = 1
  const crownMat = wetMaterial(new T.MeshStandardMaterial({
    vertexColors: true, transparent: true, opacity: .68, depthWrite: true, side: T.DoubleSide, roughness: .18,
  }))
  const crown = new Surface(crownMat)
  crown.mesh.name = 'Splash crown'
  crown.mesh.renderOrder = 1
  const paperMat = wetMaterial(createPaperMaterial())
  const wash = createRimWash()
  wetMaterial(wash.material)
  const paper = new Surface(paperMat)
  paper.mesh.name = 'Paper sheets'
  paper.mesh.renderOrder = 4
  group.add(surface.mesh, fragments.mesh, paper.mesh, urine.mesh, plume.mesh, crown.mesh, wash.mesh)
  const sphere = new T.SphereGeometry(1, 10, 8)
  const drops = droplets(group, sphere, wetMaterial(new T.MeshStandardMaterial({ roughness: .11, transparent: true, opacity: .59 })), 'Water droplets')
  const jetDrops = droplets(group, sphere, wetMaterial(new T.MeshPhysicalMaterial({
    roughness: .11, clearcoat: .6, transparent: true, opacity: .72,
  })), 'Urine droplets')
  const port = createOrigin()
  group.add(port.mesh)

  const streams: StreamBins[] = []
  const palette = new Map<string, T.Color>()
  function streamColour(hex: string) {
    let colour = palette.get(hex)
    if (!colour) { colour = new T.Color(hex); palette.set(hex, colour) }
    return colour
  }
  function drawJet(event: UrineEvent, snap: SimSnapshot, script: FlushScript, geometry: SceneGeometry,
    level: number, rings: readonly ProfileRing[], camera: T.PerspectiveCamera | undefined, height: number) {
    const path = urinePath(event, snap.t, script, geometry, level, rings)
    const endings = dribbleWindows(event).filter(w => w.end >= snap.t - path.maxAge && w.start <= snap.t)
    const seatY = geometry.rimY + SEAT_RISE
    const colour = streamColour(event.colorHex), phase = depth(event.voidIndex, script.seed) * Math.PI
    let last = -1
    let film = -1, contactY = 0
    const wallRing = { x: 0, y: 0, r: 0 }
    for (let i = 0; i < path.samples.length; i++) {
      const p = path.samples[i]!
      const emitted = snap.t - p.age
      if (p.q <= 0 || p.y < level || endings.some(w => emitted >= w.start && emitted < w.end)) {
        last = film = -1
        continue
      }
      const f = p.f
      const a = path.samples[i - 1] ?? p, b = path.samples[i + 1] ?? p
      const floor = camera ? minimumJetRadius(camera, height, p.x, p.y, p.z) : .14
      const hydraulic = Math.sqrt(p.q / (Math.PI * Math.max(1, p.speed)))
      const taper = (1 - .26 * f) * (1 + .055 * Math.sin(phase + snap.t * 9 - 12 * f))
      const neck = .93 + .07 * T.MathUtils.smoothstep(f, 0, .028)
      const radius = 1.64 * Math.hypot(floor, neck * taper * Math.min(.58,
        hydraulic * 1.68 * Math.min(1.3, (p.q / 12) ** .23)))
      const ring = tubeRing(urine, p.x, p.y, p.z, b.x - a.x, b.y - a.y, b.z - a.z, radius, colour, seatY)
      if (last >= 0) urine.connect(ring, last, STREAM_SIDES)
      else if (i > 0) {
        const length = Math.hypot(b.x-a.x, b.y-a.y) || 1
        const nx = (a.x-b.x)/length, ny = (a.y-b.y)/length
        const cap = urine.vertex(p.x + nx * .12 * radius, p.y + ny * .12 * radius, p.z, nx, ny, 0, colour, .12)
        for (let j = 0; j < STREAM_SIDES; j++) urine.triangle(cap, ring + j + 1, ring + j)
      }
      if (p.wall) {
        const wall = ringAt(rings, p.y, wallRing)
        const dx = p.x - wall.x
        const angle = Math.sign(p.z) * Math.acos(T.MathUtils.clamp(dx / Math.max(.001, bowlRadius(wall, dx, p.z)), -1, 1))
        if (film < 0) contactY = p.y
        const along = contactY - p.y
        const width = radius + .95 * (1 - Math.exp(-along * .42)) * (1 + .12 * Math.sin(along * .9 + phase))
        const start = urine.vertices
        for (let j = 0; j <= 6; j++) {
          const v = (j - 3) / 3
          const a = angle + v * width / wall.r
          const r = .991 * wall.r - .18 - .06 * (1 - v * v)
          urine.vertex(wall.x + r * Math.cos(a), p.y, r / wall.r * Math.sign(Math.sin(a)) * wallDepthAt(wall, Math.cos(a)),
            -Math.cos(a), .5, -Math.sin(a), colour, .13, 0, 1, v)
        }
        if (film >= 0) for (let j = 0; j < 6; j++) {
          urine.quad(start + j, start + j + 1, film + j + 1, film + j)
        }
        film = start
      } else film = -1
      last = ring
    }
    for (const { start, end } of endings) {
      for (const [i, fraction] of [.08, .46, .88].entries()) {
        const age = snap.t - (start + fraction * (end - start))
        if (age < 0 || age > path.maxAge) continue
        const p = path.point(age)
        if (p.q <= 0 || p.y < level) continue
        const r = (.30 - .055 * i) * (1 - .23 * p.f)
        jetDrops.add(p.x, Math.min(seatY - 1.6 * r, p.y), p.z, r, 1.55, 0, colour)
      }
    }
    const hit = path.hit
    if (!hit) return
    const { x: hitX, z: hitZ } = hit
    const n = 24, start = crown.vertices
    const elapsed = snap.t - event.t0
    for (let layer = 0; layer < 2; layer++) {
      for (let i = 0; i <= n; i++) {
        const a = TAU * i / n, co = Math.cos(a), si = Math.sin(a)
        const wave = .5 + .5 * Math.cos(6 * a - elapsed * 7 + phase)
        const radius = (layer ? 1.15 + .32 * wave : .54)
        const lift = layer ? .32 + .91 * wave * wave : .04
        crown.vertex(hitX + co * radius, level + lift, hitZ + si * radius * (si > 0 ? .40 : 1), co, -.48, si, splash, .24)
      }
    }
    crown.connect(start, start + n + 1, n)
    for (let i = 0; i < 8; i++) {
      const a = i * TAU / 8 + phase
      const hop = (elapsed * 2.2 + i * .377) % 1
      const radius = 1.1 + 1.55 * hop
      drops.add(hitX + radius * Math.cos(a), level + .25 + 6.8 * hop * (1 - hop), hitZ - Math.abs(radius * Math.sin(a)),
        .13 + .08 * (1 - hop), 1.3, .45 * Math.cos(a), splash)
      // Bubbles collect just outside the curling rim before dispersing.
      const foamAngle = a + .43 * hop
      const foamRadius = (.72 + 1.15 * hop)
      drops.add(hitX + Math.cos(foamAngle) * foamRadius, level + .07,
        hitZ - Math.abs(Math.sin(foamAngle)) * foamRadius,
        .12 + .13 * (1 - hop), .52, 0, aerated)
    }
  }

  const writeLiquid = createLiquidStream()
  function drawLiquid(bins: StreamBins, event: StoolEvent, snap: SimSnapshot, origin: ReturnType<typeof seatPort>,
    level: number, seed: number) {
    const end = bins.take(), samples = bins.rows
    let first = 1
    if (snap.t >= event.t0 && snap.t < event.t1) {
      samples[0]!.x = origin.x
      samples[0]!.y = origin.y
      first = 0
    }
    writeLiquid(plume, liquidBrown, samples, first, end, origin, level, event.volumeMl, snap.t - event.t0, seed)
  }

  let cachedGeometry: SceneGeometry | undefined
  let cachedRings: readonly ProfileRing[] = []
  // A settled chain and a soaked sheet can last thousands of ticks. Compare
  // the borrowed fields (the solver may reuse their arrays) before reskinning.
  let previousScript: FlushScript | undefined, previousFlushing = false
  let previousProfile: readonly ProfileRing[] | undefined, previousSeed = NaN
  const contactWeights: number[] = [], fullLengths: number[] = [], visibleLengths: number[] = []
  let visualPlan: ReturnType<typeof visualPieces>
  let window: ReturnType<typeof flushWindowTicks>
  let previousFlushTime = NaN
  let previousLevel = NaN, previousOrigin = NaN, previousSides = 0
  let bodyCount = -1, sheetCount = -1
  const bodyState: Float64Array[] = [], sheetState: Float64Array[] = []
  function changedBody(b: StoolBody, index: number) {
    const n = b.segments, size = 5 + 3 * n
    let saved = bodyState[index], dirty = false
    if (!saved || saved.length < size) {
      saved = bodyState[index] = new Float64Array(2 ** Math.ceil(Math.log2(size)))
      dirty = true
    }
    const attached = Number(b.attached)
    dirty ||= saved[0] !== b.id || saved[1] !== n || saved[2] !== b.bristol ||
      saved[3] !== attached || saved[4] !== b.submerged
    saved[0] = b.id
    saved[1] = n
    saved[2] = b.bristol
    saved[3] = attached
    saved[4] = b.submerged
    for (let i = 0; i < n; i++) {
      const j = 5 + 3 * i, x = b.x[i]!, y = b.y[i]!, r = b.r[i]!
      dirty ||= saved[j] !== x || saved[j + 1] !== y || saved[j + 2] !== r
      saved[j] = x
      saved[j + 1] = y
      saved[j + 2] = r
    }
    return dirty
  }
  function changedSheet(p: SimSnapshot['paper'][number], index: number) {
    const saved = sheetState[index] ?? (sheetState[index] = new Float64Array(5))
    const dirty = saved[0] !== p.id || saved[1] !== p.x || saved[2] !== p.y || saved[3] !== p.angle || saved[4] !== p.soaked
    saved[0] = p.id
    saved[1] = p.x
    saved[2] = p.y
    saved[3] = p.angle
    saved[4] = p.soaked
    return dirty
  }
  const occupiedPorts = new Set<number>()
  const deposits: T.Box3[] = []
  const surfaces = [fragments, urine, plume, paper, crown]
  function update(snap: SimSnapshot, script: FlushScript, g: SceneGeometry, quality: StageQuality, particlePool: boolean,
    _cut = 1, profile?: readonly ProfileRing[], level = snap.bowl.waterLevel,
    camera?: T.PerspectiveCamera, height = 1) {
    const f = snap.fluid
    if (!profile && cachedGeometry !== g) {
      cachedRings = bowlProfile(g)
      cachedGeometry = g
    }
    const rings = profile ?? cachedRings
    const origin = seatPort(rings[rings.length - 1]!, g.stoolOrigin.x)
    if (previousProfile !== rings) {
      for (let i = 0; i < surfaces.length; i++) surfaces[i]!.setInterior(rings)
    }
    clipAtSeat.constant = g.rimY + SEAT_RISE
    waterline.value = level
    if (contacts) contacts.level.value = level
    turbidity.value = snap.bowl.turbidity
    time.value = snap.t
    if (lastTint !== snap.bowl.tintHex) {
      lastTint = snap.bowl.tintHex
      waterTint.value.set(lastTint)
    }
    const sides = FORMED_SIDES[quality]
    const sceneChanged = previousProfile !== rings || previousSeed !== script.seed
    const draining = snap.bowl.flush > 0
    updateFlushMask(rings, draining)
    let rebuildBodies = previousScript !== script || previousFlushing !== draining || (draining && previousFlushTime !== snap.t) || sceneChanged || previousLevel !== level || previousSides !== sides ||
      previousOrigin !== g.stoolOrigin.y || bodyCount !== snap.bodies.length
    let vertices = 0, fragmentVertices = 0
    if (previousScript !== script) {
      visualPlan = visualPieces(script)
      window = flushWindowTicks(script)
    }
    const frame = visualPlan.frame(snap), groupPlan = visualPlan.groupPlan
    if ((previousScript !== script || sceneChanged) && !frame.length) {
      // Reserve contact poses while the introductory frame is paused.
      for (const [slot, p] of visualPlan.all.entries()) {
        const dims = pieceDimensions(p.body, p.diameter, p.length, p.length)
        placement.rest(slot, p.body.id, p.body.bristol, dims, script.seed, p.floats, rings, groupPlan)
      }
    }
    for (let i = 0; i < frame.length; i++) {
      const entry = frame[i]!, body = entry.body, full = entry.length, visible = entry.visible
      let weight = body.attached ? 0 : 1
      if (!body.attached && body.bristol <= 5 && !draining) {
        const landingTime = entry.floats ? .24 : .36
        weight = T.MathUtils.clamp((snap.t - entry.release) / landingTime, 0, 1)
        if (body.bristol === 1) {
          weight = T.MathUtils.smoothstep(g.stoolOrigin.y - body.y[0]!, 0, Math.max(1, g.stoolOrigin.y - level))
        }
      }
      if (changedBody(body, i) || contactWeights[i] !== weight || visibleLengths[i] !== visible) rebuildBodies = true
      contactWeights[i] = weight
      visibleLengths[i] = visible
      fullLengths[i] = full
      const count = 2 + ((body.segments - 1) * 3 + 2 * capResolution(body.bristol, quality) - 1) * (body.bristol >= 6 ? FRAGMENT_SIDES[quality] : sides)
      if (body.bristol >= 6) fragmentVertices += count
      else vertices += count
    }
    if (rebuildBodies) {
      if (contacts) contacts.count.value = 0
      fragments.begin(fragmentVertices)
      surface.begin(vertices)
      deposits.length = 0
      occupiedPorts.clear()
      placement.begin()
      if (draining) {
        const phase = window.startTick >= 0 ? (snap.t * TICKS_PER_SECOND - window.startTick) / window.lengthTicks : snap.bowl.flush
        const preferred = flushPlan.sample(script, rings, groupPlan, sides, capResolution(4, quality), phase)
        flushMotion.begin(rings, level, Math.max(0, phase), frame.length, preferred)
      }
      let slot = 0
      for (let i = 0; i < frame.length; i++) {
        const { body, diameter, floats } = frame[i]!
        const target = body.bristol >= 6 ? fragments : surface
        const start = target.vertices
        const dims = pieceDimensions(body, diameter, fullLengths[i]!, visibleLengths[i]!)
        sweepBody(target, body, script.seed, body.bristol >= 6 ? FRAGMENT_SIDES[quality] : sides, capResolution(body.bristol, quality), g.stoolOrigin.y, level, rings, floats,
          contactWeights[i]!, origin.z, origin.x, body.bristol <= 5 ? slot++ : -1, dims, snap.bowl.flush, groupPlan)
        if (!body.attached && target.vertices > start) {
          const box = target.boundsFrom(start, new T.Box3())
          if (!draining && box.max.y >= clipAtSeat.constant - .72) occupiedPorts.add(body.eventIndex)
          if (target === surface && box.max.y > rings[0]!.y) deposits.push(box)
        }
      }
      surface.end(draining)
      fragments.end()
    }
    let rebuildSheets = rebuildBodies || sceneChanged || sheetCount !== snap.paper.length
    for (let i = 0; i < snap.paper.length; i++) if (changedSheet(snap.paper[i]!, i)) rebuildSheets = true
    if (rebuildSheets) {
      paper.begin(snap.paper.length * PAPER_VERTICES)
      for (const sheet of snap.paper) {
        writePaper(paper, sheet, script.seed, rings, level, deposits)
      }
      paper.end()
    }
    previousScript = script
    previousFlushing = draining
    previousFlushTime = snap.t
    previousProfile = rings
    previousSeed = script.seed
    previousLevel = level
    previousOrigin = g.stoolOrigin.y
    previousSides = sides
    bodyCount = snap.bodies.length
    sheetCount = snap.paper.length

    wash.begin()
    drops.begin(f.count + 20 * script.events.length, rings)
    let beadCapacity = 0
    for (let i = 0; i < f.count; i++) {
      const y = f.y[i]!
      const kind = f.kind[i]!, src = f.src[i]!
      if (particlePool && isPooledParticle(kind, y, level)) continue
      if (kind === FluidKind.water) {
        wash.parcel(f.x[i]!, y, f.r[i]!, level, rings[rings.length - 1]!.x)
        continue
      }
      if (kind === FluidKind.urine) continue
      if (kind === FluidKind.liquidStool) {
        if (y < level) continue
        const event = script.events[src]
        if (event?.kind !== 'stool' || event.preset !== 'liquid') continue
        const bins = streams[src] ?? (streams[src] = new StreamBins())
        bins.add(f, i)
      } else {
        const vx = f.vx[i]!, vy = f.vy[i]!, speed = length2(vx, vy)
        drops.add(f.x[i]!, y, -.45 - Math.abs(depth(i, script.seed)), Math.max(.09, f.r[i]!), Math.min(1.85, 1 + speed / 120), -Math.atan2(vx, vy), splash)
      }
    }
    // Allocate by visible cross sections. A dense particle solver can contain
    // thousands of pooled particles but only a few dozen stream rings.
    let liquidStreams = 0
    for (const bins of streams) if (bins?.size) liquidStreams++
    const flightLimit = maxFlightTime(g, level)
    const inFlight = (e: UrineEvent) => snap.t >= e.t0 && snap.t <= e.t1 + flightLimit
    let voids = 0, jetRows = 0
    for (const event of script.events) {
      if (event.kind !== 'urine' || !inFlight(event)) continue
      jetRows += urinePath(event, snap.t, script, g, level, rings).samples.length
      beadCapacity += 3 * dribbleWindows(event).length
      voids++
    }
    jetDrops.begin(beadCapacity, rings)
    urine.begin(jetRows * (STREAM_SIDES + 9))
    plume.begin(liquidStreams * LIQUID_VERTICES)
    crown.begin(voids * 50)
    port.mesh.visible = false
    for (let i = 0; i < script.events.length; i++) {
      const e = script.events[i]!
      if (e.kind !== 'urine' && e.kind !== 'stool') continue
      const isUrine = e.kind === 'urine'
      if (emitting(e, snap.t) || (!isUrine && occupiedPorts.has(i))) {
        const radius = isUrine || e.preset === 'liquid' ? 1.35 : Math.max(1.4, e.diameterCm * .66)
        port.place(origin, radius)
      }
      const bins = streams[i]
      if (bins?.size && e.kind === 'stool' && e.preset === 'liquid') drawLiquid(bins, e, snap, origin, level, script.seed)
      if (e.kind === 'urine' && inFlight(e)) drawJet(e, snap, script, g, level, rings, camera, height)
    }
    urine.end(); plume.end(); crown.end()
    wash.end(rings, level, snap.t, snap.bowl.flush)
    drops.end()
    jetDrops.end()
  }
  const jetOptics = { mesh: urine.mesh, paper: paper.mesh, background, buffer, capture }
  return { group, update, jetOptics, dispose() {
    flushPlan.dispose()
    surface.dispose(); fragments.dispose(); material.dispose(); paper.dispose(); paperMat.dispose(); wash.dispose(); drops.dispose(); jetDrops.dispose()
    urine.dispose(); plume.dispose(); crown.dispose()
    urineMat.dispose(); liquidMat.dispose(); crownMat.dispose()
    sphere.dispose(); port.dispose()
  } }
}

