/**
 * Personal volume-corrected peak flow, ADAPTED from Bray et al. 2016 (Int J Urol,
 * doi:10.1111/iju.13099): ordinary least squares of sqrt(Qmax) on sqrt(V) over eligible
 * voids, evaluated at 300 mL. The fit is made on the square-root scale and its fitted value
 * is squared back to mL/s, so it is NOT the arithmetic mean peak flow at 300 mL: it is close
 * to the typical (median) peak, and lower than the mean by about the residual variance of
 * sqrt(Qmax). The band is the 95% confidence interval of the square-root-scale fitted value,
 * with both ends squared (not a prediction interval, and not an interval for the mean in
 * mL/s). FIT_BACK_TRANSFORM_TEXT says this on every value.
 *
 * What is adapted, and why this is not "Bray's method":
 *  - the paper adds an observation at the origin (0, 0) when it estimates the
 *    coefficients; this fit uses measured voids only and leaves the intercept free;
 *  - eligibility (flow available and at least MIN_VALID_VOID_ML) is this project's rule;
 *  - the minimum of MIN_VOIDS_FOR_FIT voids is the figure the project's research notes
 *    (docs/research/research-urine-science.md) take from the paper.
 * For 21 voids of 25 mL/s at 200, 210, ..., 400 mL this fit gives 25 mL/s at 300 mL; the
 * same regression with an origin observation gives about 24.79 mL/s.
 */
import type { MetricValue, QmaxFit } from '../contracts/derived.ts'
import { MIN_VALID_VOID_ML, MIN_VOIDS_FOR_FIT } from '../contracts/models.ts'
import type { EligibleVoid } from './metrics/types.ts'
import { CompensatedSum, tCritical975 } from './stats.ts'
import { none, num } from './values.ts'

export const QMAX_REFERENCE_ML = 300

/**
 * What the fitted peak flow at 300 mL is, carried as the value's `src` so every surface
 * that shows the source names it correctly.
 */
export const FIT_BACK_TRANSFORM_TEXT =
  'square-root-scale fit squared back to mL/s: near the median peak flow, not the mean; band is the 95% confidence interval on the square-root scale, squared'

export type FitOutcome = { fit: QmaxFit; reason?: undefined } | { fit: null; reason: string }

/** How the fit differs from the cited method, for registry descriptions. */
export const FIT_ADAPTATION_TEXT = `free intercept, no origin observation, and a project eligibility cutoff of ${MIN_VALID_VOID_ML} mL`

/**
 * Minimum volume spread for a resolvable slope: the population standard deviation of
 * sqrt(V) must exceed this fraction of its mean (equivalently, the volumes must spread by
 * more than about two parts per million). Below it the slope is the ratio of two rounding
 * errors, so no fit is produced. A guard on the design, not on the data quality.
 */
export const MIN_RELATIVE_SPREAD_SQRT_V = 1e-6

export const REASON_NO_VARIANCE = 'no variance in sqrt(volume): every eligible void has the same volume'

/** '1e-6': the minimum as it is written in reasons, guards and the spec. */
export const MIN_RELATIVE_SPREAD_TEXT = MIN_RELATIVE_SPREAD_SQRT_V.toExponential()

export const REASON_SPREAD_TOO_SMALL = `the volume spread of the eligible voids is too small to resolve a slope (relative spread of sqrt(V) not above ${MIN_RELATIVE_SPREAD_TEXT})`

export const REASON_NON_FINITE = 'fit produced non-finite coefficients'

export const REASON_RESPONSE_NOT_POSITIVE = (volumeMl: number): string =>
  `the fitted sqrt(Qmax) at ${volumeMl} mL is not positive (b1*sqrt(V)+b0 <= 0), so its square would not be a peak flow`

/**
 * When does a residual SD count as zero? Only when it cannot be told apart from rounding.
 * The fitted quantities are sqrt(V) and sqrt(Qmax), each rounded to a double, and a
 * residual is formed from products and differences that are rounded again, so the
 * computed residual of a point that lies exactly on the line is not 0 but noise of the
 * order of epsilon * (|y| + |b1 x| + |b0|), with epsilon = 2^-52 (the spacing of doubles
 * near 1).
 *
 * The sums of the fit are compensated (CompensatedSum) and the residuals are taken about
 * the means, so that noise does not grow with the number of voids: for points generated
 * exactly on a line it stays below one epsilon * m for 21 to 8000 voids at any scale.
 * The floor is RESIDUAL_NOISE_FACTOR * epsilon * m, where m is the largest
 * |sqrt(Qmax)| + |b1 sqrt(V)| + |b0| among the fitted voids: four units of rounding of
 * the terms a residual is made of. It scales with the data (the same fit in other units
 * makes the same decision), and it is a few parts in 10^15 of the response: a fit whose
 * points differ from the line in the 14th significant digit keeps its residual SD and
 * its band. An earlier floor of 1e-9 of max(1, mean response) collapsed fits whose peaks
 * alternated between 25 and 25.00000001 mL/s to a point.
 *
 * At or below the floor the SD is stored as 0: every point lies on the line as far as the
 * arithmetic can tell, the band has no width, and no residual z is produced (dividing a
 * residual by rounding noise would turn noise into large z values).
 */
export const RESIDUAL_NOISE_FACTOR = 4

/** The residual-SD noise floor for a fit whose residual terms reach `magnitude`. */
export function residualNoiseFloor(magnitude: number): number {
  return RESIDUAL_NOISE_FACTOR * Number.EPSILON * magnitude
}

export function fitQmax(points: readonly EligibleVoid[]): FitOutcome {
  const n = points.length
  if (n < MIN_VOIDS_FOR_FIT) {
    return { fit: null, reason: `fewer than ${MIN_VOIDS_FOR_FIT} eligible voids (n=${n})` }
  }
  const sx = new CompensatedSum()
  const sy = new CompensatedSum()
  let minV = Number.POSITIVE_INFINITY
  let maxV = Number.NEGATIVE_INFINITY
  for (const p of points) {
    if (!Number.isFinite(p.volumeMl) || !Number.isFinite(p.qMaxMlS) || p.volumeMl < 0 || p.qMaxMlS < 0) {
      return { fit: null, reason: 'non-finite or negative input among eligible voids' }
    }
    sx.add(Math.sqrt(p.volumeMl))
    sy.add(Math.sqrt(p.qMaxMlS))
    if (p.volumeMl < minV) minV = p.volumeMl
    if (p.volumeMl > maxV) maxV = p.volumeMl
  }
  const mx = sx.value / n
  const my = sy.value / n
  const sxxSum = new CompensatedSum()
  const sxySum = new CompensatedSum()
  for (const p of points) {
    const dx = Math.sqrt(p.volumeMl) - mx
    sxxSum.add(dx * dx)
    sxySum.add(dx * (Math.sqrt(p.qMaxMlS) - my))
  }
  const sxx = sxxSum.value
  const sxy = sxySum.value
  if (minV === maxV) {
    return { fit: null, reason: REASON_NO_VARIANCE }
  }
  // an overflowing sum must not turn into a slope of 0 (finite / Infinity)
  if (![mx, my, sxx, sxy].every(Number.isFinite)) {
    return { fit: null, reason: REASON_NON_FINITE }
  }
  // population SD of sqrt(V) relative to its mean (floored at 1 for tiny volumes)
  if (!(Math.sqrt(sxx / n) > MIN_RELATIVE_SPREAD_SQRT_V * Math.max(1, mx))) {
    return { fit: null, reason: REASON_SPREAD_TOO_SMALL }
  }
  const b1 = sxy / sxx
  const b0 = my - b1 * mx
  if (![b0, b1].every(Number.isFinite)) {
    return { fit: null, reason: REASON_NON_FINITE }
  }
  const sse = new CompensatedSum()
  let magnitude = 0
  for (const p of points) {
    const x = Math.sqrt(p.volumeMl)
    const y = Math.sqrt(p.qMaxMlS)
    // the residual about the means, (y - my) - b1 (x - mx): the same number as
    // y - (b1 x + b0), without the rounding of b0 shifting every residual alike
    const r = y - my - b1 * (x - mx)
    sse.add(r * r)
    const m = Math.abs(y) + Math.abs(b1 * x) + Math.abs(b0)
    if (m > magnitude) magnitude = m
  }
  const df = n - 2
  const rawSd = Math.sqrt(sse.value / df)
  if (!Number.isFinite(rawSd) || !Number.isFinite(magnitude)) {
    return { fit: null, reason: REASON_NON_FINITE }
  }
  const residualSd = rawSd <= residualNoiseFloor(magnitude) ? 0 : rawSd
  const qmaxAt300 = evaluateAt(QMAX_REFERENCE_ML, { n, b0, b1, residualSd, mx, sxx, minV, maxV })
  return {
    fit: { n, b0, b1, residualSd, qmaxAt300, volumeRange: [minV, maxV] },
  }
}

function evaluateAt(
  volumeMl: number,
  f: { n: number; b0: number; b1: number; residualSd: number; mx: number; sxx: number; minV: number; maxV: number },
): MetricValue {
  if (volumeMl < f.minV || volumeMl > f.maxV) {
    return none(
      `${volumeMl} mL is outside the observed volume range (${round1(f.minV)} to ${round1(f.maxV)} mL)`,
    )
  }
  const x0 = Math.sqrt(volumeMl)
  const yHat = f.b1 * x0 + f.b0
  // The model is linear in sqrt(Qmax); a fitted value at or below zero has no meaning as a
  // flow, and squaring it would turn it into a plausible-looking positive number.
  if (!(yHat > 0)) return none(REASON_RESPONSE_NOT_POSITIVE(volumeMl))
  const se = f.residualSd * Math.sqrt(1 / f.n + ((x0 - f.mx) * (x0 - f.mx)) / f.sxx)
  const half = tCritical975(f.n - 2) * se
  const lo = Math.max(0, yHat - half)
  return num(yHat * yHat, 'fit not evaluable', {
    lo: lo * lo,
    hi: (yHat + half) * (yHat + half),
    src: FIT_BACK_TRANSFORM_TEXT,
  })
}

function round1(x: number): number {
  return Math.round(x * 10) / 10
}
