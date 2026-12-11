import type { FlushScript, StoolEvent } from '../../src/contracts/script.ts'
import type { SimSnapshot, StoolBody } from '../../src/contracts/sim.ts'
import { planChains } from '../../src/sim/index.ts'

export function noise01(id: number, seed: number) {
  let x = Math.imul(id ^ seed, 0x45d9f3b)
  x = Math.imul(x ^ (x >>> 16), 0x45d9f3b)
  return ((x ^ (x >>> 16)) >>> 0) / 4294967296
}

interface Piece {
  view: VisualBody
  body: StoolBody
  first: number
  last: number
  start: number
  release: number
  length: number
  diameter: number
  floats: boolean
}

export interface VisualBody {
  body: StoolBody
  length: number
  diameter: number
  visible: number
  release: number
  floats: boolean
}

/** Combine consecutive solver chains within one evacuation and one density class.
 * The physical timeline, events, measured class and HUD are shared by all skins.
 * The compact surface uses the material volume and the visible diameter class. */
export function visualPieces(script: FlushScript) {
  const chains = planChains(script.events)
  const all: Piece[] = []
  const byEvent: Piece[][] = []
  const total2 = script.events.reduce((n,e,i) => n + (e.kind === 'stool' && e.bristol === 2 ? chains[i]?.bodies ?? 0 : 0),0)
  const total3 = script.events.reduce((n, e, i) => n + (e.kind === 'stool' && e.bristol === 3 ? chains[i]?.bodies ?? 0 : 0), 0)
  const total4 = script.events.reduce((n,e,i) => n + (e.kind === 'stool' && e.bristol === 4 ? chains[i]?.bodies ?? 0 : 0),0)
  let firstId = 1, spent2 = 0, spent3 = 0
  function density(e: StoolEvent, i: number) { return (e.pieceDensity[Math.min(i, e.pieceDensity.length - 1)] ?? 1) < 1 }
  for (let index = 0; index < script.events.length; index++) {
    const e = script.events[index]!
    if (e.kind !== 'stool') continue
    const chain = chains[index], raw = chain?.bodies ?? e.pieces
    const plan: Piece[] = []
    byEvent[index] = plan
    if (!chain || e.bristol < 2 || e.bristol > 5) {
      firstId += raw
      continue
    }
    let count = raw
    if (e.bristol === 2 || e.bristol === 5) count = Math.ceil(raw / 2)
    if (e.bristol === 2 && total2 > 6) {
      // The longest firm footprints leave room for three at the sump. Keep
      // evacuation and buoyancy boundaries even when they require more.
      count = Math.max(1, Math.round(3*(spent2+raw)/total2) - Math.round(3*spent2/total2))
      spent2 += raw
    }
    // A dense deposit has limited space in the visible half-bowl. Pair
    // consecutive smooth chains in the same evacuation and buoyancy class.
    if (e.bristol === 4 && total4 > 5) count = Math.ceil(raw / 2)
    if (e.bristol === 3 && total3 > 5) {
      count = Math.max(1, Math.round(4 * (spent3 + raw) / total3) - Math.round(4 * spent3 / total3))
      spent3 += raw
    }
    for (let first = 0; first < raw;) {
      const ordinal = Math.floor(first * count / raw)
      let last = Math.ceil((ordinal + 1) * raw / count) - 1
      for (let k = first + 1; k <= last; k++) {
        if (density(e, k) !== density(e, first)) { last = k - 1; break }
      }
      const id = firstId + first
      const materialLength = (last - first + 1) * chain.bodyLenCm
      let length = materialLength, diameter = e.diameterCm
      if (e.bristol === 2 || e.bristol === 3) {
        // Four diameters belong to the two plain ends. Use the merged
        // material volume to size the remaining textured barrel.
        const aspect = e.bristol === 2 ? 7.05 : 5.55
        const footprint = e.bristol === 2 ? 16 : total3 >= 4 ? 9.9 : 13
        const volumeDiameter = Math.cbrt(materialLength * diameter ** 2 / aspect)
        // Fit the entire drawing to the wet basin. Clipping its length alone
        // would consume the textured middle on a large-diameter deposit.
        diameter = Math.min(footprint / aspect, Math.max(diameter, volumeDiameter))
        length = aspect * diameter
      } else if (e.bristol === 5) {
        const aspect = .92 + .46 * noise01(id + 211, script.seed)
        diameter = Math.min(4.1, Math.cbrt(1.5 * materialLength * e.diameterCm ** 2 / aspect))
          * (.80 + .40 * noise01(id + 227, script.seed))
        length = diameter * aspect
      }
      if (e.bristol >= 2 && e.bristol <= 4) {
        if (e.bristol === 4) {
          if (last === first) {
            length = Math.min(total4 >= 3 ? 7.8 : 12.7, length)
          } else {
            // For a merged piece, use the source cylinder volume to set a
            // short, broad footprint, then fit it to its place in the pile.
            const aspect = 3.95
            diameter = Math.max(1.08 * e.diameterCm, Math.min(4.35, Math.cbrt(materialLength * e.diameterCm ** 2 / aspect)))
            length = Math.min(8.3, aspect * diameter, materialLength)
            diameter = length / aspect
          }
        }
        // Sample opposite halves of the size band on consecutive deposits.
        // Even a two-piece evacuation then has visibly different pieces.
        const larger = (all.length % 2 === 0) === (noise01(813, script.seed) >= .5)
        const sign = larger ? 1 : -1
        diameter *= 1 + sign * (.065 + .035 * noise01(id + 991, script.seed))
        if (e.bristol === 2) {
          // Preserve a middle strip on the shortest piece too. The four
          // diameters reserved for the shoulders cannot carry clods.
          const ratio = (larger ? 7.33 : 6.63) + .08 * noise01(id + 431, script.seed)
          length = diameter * ratio
        } else if (e.bristol === 3) {
          // Couple length to the final breadth. Independent scaling of the
          // two axes used to stretch some of the narrower pieces into rods.
          const aspect = (larger ? 5.85 : 5.10) + .15 * noise01(id + 431, script.seed)
          length = diameter * aspect
        } else {
          length *= 1 + sign * (.13 + .11 * noise01(id + 431, script.seed))
        }
      }
      const sampleSpacing = (e.bristol === 3 ? .14 : .28) * diameter
      // Allocate the finished topology once. The solver's growing number
      // of active knots must not retessellate an already exposed surface.
      const samples = e.bristol === 4 ? chain.segmentsPerBody :
        Math.min(e.bristol === 3 ? 48 : 28, Math.max(9, Math.ceil(length / sampleSpacing)))
      const body = { id, eventIndex: index, bristol: e.bristol, segments: samples, attached: false, submerged: 0,
        x: new Float32Array(samples), y: new Float32Array(samples), r: new Float32Array(samples).fill(diameter / 2) }
      const release = e.t0 + (last + 1) / raw * (e.t1 - e.t0)
      const view = { body, length, visible: length, diameter, release, floats: density(e, first) }
      const entry = { ...view, view, first, last, start: e.t0 + first / raw * (e.t1 - e.t0) }
      for (let k = first; k <= last; k++) plan[k] = entry
      all.push(entry)
      first = last + 1
    }
    firstId += raw
  }
  const entries: VisualBody[] = [], ordinals: number[] = []
  const groupPlan = all.length >= 2 && all.every(p => p.body.bristol >= 2 && p.body.bristol <= 4)
    ? all.map(p => p.view) : []
  function frame(snap: SimSnapshot) {
    entries.length = 0
    ordinals.fill(0)
    const draining = snap.bowl.flush > 0
    for (const raw of snap.bodies) {
      const e = script.events[raw.eventIndex], ordinal = ordinals[raw.eventIndex] ?? 0
      ordinals[raw.eventIndex] = ordinal + 1
      const plan = byEvent[raw.eventIndex]
      const piece = e?.kind === 'stool' && raw.bristol === e.bristol
        ? plan?.[ordinal] : undefined
      if (piece) {
        if (draining) continue
        const body = piece.body
        body.attached = raw.attached || ordinal < piece.last
        body.submerged = body.attached ? 0 : raw.submerged
        const visible = body.attached ? piece.length * Math.min(1, Math.max(0,
          (snap.t - piece.start) / Math.max(.0001, piece.release - piece.start))) : piece.length
        piece.view.visible = visible
        if (ordinal === piece.first) entries.push(piece.view)
      } else {
        let length = 2 * raw.r[0]!, diameter = 2 * raw.r[Math.floor(raw.segments / 2)]!
        for (let j = 1; j < raw.segments; j++) length += Math.hypot(raw.x[j]! - raw.x[j-1]!, raw.y[j]! - raw.y[j-1]!)
        let release = 0, floats = false, visible = length
        if (e?.kind === 'stool') {
          const count = chains[raw.eventIndex]?.bodies ?? Math.max(1, e.pieces)
          diameter = e.diameterCm
          floats = density(e, ordinal)
          release = e.t0 + (ordinal + 1) / count * (e.t1 - e.t0)
          length = e.lengthCm / count
          if (raw.bristol === 1) {
            const size = .80 + .40 * noise01(raw.id + 433, script.seed)
            diameter = 2 * raw.r[0]! * size
            length = diameter * (.92 + .14 * noise01(raw.id + 877, script.seed))
          }
          visible = raw.attached ? length * Math.min(1, Math.max(0, (snap.t-e.t0) / (e.t1-e.t0) * count - ordinal)) : length
        }
        entries.push({ body: raw, length, diameter, visible, release, floats })
      }
    }
    if (draining) {
      for (const p of all) {
        if (p.start > snap.t) continue
        p.body.attached = false
        p.body.submerged = 1
        p.view.visible = p.length
        entries.push(p.view)
      }
    }
    return entries
  }
  return { all, frame, groupPlan }
}
