import { describe, expect, it } from 'vitest'
import { byCountDesc, formatRatio, magnitude, numbersAgree, pct, quantile, quartiles, share } from './stats.ts'

describe('quantiles', () => {
  it('interpolates linearly between order statistics', () => {
    expect(quantile([1, 2, 3, 4], 0.5)).toBe(2.5)
    expect(quantile([1, 2, 3, 4], 0.25)).toBe(1.75)
    expect(quantile([10], 0.75)).toBe(10)
    expect(quantile([], 0.5)).toBeNull()
  })

  it('sorts its input and ignores non-finite values', () => {
    expect(quartiles([4, 1, Number.NaN, 3, 2])).toEqual({ n: 4, q1: 1.75, median: 2.5, q3: 3.25 })
    expect(quartiles([])).toBeNull()
    expect(quartiles([Number.POSITIVE_INFINITY])).toBeNull()
  })
})

describe('percentages', () => {
  it('formats one decimal and keeps the counts', () => {
    expect(pct(4, 6)).toBe('66.7%')
    expect(share(4, 6)).toBe('66.7% (4/6)')
  })

  it('withholds a share over fewer than 5 and prints only the denominator', () => {
    expect(pct(1, 1)).toBe('n < 5: not shown')
    expect(share(1, 1)).toBe('n < 5: not shown (of 1)')
    expect(share(2, 4)).toBe('n < 5: not shown (of 4)')
    expect(share(5, 5)).toBe('100.0% (5/5)')
  })

  it('says n/a instead of dividing by zero', () => {
    expect(pct(0, 0)).toBe('n/a')
    expect(share(0, 0)).toBe('n/a (0/0)')
  })
})

describe('magnitude buckets', () => {
  it('puts a value in the half-open power-of-ten bucket that holds it', () => {
    expect(magnitude(287.53).label).toBe('1e2 to 1e3')
    expect(magnitude(100).label).toBe('1e2 to 1e3')
    expect(magnitude(99.999).label).toBe('1e1 to 1e2')
    expect(magnitude(1000).label).toBe('1e3 to 1e4')
    expect(magnitude(7).label).toBe('1e0 to 1e1')
    expect(magnitude(0.05).label).toBe('1e-2 to 1e-1')
    expect(magnitude(20_500_000).label).toBe('1e7 to 1e8')
  })

  it('handles zero, negatives and non-finite values', () => {
    expect(magnitude(0).label).toBe('zero')
    expect(magnitude(-42).label).toBe('negative 1e1 to 1e2')
    expect(magnitude(Number.NaN).label).toBe('not finite')
  })

  it('orders buckets numerically', () => {
    const values = [5000, -3, 0, 0.2, -700, 12]
    const sorted = values.map((v) => ({ v, order: magnitude(v).order })).sort((a, b) => a.order - b.order)
    expect(sorted.map((x) => x.v)).toEqual([-700, -3, 0, 0.2, 12, 5000])
  })
})

describe('formatRatio', () => {
  it('rounds ordinary ratios to 2 decimals', () => {
    expect(formatRatio(1.0583)).toBe('1.06')
    expect(formatRatio(0)).toBe('0.00')
  })

  it('reports a bucket when the ratio points at a unit mismatch', () => {
    expect(formatRatio(1_130_000)).toBe('within 1e6 to 1e7')
    expect(formatRatio(0.0000011)).toBe('within 1e-6 to 1e-5')
  })
})

describe('numbersAgree', () => {
  it('tolerates decimal-string rounding but not real differences', () => {
    expect(numbersAgree(0.1 + 0.2, 0.3)).toBe(true)
    expect(numbersAgree(412, 410)).toBe(false)
  })
})

describe('byCountDesc', () => {
  it('breaks ties by key so the output is stable', () => {
    expect(byCountDesc(new Map([['b', 1], ['a', 1], ['c', 5]]))).toEqual([['c', 5], ['a', 1], ['b', 1]])
  })
})
