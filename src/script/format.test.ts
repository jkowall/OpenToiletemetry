import { describe, expect, it } from 'vitest'
import { displayUnit, formatBand, formatDuration, formatNumber } from './format.ts'

describe('formatNumber', () => {
  it('keeps at most 3 significant digits', () => {
    expect(formatNumber(312.4)).toBe('312')
    expect(formatNumber(12.34)).toBe('12.3')
    expect(formatNumber(0.857142)).toBe('0.857')
    expect(formatNumber(0.01234)).toBe('0.0123')
    expect(formatNumber(1234.5)).toBe('1230')
    expect(formatNumber(98765)).toBe('98800')
    expect(formatNumber(999.6)).toBe('1000')
  })

  it('drops trailing zeros and handles whole numbers', () => {
    expect(formatNumber(30)).toBe('30')
    expect(formatNumber(2.5)).toBe('2.5')
    expect(formatNumber(0.6)).toBe('0.6')
    expect(formatNumber(0)).toBe('0')
    expect(formatNumber(-4.567)).toBe('-4.57')
  })

  it('never uses exponent notation and never prints NaN', () => {
    expect(formatNumber(1e-9)).toBe('0')
    expect(formatNumber(0.00002345)).toBe('0.0000235')
    expect(formatNumber(1.5e7)).toBe('15000000')
    expect(formatNumber(Number.NaN)).toBe('not available')
    expect(formatNumber(Number.POSITIVE_INFINITY)).toBe('not available')
  })
})

describe('formatBand', () => {
  it("joins the ends with 'to'", () => {
    expect(formatBand(0.9, 1.3)).toBe('0.9 to 1.3')
    expect(formatBand(80, 180)).toBe('80 to 180')
    expect(formatBand(1.0241, 1.3856)).toBe('1.02 to 1.39')
  })
})

describe('formatDuration', () => {
  it('uses seconds, then minutes and seconds, then hours and minutes', () => {
    expect(formatDuration(42)).toBe('42 s')
    expect(formatDuration(59.6)).toBe('1 min')
    expect(formatDuration(95)).toBe('1 min 35 s')
    expect(formatDuration(120)).toBe('2 min')
    expect(formatDuration(312)).toBe('5 min 12 s')
    expect(formatDuration(3600)).toBe('1 h')
    expect(formatDuration(3900)).toBe('1 h 5 min')
    expect(formatDuration(7199)).toBe('2 h')
  })

  it('is safe for nonsense', () => {
    expect(formatDuration(0)).toBe('0 s')
    expect(formatDuration(-5)).toBe('0 s')
    expect(formatDuration(Number.NaN)).toBe('0 s')
  })
})

describe('displayUnit', () => {
  it('hides dimensionless and annotation-only UCUM units', () => {
    expect(displayUnit('1')).toBe('')
    expect(displayUnit('{count}')).toBe('')
    expect(displayUnit('{class}')).toBe('')
    expect(displayUnit('{type}')).toBe('')
  })

  it('passes real units through', () => {
    expect(displayUnit('mL')).toBe('mL')
    expect(displayUnit('mL/s')).toBe('mL/s')
    expect(displayUnit('cm/s')).toBe('cm/s')
    expect(displayUnit(' g ')).toBe('g')
  })
})
