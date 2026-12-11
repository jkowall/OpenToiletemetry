/**
 * Personal volume-corrected peak flow (Bray 2016 form): sqrt(Qmax) = b1 * sqrt(V) + b0.
 * Pure helpers for drawing the fit curve and for producing the demo sample's own fit.
 */
import type { QmaxFit } from '../../contracts/derived.ts'

type FitCoefficients = Pick<QmaxFit, 'b0' | 'b1'>

/**
 * Fitted mean peak flow (mL/s) at volume `v` mL. Volume is clamped at 0, and so is the
 * linear predictor on the square-root scale: a negative sqrt(Qmax) has no meaning, and
 * squaring it would draw a spurious rising arm at small volumes.
 */
export function qmaxAt(fit: FitCoefficients, v: number): number {
  const root = Math.max(0, fit.b1 * Math.sqrt(Math.max(0, v)) + fit.b0)
  return root * root
}

/**
 * The volume span over which the fit curve may be drawn: the fit's own observed volume
 * range, intersected with [lo, hi] when given. Null when the range is unusable. Drawing
 * outside the observed range would be extrapolation, which the dataset does not support.
 */
export function fitDrawRange(fit: Pick<QmaxFit, 'volumeRange'>, lo = 0, hi = Number.POSITIVE_INFINITY): [number, number] | null {
  const r = Array.isArray(fit.volumeRange) ? fit.volumeRange : null
  const a = r ? Math.max(lo, Number(r[0])) : Number.NaN
  const b = r ? Math.min(hi, Number(r[1])) : Number.NaN
  return Number.isFinite(a) && Number.isFinite(b) && b > a ? [a, b] : null
}

/**
 * Fitted mean peak flow (mL/s) at volume `v`, or null where the fitted response is not
 * available: derive's guard (src/derive/fit.ts, REASON_RESPONSE_NOT_POSITIVE) rejects a
 * square-root predictor that is not positive, so the chart must leave a gap there, never
 * draw a zero as if it were a fitted peak flow.
 */
export function fittedQmaxAt(fit: FitCoefficients, v: number): number | null {
  const root = fit.b1 * Math.sqrt(Math.max(0, v)) + fit.b0
  return Number.isFinite(root) && root > 0 ? root * root : null
}

export interface CurvePoint {
  v: number
  /** null where the fitted response is not positive: drawn as a gap */
  q: number | null
}

/** Evenly spaced curve over [vMin, vMax]. steps >= 2. Unavailable points have q null (a gap). */
export function qmaxCurve(fit: FitCoefficients, vMin: number, vMax: number, steps = 48): CurvePoint[] {
  const n = Math.max(2, Math.floor(steps))
  const out: CurvePoint[] = []
  for (let i = 0; i < n; i++) {
    const v = vMin + ((vMax - vMin) * i) / (n - 1)
    out.push({ v, q: fittedQmaxAt(fit, v) })
  }
  return out
}

export interface BandPoint {
  v: number
  /** null (with hi) where the fitted response itself is not positive: drawn as a gap */
  lo: number | null
  hi: number | null
}

/**
 * Spread of single voids around the fit: +/- k residual SDs on the sqrt scale, squared back.
 * This is a descriptive spread, not the confidence band of the fitted mean.
 */
export function residualBand(
  fit: FitCoefficients & Pick<QmaxFit, 'residualSd'>,
  vMin: number,
  vMax: number,
  k = 1.96,
  steps = 48,
): BandPoint[] {
  const n = Math.max(2, Math.floor(steps))
  const out: BandPoint[] = []
  for (let i = 0; i < n; i++) {
    const v = vMin + ((vMax - vMin) * i) / (n - 1)
    const mid = fit.b1 * Math.sqrt(Math.max(0, v)) + fit.b0
    if (!(Number.isFinite(mid) && mid > 0)) {
      out.push({ v, lo: null, hi: null })
      continue
    }
    const lo = Math.max(0, mid - k * fit.residualSd)
    const hi = Math.max(0, mid + k * fit.residualSd)
    out.push({ v, lo: lo * lo, hi: hi * hi })
  }
  return out
}

export interface Ols {
  n: number
  b0: number
  b1: number
  residualSd: number
  meanX: number
  sxx: number
}

/** Ordinary least squares y = b0 + b1 x. Null with fewer than 3 points or zero variance in x. */
export function ols(xs: readonly number[], ys: readonly number[]): Ols | null {
  const n = Math.min(xs.length, ys.length)
  if (n < 3) return null
  let sx = 0
  let sy = 0
  for (let i = 0; i < n; i++) {
    sx += xs[i] as number
    sy += ys[i] as number
  }
  const mx = sx / n
  const my = sy / n
  let sxx = 0
  let sxy = 0
  for (let i = 0; i < n; i++) {
    const dx = (xs[i] as number) - mx
    sxx += dx * dx
    sxy += dx * ((ys[i] as number) - my)
  }
  if (!(sxx > 0)) return null
  const b1 = sxy / sxx
  const b0 = my - b1 * mx
  let rss = 0
  for (let i = 0; i < n; i++) {
    const r = (ys[i] as number) - (b0 + b1 * (xs[i] as number))
    rss += r * r
  }
  return { n, b0, b1, residualSd: Math.sqrt(rss / (n - 2)), meanX: mx, sxx }
}

/** Half-width of the confidence interval of the fitted mean at x (t defaults to the large-n 1.96). */
export function meanCiHalfWidth(fit: Ols, x: number, t = 1.96): number {
  const se = fit.residualSd * Math.sqrt(1 / fit.n + ((x - fit.meanX) * (x - fit.meanX)) / fit.sxx)
  return t * se
}
