/**
 * Exact arithmetic on doubles, for the few places where a rounded intermediate could
 * change a reported number: totals that are converted to another unit, and differences of
 * timestamps that carry more digits than a double holds.
 *
 * Every finite double is an integer multiple of 2^-1074, so a sum of doubles is an exact
 * BigInt in that unit. A total is then divided by its unit factor and rounded ONCE, to the
 * nearest double (ties to even). No intermediate can overflow, underflow or lose a term.
 */

const F64 = new Float64Array(1)
const U64 = new BigUint64Array(F64.buffer)

/** Exponent of the smallest positive double: every finite double is k * 2^MIN_EXP2. */
export const MIN_EXP2 = -1074

/** A finite double as an exact integer count of 2^-1074. */
export function toScaledBig(x: number): bigint {
  F64[0] = x
  const bits = U64[0] as bigint
  const expField = Number((bits >> 52n) & 0x7ffn)
  const frac = bits & 0xfffffffffffffn
  // normal: (2^52 + frac) * 2^(expField - 1075); subnormal: frac * 2^-1074
  const v = expField === 0 ? frac : (frac | 0x10000000000000n) << BigInt(expField - 1)
  return bits >> 63n === 0n ? v : -v
}

function bitLength(n: bigint): number {
  return n === 0n ? 0 : n.toString(2).length
}

/**
 * The double nearest to (num / den) * 2^exp2, ties to even. den must not be 0. A value
 * beyond the largest double is +/-Infinity; a nonzero value below half the smallest
 * positive double is 0 (the caller decides whether that underflow is acceptable).
 */
export function ratioToNumber(num: bigint, den: bigint, exp2 = 0): number {
  if (den === 0n) return Number.NaN
  if (num === 0n) return 0
  const negative = num < 0n !== den < 0n
  let n = num < 0n ? -num : num
  const d = den < 0n ? -den : den
  // scale the numerator so the integer quotient carries at least 55 significant bits
  let e = exp2
  const k = 55 + bitLength(d) - bitLength(n)
  if (k > 0) {
    n <<= BigInt(k)
    e -= k
  }
  const q = n / d
  const sticky = n % d !== 0n
  // the value is (q + fraction) * 2^e; keep 53 bits, or fewer in the subnormal range
  const ulpExp = Math.max(e + bitLength(q) - 53, MIN_EXP2)
  const drop = BigInt(ulpExp - e)
  let m = q >> drop
  const rest = q & ((1n << drop) - 1n)
  const half = 1n << (drop - 1n)
  if (rest > half || (rest === half && (sticky || (m & 1n) === 1n))) m += 1n
  if (m === 0n) return 0
  // m <= 2^53 is exact as a double; the product is exact or overflows to Infinity
  const out = ulpExp > 1023 ? Number.POSITIVE_INFINITY : Number(m) * 2 ** ulpExp
  return negative ? -out : out
}

/**
 * Exact running sum of doubles. `dividedBy(c)` is the correctly rounded value of
 * (sum of the terms) / c: the terms are added exactly and the unit conversion and the
 * rounding happen once, at the end. A sum of 1e308 + 1e308 mL is 2e305 L (no intermediate
 * overflow) and ten terms of 1e-321 mL are 1e-323 L (no term is lost to underflow).
 * A non-finite term makes every result NaN, which the value constructors turn into null.
 */
export class ExactSum {
  private total = 0n
  private nonFinite = false

  add(x: number): void {
    if (!Number.isFinite(x)) this.nonFinite = true
    else if (x !== 0) this.total += toScaledBig(x)
  }

  /** true when the exact sum is not zero, whatever it rounds to */
  get isNonZero(): boolean {
    return this.total !== 0n
  }

  /** (sum of the terms) / divisor, rounded once. `divisor` must be a positive safe integer. */
  dividedBy(divisor: number): number {
    if (this.nonFinite || !Number.isSafeInteger(divisor) || divisor <= 0) return Number.NaN
    return ratioToNumber(this.total, BigInt(divisor), MIN_EXP2)
  }

  /** The sum of the terms, rounded once. */
  get value(): number {
    return this.dividedBy(1)
  }
}

/** Reason for a total whose exact value is not zero but is below the smallest double. */
export const TOTAL_UNDERFLOW_REASON =
  'the total is too small to represent (a nonzero total that converts to zero)'
