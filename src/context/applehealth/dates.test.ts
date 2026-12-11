import { describe, expect, it } from 'vitest'
import { localMidnightMs, parseAppleDate, toRfc3339 } from './dates.ts'

describe('parseAppleDate', () => {
  it('converts negative offsets to UTC', () => {
    const d = parseAppleDate('2024-03-09 23:15:42 -0500')
    expect(d?.iso).toBe('2024-03-10T04:15:42Z')
    expect(d?.localDay).toBe('2024-03-09')
    expect(d?.offsetMin).toBe(-300)
  })

  it('converts positive and half-hour offsets', () => {
    expect(parseAppleDate('2024-01-01 00:30:00 +0530')?.iso).toBe('2023-12-31T19:00:00Z')
    expect(parseAppleDate('2024-06-15 09:00:00 +0200')?.iso).toBe('2024-06-15T07:00:00Z')
    expect(parseAppleDate('2024-06-15 09:00:00 +0000')?.iso).toBe('2024-06-15T09:00:00Z')
  })

  it('handles year, month and leap-day rollovers', () => {
    expect(parseAppleDate('2023-12-31 22:00:00 -0300')?.iso).toBe('2024-01-01T01:00:00Z')
    expect(parseAppleDate('2024-02-29 12:00:00 +0000')?.iso).toBe('2024-02-29T12:00:00Z')
  })

  it('rejects malformed or impossible input', () => {
    for (const bad of [undefined, '', 'yesterday', '2024-03-09T23:15:42Z', '2023-02-29 10:00:00 +0000', '2024-13-01 00:00:00 +0000', '2024-01-01 24:00:00 +0000', '2024-01-01 00:00:00 +9999']) {
      expect(parseAppleDate(bad)).toBeNull()
    }
  })
})

describe('helpers', () => {
  it('formats without milliseconds', () => {
    expect(toRfc3339(0)).toBe('1970-01-01T00:00:00Z')
  })
  it('computes local midnight in UTC', () => {
    expect(toRfc3339(localMidnightMs('2024-03-09', -300))).toBe('2024-03-09T05:00:00Z')
    expect(toRfc3339(localMidnightMs('2024-03-09', 120))).toBe('2024-03-08T22:00:00Z')
  })
})
