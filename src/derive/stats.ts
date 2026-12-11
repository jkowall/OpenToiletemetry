/** Small, allocation-light statistics helpers. Inputs are assumed finite. */

export function median(values: readonly number[]): number | null {
  if (values.length === 0) return null
  const s = [...values].sort((a, b) => a - b)
  const mid = s.length >> 1
  if (s.length % 2 === 1) return s[mid] as number
  const a = s[mid - 1] as number
  const b = s[mid] as number
  return midpoint(a, b)
}

/** Largest magnitude whose sum with another such value cannot overflow. */
const HALF_MAX = Number.MAX_VALUE / 2

/**
 * The midpoint (a + b) / 2 of two finite numbers, correctly rounded (one rounding, ties to
 * even) and never overflowing:
 *  - when both magnitudes are at most MAX_VALUE / 2 the sum cannot overflow, and
 *    (a + b) / 2 rounds once: the sum is rounded and the halving is exact, or (for a sum
 *    below 2^-1021) the sum is exact and the halving rounds;
 *  - otherwise a / 2 + b / 2 is used: halving the large operand is exact, and the other
 *    half can lose at most half of the smallest double, far below the rounding of a result
 *    that large.
 * The older form a + (b - a) / 2 rounded twice and lost the low bit for opposite signs:
 * it gave 0 for the midpoint of -1 and 1 + 2^-52, which is 2^-53.
 */
export function midpoint(a: number, b: number): number {
  const m = Math.abs(a) <= HALF_MAX && Math.abs(b) <= HALF_MAX ? (a + b) / 2 : a / 2 + b / 2
  return m === 0 ? 0 : m
}

/**
 * Running sum with Neumaier compensation: the rounding error of every addition is kept
 * and added back at the end, so a total of many terms is accurate to about one unit in
 * the last place instead of drifting by one per term. A total that is not representable
 * ends as NaN or Infinity. Used for the sums of the personal fit, so that its rounding
 * noise does not grow with the number of voids. The dataset totals do not use it: they
 * are exact sums rounded once (ExactSum in exact.ts), which also cannot lose a term to a
 * unit conversion.
 */
export class CompensatedSum {
  private sum = 0
  private carry = 0

  add(x: number): void {
    const t = this.sum + x
    this.carry += Math.abs(this.sum) >= Math.abs(x) ? this.sum - t + x : x - t + this.sum
    this.sum = t
  }

  get value(): number {
    return this.sum + this.carry
  }
}

/** Median absolute deviation (unscaled). */
export function mad(values: readonly number[]): number | null {
  const m = median(values)
  if (m === null) return null
  return median(values.map((v) => Math.abs(v - m)))
}

export function mean(values: readonly number[]): number | null {
  if (values.length === 0) return null
  let s = 0
  for (const v of values) s += v
  return s / values.length
}

/** Sample standard deviation (n - 1), null for fewer than 2 values. */
export function sampleSd(values: readonly number[]): number | null {
  const m = mean(values)
  if (m === null || values.length < 2) return null
  let ss = 0
  for (const v of values) ss += (v - m) * (v - m)
  return Math.sqrt(ss / (values.length - 1))
}

/** Shannon entropy in bits of a histogram of counts. */
export function entropyBits(counts: Iterable<number>): number {
  let total = 0
  const list: number[] = []
  for (const c of counts) {
    if (c > 0) {
      list.push(c)
      total += c
    }
  }
  if (total === 0) return 0
  let h = 0
  for (const c of list) {
    const p = c / total
    h -= p * Math.log2(p)
  }
  return h === 0 ? 0 : h
}

/** Two-sided 95% critical value of Student's t, z = 1.959964 (Abramowitz and Stegun 26.7.5). */
export function tCritical975(df: number): number {
  const z = 1.959963984540054
  if (!Number.isFinite(df) || df <= 0) return Number.NaN
  const z2 = z * z
  const z3 = z2 * z
  const z5 = z3 * z2
  const z7 = z5 * z2
  const z9 = z7 * z2
  const g1 = (z3 + z) / 4
  const g2 = (5 * z5 + 16 * z3 + 3 * z) / 96
  const g3 = (3 * z7 + 19 * z5 + 17 * z3 - 15 * z) / 384
  const g4 = (79 * z9 + 776 * z7 + 1482 * z5 - 1920 * z3 - 945 * z) / 92160
  return z + g1 / df + g2 / df ** 2 + g3 / df ** 3 + g4 / df ** 4
}
