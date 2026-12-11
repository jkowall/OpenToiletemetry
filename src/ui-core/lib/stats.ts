/** Small numeric helpers shared by data shaping. */

/** Median of the finite numbers in `xs`; null when there are none. */
export function median(xs: readonly (number | null | undefined)[]): number | null {
  const v = xs.filter((x): x is number => typeof x === 'number' && Number.isFinite(x)).sort((a, b) => a - b)
  if (v.length === 0) return null
  const mid = Math.floor(v.length / 2)
  return v.length % 2 === 1 ? (v[mid] as number) : ((v[mid - 1] as number) + (v[mid] as number)) / 2
}

export interface Bin {
  x0: number
  x1: number
  count: number
}

/**
 * Equal-width histogram over [min, max]. Values outside are ignored; max falls in the last bin.
 */
export function histogram(values: readonly number[], min: number, max: number, bins: number): Bin[] {
  const n = Math.max(1, Math.floor(bins))
  const width = (max - min) / n
  const out: Bin[] = Array.from({ length: n }, (_, i) => ({ x0: min + i * width, x1: min + (i + 1) * width, count: 0 }))
  if (!(width > 0)) return out
  for (const v of values) {
    if (!Number.isFinite(v) || v < min || v > max) continue
    const i = Math.min(n - 1, Math.floor((v - min) / width))
    ;(out[i] as Bin).count++
  }
  return out
}
