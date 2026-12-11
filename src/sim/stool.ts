/**
 * Stool bodies: chains of circles held together by distance constraints and integrated
 * with position-based dynamics (PBD). One body per piece; a pellet is a chain of one.
 *
 * Presets differ only in material parameters and in how an event is cut into bodies:
 *  - log / lumpy:  one body per event, smooth or with radius noise, stiff; an event
 *                  longer than MAX_STOOL_PIECE_CM is cut into equal pieces
 *  - soft-blobs:   short soft chains broken off every few centimetres
 *  - mushy:        many small, low-stiffness chunks that slump and spread
 *  - pellets:      single circles released one by one (stoolPiecesReleasedAt)
 *  - liquid:       not a body at all; handled as fluid particles by the solver
 *
 * How an event is cut is decided once, by chainPlan: always into EQUAL pieces, so there
 * is never a leftover sliver, and with a spacing that never exceeds
 * MAX_SPACING_OVER_RADIUS radii, so neighbouring circles always overlap.
 *
 * Containment. Bodies live inside the bowl: the porcelain below the rim, and a ceiling
 * at the seat plane (nothing rises past the body it came from). No constraint may add
 * more than MAX_SPEED_GAIN_CM_S of speed in one substep, so resolving an overlap can
 * never launch a body.
 */
import type { StoolPreset } from '../contracts/script.ts'
import { MAX_STOOL_PIECE_CM } from '../script/constants.ts'
import { longStoolPieces } from '../script/stool.ts'
import { resolveWall, makeContact, type Bowl } from './geometry.ts'

export const GRAVITY = 981
/** most segments in one body; a longer piece is cut into more bodies instead */
export const MAX_SEGMENTS = 56
/** Segment spacing never exceeds this many radii, so neighbouring circles overlap. */
export const MAX_SPACING_OVER_RADIUS = 1.6
/**
 * Segments a whole script may spend on chain bodies at the finest spacing. Above it the
 * spacing of every chain is widened (up to MAX_SPACING_OVER_RADIUS radii) so the solver
 * cost stays bounded; lengths, radii and volumes are unchanged.
 */
export const SEGMENT_BUDGET = 200
/** Most pellets one event may release; far above what the compiler produces. */
export const MAX_PELLETS = 150
/** No body segment moves faster than this, cm/s (free fall from a standing height is about 300). */
export const MAX_BODY_SPEED_CM_S = 500
/** Most speed the constraints of one substep may add to a segment, cm/s. */
export const MAX_SPEED_GAIN_CM_S = 60

export interface Material {
  /** distance-constraint stiffness per iteration, 0..1 */
  stiffness: number
  /** bending stiffness (i to i+2 distance), 0..1 */
  bend: number
  /** normal restitution against porcelain */
  restitution: number
  /** tangential friction against porcelain, fraction of tangential speed removed per contact */
  friction: number
  /** segment spacing as a fraction of radius */
  spacingFactor: number
  /** relative radius noise amplitude */
  radiusNoise: number
  /**
   * Length after which a body is cut off, cm. Infinity for pellets (never a chain). For
   * log and lumpy it is MAX_STOOL_PIECE_CM, a hard cap on one piece; for soft blobs and
   * mushy it is the nominal piece length.
   */
  breakLengthCm: number
  /** radius as a fraction of the event diameter */
  radiusScale: number
}

export const MATERIALS: Record<Exclude<StoolPreset, 'liquid'>, Material> = {
  pellets: { stiffness: 1, bend: 0, restitution: 0.45, friction: 0.2, spacingFactor: 1, radiusNoise: 0.12, breakLengthCm: Infinity, radiusScale: 0.5 },
  lumpy: { stiffness: 0.95, bend: 0.35, restitution: 0.1, friction: 0.4, spacingFactor: 0.85, radiusNoise: 0.22, breakLengthCm: MAX_STOOL_PIECE_CM, radiusScale: 0.5 },
  log: { stiffness: 0.98, bend: 0.55, restitution: 0.05, friction: 0.35, spacingFactor: 0.8, radiusNoise: 0.03, breakLengthCm: MAX_STOOL_PIECE_CM, radiusScale: 0.5 },
  'soft-blobs': { stiffness: 0.6, bend: 0.05, restitution: 0.02, friction: 0.5, spacingFactor: 0.75, radiusNoise: 0.08, breakLengthCm: 5, radiusScale: 0.45 },
  mushy: { stiffness: 0.25, bend: 0, restitution: 0, friction: 0.6, spacingFactor: 0.7, radiusNoise: 0.25, breakLengthCm: 1.8, radiusScale: 0.24 },
}

export function materialFor(preset: StoolPreset | string): Material {
  return (MATERIALS as Record<string, Material>)[preset] ?? MATERIALS.log
}

/** How one chain event (log, lumpy, soft blobs, mushy) is cut into bodies. */
export interface ChainPlan {
  /** total length of the event, cm (>= 0) */
  totalCm: number
  /** number of bodies, >= 1 */
  bodies: number
  /** length of every body, cm: totalCm / bodies, so there is no remainder */
  bodyLenCm: number
  /** distance between neighbouring segment centres, cm */
  spacing: number
  /** nominal segment radius, cm */
  baseR: number
  /** segments of one finished body */
  segmentsPerBody: number
}

/**
 * Cut a chain event into equal bodies.
 *
 *  - log, lumpy: one body, or the pieces of longStoolPieces (the rule the HUD reports)
 *    when the event is longer than MAX_STOOL_PIECE_CM;
 *  - soft blobs, mushy: round(length / break length) bodies, at least one. Rounding to
 *    equal pieces is what removes the leftover sliver a fixed break length leaves;
 *  - in every case a body gets no more than MAX_SEGMENTS segments: a piece too long for
 *    that at the given spacing is cut further rather than stretching the spacing.
 *
 * `coarsen` (>= 1) widens the spacing, and with it the break length of soft blobs and
 * mushy, to keep a script inside SEGMENT_BUDGET; the spacing is capped at
 * MAX_SPACING_OVER_RADIUS radii.
 */
export function chainPlan(preset: StoolPreset | string, lengthCm: number, diameterCm: number, coarsen = 1): ChainPlan {
  const m = materialFor(preset)
  const totalCm = Number.isFinite(lengthCm) && lengthCm > 0 ? lengthCm : 0
  const diameter = Number.isFinite(diameterCm) ? Math.min(8, Math.max(0.5, diameterCm)) : 2.5
  const baseR = diameter * m.radiusScale
  const fine = baseR * m.spacingFactor
  const spacing = Math.min(baseR * MAX_SPACING_OVER_RADIUS, fine * (coarsen > 1 ? coarsen : 1))
  const longest = (MAX_SEGMENTS - 1) * spacing
  const capped = preset === 'log' || preset === 'lumpy' || !Number.isFinite(m.breakLengthCm)
  let bodies = capped
    ? longStoolPieces(preset, totalCm)
    : Math.max(1, Math.round(totalCm / (m.breakLengthCm * (spacing / fine))))
  bodies = Math.max(bodies, Math.ceil(totalCm / longest - 1e-9), 1)
  const bodyLenCm = totalCm / bodies
  return {
    totalCm,
    bodies,
    bodyLenCm,
    spacing,
    baseR,
    segmentsPerBody: Math.min(MAX_SEGMENTS, Math.floor(bodyLenCm / spacing + 1e-9) + 1),
  }
}

/** Internal body state. Plain number arrays so structuredClone gives a deep copy. */
export interface BodyState {
  id: number
  eventIndex: number
  bristol: number
  preset: string
  density: number
  spacing: number
  /** length of the event already extruded when this body started, cm */
  startLen: number
  x: number[]
  y: number[]
  vx: number[]
  vy: number[]
  r: number[]
  attached: boolean
  /** has any segment reached the water yet (plop raised) */
  entered: boolean
  submerged: number
}

export interface PhysicsEnv {
  bowl: Bowl
  /** y of the point stool leaves the body: no free segment rises above it (see ceilingFor) */
  originY: number
  level: number
  /** advection toward the drain during a flush: 0 off .. 1 full */
  advect: number
  drainX: number
  drainY: number
}

const SUBSTEPS = 2
const ITERATIONS = 4
/** water drag, 1/s, for a fully submerged segment */
const WATER_DRAG = 6
const AIR_DRAG = 0.05

const contact = makeContact()

/**
 * Highest centre a free segment of radius r may have: its top stays at or below the rim
 * (the seat plane), except that a segment thicker than the gap between the origin and
 * the rim may sit as high as the origin it came out of.
 */
export function ceilingFor(bowl: Bowl, originY: number, r: number): number {
  return Math.max(bowl.rimY - r, Math.min(originY, bowl.rimY))
}

function submergedFraction(y: number, r: number, level: number): number {
  const f = (level - (y - r)) / (2 * r)
  return f < 0 ? 0 : f > 1 ? 1 : f
}

/**
 * Advance every body by one tick. `pinned(b)` tells which bodies have their newest
 * segment held at the origin (attached); the caller positions that segment before and
 * after via `pin`.
 */
export function stepBodies(
  bodies: BodyState[],
  dt: number,
  env: PhysicsEnv,
  pin: (b: BodyState, h: number) => void,
): void {
  const h = dt / SUBSTEPS
  for (let sub = 0; sub < SUBSTEPS; sub++) {
    // predict
    const prevX: number[][] = []
    const prevY: number[][] = []
    for (const b of bodies) {
      const px = b.x.slice()
      const py = b.y.slice()
      prevX.push(px)
      prevY.push(py)
      const n = b.x.length
      const pinnedIdx = b.attached ? n - 1 : -1
      for (let i = 0; i < n; i++) {
        if (i === pinnedIdx) continue
        const r = b.r[i]!
        const f = submergedFraction(b.y[i]!, r, env.level)
        let ay = -GRAVITY + (GRAVITY * f) / b.density
        let vx = b.vx[i]!
        let vy = b.vy[i]!
        if (env.advect > 0) {
          // the flush flow grips anything in or just above the falling water
          const [tx, ty] = advectionTarget(b.x[i]!, b.y[i]!, env)
          const k = Math.min(1, 10 * h) * env.advect * Math.max(f, 0.6)
          vx += (tx - vx) * k
          vy += (ty - vy) * k
          ay *= 1 - env.advect
        }
        vy += ay * h
        const damp = Math.exp(-(AIR_DRAG + WATER_DRAG * f) * h)
        vx *= damp
        vy *= damp
        b.vx[i] = vx
        b.vy[i] = vy
        b.x[i] = b.x[i]! + vx * h
        b.y[i] = b.y[i]! + vy * h
      }
      if (b.attached) pin(b, h)
    }

    // constraints
    for (let it = 0; it < ITERATIONS; it++) {
      for (const b of bodies) solveChain(b)
      solveCollisions(bodies)
      for (const b of bodies) solveWalls(b, env.bowl, env.originY)
    }

    // velocities from positions, then contact response
    for (let bi = 0; bi < bodies.length; bi++) {
      const b = bodies[bi]!
      const px = prevX[bi]!
      const py = prevY[bi]!
      const m = materialFor(b.preset)
      const n = b.x.length
      const pinnedIdx = b.attached ? n - 1 : -1
      for (let i = 0; i < n; i++) {
        if (i === pinnedIdx) continue
        const vxPred = b.vx[i]!
        const vyPred = b.vy[i]!
        let vx = (b.x[i]! - px[i]!) / h
        let vy = (b.y[i]! - py[i]!) / h
        resolveWall(env.bowl, b.x[i]!, b.y[i]!, b.r[i]! + 0.02, contact)
        if (contact.hit) {
          const vnPred = vxPred * contact.nx + vyPred * contact.ny
          const vn = vx * contact.nx + vy * contact.ny
          let tx = vx - vn * contact.nx
          let ty = vy - vn * contact.ny
          // the flush flow lubricates contacts so pieces slide toward the trap
          const friction = m.friction * (1 - 0.9 * env.advect)
          tx *= 1 - friction
          ty *= 1 - friction
          const bounce = vnPred < -20 ? -vnPred * m.restitution : Math.max(0, vn)
          vx = tx + bounce * contact.nx
          vy = ty + bounce * contact.ny
        }
        // resting against the ceiling: nothing pushes through the seat plane
        if (vy > 0 && b.y[i]! >= ceilingFor(env.bowl, env.originY, b.r[i]!) - 1e-9) vy = 0
        // Constraints move positions, and velocity is read back from positions, so a
        // deep overlap resolved in one substep would become a launch. Cap what the
        // constraints may add over the predicted speed, and the speed itself.
        const speed = Math.sqrt(vx * vx + vy * vy)
        const limit = Math.min(MAX_BODY_SPEED_CM_S, Math.sqrt(vxPred * vxPred + vyPred * vyPred) + MAX_SPEED_GAIN_CM_S)
        if (speed > limit) {
          const k = limit / speed
          vx *= k
          vy *= k
        }
        b.vx[i] = vx
        b.vy[i] = vy
      }
    }
  }
  for (const b of bodies) {
    let s = 0
    for (let i = 0; i < b.y.length; i++) if (b.y[i]! < env.level) s++
    b.submerged = b.y.length > 0 ? s / b.y.length : 0
  }
}

function solveChain(b: BodyState): void {
  const n = b.x.length
  if (n < 2) return
  const m = materialFor(b.preset)
  const pinnedIdx = b.attached ? n - 1 : -1
  const w = (i: number) => (i === pinnedIdx ? 0 : 1)
  for (let i = 0; i + 1 < n; i++) distance(b, i, i + 1, b.spacing, m.stiffness, w(i), w(i + 1))
  if (m.bend > 0) {
    for (let i = 0; i + 2 < n; i++) distance(b, i, i + 2, 2 * b.spacing, m.bend, w(i), w(i + 2))
  }
}

function distance(b: BodyState, i: number, j: number, rest: number, k: number, wi: number, wj: number): void {
  const ws = wi + wj
  if (ws === 0) return
  const dx = b.x[j]! - b.x[i]!
  const dy = b.y[j]! - b.y[i]!
  const d = Math.sqrt(dx * dx + dy * dy)
  if (d < 1e-9) return
  const c = ((d - rest) / d) * k
  const ci = (wi / ws) * c
  const cj = (wj / ws) * c
  b.x[i] = b.x[i]! + dx * ci
  b.y[i] = b.y[i]! + dy * ci
  b.x[j] = b.x[j]! - dx * cj
  b.y[j] = b.y[j]! - dy * cj
}

function solveWalls(b: BodyState, bowl: Bowl, originY: number): void {
  const n = b.x.length
  const pinnedIdx = b.attached ? n - 1 : -1
  for (let i = 0; i < n; i++) {
    if (i === pinnedIdx) continue
    const top = ceilingFor(bowl, originY, b.r[i]!)
    if (b.y[i]! > top) b.y[i] = top
    resolveWall(bowl, b.x[i]!, b.y[i]!, b.r[i]!, contact)
    if (contact.hit) {
      b.x[i] = contact.x
      b.y[i] = contact.y > top ? top : contact.y
    }
  }
}

// ---- collision broad phase: a uniform hash grid over all segments -------------------
//
// Scratch buffers, rebuilt from scratch on every call: they are not solver state and
// carry nothing from one call to the next, so they affect neither save() nor hash().

const GRID_BUCKETS = 1024
const gridHead = new Int32Array(GRID_BUCKETS)
let gridCapacity = 256
let gridNext = new Int32Array(gridCapacity)
let gridBody = new Int32Array(gridCapacity)
let gridSeg = new Int32Array(gridCapacity)
let gridCx = new Int32Array(gridCapacity)
let gridCy = new Int32Array(gridCapacity)
let gridX = new Float64Array(gridCapacity)
let gridY = new Float64Array(gridCapacity)
let gridR = new Float64Array(gridCapacity)
/** 0 for the pinned segment of an attached body, 1 for every other segment */
let gridW = new Float64Array(gridCapacity)

function growGrid(n: number): void {
  if (n <= gridCapacity) return
  while (gridCapacity < n) gridCapacity *= 2
  gridNext = new Int32Array(gridCapacity)
  gridBody = new Int32Array(gridCapacity)
  gridSeg = new Int32Array(gridCapacity)
  gridCx = new Int32Array(gridCapacity)
  gridCy = new Int32Array(gridCapacity)
  gridX = new Float64Array(gridCapacity)
  gridY = new Float64Array(gridCapacity)
  gridR = new Float64Array(gridCapacity)
  gridW = new Float64Array(gridCapacity)
}

function bucketOf(cx: number, cy: number): number {
  return (Math.imul(cx, 73856093) ^ Math.imul(cy, 19349663)) & (GRID_BUCKETS - 1)
}

/** Half of the 3 x 3 neighbourhood: with the cell itself, every adjacent pair of cells once. */
const HALF_STENCIL_X = [1, -1, 0, 1]
const HALF_STENCIL_Y = [0, 1, 1, 1]

/** Push two overlapping circles apart, each by its share of the weight. */
function separate(g: number, o: number): void {
  const dx = gridX[o]! - gridX[g]!
  const dy = gridY[o]! - gridY[g]!
  const rr = gridR[g]! + gridR[o]!
  const d2 = dx * dx + dy * dy
  if (d2 >= rr * rr || d2 < 1e-12) return
  const wi = gridW[g]!
  const wj = gridW[o]!
  const ws = wi + wj
  if (ws === 0) return
  const d = Math.sqrt(d2)
  const c = (rr - d) / d
  gridX[g] = gridX[g]! - dx * c * (wi / ws)
  gridY[g] = gridY[g]! - dy * c * (wi / ws)
  gridX[o] = gridX[o]! + dx * c * (wj / ws)
  gridY[o] = gridY[o]! + dy * c * (wj / ws)
}

/**
 * Circle-circle separation between bodies and between non-neighbours within a body.
 *
 * Segments are numbered in body order, copied into flat arrays and binned into cells at
 * least one largest diameter wide, so every pair that overlaps at the start of the sweep
 * sits in the same or in adjacent cells. Each pair is visited once (same cell: from its
 * lower-numbered segment; adjacent cells: from the cell that has the other in its half
 * stencil), in an order that depends only on the state: deterministic, and linear in the
 * number of segments instead of quadratic.
 */
function solveCollisions(bodies: BodyState[]): void {
  let n = 0
  let maxR = 0
  for (const b of bodies) n += b.x.length
  if (n < 2) return
  growGrid(n)
  let g = 0
  for (let bi = 0; bi < bodies.length; bi++) {
    const b = bodies[bi]!
    const count = b.x.length
    for (let i = 0; i < count; i++) {
      const r = b.r[i]!
      gridBody[g] = bi
      gridSeg[g] = i
      gridX[g] = b.x[i]!
      gridY[g] = b.y[i]!
      gridR[g] = r
      gridW[g] = b.attached && i === count - 1 ? 0 : 1
      if (r > maxR) maxR = r
      g++
    }
  }
  const cell = 2 * maxR + 1e-6
  if (!(cell > 0) || !Number.isFinite(cell)) return
  const inv = 1 / cell
  gridHead.fill(-1)
  // inserted last to first, so every bucket lists its segments in ascending order
  for (g = n - 1; g >= 0; g--) {
    const cx = Math.floor(gridX[g]! * inv) | 0
    const cy = Math.floor(gridY[g]! * inv) | 0
    gridCx[g] = cx
    gridCy[g] = cy
    const h = bucketOf(cx, cy)
    gridNext[g] = gridHead[h]!
    gridHead[h] = g
  }
  for (g = 0; g < n; g++) {
    const body = gridBody[g]!
    const seg = gridSeg[g]!
    const cx = gridCx[g]!
    const cy = gridCy[g]!
    // same cell: later segments only (the list is ascending, so skip up to g)
    for (let o = gridNext[g]!; o >= 0; o = gridNext[o]!) {
      if (gridCx[o] !== cx || gridCy[o] !== cy) continue // another cell sharing the bucket
      if (gridBody[o] === body && gridSeg[o]! - seg < 3) continue
      separate(g, o)
    }
    for (let k = 0; k < 4; k++) {
      const tx = cx + HALF_STENCIL_X[k]!
      const ty = cy + HALF_STENCIL_Y[k]!
      for (let o = gridHead[bucketOf(tx, ty)]!; o >= 0; o = gridNext[o]!) {
        if (gridCx[o] !== tx || gridCy[o] !== ty) continue
        if (gridBody[o] === body && Math.abs(gridSeg[o]! - seg) < 3) continue
        separate(g, o)
      }
    }
  }
  g = 0
  for (let bi = 0; bi < bodies.length; bi++) {
    const b = bodies[bi]!
    const count = b.x.length
    for (let i = 0; i < count; i++) {
      b.x[i] = gridX[g]!
      b.y[i] = gridY[g]!
      g++
    }
  }
}

/**
 * Flush flow field, cm/s: a pull toward the trap inlet plus a swirl around it. The swirl
 * reads as the bowl's rotating flush when seen from the side.
 */
export function advectionTarget(x: number, y: number, env: PhysicsEnv): [number, number] {
  const dx = env.drainX - x
  const dy = env.drainY - y
  const d = Math.hypot(dx, dy) || 1
  const ux = dx / d
  const uy = dy / d
  const pull = 70 * env.advect
  const swirl = 45 * env.advect
  return [ux * pull - uy * swirl, uy * pull + ux * swirl]
}

/** Remove segment i (only the ends are ever removed, so the chain stays connected). */
export function removeSegment(b: BodyState, i: number): void {
  b.x.splice(i, 1)
  b.y.splice(i, 1)
  b.vx.splice(i, 1)
  b.vy.splice(i, 1)
  b.r.splice(i, 1)
}

export function bodyCentroid(b: BodyState): [number, number] {
  let sx = 0
  let sy = 0
  const n = b.x.length
  for (let i = 0; i < n; i++) {
    sx += b.x[i]!
    sy += b.y[i]!
  }
  return n > 0 ? [sx / n, sy / n] : [0, 0]
}
