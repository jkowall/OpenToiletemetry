/**
 * The MLS-MPM core: particle storage, the background grid and one explicit substep.
 * Knows nothing about scripts or events; solver.ts drives it.
 *
 * METHOD. Moving least squares MPM (Hu et al. 2018) with quadratic B-spline weights and
 * APIC affine momentum (the matrix C per particle). One substep is
 *
 *   1. particle to grid: mass, momentum (with the affine term and the stress impulse
 *      folded into one matrix) and rest volume;
 *   2. grid update: momentum to velocity, gravity, the flush siphon, wall conditions,
 *      the extrusion nozzle, and a velocity fuse;
 *   3. grid to particle: new velocity and C, advection, the stool constitutive update,
 *      wall push-out, and the drain sink.
 *
 * PRESSURE. All materials share one volumetric response. Every particle splats its rest
 * volume to the grid; dividing by the cell area gives a volume fraction phi per node,
 * and phi sampled back at a particle gives its compression. Pressure is
 * K * clamp(phi - 1, 0, MAX_COMPRESSION). Because the field is built from where the
 * particles actually are, it cannot drift over a long run the way a per-particle
 * det(F) does, and because water and stool see the same field, a body's buoyancy
 * depends only on its density. Walls contribute "ghost" volume so the fluid next to a
 * wall is not seen as half empty. The phi used for the stress in step 1 was sampled in
 * step 3 of the previous substep: one substep stale, which saves a full grid pass.
 *
 * FLIGHT ZONE. The grid covers the bowl up to a few centimetres above the rim. A
 * particle above it (a stream from a standing origin) moves ballistically, which is
 * exactly what an isolated MPM particle would do anyway, at no grid cost.
 */
import type { Bowl } from './geometry.ts'
import type { MaterialDef, StoolStressOut } from './materials.ts'
import { MATERIALS, makeStressOut, stoolStressUpdate } from './materials.ts'
import {
  ADVECTION_CFL,
  BOWL,
  BULK_MODULUS,
  BUOYANCY_GAIN,
  FLUSH,
  GRAVITY_CM_S2,
  MAX_COMPRESSION,
  WATER_DENSITY,
} from './params.ts'

/** Grid height above the rim, cm. Above this a particle is in the flight zone. */
const GRID_HEADROOM_CM = 4
/** Cells of padding between the wall and the edge of the grid. */
const GRID_PAD_CELLS = 3
/**
 * The wall condition applies to every node closer than this many cells to the wall, not
 * only to nodes inside it. A particle's velocity is a blend of nodes up to 1.5 cells
 * away, so constraining only the nodes behind the wall lets material creep about a cell
 * into it; the push-out and the ghost volume then fight that creep and pump a steady
 * circulation (measured: 12 cm/s RMS in a pool that should be at rest, against 0.3 cm/s
 * with this band).
 */
const WALL_BAND_CELLS = 1
/** Nodes deeper than this many cells behind the band are held still. */
const DEEP_WALL_CELLS = 1.25
/** Rate at which nodes in the wall band lose velocity, 1/s (viscous wall drag). */
const WALL_DRAG_PER_S = 3

/** A box of grid nodes driven at a fixed downward speed while a stool event extrudes. */
export interface Nozzle {
  i0: number
  i1: number
  j0: number
  j1: number
  speed: number
}

/** Particle bit flags. */
export const FLAG_IN_POOL = 1

export class MpmCore {
  readonly dx: number
  readonly invDx: number
  readonly nx: number
  readonly ny: number
  readonly gx0: number
  readonly gy0: number
  readonly substeps: number
  readonly dt: number
  /** particles at or above this height are in the flight zone */
  readonly flightY: number
  readonly capacity: number
  readonly bowl: Bowl

  // grid (row-major, index = j * nx + i)
  readonly gm: Float64Array
  /** momentum during particle-to-grid, velocity after the grid update */
  readonly gvx: Float64Array
  readonly gvy: Float64Array
  /** rest volume during particle-to-grid, volume fraction after the grid update */
  readonly gphi: Float64Array
  readonly gWallVol: Float64Array
  readonly gSdf: Float32Array
  readonly gNx: Float32Array
  readonly gNy: Float32Array

  // particles (structure of arrays; only the first `count` entries are live)
  count = 0
  readonly x: Float32Array
  readonly y: Float32Array
  readonly vx: Float32Array
  readonly vy: Float32Array
  /** APIC affine matrix = local velocity gradient, 1/s */
  readonly c00: Float32Array
  readonly c01: Float32Array
  readonly c10: Float32Array
  readonly c11: Float32Array
  /** elastic deformation gradient (stool only) */
  readonly f00: Float32Array
  readonly f01: Float32Array
  readonly f10: Float32Array
  readonly f11: Float32Array
  /** stored stool stress: deviator (s0, s1) and tensile mean stress */
  readonly s0: Float32Array
  readonly s1: Float32Array
  readonly tension: Float32Array
  /** volume fraction sampled at the particle in the previous substep */
  readonly phi: Float32Array
  readonly mass: Float32Array
  /** rest volume (area in the drawing plane), cm^2 */
  readonly vol: Float32Array
  /** material coordinate along the extruded piece, cm from its head (stool only) */
  readonly along: Float32Array
  /** Material id */
  readonly mat: Uint8Array
  readonly flags: Uint8Array
  /** script event index that emitted the particle, -1 for bowl water */
  readonly src: Int16Array
  /** index into the solver's body list, -1 for fluids */
  readonly body: Int16Array

  private readonly f32: Float32Array[]
  private readonly u8: Uint8Array[]
  private readonly i16: Int16Array[]

  // per-material lookup tables
  private readonly matFluid: Uint8Array
  private readonly matVisc: Float64Array
  private readonly matStick: Float64Array
  private readonly materials: readonly MaterialDef[]
  private readonly stressOut: StoolStressOut = makeStressOut()

  // drivers set by the solver before a tick
  nozzles: Nozzle[] = []
  drainOpen = false
  /** water surface height used by the buoyancy exaggeration */
  waterLevel = 0

  // counters (part of the saved state via the solver)
  velocityFuseTrips = 0
  deformationResets = 0
  drainedParticles = 0
  drainedMass = 0

  private readonly vCap: number
  private readonly removeList: Int32Array
  private readonly drainR2: number

  constructor(bowl: Bowl, dx: number, substeps: number, tickDt: number, capacity: number) {
    this.bowl = bowl
    this.dx = dx
    this.invDx = 1 / dx
    this.substeps = substeps
    this.dt = tickDt / substeps
    this.capacity = capacity
    this.materials = MATERIALS

    const R = BOWL.rimHalfWidth
    this.gx0 = -R - GRID_PAD_CELLS * dx
    this.gy0 = bowl.floorY - GRID_PAD_CELLS * dx
    this.nx = Math.ceil((2 * R) / dx) + 2 * GRID_PAD_CELLS + 1
    this.ny = Math.ceil((bowl.rimY + GRID_HEADROOM_CM - bowl.floorY) / dx) + GRID_PAD_CELLS + 1
    this.flightY = this.gy0 + (this.ny - 3) * dx
    this.vCap = (ADVECTION_CFL * dx) / this.dt
    this.drainR2 = BOWL.drainRadius * BOWL.drainRadius

    const nodes = this.nx * this.ny
    this.gm = new Float64Array(nodes)
    this.gvx = new Float64Array(nodes)
    this.gvy = new Float64Array(nodes)
    this.gphi = new Float64Array(nodes)
    this.gWallVol = new Float64Array(nodes)
    this.gSdf = new Float32Array(nodes)
    this.gNx = new Float32Array(nodes)
    this.gNy = new Float32Array(nodes)

    const f = () => new Float32Array(capacity)
    this.x = f()
    this.y = f()
    this.vx = f()
    this.vy = f()
    this.c00 = f()
    this.c01 = f()
    this.c10 = f()
    this.c11 = f()
    this.f00 = f()
    this.f01 = f()
    this.f10 = f()
    this.f11 = f()
    this.s0 = f()
    this.s1 = f()
    this.tension = f()
    this.phi = f()
    this.mass = f()
    this.vol = f()
    this.along = f()
    this.mat = new Uint8Array(capacity)
    this.flags = new Uint8Array(capacity)
    this.src = new Int16Array(capacity)
    this.body = new Int16Array(capacity)
    this.f32 = [
      this.x,
      this.y,
      this.vx,
      this.vy,
      this.c00,
      this.c01,
      this.c10,
      this.c11,
      this.f00,
      this.f01,
      this.f10,
      this.f11,
      this.s0,
      this.s1,
      this.tension,
      this.phi,
      this.mass,
      this.vol,
      this.along,
    ]
    this.u8 = [this.mat, this.flags]
    this.i16 = [this.src, this.body]
    this.removeList = new Int32Array(capacity)

    this.matFluid = new Uint8Array(MATERIALS.length)
    this.matVisc = new Float64Array(MATERIALS.length)
    this.matStick = new Float64Array(MATERIALS.length)
    MATERIALS.forEach((m, k) => {
      this.matFluid[k] = m.fluid ? 1 : 0
      this.matVisc[k] = m.viscosity
      this.matStick[k] = Math.min(1, m.wallStick * 60 * this.dt)
    })

    this.buildWallFields()
  }

  /** Names and arrays of the per-particle state, in a fixed order (for save and hash). */
  get floatFields(): readonly Float32Array[] {
    return this.f32
  }
  get byteFields(): readonly Uint8Array[] {
    return this.u8
  }
  get shortFields(): readonly Int16Array[] {
    return this.i16
  }

  get nodeCount(): number {
    return this.nx * this.ny
  }

  isFluid(i: number): boolean {
    return this.matFluid[this.mat[i]!] === 1
  }

  /** Signed distance, normals and ghost wall volume at every node. Static per bowl. */
  private buildWallFields(): void {
    const { nx, ny, dx, gx0, gy0, bowl } = this
    const eps = 0.25 * dx
    for (let j = 0; j < ny; j++) {
      for (let i = 0; i < nx; i++) {
        const wx = gx0 + i * dx
        const wy = gy0 + j * dx
        const idx = j * nx + i
        this.gSdf[idx] = bowl.sdf(wx, wy)
        let nxv = bowl.sdf(wx + eps, wy) - bowl.sdf(wx - eps, wy)
        let nyv = bowl.sdf(wx, wy + eps) - bowl.sdf(wx, wy - eps)
        const len = Math.sqrt(nxv * nxv + nyv * nyv)
        if (len > 1e-9) {
          nxv /= len
          nyv /= len
        } else {
          // deep inside a flat region: point toward the cavity axis
          nxv = wx > 0 ? -1 : 1
          nyv = 0
        }
        this.gNx[idx] = nxv
        this.gNy[idx] = nyv
      }
    }
    // Ghost volume: sample the wall region on a fine lattice and splat it like particles.
    const sub = 4
    const h = dx / sub
    const sampleVol = h * h
    for (let sj = 0; sj < (ny - 1) * sub; sj++) {
      for (let si = 0; si < (nx - 1) * sub; si++) {
        const gx = (si + 0.5) / sub
        const gy = (sj + 0.5) / sub
        if (this.sampleSdfGrid(gx, gy) >= 0) continue
        const bx = Math.floor(gx - 0.5)
        const by = Math.floor(gy - 0.5)
        const fx = gx - bx
        const fy = gy - by
        const wxs = [0.5 * (1.5 - fx) ** 2, 0.75 - (fx - 1) ** 2, 0.5 * (fx - 0.5) ** 2]
        const wys = [0.5 * (1.5 - fy) ** 2, 0.75 - (fy - 1) ** 2, 0.5 * (fy - 0.5) ** 2]
        for (let b = 0; b < 3; b++) {
          const jj = by + b
          if (jj < 0 || jj >= ny) continue
          for (let a = 0; a < 3; a++) {
            const ii = bx + a
            if (ii < 0 || ii >= nx) continue
            const idx = jj * nx + ii
            this.gWallVol[idx] = this.gWallVol[idx]! + wxs[a]! * wys[b]! * sampleVol
          }
        }
      }
    }
    // Nodes on the outer edge of the grid lose part of their stencil; treat them as full.
    const cell = dx * dx
    for (let j = 0; j < ny; j++) {
      for (let i = 0; i < nx; i++) {
        const idx = j * nx + i
        if (this.gSdf[idx]! < -1.5 * dx && this.gWallVol[idx]! < cell) this.gWallVol[idx] = cell
      }
    }
  }

  /** Bilinear signed distance at grid coordinates (in cells). */
  private sampleSdfGrid(gx: number, gy: number): number {
    const { nx, ny, gSdf } = this
    let i = Math.floor(gx)
    let j = Math.floor(gy)
    if (i < 0) i = 0
    else if (i > nx - 2) i = nx - 2
    if (j < 0) j = 0
    else if (j > ny - 2) j = ny - 2
    const tx = gx - i
    const ty = gy - j
    const idx = j * nx + i
    const a = gSdf[idx]!
    const b = gSdf[idx + 1]!
    const c = gSdf[idx + nx]!
    const d = gSdf[idx + nx + 1]!
    return (a + (b - a) * tx) * (1 - ty) + (c + (d - c) * tx) * ty
  }

  /** Signed distance to the wall at a world position, from the node table. */
  sdfAt(wx: number, wy: number): number {
    return this.sampleSdfGrid((wx - this.gx0) * this.invDx, (wy - this.gy0) * this.invDx)
  }

  /** Grid velocity at a world position (bilinear), valid after a substep. */
  velocityAt(wx: number, wy: number): { vx: number; vy: number } {
    const { nx, ny } = this
    const gx = (wx - this.gx0) * this.invDx
    const gy = (wy - this.gy0) * this.invDx
    let i = Math.floor(gx)
    let j = Math.floor(gy)
    if (i < 0) i = 0
    else if (i > nx - 2) i = nx - 2
    if (j < 0) j = 0
    else if (j > ny - 2) j = ny - 2
    const tx = Math.min(1, Math.max(0, gx - i))
    const ty = Math.min(1, Math.max(0, gy - j))
    const idx = j * nx + i
    const lerp = (g: Float64Array) =>
      (g[idx]! + (g[idx + 1]! - g[idx]!) * tx) * (1 - ty) +
      (g[idx + nx]! + (g[idx + nx + 1]! - g[idx + nx]!) * tx) * ty
    return { vx: lerp(this.gvx), vy: lerp(this.gvy) }
  }

  clear(): void {
    this.count = 0
    this.nozzles = []
    this.drainOpen = false
    this.waterLevel = 0
    this.velocityFuseTrips = 0
    this.deformationResets = 0
    this.drainedParticles = 0
    this.drainedMass = 0
    this.gm.fill(0)
    this.gvx.fill(0)
    this.gvy.fill(0)
    this.gphi.fill(0)
  }

  /**
   * Append a particle. Returns its index, or -1 when the budget is exhausted (the
   * caller counts the drop).
   */
  add(
    x: number,
    y: number,
    vx: number,
    vy: number,
    mat: number,
    vol: number,
    density: number,
    src: number,
    body: number,
    along: number,
  ): number {
    const i = this.count
    if (i >= this.capacity) return -1
    this.x[i] = x
    this.y[i] = y
    this.vx[i] = vx
    this.vy[i] = vy
    this.c00[i] = 0
    this.c01[i] = 0
    this.c10[i] = 0
    this.c11[i] = 0
    this.f00[i] = 1
    this.f01[i] = 0
    this.f10[i] = 0
    this.f11[i] = 1
    this.s0[i] = 0
    this.s1[i] = 0
    this.tension[i] = 0
    this.phi[i] = 0
    this.mass[i] = vol * density
    this.vol[i] = vol
    this.along[i] = along
    this.mat[i] = mat
    this.flags[i] = 0
    this.src[i] = src
    this.body[i] = body
    this.count = i + 1
    return i
  }

  /** Remove particle i by moving the last particle into its slot. */
  private removeAt(i: number): void {
    const last = this.count - 1
    if (i !== last) {
      for (const a of this.f32) a[i] = a[last]!
      for (const a of this.u8) a[i] = a[last]!
      for (const a of this.i16) a[i] = a[last]!
    }
    this.count = last
  }

  /**
   * Sample the volume fraction for every particle from its current position, without
   * moving anything. Used once after the initial fill so the first substep starts from
   * a consistent pressure.
   */
  primeVolumeFraction(): void {
    const { nx, invDx, gx0, gy0, x, y, vol, gphi, flightY } = this
    gphi.set(this.gWallVol)
    const n = this.count
    for (let pass = 0; pass < 2; pass++) {
      for (let p = 0; p < n; p++) {
        const py = y[p]!
        if (py >= flightY) continue
        const gx = (x[p]! - gx0) * invDx
        const gy = (py - gy0) * invDx
        const bx = (gx - 0.5) | 0
        const by = (gy - 0.5) | 0
        const fx = gx - bx
        const fy = gy - by
        const wx0 = 0.5 * (1.5 - fx) * (1.5 - fx)
        const wx1 = 0.75 - (fx - 1) * (fx - 1)
        const wx2 = 0.5 * (fx - 0.5) * (fx - 0.5)
        const wy0 = 0.5 * (1.5 - fy) * (1.5 - fy)
        const wy1 = 0.75 - (fy - 1) * (fy - 1)
        const wy2 = 0.5 * (fy - 0.5) * (fy - 0.5)
        let acc = 0
        for (let b = 0; b < 3; b++) {
          const wyb = b === 0 ? wy0 : b === 1 ? wy1 : wy2
          const row = (by + b) * nx + bx
          if (pass === 0) {
            const v = vol[p]! * wyb
            gphi[row] = gphi[row]! + wx0 * v
            gphi[row + 1] = gphi[row + 1]! + wx1 * v
            gphi[row + 2] = gphi[row + 2]! + wx2 * v
          } else {
            acc += wyb * (wx0 * gphi[row]! + wx1 * gphi[row + 1]! + wx2 * gphi[row + 2]!)
          }
        }
        if (pass === 1) this.phi[p] = acc * invDx * invDx
      }
    }
  }

  /** One explicit substep of length dt. */
  substep(): void {
    this.particlesToGrid()
    this.updateGrid()
    this.gridToParticles()
  }

  private particlesToGrid(): void {
    const { nx, dx, invDx, gx0, gy0, dt, flightY } = this
    const { gm, gvx, gvy, gphi } = this
    const { x, y, vx, vy, c00, c01, c10, c11, s0, s1, tension, phi, mass, vol, mat } = this
    const { matFluid, matVisc } = this
    gm.fill(0)
    gvx.fill(0)
    gvy.fill(0)
    gphi.set(this.gWallVol)

    const stressScale = -dt * 4 * invDx * invDx
    const buoyDt = (BUOYANCY_GAIN - 1) * GRAVITY_CM_S2 * dt
    const level = this.waterLevel
    const n = this.count
    for (let p = 0; p < n; p++) {
      const py = y[p]!
      if (py >= flightY) continue
      const gx = (x[p]! - gx0) * invDx
      const gy = (py - gy0) * invDx
      const bx = (gx - 0.5) | 0
      const by = (gy - 0.5) | 0
      const fx = gx - bx
      const fy = gy - by
      const wx0 = 0.5 * (1.5 - fx) * (1.5 - fx)
      const wx1 = 0.75 - (fx - 1) * (fx - 1)
      const wx2 = 0.5 * (fx - 0.5) * (fx - 0.5)
      const wy0 = 0.5 * (1.5 - fy) * (1.5 - fy)
      const wy1 = 0.75 - (fy - 1) * (fy - 1)
      const wy2 = 0.5 * (fy - 0.5) * (fy - 0.5)

      const m = mass[p]!
      const v0 = vol[p]!
      const pc00 = c00[p]!
      const pc01 = c01[p]!
      const pc10 = c10[p]!
      const pc11 = c11[p]!

      // stress: shared mixture pressure, plus the material's own part
      let comp = phi[p]! - 1
      if (comp < 0) comp = 0
      else if (comp > MAX_COMPRESSION) comp = MAX_COMPRESSION
      const k = mat[p]!
      const eta = matVisc[k]!
      const iso = -BULK_MODULUS * comp
      let t00 = iso + 2 * eta * pc00
      let t11 = iso + 2 * eta * pc11
      let t01 = eta * (pc01 + pc10)
      const solid = matFluid[k] === 0
      if (solid) {
        const ten = tension[p]!
        const d0 = s0[p]!
        t00 += ten + d0
        t11 += ten - d0
        t01 += s1[p]!
      }
      const sv = stressScale * v0
      const a00 = sv * t00 + m * pc00
      const a01 = sv * t01 + m * pc01
      const a10 = sv * t01 + m * pc10
      const a11 = sv * t11 + m * pc11
      const mvx = m * vx[p]!
      let mvy = m * vy[p]!
      // exaggerated buoyancy for submerged stool: extra force (rho - 1) V g (gain - 1)
      if (solid && py < level) mvy -= (m - v0 * WATER_DENSITY) * buoyDt

      const dx0 = -fx * dx
      const dx1 = (1 - fx) * dx
      const dx2 = (2 - fx) * dx
      for (let b = 0; b < 3; b++) {
        const wyb = b === 0 ? wy0 : b === 1 ? wy1 : wy2
        const dyb = (b - fy) * dx
        const row = (by + b) * nx + bx
        const bxv = mvx + a01 * dyb
        const byv = mvy + a11 * dyb

        let w = wx0 * wyb
        gm[row] = gm[row]! + w * m
        gvx[row] = gvx[row]! + w * (bxv + a00 * dx0)
        gvy[row] = gvy[row]! + w * (byv + a10 * dx0)
        gphi[row] = gphi[row]! + w * v0

        w = wx1 * wyb
        gm[row + 1] = gm[row + 1]! + w * m
        gvx[row + 1] = gvx[row + 1]! + w * (bxv + a00 * dx1)
        gvy[row + 1] = gvy[row + 1]! + w * (byv + a10 * dx1)
        gphi[row + 1] = gphi[row + 1]! + w * v0

        w = wx2 * wyb
        gm[row + 2] = gm[row + 2]! + w * m
        gvx[row + 2] = gvx[row + 2]! + w * (bxv + a00 * dx2)
        gvy[row + 2] = gvy[row + 2]! + w * (byv + a10 * dx2)
        gphi[row + 2] = gphi[row + 2]! + w * v0
      }
    }
  }

  private updateGrid(): void {
    const { nx, ny, dx, dt, gx0, gy0, vCap } = this
    const { gm, gvx, gvy, gphi, gSdf, gNx, gNy } = this
    const invCell = this.invDx * this.invDx
    const gdt = GRAVITY_CM_S2 * dt
    const band = WALL_BAND_CELLS * dx
    const deep = -DEEP_WALL_CELLS * dx
    const wallKeep = Math.max(0, 1 - WALL_DRAG_PER_S * dt)
    const drain = this.drainOpen
    const drainX = this.bowl.drain.x
    const drainY = this.bowl.drain.y
    const siphon = FLUSH.siphonG * GRAVITY_CM_S2 * dt
    const range2 = FLUSH.siphonRangeCm * FLUSH.siphonRangeCm
    let fuse = 0

    for (let j = 0; j < ny; j++) {
      const rowStart = j * nx
      for (let i = 0; i < nx; i++) {
        const idx = rowStart + i
        gphi[idx] = gphi[idx]! * invCell
        const m = gm[idx]!
        if (!(m > 1e-12)) {
          gvx[idx] = 0
          gvy[idx] = 0
          continue
        }
        let vx = gvx[idx]! / m
        let vy = gvy[idx]! / m - gdt

        if (drain) {
          // siphon: pull toward the drain, strongest close to it
          const rx = drainX - (gx0 + i * dx)
          const ry = drainY - (gy0 + j * dx)
          const r2 = rx * rx + ry * ry
          const pull = siphon / ((1 + r2 / range2) * Math.sqrt(r2 + 0.25))
          vx += pull * rx
          vy += pull * ry
        }

        const sd = gSdf[idx]! - band
        if (sd < 0) {
          if (sd < deep) {
            vx = 0
            vy = 0
          } else {
            // separating wall: cancel motion into the wall, let material leave freely
            const nxv = gNx[idx]!
            const nyv = gNy[idx]!
            const vn = vx * nxv + vy * nyv
            if (vn < 0) {
              vx -= vn * nxv
              vy -= vn * nyv
            }
            vx *= wallKeep
            vy *= wallKeep
          }
        }

        // velocity fuse; written so that NaN also trips it
        if (!(vx >= -vCap && vx <= vCap)) {
          vx = vx > vCap ? vCap : vx < -vCap ? -vCap : 0
          fuse++
        }
        if (!(vy >= -vCap && vy <= vCap)) {
          vy = vy > vCap ? vCap : vy < -vCap ? -vCap : 0
          fuse++
        }
        gvx[idx] = vx
        gvy[idx] = vy
      }
    }
    this.velocityFuseTrips += fuse

    // extrusion nozzles: material inside the box moves at the extrusion speed
    for (const nz of this.nozzles) {
      for (let j = nz.j0; j <= nz.j1; j++) {
        for (let i = nz.i0; i <= nz.i1; i++) {
          const idx = j * nx + i
          if (gm[idx]! > 1e-12) {
            gvx[idx] = 0
            gvy[idx] = -nz.speed
          }
        }
      }
    }
  }

  private gridToParticles(): void {
    const { nx, ny, dx, invDx, gx0, gy0, dt, flightY } = this
    const { gvx, gvy, gphi, gSdf, gNx, gNy } = this
    const { x, y, vx, vy, c00, c01, c10, c11, f00, f01, f10, f11, s0, s1, tension, phi, mat } =
      this
    const { matFluid, matStick, materials, stressOut, removeList } = this
    const cScale = 4 * invDx * invDx
    const gdt = GRAVITY_CM_S2 * dt
    const wallX = BOWL.rimHalfWidth - 0.5 * dx
    const pad = 0.2 * dx
    const stickRange = 0.75 * dx
    const minX = gx0 + 1.5 * dx
    const maxX = gx0 + (nx - 2.5) * dx
    const minY = gy0 + 1.5 * dx
    const drain = this.drainOpen
    const drainX = this.bowl.drain.x
    const drainY = this.bowl.drain.y
    const drainR2 = this.drainR2
    let removing = 0
    let resets = 0

    const n = this.count
    for (let p = 0; p < n; p++) {
      let px = x[p]!
      let py = y[p]!
      if (py >= flightY) {
        // flight zone: ballistic, same symplectic Euler update the grid applies
        const nvy = vy[p]! - gdt
        px += vx[p]! * dt
        py += nvy * dt
        if (px > wallX) {
          px = wallX
          vx[p] = 0
        } else if (px < -wallX) {
          px = -wallX
          vx[p] = 0
        }
        x[p] = px
        y[p] = py
        vy[p] = nvy
        c00[p] = 0
        c01[p] = 0
        c10[p] = 0
        c11[p] = 0
        phi[p] = 0
        continue
      }

      const gx = (px - gx0) * invDx
      const gy = (py - gy0) * invDx
      const bx = (gx - 0.5) | 0
      const by = (gy - 0.5) | 0
      const fx = gx - bx
      const fy = gy - by
      const wx0 = 0.5 * (1.5 - fx) * (1.5 - fx)
      const wx1 = 0.75 - (fx - 1) * (fx - 1)
      const wx2 = 0.5 * (fx - 0.5) * (fx - 0.5)
      const wy0 = 0.5 * (1.5 - fy) * (1.5 - fy)
      const wy1 = 0.75 - (fy - 1) * (fy - 1)
      const wy2 = 0.5 * (fy - 0.5) * (fy - 0.5)
      const dx0 = -fx * dx
      const dx1 = (1 - fx) * dx
      const dx2 = (2 - fx) * dx

      let nvx = 0
      let nvy = 0
      let b00 = 0
      let b01 = 0
      let b10 = 0
      let b11 = 0
      let vf = 0
      for (let b = 0; b < 3; b++) {
        const wyb = b === 0 ? wy0 : b === 1 ? wy1 : wy2
        const dyb = (b - fy) * dx
        const row = (by + b) * nx + bx

        let w = wx0 * wyb
        let gxv = gvx[row]!
        let gyv = gvy[row]!
        nvx += w * gxv
        nvy += w * gyv
        b00 += w * gxv * dx0
        b01 += w * gxv * dyb
        b10 += w * gyv * dx0
        b11 += w * gyv * dyb
        vf += w * gphi[row]!

        w = wx1 * wyb
        gxv = gvx[row + 1]!
        gyv = gvy[row + 1]!
        nvx += w * gxv
        nvy += w * gyv
        b00 += w * gxv * dx1
        b01 += w * gxv * dyb
        b10 += w * gyv * dx1
        b11 += w * gyv * dyb
        vf += w * gphi[row + 1]!

        w = wx2 * wyb
        gxv = gvx[row + 2]!
        gyv = gvy[row + 2]!
        nvx += w * gxv
        nvy += w * gyv
        b00 += w * gxv * dx2
        b01 += w * gxv * dyb
        b10 += w * gyv * dx2
        b11 += w * gyv * dyb
        vf += w * gphi[row + 2]!
      }
      const nc00 = b00 * cScale
      const nc01 = b01 * cScale
      const nc10 = b10 * cScale
      const nc11 = b11 * cScale

      px += nvx * dt
      py += nvy * dt

      // wall: sample the signed distance at the new position
      let sgx = (px - gx0) * invDx
      let sgy = (py - gy0) * invDx
      let si = sgx | 0
      let sj = sgy | 0
      if (si < 0) si = 0
      else if (si > nx - 2) si = nx - 2
      if (sj < 0) sj = 0
      else if (sj > ny - 2) sj = ny - 2
      sgx -= si
      sgy -= sj
      const sidx = sj * nx + si
      const sd =
        (gSdf[sidx]! + (gSdf[sidx + 1]! - gSdf[sidx]!) * sgx) * (1 - sgy) +
        (gSdf[sidx + nx]! + (gSdf[sidx + nx + 1]! - gSdf[sidx + nx]!) * sgx) * sgy

      const k = mat[p]!
      const solid = matFluid[k] === 0
      if (sd < stickRange) {
        let wnx =
          (gNx[sidx]! + (gNx[sidx + 1]! - gNx[sidx]!) * sgx) * (1 - sgy) +
          (gNx[sidx + nx]! + (gNx[sidx + nx + 1]! - gNx[sidx + nx]!) * sgx) * sgy
        let wny =
          (gNy[sidx]! + (gNy[sidx + 1]! - gNy[sidx]!) * sgx) * (1 - sgy) +
          (gNy[sidx + nx]! + (gNy[sidx + nx + 1]! - gNy[sidx + nx]!) * sgx) * sgy
        const len = Math.sqrt(wnx * wnx + wny * wny)
        if (len > 1e-6) {
          wnx /= len
          wny /= len
          if (solid) {
            // stool smears on porcelain: bleed off tangential velocity while in contact
            const vn = nvx * wnx + nvy * wny
            const stick = matStick[k]!
            nvx -= (nvx - vn * wnx) * stick
            nvy -= (nvy - vn * wny) * stick
          }
          if (sd < pad) {
            // push back to the surface and cancel motion into the wall
            const push = pad - sd
            px += push * wnx
            py += push * wny
            const vn = nvx * wnx + nvy * wny
            if (vn < 0) {
              nvx -= vn * wnx
              nvy -= vn * wny
            }
          }
        }
      }
      if (px < minX) px = minX
      else if (px > maxX) px = maxX
      if (py < minY) py = minY

      if (solid) {
        // F <- (I + dt C) F, then the return mapping
        const o00 = f00[p]!
        const o01 = f01[p]!
        const o10 = f10[p]!
        const o11 = f11[p]!
        const g00 = 1 + dt * nc00
        const g01 = dt * nc01
        const g10 = dt * nc10
        const g11 = 1 + dt * nc11
        const material = materials[k]!
        stoolStressUpdate(
          material,
          dt,
          g00 * o00 + g01 * o10,
          g00 * o01 + g01 * o11,
          g10 * o00 + g11 * o10,
          g10 * o01 + g11 * o11,
          material.tearStretch,
          stressOut,
        )
        f00[p] = stressOut.f00
        f01[p] = stressOut.f01
        f10[p] = stressOut.f10
        f11[p] = stressOut.f11
        s0[p] = stressOut.s0
        s1[p] = stressOut.s1
        tension[p] = stressOut.tension
        if (stressOut.reset) resets++
      }

      x[p] = px
      y[p] = py
      vx[p] = nvx
      vy[p] = nvy
      c00[p] = nc00
      c01[p] = nc01
      c10[p] = nc10
      c11[p] = nc11
      // The grid fraction belongs to the position before this substep's move. Advance it
      // by the continuity equation so the next stress sees the density where the
      // particle now is; without this the stale pressure feeds energy into stiff bodies.
      phi[p] = vf * (1 - dt * (nc00 + nc11))

      if (drain) {
        const rx = px - drainX
        const ry = py - drainY
        if (rx * rx + ry * ry < drainR2) removeList[removing++] = p
      }
    }
    this.deformationResets += resets

    if (removing > 0) {
      // descending order keeps the remaining indices valid while swapping from the end
      for (let r = removing - 1; r >= 0; r--) {
        const p = removeList[r]!
        this.drainedMass += this.mass[p]!
        this.removeAt(p)
      }
      this.drainedParticles += removing
    }
  }

  /** Number of NaN or infinite entries in the live particle state. */
  countNonFinite(): number {
    let bad = 0
    const n = this.count
    for (const a of this.f32) {
      for (let p = 0; p < n; p++) if (!Number.isFinite(a[p]!)) bad++
    }
    return bad
  }

  kineticEnergy(): number {
    let e = 0
    for (let p = 0; p < this.count; p++) {
      const vx = this.vx[p]!
      const vy = this.vy[p]!
      e += 0.5 * this.mass[p]! * (vx * vx + vy * vy)
    }
    return e
  }

  totalMass(): number {
    let m = 0
    for (let p = 0; p < this.count; p++) m += this.mass[p]!
    return m
  }
}
