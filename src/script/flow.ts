/**
 * Reconstructed urine flow curve.
 *
 * The API gives three numbers per void: volume V, average flow Qavg and peak flow Qmax.
 * That fixes the flow time T = V / Qavg and the shape factor S = Qavg / Qmax, but not
 * where the peak sits or what the curve looks like. This module draws ONE plausible
 * curve that honours all three numbers, plus an envelope over the unknown peak position.
 * The result is always 'modeled', whatever the provenance of its inputs.
 *
 * Shape: a scaled beta on s = t / T with its maximum at s = p,
 *
 *   Q(s) = Qmax * (s / p)^(k p) * ((1 - s) / (1 - p))^(k (1 - p)),   k >= 0.
 *
 * k = 0 is a box (mean / peak = 1); larger k is more peaked (mean / peak -> 0), and the
 * mean falls monotonically with k, so k is found by bisection.
 *
 * Both the mean and the peak are taken ON THE OUTPUT GRID (trapezoid rule over the
 * samples, largest sample). The solvers sample the curve by linear interpolation between
 * these very points, so solving on the same grid makes the piecewise-linear curve itself
 * (not an idealised continuous one) carry the right volume and the right peak, also when
 * the peak position falls between two samples.
 *
 * What the family cannot do is said out loud, never hidden: a sampled curve with zero
 * end points cannot be a perfect box, and cannot be narrower than a sample. Outside the
 * supported range of shape factors (SHAPE_FACTOR_RANGE on an ordinary grid,
 * FINE_SHAPE_FACTOR_RANGE on a fine one) the curve keeps the volume and the average and
 * misses the peak; FlowCurve.peakMlS reports the peak actually drawn so the caller can
 * label it.
 */
import type { CurvePoint } from '../contracts/script.ts'
import { FLOW_PEAK_POSITION } from '../contracts/models.ts'
import { CURVE_SAMPLES } from './constants.ts'

/**
 * Shape factors S = Qavg / Qmax the family reproduces exactly (volume, average AND peak)
 * on every grid of at least 41 samples, which covers the script curves (81 samples, 41
 * per lobe) and the charts. Outside it S is clamped to the nearer end before solving:
 * below, the drawn peak is lower than Qmax; above, a little higher.
 */
export const SHAPE_FACTOR_RANGE = { lo: 0.05, hi: 0.975 } as const

/**
 * Shape factors a FINE grid (at least FINE_SAMPLES_MIN samples) reproduces: down to a
 * peak 80 times the average, and up to a perfect box, whose peak a sampled curve with
 * zero end points overshoots by at most 1 / (samples - 2), i.e. well inside
 * PEAK_MATCH_TOLERANCE. The compiler switches to such a grid for the rare void whose
 * shape factor lies outside SHAPE_FACTOR_RANGE (see curveGridFor), so a measured peak is
 * honoured whenever average and peak are consistent at all.
 */
export const FINE_SHAPE_FACTOR_RANGE = { lo: 0.0125, hi: 1 } as const
export const FINE_SAMPLES_MIN = 161

/** Relative difference below which a drawn peak counts as equal to the measured one. */
export const PEAK_MATCH_TOLERANCE = 0.01

/** Number of peak positions sampled across FLOW_PEAK_POSITION.lo..hi for the envelope. */
export const ENVELOPE_POSITIONS = 7

const MIN_SAMPLES = 3
const MAX_SAMPLES = 4097
const MIN_PEAK_POSITION = 0.02
const MAX_PEAK_POSITION = 0.98

export interface FlowCurveInput {
  volumeMl: number
  qAvgMlS: number
  qMaxMlS: number
  /** relative position of the peak within the flow time, 0..1 */
  peakPosition: number
  /** number of points including both zero endpoints; default CURVE_SAMPLES */
  samples?: number
  /**
   * Range S = Qavg / Qmax is clamped into before solving; default SHAPE_FACTOR_RANGE.
   * Pass FINE_SHAPE_FACTOR_RANGE only together with at least FINE_SAMPLES_MIN samples
   * (curveGridFor does both).
   */
  shapeRange?: { lo: number; hi: number }
}

/**
 * The grid a curve with shape factor S = Qavg / Qmax should be drawn on so that its peak
 * is honoured: the ordinary one inside SHAPE_FACTOR_RANGE, a fine one (four times the
 * samples, FINE_SHAPE_FACTOR_RANGE) outside it.
 */
export function curveGridFor(
  qAvgMlS: number,
  qMaxMlS: number,
  samples: number,
): { samples: number; shapeRange: { lo: number; hi: number } } {
  const shape = qAvgMlS / qMaxMlS
  if (!(shape < SHAPE_FACTOR_RANGE.lo || shape > SHAPE_FACTOR_RANGE.hi)) {
    return { samples, shapeRange: SHAPE_FACTOR_RANGE }
  }
  return { samples: Math.max(FINE_SAMPLES_MIN, 4 * (samples - 1) + 1), shapeRange: FINE_SHAPE_FACTOR_RANGE }
}

export type FlowEnvelopeInput = Omit<FlowCurveInput, 'peakPosition'>

export interface FlowCurve {
  /** T = V / Qavg */
  durationS: number
  /** t from 0 to durationS; first and last q are 0 */
  points: CurvePoint[]
  /**
   * Largest q among the points, mL/s: the peak actually drawn. Equals the input Qmax
   * whenever Qavg / Qmax lies inside SHAPE_FACTOR_RANGE (and the grid has at least 41
   * samples); 0 for an empty curve.
   */
  peakMlS: number
}

/** True when a drawn peak reproduces the wanted peak flow within PEAK_MATCH_TOLERANCE. */
export function peakMatches(drawnMlS: number, wantedMlS: number): boolean {
  return (
    Number.isFinite(drawnMlS) &&
    Number.isFinite(wantedMlS) &&
    wantedMlS > 0 &&
    Math.abs(drawnMlS - wantedMlS) <= PEAK_MATCH_TOLERANCE * wantedMlS
  )
}

function clamp(x: number, lo: number, hi: number): number {
  return x < lo ? lo : x > hi ? hi : x
}

function isPositive(x: number): boolean {
  return Number.isFinite(x) && x > 0
}

function sampleCount(samples: number | undefined): number {
  if (samples === undefined || !Number.isFinite(samples)) return CURVE_SAMPLES
  return clamp(Math.floor(samples), MIN_SAMPLES, MAX_SAMPLES)
}

/**
 * ln of the unit shape at k = 1 for the interior grid points s_i = i / (n - 1),
 * i = 1..n-2, shifted so that its largest value is exactly 0. The shift normalises the
 * shape by its largest SAMPLE for every k, so the largest point of the curve is the peak
 * the caller asked for even when the peak position lies between two samples. The
 * endpoints (where the shape is 0 for every k > 0) are left out and written as explicit
 * zeros by the caller.
 */
function interiorLogShape(n: number, p: number): number[] {
  const out: number[] = []
  let top = -Infinity
  for (let i = 1; i < n - 1; i++) {
    const s = i / (n - 1)
    const g = p * Math.log(s / p) + (1 - p) * Math.log((1 - s) / (1 - p))
    out.push(g)
    if (g > top) top = g
  }
  return out.map((g) => g - top)
}

/**
 * Trapezoid mean over [0, 1] of the unit shape with zero endpoints, on n uniform points.
 * The shape's largest sample is 1, so this is also mean / peak of the sampled curve.
 */
function unitMean(logShape: readonly number[], k: number): number {
  let sum = 0
  for (const g of logShape) sum += Math.exp(k * g)
  return sum / (logShape.length + 1)
}

/**
 * Smallest-error k >= 0 with unitMean(k) = target. unitMean decreases in k. When even
 * the box (k = 0) cannot reach the target on this grid (very coarse sampling), 0 is
 * returned and the caller's rescale absorbs the difference.
 */
function solveExponent(logShape: readonly number[], target: number): number {
  if (unitMean(logShape, 0) <= target) return 0
  let lo = 0
  let hi = 1
  while (unitMean(logShape, hi) > target && hi < 1e9) hi *= 2
  for (let i = 0; i < 100 && hi - lo > 1e-13 * hi; i++) {
    const mid = 0.5 * (lo + hi)
    if (unitMean(logShape, mid) > target) lo = mid
    else hi = mid
  }
  return 0.5 * (lo + hi)
}

/**
 * Reconstruct a flow curve from volume, average flow, peak flow and a peak position.
 *
 * Guarantees for valid input (all three quantities finite and > 0):
 *  - durationS = V / Qavg, points run from t = 0 to t = durationS, uniformly spaced;
 *  - the first and last points have q = 0 and every q is >= 0;
 *  - the trapezoid integral of the points equals V (to rounding);
 *  - the largest point (peakMlS) is Qavg / S' where S' is S = Qavg / Qmax clamped into
 *    SHAPE_FACTOR_RANGE (or input.shapeRange), so it equals Qmax exactly whenever S is
 *    inside that range and the grid has at least 41 samples, wherever the peak position
 *    falls. A box (S' above (samples - 2) / (samples - 1)) is drawn as the boxiest curve
 *    the grid allows, with a peak slightly above Qmax.
 *
 * Input it cannot use (non-positive or non-finite values, or values so extreme that the
 * flow time or the peak is not a finite number) returns an empty curve with durationS 0;
 * it never throws and never returns a non-finite sample.
 */
export function reconstructFlowCurve(input: FlowCurveInput): FlowCurve {
  const empty: FlowCurve = { durationS: 0, points: [], peakMlS: 0 }
  const { volumeMl, qAvgMlS, qMaxMlS } = input
  if (!isPositive(volumeMl) || !isPositive(qAvgMlS) || !isPositive(qMaxMlS)) return empty
  const n = sampleCount(input.samples)
  const p = Number.isFinite(input.peakPosition)
    ? clamp(input.peakPosition, MIN_PEAK_POSITION, MAX_PEAK_POSITION)
    : FLOW_PEAK_POSITION.mid
  const durationS = volumeMl / qAvgMlS
  if (!isPositive(durationS)) return empty
  const range = input.shapeRange ?? SHAPE_FACTOR_RANGE
  const rangeLo = range.lo > 0 && range.lo <= 1 ? range.lo : SHAPE_FACTOR_RANGE.lo
  const rangeHi = range.hi >= rangeLo && range.hi <= 1 ? range.hi : SHAPE_FACTOR_RANGE.hi
  const shapeFactor = clamp(qAvgMlS / qMaxMlS, rangeLo, Math.max(rangeLo, rangeHi))

  const logShape = interiorLogShape(n, p)
  const k = solveExponent(logShape, shapeFactor)
  const mean = unitMean(logShape, k)
  // The trapezoid integral of the points is T * peak * mean, so this peak pins it to V.
  // mean equals S' to solver precision (unless the grid was too coarse to reach it),
  // which makes the peak Qavg / S'.
  const peak = qAvgMlS / (mean > 0 ? mean : shapeFactor)
  if (!isPositive(peak)) return empty

  const points: CurvePoint[] = [{ t: 0, q: 0 }]
  let top = 0
  for (let i = 1; i < n - 1; i++) {
    const q = peak * Math.exp(k * logShape[i - 1]!)
    if (q > top) top = q
    // durationS * (i / (n - 1)), not (durationS * i) / (n - 1): the product cannot overflow
    points.push({ t: durationS * (i / (n - 1)), q })
  }
  points.push({ t: durationS, q: 0 })
  return { durationS, points, peakMlS: top }
}

/**
 * The peak positions the envelope is taken over: ENVELOPE_POSITIONS values evenly
 * spanning FLOW_PEAK_POSITION.lo..hi, plus FLOW_PEAK_POSITION.mid itself so the envelope
 * always brackets the central curve exactly.
 */
export function envelopePeakPositions(): number[] {
  const { lo, mid, hi } = FLOW_PEAK_POSITION
  const positions: number[] = []
  for (let j = 0; j < ENVELOPE_POSITIONS; j++) {
    positions.push(lo + ((hi - lo) * j) / (ENVELOPE_POSITIONS - 1))
  }
  positions[ENVELOPE_POSITIONS - 1] = hi
  if (!positions.includes(mid)) positions.push(mid)
  return positions.sort((a, b) => a - b)
}

/**
 * Pointwise minimum and maximum of the reconstructed curve over the unknown peak
 * position, sampled at the same t as reconstructFlowCurve with the same `samples`.
 * Neither bound is itself a flow curve: they do not integrate to V.
 */
export function flowEnvelope(input: FlowEnvelopeInput): { lo: CurvePoint[]; hi: CurvePoint[] } {
  const curves = envelopePeakPositions().map(
    (peakPosition) => reconstructFlowCurve({ ...input, peakPosition }).points,
  )
  const first = curves[0]
  if (first === undefined || first.length === 0) return { lo: [], hi: [] }
  const lo: CurvePoint[] = []
  const hi: CurvePoint[] = []
  for (let i = 0; i < first.length; i++) {
    const t = first[i]!.t
    let min = Infinity
    let max = 0
    for (const curve of curves) {
      const q = curve[i]!.q
      if (q < min) min = q
      if (q > max) max = q
    }
    lo.push({ t, q: min })
    hi.push({ t, q: max })
  }
  return { lo, hi }
}

/** Trapezoid integral of a piecewise-linear curve, mL. */
export function integrateCurve(curve: readonly CurvePoint[]): number {
  let sum = 0
  for (let i = 1; i < curve.length; i++) {
    const a = curve[i - 1]!
    const b = curve[i]!
    sum += 0.5 * (a.q + b.q) * (b.t - a.t)
  }
  return sum
}
