/**
 * Constructors for MetricValue. Every value in derived.json goes through these, which is
 * how the honesty rules are enforced in one place:
 *  - a null value always carries a reason;
 *  - a number is always finite (NaN and Infinity become null with a reason);
 *  - lo and hi always come as a finite pair with lo <= hi.
 */
import type { MetricKind, MetricValue } from '../contracts/derived.ts'

export interface ValueExtras {
  lo?: number
  hi?: number
  kind?: MetricKind
  src?: string
}

/** An unavailable value. */
export function none(reason: string): MetricValue {
  return { v: null, reason }
}

function withExtras(out: MetricValue, extras: ValueExtras): MetricValue {
  if (extras.lo !== undefined || extras.hi !== undefined) {
    const { lo, hi } = extras
    if (lo === undefined || hi === undefined || !Number.isFinite(lo) || !Number.isFinite(hi)) {
      return none('the range band could not be computed')
    }
    out.lo = Math.min(lo, hi)
    out.hi = Math.max(lo, hi)
  }
  if (extras.kind !== undefined) out.kind = extras.kind
  if (extras.src !== undefined) out.src = extras.src
  return out
}

/** A numeric value, or null with `missingReason` when v is null/undefined. */
export function num(
  v: number | null | undefined,
  missingReason: string,
  extras: ValueExtras = {},
): MetricValue {
  if (v === null || v === undefined) return none(missingReason)
  if (!Number.isFinite(v)) return none('the computation produced a non-finite number')
  return withExtras({ v: v === 0 ? 0 : v }, extras)
}

/** A category value, or null with `missingReason`. */
export function cls(
  v: string | null | undefined,
  missingReason: string,
  extras: ValueExtras = {},
): MetricValue {
  if (v === null || v === undefined || v === '') return none(missingReason)
  return withExtras({ v }, extras)
}

/** A sourced fact as produced by normalisation. */
export interface Fact<T> {
  value: T | null
  /** which input produced the value */
  src?: string
  /** why the value is null */
  reason?: string
  /** true when the value is null because the input does not exist at all (not because it is invalid) */
  absent?: boolean
}

export function fact<T>(value: T, src?: string): Fact<T> {
  return src === undefined ? { value } : { value, src }
}

export function missing<T>(reason: string): Fact<T> {
  return { value: null, reason }
}

/** A fact that is null because its input is not there at all. */
export function absent<T>(reason: string): Fact<T> {
  return { value: null, reason, absent: true }
}

/** Turn a numeric fact into a MetricValue, carrying its src. */
export function fromNumberFact(f: Fact<number>, extras: ValueExtras = {}): MetricValue {
  const src = extras.src ?? f.src
  return num(f.value, f.reason ?? 'input not present', src === undefined ? extras : { ...extras, src })
}

/** Turn a category fact into a MetricValue, carrying its src. */
export function fromClassFact(f: Fact<string>, extras: ValueExtras = {}): MetricValue {
  const src = extras.src ?? f.src
  return cls(f.value, f.reason ?? 'input not present', src === undefined ? extras : { ...extras, src })
}

/** Numeric value of a MetricValue, or null. */
export function numberOf(mv: MetricValue | undefined): number | null {
  return mv !== undefined && typeof mv.v === 'number' && Number.isFinite(mv.v) ? mv.v : null
}
