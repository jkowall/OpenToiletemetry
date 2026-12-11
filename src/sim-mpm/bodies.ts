/**
 * Maps the particles of each stool piece to the StoolBody chains of the snapshot
 * contract, so a skin written for the kinematic solver can draw MPM output.
 *
 * Each stool particle remembers its material coordinate: how far behind the head of its
 * piece it was extruded. That coordinate is the principal axis of the piece as it left
 * the body, and unlike a principal axis fitted to the current shape it survives
 * bending and folding. The chain is built by slicing the piece into equal intervals of
 * that coordinate; a segment's centre is the mean position of its slice and its radius
 * comes from how far the slice spreads across the local chain direction.
 *
 * A piece that has torn apart is reported as several bodies, split wherever two
 * neighbouring segment centres are further apart than the slices could span.
 */
import type { StoolBody } from '../contracts/sim.ts'
import type { MpmCore } from './core.ts'

export const MAX_SEGMENTS = 24
/** ids of the parts of one piece are pieceId * PART_ID_STRIDE + part index */
export const PART_ID_STRIDE = 32

/** What the chain builder needs to know about one extruded piece. */
export interface PieceInfo {
  id: number
  eventIndex: number
  bristol: number
  diameterCm: number
  attached: boolean
}

/** Reusable output and scratch storage, so snapshots do not allocate per frame. */
export class BodyChainBuilder {
  private pool: StoolBody[] = []
  private used = 0
  private minAlong = new Float64Array(0)
  private maxAlong = new Float64Array(0)
  private segStart = new Int32Array(0)
  private segCount = new Int32Array(0)
  private sumX = new Float64Array(0)
  private sumY = new Float64Array(0)
  private sumN = new Float64Array(0)
  private sumPerp = new Float64Array(0)
  private sumBelow = new Float64Array(0)
  private dirX = new Float64Array(0)
  private dirY = new Float64Array(0)

  private ensure(pieces: number): void {
    if (this.minAlong.length >= pieces) return
    this.minAlong = new Float64Array(pieces)
    this.maxAlong = new Float64Array(pieces)
    this.segStart = new Int32Array(pieces)
    this.segCount = new Int32Array(pieces)
    const slots = pieces * MAX_SEGMENTS
    this.sumX = new Float64Array(slots)
    this.sumY = new Float64Array(slots)
    this.sumN = new Float64Array(slots)
    this.sumPerp = new Float64Array(slots)
    this.sumBelow = new Float64Array(slots)
    this.dirX = new Float64Array(slots)
    this.dirY = new Float64Array(slots)
  }

  private take(): StoolBody {
    let b = this.pool[this.used]
    if (!b) {
      b = {
        id: 0,
        eventIndex: 0,
        bristol: 0,
        x: new Float32Array(MAX_SEGMENTS),
        y: new Float32Array(MAX_SEGMENTS),
        r: new Float32Array(MAX_SEGMENTS),
        segments: 0,
        attached: false,
        submerged: 0,
      }
      this.pool.push(b)
    }
    this.used++
    return b
  }

  /**
   * Build the chains for every piece that still has particles. The returned array and
   * its bodies are reused by the next call.
   */
  build(core: MpmCore, pieces: readonly PieceInfo[], waterLevel: number, out: StoolBody[]): void {
    out.length = 0
    this.used = 0
    const nPieces = pieces.length
    if (nPieces === 0) return
    this.ensure(nPieces)
    const { minAlong, maxAlong, segStart, segCount, sumX, sumY, sumN, sumPerp, sumBelow } = this
    const { dirX, dirY } = this
    const spacing = core.dx * 0.5
    const n = core.count
    const { body, along, x, y } = core

    minAlong.fill(Number.POSITIVE_INFINITY, 0, nPieces)
    maxAlong.fill(Number.NEGATIVE_INFINITY, 0, nPieces)
    for (let p = 0; p < n; p++) {
      const b = body[p]!
      if (b < 0 || b >= nPieces) continue
      const a = along[p]!
      if (a < minAlong[b]!) minAlong[b] = a
      if (a > maxAlong[b]!) maxAlong[b] = a
    }

    // number of slices per piece: about 0.6 diameters each, at least two rows of particles
    for (let b = 0; b < nPieces; b++) {
      segStart[b] = b * MAX_SEGMENTS
      if (minAlong[b]! > maxAlong[b]!) {
        segCount[b] = 0
        continue
      }
      const span = maxAlong[b]! - minAlong[b]! + spacing
      const target = Math.max(0.6 * pieces[b]!.diameterCm, 2 * spacing)
      const k = Math.round(span / target)
      segCount[b] = k < 1 ? 1 : k > MAX_SEGMENTS ? MAX_SEGMENTS : k
    }
    const slots = nPieces * MAX_SEGMENTS
    sumX.fill(0, 0, slots)
    sumY.fill(0, 0, slots)
    sumN.fill(0, 0, slots)
    sumPerp.fill(0, 0, slots)
    sumBelow.fill(0, 0, slots)

    const slotOf = (p: number, b: number): number => {
      const k = segCount[b]!
      const span = maxAlong[b]! - minAlong[b]! + spacing
      let s = Math.floor(((along[p]! - minAlong[b]! + 0.5 * spacing) / span) * k)
      if (s < 0) s = 0
      else if (s >= k) s = k - 1
      return segStart[b]! + s
    }

    for (let p = 0; p < n; p++) {
      const b = body[p]!
      if (b < 0 || b >= nPieces) continue
      const slot = slotOf(p, b)
      sumX[slot] = sumX[slot]! + x[p]!
      sumY[slot] = sumY[slot]! + y[p]!
      sumN[slot] = sumN[slot]! + 1
      if (y[p]! < waterLevel) sumBelow[slot] = sumBelow[slot]! + 1
    }

    // centres, then the local chain direction at each non-empty slice
    for (let b = 0; b < nPieces; b++) {
      const k = segCount[b]!
      const base = segStart[b]!
      for (let s = 0; s < k; s++) {
        const c = sumN[base + s]!
        if (c > 0) {
          sumX[base + s] = sumX[base + s]! / c
          sumY[base + s] = sumY[base + s]! / c
        }
      }
      for (let s = 0; s < k; s++) {
        if (!(sumN[base + s]! > 0)) continue
        let prev = s
        let next = s
        for (let q = s - 1; q >= 0; q--) {
          if (sumN[base + q]! > 0) {
            prev = q
            break
          }
        }
        for (let q = s + 1; q < k; q++) {
          if (sumN[base + q]! > 0) {
            next = q
            break
          }
        }
        const tx = sumX[base + next]! - sumX[base + prev]!
        const ty = sumY[base + next]! - sumY[base + prev]!
        const len = Math.sqrt(tx * tx + ty * ty)
        dirX[base + s] = len > 1e-6 ? tx / len : 0
        dirY[base + s] = len > 1e-6 ? ty / len : 0
      }
    }

    // spread of each slice: across the chain direction when there is one, else radial
    for (let p = 0; p < n; p++) {
      const b = body[p]!
      if (b < 0 || b >= nPieces) continue
      const slot = slotOf(p, b)
      const rx = x[p]! - sumX[slot]!
      const ry = y[p]! - sumY[slot]!
      const tx = dirX[slot]!
      const ty = dirY[slot]!
      const cross = rx * ty - ry * tx
      // no direction (single slice): use the radial spread, scaled so the formula below
      // returns the radius of a disc
      const d2 = tx === 0 && ty === 0 ? (2 / 3) * (rx * rx + ry * ry) : cross * cross
      sumPerp[slot] = sumPerp[slot]! + d2
    }

    for (let b = 0; b < nPieces; b++) {
      const k = segCount[b]!
      if (k === 0) continue
      const info = pieces[b]!
      const base = segStart[b]!
      const span = maxAlong[b]! - minAlong[b]! + spacing
      // neighbouring centres further apart than this belong to separate lumps; in an
      // intact piece they are span / k apart
      const tearGap = Math.max(1.6 * (span / k), 0.9 * info.diameterCm)
      const maxR = Math.max(info.diameterCm, 2 * spacing)
      let part = 0
      let cur: StoolBody | null = null
      let below = 0
      let total = 0
      let lastX = 0
      let lastY = 0
      const finish = () => {
        if (cur) cur.submerged = total > 0 ? below / total : 0
      }
      for (let s = 0; s < k; s++) {
        const c = sumN[base + s]!
        if (!(c > 0)) continue
        const cx = sumX[base + s]!
        const cy = sumY[base + s]!
        if (cur) {
          const gx = cx - lastX
          const gy = cy - lastY
          if (gx * gx + gy * gy > tearGap * tearGap) {
            finish()
            cur = null
          }
        }
        if (!cur) {
          cur = this.take()
          cur.id = info.id * PART_ID_STRIDE + part
          cur.eventIndex = info.eventIndex
          cur.bristol = info.bristol
          cur.segments = 0
          // only the part that still contains the newest material hangs from the origin
          cur.attached = false
          cur.submerged = 0
          out.push(cur)
          part++
          below = 0
          total = 0
        }
        // a uniform strip of half-width w has mean square offset w^2 / 3
        const spread = Math.sqrt((3 * sumPerp[base + s]!) / c)
        let r = spread + 0.5 * spacing
        if (r > maxR) r = maxR
        const i = cur.segments
        cur.x[i] = cx
        cur.y[i] = cy
        cur.r[i] = r
        cur.segments = i + 1
        below += sumBelow[base + s]!
        total += c
        lastX = cx
        lastY = cy
      }
      finish()
      if (cur && info.attached) cur.attached = true
    }
  }
}
