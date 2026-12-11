import { describe, expect, it } from 'vitest'
import { histogram, median } from './stats.ts'

describe('median', () => {
  it('handles odd, even and empty input', () => {
    expect(median([3, 1, 2])).toBe(2)
    expect(median([4, 1, 2, 3])).toBe(2.5)
    expect(median([])).toBeNull()
  })
  it('ignores null and non-finite values', () => {
    expect(median([null, 5, undefined, Number.NaN, 7])).toBe(6)
  })
})

describe('histogram', () => {
  it('counts into equal-width bins with the max in the last bin', () => {
    const h = histogram([0, 0.1, 0.5, 0.99, 1], 0, 1, 4)
    expect(h.map((b) => b.count)).toEqual([2, 0, 1, 2])
  })
  it('ignores values outside the range and non-finite values', () => {
    const h = histogram([-1, 2, Number.NaN, 0.5], 0, 1, 2)
    expect(h.map((b) => b.count)).toEqual([0, 1])
  })
  it('survives a degenerate range', () => {
    expect(histogram([1], 1, 1, 3).every((b) => b.count === 0)).toBe(true)
  })
})
