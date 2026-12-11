import * as T from 'three'
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js'
import type { SceneGeometry } from '../../src/contracts/sim.ts'
import { bowlDepth, bowlPower, wallDepthAt, DEPTH_SCALE, SEAT_RISE, fixtureDimensions, ringAt, sweepAngle, type ProfileRing } from './profile.ts'
import { seatPort, outletRecess } from './origin.ts'
import { trapPassage } from './passage.ts'
import type { BowlContacts } from './bowl-contacts.ts'

interface Ring extends ProfileRing {
  nx?: number
  ny?: number
  depth?: number
  lipAt?: number
  lipWidth?: number
  lipDrop?: number
  recessZ?: number
  recessWeight?: number
  exponent?: number
}

/** Sum unit face normals by corner angle. Skinny triangles on the inside
 * of an elbow then have the same influence as their wider neighbours. */
function angleNormals(geometry: T.BufferGeometry, xyz: T.BufferAttribute, index: number[]) {
  let normals = geometry.getAttribute('normal') as T.BufferAttribute | undefined
  if (!normals) {
    normals = new T.BufferAttribute(new Float32Array(xyz.count * 3), 3)
    geometry.setAttribute('normal', normals)
  } else normals.array.fill(0)
  const a = new T.Vector3(), b = new T.Vector3(), c = new T.Vector3()
  const ab = new T.Vector3(), bc = new T.Vector3(), ca = new T.Vector3(), normal = new T.Vector3()
  const add = (i: number, angle: number) => {
    normals.setXYZ(i, normals.getX(i) + angle * normal.x, normals.getY(i) + angle * normal.y, normals.getZ(i) + angle * normal.z)
  }
  for (let f = 0; f < index.length; f += 3) {
    const i = index[f]!, j = index[f + 1]!, k = index[f + 2]!
    a.fromBufferAttribute(xyz, i); b.fromBufferAttribute(xyz, j); c.fromBufferAttribute(xyz, k)
    ab.subVectors(b, a); bc.subVectors(c, b); ca.subVectors(a, c)
    normal.crossVectors(ab, bc)
    if (normal.lengthSq() < 1e-16) continue
    normal.normalize(); ab.normalize(); bc.normalize(); ca.normalize()
    const wa = Math.acos(T.MathUtils.clamp(-ab.dot(ca), -1, 1))
    const wb = Math.acos(T.MathUtils.clamp(-bc.dot(ab), -1, 1))
    add(i, wa); add(j, wb); add(k, Math.PI - wa - wb)
  }
  geometry.normalizeNormals()
}

/**
 * A watertight angular slice of a hollow shell. Paired inner and outer profiles
 * form the cut faces as actual triangles even where the vessel axis bends.
 */
function shell(inner: Ring[], outer: Ring[], count: number, cut: number, glaze: T.Material, section: T.Material, openStart = false) {
  const rings: Ring[] = []
  const columns: number[] = []
  const index: number[] = []
  const row = count + 1
  const n = inner.length
  const vertex = (p: Ring, col: number): void => {
    rings.push(p)
    columns.push(col)
  }
  const bridge = (a: number, b: number, c: number, d: number) => index.push(a, b, c, a, c, d)
  // Duplicate edge vertices between glaze, lips and the flat cross section.
  // This preserves the sharp section edge regardless of the surface normals.
  const strip = (profile: Ring[]) => {
    const base = rings.length
    for (const p of profile) for (let j = 0; j <= count; j++) vertex(p, j)
    for (let i = 1; i < profile.length; i++) for (let j = 0; j < count; j++) {
      const a = base + (i - 1) * row + j
      bridge(a, a + 1, a + row + 1, a + row)
    }
  }
  strip(outer)
  strip(inner.slice().reverse())
  strip([outer[n - 1]!, inner[n - 1]!])
  if (!openStart) strip([inner[0]!, outer[0]!])
  const surfaceVertices = rings.length
  const sectionStart = index.length
  for (let side = 0; side < 2; side++) {
    const start = rings.length
    const column = side * count
    for (let i = 0; i < n; i++) {
      vertex(inner[i]!, column)
      vertex(outer[i]!, column)
      if (i === 0) continue
      const a = start + (i - 1) * 2
      if (side === 0) bridge(a + 1, a + 3, a + 2, a)
      else bridge(a, a + 2, a + 3, a + 1)
    }
  }
  // The trap is swept downwards from the inlet. Its rings use the opposite
  // traversal to the ascending bowl profile, including the two section faces.
  if (inner[0]!.nx !== undefined) {
    for (let i = 0; i < index.length; i += 3) {
      const j = index[i + 1]!
      index[i + 1] = index[i + 2]!
      index[i + 2] = j
    }
  }
  const geometry = new T.BufferGeometry()
  const position = new T.BufferAttribute(new Float32Array(rings.length * 3), 3).setUsage(T.DynamicDrawUsage)
  geometry.setAttribute('position', position)
  geometry.setIndex(index)
  geometry.addGroup(0, sectionStart, 0)
  geometry.addGroup(sectionStart, index.length - sectionStart, 1)
  const sin = new Float64Array(count + 1)
  const cos = new Float64Array(count + 1)
  const a = new T.Vector3(), b = new T.Vector3()
  function setCut(amount: number): void {
    for (let j = 0; j <= count; j++) {
      const phi = sweepAngle(j / count, amount)
      sin[j] = Math.sin(phi)
      cos[j] = Math.cos(phi)
    }
    // Use the identical endpoints for the cap and the swept profile, including
    // superellipses where pow() magnifies a residual close to a cardinal angle.
    if (amount === 0) { sin[0] = sin[count] = 0; cos[0] = cos[count] = 1 }
    if (amount === 1) { sin[0] = 1; sin[count] = -1; cos[0] = cos[count] = 0 }
    for (let i = 0; i < rings.length; i++) {
      const p = rings[i]!, col = columns[i]!
      const sx = sin[col]!, cz = cos[col]!
      const offset = (p.exponent ? Math.sign(sx) * Math.abs(sx) ** p.exponent : sx) * p.r
      const side = p.exponent ? Math.sign(cz) * Math.abs(cz) ** p.exponent : cz
      const z = p.depth === undefined ? Math.sign(cz) * wallDepthAt(p, sx) : side * p.r * p.depth
      const x = p.x + (p.nx ?? 1) * offset
      // A short inward return on the rear seat hides the outlet under its
      // rounded underside. Loft it with the seat to avoid coplanar seams.
      const local = p.lipAt === undefined || cz >= 0 ? 0
        : 1 - T.MathUtils.smoothstep(Math.abs(x - p.lipAt), 2.8, 7)
      const worldZ = z + local * (p.lipWidth ?? 0)
      const recess = local && p.recessZ !== undefined
        ? (p.recessWeight ?? 0) * outletRecess(x - p.lipAt!, worldZ - p.recessZ, local) : 0
      position.setXYZ(i, x, p.y + (p.ny ?? 0) * offset - local * (p.lipDrop ?? 0) + recess, worldZ)
    }
    position.needsUpdate = true
    if (inner[0]!.nx !== undefined) angleNormals(geometry, position, index)
    else geometry.computeVertexNormals()
    const normal = geometry.getAttribute('normal')
    const weldNormals = (i: number, j: number) => {
      a.fromBufferAttribute(normal, i).add(b.fromBufferAttribute(normal, j)).normalize()
      normal.setXYZ(i, a.x, a.y, a.z)
      normal.setXYZ(j, a.x, a.y, a.z)
    }
    if (amount === 0) {
      for (let base = 0; base < surfaceVertices; base += row) weldNormals(base, base + count)
    }
    // The rolled lip and seat meet tangentially at their top and bottom.
    for (const k of [0, n - 1]) {
      if (Math.abs(outer[k]!.r - inner[k]!.r) > 1e-8) continue
      for (let j = 0; j < row; j++) weldNormals(k * row + j, (2 * n - 1 - k) * row + j)
    }
    normal.needsUpdate = true
    geometry.boundingSphere = null
    geometry.groups[1]!.count = amount > 0 ? index.length - sectionStart : 0
  }
  setCut(cut)
  const mesh = new T.Mesh(geometry, [glaze, section])
  mesh.frustumCulled = false
  return Object.assign(mesh, { setCut })
}

/** Cast, tapered cistern with a continuous shoulder under the removable lid. */
function cistern(w: number, h: number, d: number, steps: number) {
  const points: number[] = [], indices: number[] = []
  const bevels = [
    [0, .85, .87], [.025, .91, .9], [.08, .93, .92],
    [.73, 1, .99], [.92, 1, 1], [.98, .984, .992], [1, .94, .97],
  ]
  for (const [y, sx, sz] of bevels) {
    for (let j = 0; j < steps; j++) {
      const a = j / steps * 2 * Math.PI, x = Math.sin(a), z = Math.cos(a)
      points.push(Math.sign(x) * Math.abs(x) ** .49 * w * sx! / 2, y! * h,
        Math.sign(z) * Math.abs(z) ** .49 * d * sz! / 2)
    }
  }
  for (let i = 1; i < bevels.length; i++) for (let j = 0; j < steps; j++) {
    const k = (j + 1) % steps, base = (i - 1) * steps
    indices.push(base + j, base + k, base + steps + j, base + k, base + steps + k, base + steps + j)
  }
  // Duplicate the rings for flat caps; no cap triangle contributes a normal to the shoulder.
  for (const top of [false, true]) {
    const clone = points.length / 3, start = top ? (bevels.length - 1) * steps * 3 : 0
    for (let i = start; i < start + 3 * steps; i++) points.push(points[i]!)
    const centre = points.length / 3
    points.push(0, top ? h : 0, 0)
    for (let j = 0; j < steps; j++) {
      const k = (j + 1) % steps
      indices.push(centre, clone + (top ? j : k), clone + (top ? k : j))
    }
  }
  const geometry = new T.BufferGeometry()
  geometry.setAttribute('position', new T.Float32BufferAttribute(points, 3))
  geometry.setIndex(indices)
  geometry.computeVertexNormals()
  return geometry
}

export function createCeramics(contacts?: BowlContacts) {
  const glaze = new T.MeshPhysicalMaterial({ color: 0xeeeae1, roughness: .20, clearcoat: .98, clearcoatRoughness: .105, side: T.DoubleSide })
  const bowlGlaze = glaze.clone()
  contacts?.shade(bowlGlaze)
  // The unexposed passage is cast ceramic with a softer finish than the bowl glaze.
  const trapGlaze = new T.MeshStandardMaterial({ color: 0xe3dfd5, roughness: .54, side: T.DoubleSide })
  const seat = new T.MeshPhysicalMaterial({ color: 0xf5f0df, roughness: .32, clearcoat: .46, side: T.DoubleSide })
  const solid = new T.MeshBasicMaterial({ color: 0xbda986, side: T.DoubleSide,
    polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -2 })
  // At a cast joint both pieces have a valid coplanar section. Give each
  // piece a stable depth priority without moving either edge off the plane.
  function sectionAt(priority: number) {
    const mat = solid.clone()
    mat.polygonOffsetUnits = -2 * priority
    return mat
  }
  const caps = { skirt: solid, foot: sectionAt(2), deck: sectionAt(3), bowl: sectionAt(4),
    trap: sectionAt(5), lip: sectionAt(6), seat: sectionAt(7) }
  const fittings = new T.MeshStandardMaterial({ color: 0xe2e6e3, metalness: .72, roughness: .27, envMapIntensity: 1.65 })
  const gasket = new T.MeshStandardMaterial({ color: 0x5c6462, metalness: .28, roughness: .45 })
  const group = new T.Group()

  function setCut(amount: number): void {
    for (const child of group.children) {
      if ('setCut' in child && typeof child.setCut === 'function') child.setCut(amount)
    }
  }
  function clear(): void {
    for (const obj of group.children) (obj as T.Mesh).geometry.dispose()
    group.clear()
  }
  function box(x: number, y: number, z: number, w: number, h: number, d: number, r: number, mat: T.Material) {
    const mesh = new T.Mesh(new RoundedBoxGeometry(w, h, d, 3, r), mat)
    mesh.position.set(x, y, z)
    group.add(mesh)
    return mesh
  }
  function update(g: SceneGeometry, rings: ProfileRing[], cut: number, steps: number) {
    clear()
    const { rim, drain, baseY, tankX, deckY, rearX, tankH } = fixtureDimensions(rings)
    const outer = rings.map((p) => {
      const t = (p.y - drain.y) / (rim.y - drain.y)
      const thickness = .92 + .74 * t + .75 * Math.sin(Math.PI * t)
      return { ...p, r: p.r + thickness, zRadius: bowlDepth(p) + thickness * DEPTH_SCALE }
    })
    // The second strip of shell vertices follows the inner profile.
    const wallVertices = rings.length * (steps + 1)
    contacts?.inner.value.set(wallVertices, 2 * wallVertices)
    const bowl = shell(rings, outer, steps, cut, bowlGlaze, caps.bowl, true)
    bowl.name = 'Bowl'
    group.add(bowl)

    // The rolled ceramic lip and the warmer, lifted seat are separate closed sections.
    for (let layer = 0; layer < 2; layer++) {
      const cy = rim.y + (layer ? SEAT_RISE : 0)
      const cr = rim.r + (layer ? 1.05 : 1.15)
      const inner: Ring[] = []
      const outer: Ring[] = []
      const levels = layer ? 24 : 12
      const recessZ = layer ? seatPort(rim, g.stoolOrigin.x).z : undefined
      for (let j = 0; j <= levels; j++) {
        const a = Math.PI * (j / levels - 0.5)
        const range = (layer ? 2.3 : 1.8) * Math.cos(a)
        const y = cy + (layer ? 0.72 : 0.7) * Math.sin(a)
        const lipAt = layer ? g.stoolOrigin.x : undefined
        const undercut = (1 - Math.sin(a)) / 2
        // The rear outlet return covers the inclined tail of the widest
        // body from beneath the seat as well as from the overhead camera.
        // Carry the crown over the return too. Its former depressed
        // upper surface let a shallow trailing shoulder show from above.
        const lipDrop = 2.15 * undercut - .42 * (1-undercut)**1.5
        const recessWeight = T.MathUtils.smoothstep(undercut,.58,.88)
        inner.push({ x: rim.x, y, r: cr - range, lipAt, lipDrop, recessZ, recessWeight, lipWidth: 3.25 * Math.cos(a) + 1.65 * undercut })
        outer.push({ x: rim.x, y, r: cr + range, lipAt, lipDrop, recessZ, recessWeight, lipWidth: 1.5 * undercut })
      }
      const ring = shell(inner, outer, layer ? Math.max(80,steps) : steps, cut, layer ? seat : glaze, layer ? caps.seat : caps.lip)
      ring.name = layer ? 'Seat' : 'Rim'
      group.add(ring)
    }

    const passage = trapPassage(drain)
    const pipe = shell(passage.rings, passage.rings.map(p => ({ ...p, r: p.r + .92 })), steps, cut, trapGlaze, caps.trap, true)
    pipe.name = 'Trapway'
    group.add(pipe)

    // Loft the exterior independently of the solver's wet interior. A narrow
    // waist opens into the bowl shoulder and the squared-off cistern deck.
    const skirt: Ring[] = []
    const topFront = rim.x - rim.r - 2.35
    const topWidth = Math.max(15.1, (rim.r + 2.85) * DEPTH_SCALE)
    const profile = [
      [baseY, -10.6, rearX - .7, 9.6], [baseY + .36, -11.0, rearX - .45, 10.0],
      [baseY + .96, -10.9, rearX - .42, 10.0], [baseY + 2.35, -10.15, rearX - .72, 9.75],
      [drain.y - 3.6, -8.1, rearX - 1.5, 9.1], [drain.y - 1.2, -7.95, rearX - 1.7, 9.0],
      [drain.y + 1.2, -8.75, rearX - 1.7, 9.35], [drain.y + 3.3, -10.65, rearX - 1.6, 10.05],
    ]
    for (let j = 0; j <= 12; j++) {
      const t = j / 12
      const y = drain.y + 4.8 + (deckY - 1.15 - drain.y - 4.8) * t
      const wet = ringAt(outer, y, { x: 0, y: 0, r: 0 })
      profile.push([y, Math.min(-12.2 + (topFront + 12.2) * t, wet.x - wet.r - .25),
        rearX - 1.55 * (1 - t) ** 1.6, 10.8 + (topWidth - 10.8) * t])
    }
    profile.push([deckY - .48, topFront, rearX, topWidth], [deckY, topFront + .14, rearX - .25, topWidth - .14])
    const outlet = passage.rings[passage.rings.length - 1]!
    for (const [y, front, rear, width] of profile) {
      // The rear casting encloses the downleg right to the sole. The shared
      // edge closes the flange at the section without covering the bore.
      const back = Math.max(rear!, outlet.x + outlet.r + .92 + .85)
      const r = (back - front!) / 2
      const bowlWall = ringAt(outer, y!, { x: 0, y: 0, r: 0 })
      const halfWidth = Math.max(width!, bowlDepth(bowlWall) + .92)
      const exponent = Math.min(.74, 2 / (bowlPower(bowlWall) + .60))
      skirt.push({ x: (back + front!) / 2, y: y!, r, depth: halfWidth / r, exponent })
    }
    const pedestal = shell(skirt.map(p => ({ ...p, r: p.r - .85 })), skirt, steps, cut, glaze, caps.skirt)
    pedestal.name = 'Pedestal'
    group.add(pedestal)
    // The cast base connects the skirt edges in section. Its bore surrounds
    // the outlet, so the drain stays open down to the studio floor.
    const footInner = { x: outlet.x, y: baseY, r: outlet.r + .92, depth: 1 }
    const footRim = skirt[0]!
    const foot = shell([footInner, { ...footInner, y: baseY + .96 }], [
      { ...footRim, r: footRim.r - .85 }, { ...skirt[2]!, r: skirt[2]!.r - .85 },
    ], steps, cut, glaze, caps.foot)
    foot.name = 'Base flange'
    group.add(foot)
    const deck = skirt[skirt.length - 1]!
    const join = { x: rim.x, y: deckY, r: rim.r + 1.08 }
    const rearDeck = shell([{ ...join, y: deckY - .65 }, join], [{ ...deck, y: deckY - .65, r: deck.r - .85 },
      { ...deck, r: deck.r - .85 }], steps, cut, glaze, caps.deck)
    rearDeck.name = 'Deck'
    group.add(rearDeck)
    const tank = new T.Mesh(cistern(9.3, tankH, 22, steps), glaze)
    tank.position.set(tankX, deckY, 0)
    tank.name = 'Cistern'
    group.add(tank)
    const shoulder = deckY + tankH
    box(tankX, shoulder + .035, 0, 9.2, .15, 21.9, .07, gasket)
    box(tankX, shoulder + .44, 0, 9.65, .78, 22.4, .38, glaze).name = 'Beveled lid'
    const plate = box(tankX, shoulder + .86, -.3, 2.94, .18, 5.05, .085, fittings)
    plate.name = 'Flush plate'
    box(tankX, shoulder + .96, -.3, 2.65, .065, 4.76, .03, gasket)
    box(tankX, shoulder + 1.03, -1.16, 2.43, .20, 2.76, .095, fittings).name = 'Flush button'
    box(tankX, shoulder + 1.03, 1.16, 2.43, .20, 1.66, .095, fittings).name = 'Small flush button'
    for (const z of [-5.8, 5.8]) {
      const hinge = box(rim.x + rim.r - .2, g.rimY + .86, z, 3, .8, 2, .34, fittings)
      function keepHinge(amount: number) {
        hinge.visible = z + 1 <= (rim.r - 1.7) * DEPTH_SCALE / Math.tan(amount * Math.PI / 2)
      }
      Object.assign(hinge, { setCut: keepHinge })
      keepHinge(cut)
    }
    // The plan camera isolates the bowl and seat from the external fixture.
    for (const part of group.children) {
      if (!['Bowl', 'Rim', 'Seat'].includes(part.name)) part.layers.set(1)
    }
    group.updateMatrixWorld(true)
  }
  return { group, update, setCut, dispose() { clear(); for (const m of [glaze, bowlGlaze, trapGlaze, seat, fittings, gasket, ...Object.values(caps)]) m.dispose() } }
}
