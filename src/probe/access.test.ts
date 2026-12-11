import { describe, expect, it } from 'vitest'
import { asDict, isZoneless, jsType, parseTimeMs, parseTimestamp, toNumber } from './access.ts'

describe('parseTimestamp', () => {
  it('reads RFC 3339 UTC timestamps', () => {
    expect(parseTimeMs('2026-11-03T07:15:22Z')).toBe(Date.UTC(2026, 10, 3, 7, 15, 22))
    expect(parseTimestamp('2026-11-03T07:15:22Z')).toMatchObject({ zone: 'Z', hasSeconds: true, fractionDigits: 0 })
  })

  it('applies numeric offsets, with or without a colon', () => {
    const expected = Date.UTC(2026, 10, 3, 12, 15, 22)
    expect(parseTimeMs('2026-11-03T07:15:22-05:00')).toBe(expected)
    expect(parseTimeMs('2026-11-03T07:15:22-0500')).toBe(expected)
    expect(parseTimestamp('2026-11-03T07:15:22-05')?.zone).toBe('offset')
  })

  it('parses a zone-less timestamp for its format only, never as an instant', () => {
    // The format census still sees it, independent of the machine timezone...
    expect(parseTimestamp('2026-11-03T07:15:22')?.ms).toBe(Date.UTC(2026, 10, 3, 7, 15, 22))
    expect(parseTimestamp('2026-11-03T07:15')).toMatchObject({ zone: 'none', hasSeconds: false })
    // ...but the contract makes it unusable, so it has no instant to place or order by.
    expect(parseTimeMs('2026-11-03T07:15:22')).toBeNull()
    expect(parseTimeMs('2026-11-03T07:15')).toBeNull()
    expect(isZoneless('2026-11-03T07:15:22')).toBe(true)
    expect(isZoneless('2026-11-03T07:15:22Z')).toBe(false)
    expect(isZoneless('yesterday')).toBe(false)
  })

  it('keeps sub-millisecond precision so near-equal instants stay distinct', () => {
    const a = parseTimestamp('2026-11-03T07:15:22.123456Z')
    const b = parseTimestamp('2026-11-03T07:15:22.123457Z')
    expect(a?.fractionDigits).toBe(6)
    expect(a?.ms).not.toBe(b?.ms)
    expect(parseTimeMs('2026-11-03T07:15:22.500Z')).toBe(Date.UTC(2026, 10, 3, 7, 15, 22) + 500)
  })

  it('returns null for anything that is not a timestamp', () => {
    for (const bad of ['', 'yesterday', '2026-11-03', '1762154122', 1762154122, null, undefined, {}, '2026-13-45T99:99:99Z']) {
      expect(parseTimeMs(bad)).toBeNull()
    }
  })
})

describe('toNumber', () => {
  it('accepts finite numbers and decimal strings', () => {
    expect(toNumber(45.5)).toBe(45.5)
    expect(toNumber(' 45.5 ')).toBe(45.5)
    expect(toNumber('2')).toBe(2)
    expect(toNumber('1e3')).toBe(1000)
  })

  it('rejects empty strings, text, non-finite values and other types', () => {
    for (const bad of ['', ' ', 'medium', '12 mL', '1e999', Number.NaN, Number.POSITIVE_INFINITY, null, undefined, true, [1]]) {
      expect(toNumber(bad)).toBeNull()
    }
  })
})

describe('type helpers', () => {
  it('tells null, arrays and absent values apart', () => {
    expect(jsType(null)).toBe('null')
    expect(jsType([])).toBe('array')
    expect(jsType(undefined)).toBe('absent')
    expect(jsType('x')).toBe('string')
  })

  it('treats only plain objects as dictionaries', () => {
    expect(asDict({ a: 1 })).toEqual({ a: 1 })
    expect(asDict([1])).toBeNull()
    expect(asDict(null)).toBeNull()
    expect(asDict('x')).toBeNull()
  })
})
