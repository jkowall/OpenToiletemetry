/**
 * Parameterised physiology for the synthetic person. All numbers are drawn from published
 * population ranges (see docs/research/research-urine-science.md and research-stool-science.md)
 * and are NOT derived from any real individual's data.
 *
 *  - Qmax follows the square-root law of the Liverpool nomogram family:
 *    sqrt(Qmax) = a + b * sqrt(V) + noise, with a = 1.81 and b = 0.18 (male, age about 40).
 *  - Qavg/Qmax (the curve shape factor) sits between 0.5 and 0.7.
 *  - Urine osmolality centres near 500 mOsm/kg with a concentrated first morning void.
 *  - Bristol types: about 70% in 3 to 4, occasional 1-2 and 5-7.
 */
import type { Rng } from '../contracts/emission.ts'
import { chance, clamp, lognormal, normal, uniform, weighted } from './rand.ts'

export interface UrinePart {
  volumeMl: number
  osmolality: number
  /** '#rrggbb' */
  color: string
  qmax: number
  qavg: number
  /** volume / qavg, seconds */
  flowTimeS: number
}

export interface UrineLatent {
  /**
   * Whether the device reports flow (urine.flow.avg) for this void. The real account (F1)
   * carries urine.volume and urine.flow.* only on visits without stool, flow on about 95% of
   * those; a visit that also has stool never carries them.
   */
  flowCaptured: boolean
  /**
   * Whether urine.flow.max accompanies urine.flow.avg. About 18% of the real account's flow
   * voids carry the average without the peak (F2).
   */
  maxReported: boolean
  /** One part, or two for a double void. */
  parts: UrinePart[]
  /** Pause between two parts, seconds (0 for a single void). */
  pauseS: number
  /** Total active pee time, seconds. */
  activeS: number
  intermittent: boolean
  /** Seconds from sitting down or stepping up to the first flow. */
  preS: number
  /** Seconds from the end of flow to leaving. */
  postS: number
}

export type VoidRole = 'first' | 'day' | 'night'

export interface UrineContext {
  /** Hydration state of the day, about -1 (lean dry) to 1 (well hydrated). */
  hydration: number
  role: VoidRole
  /** Hours since waking (0 for night voids). */
  sinceWakeH: number
  /** Hours since the previous void. */
  intervalH: number
  flowCaptured: boolean
  maxReported: boolean
  doubleVoid: boolean
}

/**
 * Flow time divided by active time on a typical real void (F4): the device's active time
 * includes onset and tail detection, so it runs about 10% longer than volume / average flow.
 */
export const FLOW_TO_ACTIVE = 0.91

export function drawUrine(r: Rng, ctx: UrineContext): UrineLatent {
  const intervalFactor = Math.pow(clamp(ctx.intervalH / 2.8, 0.45, 1.6), 0.7)
  const roleFactor = ctx.role === 'first' ? 1.45 : ctx.role === 'night' ? 1.1 : 1
  const total = clamp(
    lognormal(r, 255, 0.33) * Math.exp(0.25 * ctx.hydration) * intervalFactor * roleFactor,
    55,
    700,
  )
  const morning = ctx.role === 'first' ? 230 : ctx.role === 'day' && ctx.sinceWakeH < 3 ? 60 : 0
  const nightBoost = ctx.role === 'night' ? 110 : 0
  const baseOsm = 520 - 150 * ctx.hydration + morning + nightBoost - 0.22 * (total - 270) + normal(r, 0, 70)

  const volumes = ctx.doubleVoid ? splitDouble(r, total) : [total]
  const parts: UrinePart[] = volumes.map((v, i) => {
    const osm = clamp(Math.round(baseOsm - i * uniform(r, 20, 70) + normal(r, 0, 12)), 90, 1050)
    const sq = 1.81 + 0.18 * Math.sqrt(v) + normal(r, 0, 0.22)
    const qmax = Math.max(sq, 1.7) ** 2
    const ratio = clamp(normal(r, 0.6, 0.05), 0.5, 0.7)
    const qavg = qmax * ratio
    return {
      volumeMl: round(v, 1),
      osmolality: osm,
      color: osmolalityToColor(osm, r),
      qmax: round(qmax, 2),
      qavg: round(qavg, 2),
      flowTimeS: v / qavg,
    }
  })

  const flowTime = parts.reduce((s, p) => s + p.flowTimeS, 0)
  // active time is about flow time / 0.91 (F4: median ratio about 1.10, IQR about 1.06 to
  // 1.15); a few voids are genuinely interrupted and run much longer
  const intermittent = chance(r, 0.05)
  const stretch = intermittent ? uniform(r, 1.5, 2.8) : clamp(normal(r, 1 / FLOW_TO_ACTIVE, 0.065), 1.0, 1.4)
  const activeS = flowTime * stretch
  return {
    flowCaptured: ctx.flowCaptured,
    maxReported: ctx.maxReported,
    parts,
    pauseS: ctx.doubleVoid ? Math.round(uniform(r, 25, 90)) : 0,
    activeS,
    intermittent,
    preS: Math.round(uniform(r, 6, 30)),
    postS: Math.round(uniform(r, 10, 60)),
  }
}

function splitDouble(r: Rng, total: number): number[] {
  const first = round(total * uniform(r, 0.55, 0.78), 1)
  return [first, round(Math.max(total - first, 20), 1)]
}

export function round(x: number, digits: number): number {
  const f = 10 ** digits
  return Math.round(x * f) / f
}

/** Piecewise-linear sRGB ramp from pale straw (dilute) to amber (concentrated). */
const COLOR_STOPS: ReadonlyArray<readonly [number, readonly [number, number, number]]> = [
  [0, [250, 249, 232]],
  [0.35, [247, 236, 168]],
  [0.65, [238, 208, 92]],
  [1, [205, 148, 34]],
]

export function osmolalityToColor(osm: number, r: Rng): string {
  const t = clamp((osm - 100) / 900, 0, 1)
  let lo = COLOR_STOPS[0]!
  let hi = COLOR_STOPS[COLOR_STOPS.length - 1]!
  for (let i = 1; i < COLOR_STOPS.length; i++) {
    if (t <= COLOR_STOPS[i]![0]) {
      lo = COLOR_STOPS[i - 1]!
      hi = COLOR_STOPS[i]!
      break
    }
  }
  const span = hi[0] - lo[0]
  const f = span > 0 ? (t - lo[0]) / span : 0
  const ch = (k: 0 | 1 | 2): number =>
    clamp(Math.round(lo[1][k] + (hi[1][k] - lo[1][k]) * f + normal(r, 0, 3)), 0, 255)
  const hex = (n: number): string => n.toString(16).padStart(2, '0')
  return `#${hex(ch(0))}${hex(ch(1))}${hex(ch(2))}`
}

// ---------------------------------------------------------------------------------------
// Stool

export type Buoyancy = 'sinking' | 'floating' | 'mixed'
export type SizeClass = 'small' | 'medium' | 'large'

export interface StoolLatent {
  bss: number
  buoyancy: Buoyancy
  diameter: SizeClass
  volume: SizeClass
  /** Seconds from the start of the stool part of the visit to the first evacuation. */
  timeToFirstS: number
  activeEvacS: number
  wrapUpS: number
  evacuations: number
  tpWads: number
}

/** Baseline Bristol mix: 3-4 is 70%. */
const BRISTOL_WEIGHTS: ReadonlyArray<readonly [number, number]> = [
  [1, 3],
  [2, 7],
  [3, 30],
  [4, 40],
  [5, 10],
  [6, 7],
  [7, 3],
]

export function drawBristol(r: Rng, loose: boolean): number {
  if (loose) return weighted(r, [[5, 25], [6, 45], [7, 30]] as const)
  return weighted(r, BRISTOL_WEIGHTS)
}

export function drawStool(r: Rng, bss: number, weekend: boolean): StoolLatent {
  const hard = bss <= 2
  const looseT = bss >= 6
  const ttfMedian = hard ? 210 : looseT ? 25 : bss === 5 ? 50 : 70
  const activeMedian = hard ? 280 : looseT ? 50 : bss === 5 ? 90 : 120
  const lingerBoost = weekend ? 1.18 : 1
  const timeToFirstS = Math.round(clamp(lognormal(r, ttfMedian * lingerBoost, 0.45), 8, 900))
  const activeEvacS = Math.round(clamp(lognormal(r, activeMedian, 0.4), 15, 700))
  const wrapUpS = Math.round(clamp(lognormal(r, 70, 0.35), 20, 300))
  // F6: the real account reports more than one evacuation on about 73% of stool visits
  const pSingle = hard ? 0.3 : looseT ? 0.15 : 0.27
  const evacuations = chance(r, pSingle)
    ? 1
    : clamp(2 + Math.round((hard ? 0.6 : looseT ? 1.4 : bss === 5 ? 1.0 : 0.8) * -Math.log(Math.max(r.next(), 1e-9))), 2, 6)
  const wadMean = hard ? 2.2 : bss <= 4 ? 3 : bss === 5 ? 4.2 : bss === 6 ? 6 : 8
  const tpWads = clamp(Math.round(normal(r, wadMean, 1.1)), 1, 15)

  const floatP = looseT ? 0.3 : bss === 5 ? 0.22 : bss <= 2 ? 0.04 : 0.1
  const mixedP = looseT ? 0.25 : 0.16
  const buoyancy = weighted<Buoyancy>(r, [
    ['floating', floatP],
    ['mixed', mixedP],
    ['sinking', 1 - floatP - mixedP],
  ])
  const diameter = weighted<SizeClass>(
    r,
    hard
      ? [['small', 55], ['medium', 40], ['large', 5]]
      : looseT
        ? [['small', 40], ['medium', 50], ['large', 10]]
        : [['small', 12], ['medium', 58], ['large', 30]],
  )
  const volume = weighted<SizeClass>(
    r,
    hard
      ? [['small', 55], ['medium', 40], ['large', 5]]
      : looseT
        ? [['small', 25], ['medium', 45], ['large', 30]]
        : [['small', 15], ['medium', 55], ['large', 30]],
  )
  return { bss, buoyancy, diameter, volume, timeToFirstS, activeEvacS, wrapUpS, evacuations, tpWads }
}

/** 1 poor .. 4 excellent, from total time and form. */
export function habitsScore(totalS: number, bss: number): number {
  let s = totalS <= 360 ? 4 : totalS <= 540 ? 3 : totalS <= 780 ? 2 : 1
  if (bss <= 1 || bss >= 7) s -= 1
  return clamp(s, 1, 4)
}

export function randomUserBss(r: Rng, device: number): number {
  return chance(r, 0.7) ? device : clamp(device + (chance(r, 0.5) ? 1 : -1), 1, 7)
}
