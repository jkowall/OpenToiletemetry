import { describe, expect, it } from 'vitest'
import {
  asBristol,
  compareInstants,
  habitCount,
  instantDiffMs,
  normaliseHex,
  parseBuoyancy,
  parseCount,
  parseDecimal,
  parseDecimalWithReason,
  parseInstant,
  parseMicros,
  parseNumericSeries,
  parseNumericSeriesWithReason,
  parseSeconds,
  parseSizeClass,
  parseTime,
  scoreBristol,
} from './parse.ts'

describe('value parsing', () => {
  it('parses decimals strictly: empty is null, never 0', () => {
    expect(parseDecimal('')).toBeNull()
    expect(parseDecimal('   ')).toBeNull()
    expect(parseDecimal(' 2.5 ')).toBe(2.5)
    expect(parseDecimal('1e3')).toBe(1000)
    expect(parseDecimal('.5')).toBe(0.5)
    expect(parseDecimal('-3')).toBe(-3)
    expect(parseDecimal('-0')).toBe(0)
    expect(Object.is(parseDecimal('-0'), -0)).toBe(false)
    for (const bad of ['abc', '1,5', 'NaN', 'Infinity', '1e999', '0x10', '1.2.3']) expect(parseDecimal(bad)).toBeNull()
    for (const bad of [12, null, undefined, {}, []]) expect(parseDecimal(bad)).toBeNull()
  })

  it('parses counts as safe non-negative integers', () => {
    expect(parseCount('3')).toBe(3)
    expect(parseCount(' 0 ')).toBe(0)
    for (const bad of ['-1', '1.5', '', '9007199254740993', '1e3']) expect(parseCount(bad)).toBeNull()
  })

  it('converts microseconds to seconds and rejects negatives', () => {
    expect(parseMicros('25000000')).toBe(25)
    expect(parseMicros('-1')).toBeNull()
    expect(parseSeconds('-0.1')).toBeNull()
    expect(parseNumericSeries('active-time.pee', '1500000')).toBe(1.5)
    expect(parseNumericSeries('bathroom-habits.wrapup-time-s', '12')).toBe(12)
    expect(parseNumericSeries('unknown.series', '12')).toBeNull()
  })

  it('normalises hex colours', () => {
    expect(normaliseHex('#ABC')).toBe('#aabbcc')
    expect(normaliseHex('e8d87a')).toBe('#e8d87a')
    expect(normaliseHex(' #E8D87A ')).toBe('#e8d87a')
    expect(normaliseHex('#e8d87')).toBeNull()
    expect(normaliseHex('rgb(1,2,3)')).toBeNull()
  })

  it('maps categoricals and their obvious variants', () => {
    expect(parseSizeClass(' Medium ')).toBe('medium')
    expect(parseSizeClass('S')).toBe('small')
    expect(parseSizeClass('l')).toBe('large')
    expect(parseSizeClass('huge')).toBeNull()
    expect(parseBuoyancy('FLOAT')).toBe('floating')
    expect(parseBuoyancy('sink')).toBe('sinking')
    expect(parseBuoyancy('mixed')).toBe('mixed')
    expect(parseBuoyancy('hover')).toBeNull()
  })
})

describe('counts and Bristol types follow their wire types', () => {
  it('a count is a string of digits wherever it comes from; a JSON number is refused', () => {
    expect(habitCount('4')).toBe(4)
    expect(habitCount(' 0 ')).toBe(0)
    for (const bad of [4, 4.0, '4.0', '-1', '', null, undefined, true, [4], { v: 4 }]) expect(habitCount(bad)).toBeNull()
  })

  it('a series Bristol type is a count string 1..7; the score field takes a whole JSON number 1..7', () => {
    for (const k of [1, 2, 3, 4, 5, 6, 7]) {
      expect(asBristol(String(k))).toBe(k)
      expect(scoreBristol(k)).toBe(k)
      expect(asBristol(k)).toBeNull()
      expect(scoreBristol(String(k))).toBeNull()
    }
    for (const bad of ['0', '8', '3.5', '', 'four', '1e0']) expect(asBristol(bad)).toBeNull()
    for (const bad of [0, 8, 3.5, Number.NaN, Number.POSITIVE_INFINITY, null, undefined]) expect(scoreBristol(bad)).toBeNull()
  })
})

describe('underflow is not zero', () => {
  it('reports a nonzero significand that converts to zero, and keeps every written zero', () => {
    expect(parseDecimalWithReason('1e-400')).toEqual({ value: null, reason: expect.stringMatching(/too small to represent/) })
    expect(parseDecimalWithReason('-0.0001e-399').value).toBeNull()
    expect(parseDecimalWithReason('0.000').value).toBe(0)
    expect(parseDecimalWithReason('-0e400').value).toBe(0)
    expect(parseDecimalWithReason('5e-324').value).toBe(5e-324)
    expect(parseNumericSeriesWithReason('active-time.pee', '1e-320')).toEqual({
      value: null,
      reason: expect.stringMatching(/too small to represent/),
    })
    expect(parseNumericSeriesWithReason('active-time.pee', '-5')).toEqual({ value: null, reason: 'value is negative' })
    expect(parseNumericSeriesWithReason('bathroom-habits.wrapup-time-s', '-1e-400').value).toBeNull()
    expect(parseNumericSeriesWithReason('urine.volume', '1e-400').value).toBeNull()
  })
})

describe('instants at full wire precision', () => {
  const at = (s: string) => {
    const i = parseInstant(s)
    if (i === null) throw new Error(`unparseable ${s}`)
    return i
  }

  it('keeps every fractional digit and drops only trailing zeros', () => {
    expect(at('2026-12-01T10:00:00Z')).toEqual({ ms: Date.parse('2026-12-01T10:00:00Z'), sub: '' })
    expect(at('2026-12-01T10:00:00.5Z')).toEqual({ ms: Date.parse('2026-12-01T10:00:00.500Z'), sub: '' })
    expect(at('2026-12-01T10:00:00.123456789Z')).toEqual({ ms: Date.parse('2026-12-01T10:00:00.123Z'), sub: '456789' })
    expect(at('2026-12-01T10:00:00.1230000Z').sub).toBe('')
    expect(at('2026-12-01T10:00:00.12300010Z').sub).toBe('0001')
    // far beyond what a double could hold as one number
    expect(at('2026-12-01T10:00:00.000000000000000000000001Z').sub).toBe('000000000000000000001')
    expect(parseTime('2026-12-01T10:00:00.123999Z')).toBe(Date.parse('2026-12-01T10:00:00.123Z'))
  })

  it('orders by the full value and treats equal instants as equal, whatever the spelling', () => {
    const order = [
      '2026-12-01T10:00:00Z',
      '2026-12-01T10:00:00.0000001Z',
      '2026-12-01T10:00:00.0001Z',
      '2026-12-01T10:00:00.00010000000001Z',
      '2026-12-01T10:00:00.0009Z',
      '2026-12-01T10:00:00.001Z',
      '2026-12-01T10:00:00.00100009Z',
      '2026-12-01T10:00:00.0010001Z',
    ].map(at)
    for (let a = 0; a < order.length; a++) {
      for (let b = 0; b < order.length; b++) {
        expect(Math.sign(compareInstants(order[a]!, order[b]!)), `${a} vs ${b}`).toBe(Math.sign(a - b))
      }
    }
    expect(compareInstants(at('2026-12-01T10:00:00.000100Z'), at('2026-12-01T12:00:00.0001+02:00'))).toBe(0)
    expect(compareInstants(at('2026-12-01T10:00:00.10Z'), at('2026-12-01T10:00:00.1Z'))).toBe(0)
    // before 1970 the digits still add towards the future
    expect(compareInstants(at('1969-12-31T23:59:59.9991Z'), at('1969-12-31T23:59:59.9992Z'))).toBeLessThan(0)
  })

  it('differences include the digits below the millisecond', () => {
    expect(instantDiffMs(at('2026-12-01T10:00:01.000100Z'), at('2026-12-01T10:00:00.000900Z'))).toBeCloseTo(999.2, 9)
    expect(instantDiffMs(at('2026-12-01T10:02:00.5Z'), at('2026-12-01T10:00:00.25Z'))).toBe(120_250)
  })
})
