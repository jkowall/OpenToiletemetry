import { describe, expect, it } from 'vitest'
import { FAMILIES, convert, glucoseConverter } from './units.ts'

describe('unit conversion', () => {
  it('converts volume to mL', () => {
    expect(convert(FAMILIES.volumeMl, 'L', 1.5)).toBeCloseTo(1500)
    expect(convert(FAMILIES.volumeMl, 'fl_oz_us', 8)).toBeCloseTo(236.588, 2)
  })
  it('converts mass families', () => {
    expect(convert(FAMILIES.massKg, 'lb', 200)).toBeCloseTo(90.718, 2)
    expect(convert(FAMILIES.massMg, 'g', 0.095)).toBeCloseTo(95)
    expect(convert(FAMILIES.massG, 'mg', 2500)).toBeCloseTo(2.5)
  })
  it('converts energy and temperature', () => {
    expect(convert(FAMILIES.energyKcal, 'kJ', 418.4)).toBeCloseTo(100)
    expect(convert(FAMILIES.energyKcal, 'cal', 5000)).toBeCloseTo(5)
    expect(convert(FAMILIES.temperatureC, 'degF', 98.6)).toBeCloseTo(37, 1)
  })
  it('converts glucose including the HealthKit molar spelling', () => {
    expect(glucoseConverter('mg/dL')?.(100)).toBe(100)
    expect(glucoseConverter('mmol<180.1558800000541>/L')?.(5)).toBeCloseTo(90.08, 1)
    expect(glucoseConverter('mmol/L')?.(5.5)).toBeCloseTo(99.09, 1)
    expect(glucoseConverter('furlong')).toBeNull()
  })
  it('returns null for unknown or missing units', () => {
    expect(convert(FAMILIES.volumeMl, 'bucket', 1)).toBeNull()
    expect(convert(FAMILIES.volumeMl, undefined, 1)).toBeNull()
  })
  it('does not resolve inherited Object.prototype names as units', () => {
    for (const u of ['valueOf', 'constructor', 'toString', 'hasOwnProperty', '__proto__']) {
      expect(convert(FAMILIES.count, u, 1)).toBeNull()
    }
  })
})
