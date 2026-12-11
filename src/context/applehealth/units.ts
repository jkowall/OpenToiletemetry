/**
 * Unit conversion for the HealthKit `unit` attribute. Each family maps the unit strings
 * Apple emits to a factor into the target unit. Unknown units return null so the caller
 * can skip the record with a warning instead of guessing.
 */

type Converter = (v: number) => number
type Family = Record<string, Converter>

const linear = (factor: number): Converter => (v) => v * factor

const VOLUME_ML: Family = {
  mL: linear(1),
  L: linear(1000),
  fl_oz_us: linear(29.5735295625),
  fl_oz_imp: linear(28.4130625),
  cup_us: linear(236.5882365),
  cup_imp: linear(284.130625),
  pt_us: linear(473.176473),
}

const MASS_MG: Family = { mg: linear(1), g: linear(1000), mcg: linear(0.001), kg: linear(1_000_000) }
const MASS_G: Family = { g: linear(1), mg: linear(0.001), mcg: linear(0.000001), kg: linear(1000), oz: linear(28.349523125) }
const MASS_KG: Family = {
  kg: linear(1),
  g: linear(0.001),
  lb: linear(0.45359237),
  st: linear(6.35029318),
  oz: linear(0.028349523125),
  mcg: linear(1e-9),
}
const ENERGY_KCAL: Family = {
  kcal: linear(1),
  Cal: linear(1),
  cal: linear(0.001),
  kJ: linear(1 / 4.184),
  J: linear(1 / 4184),
}
const COUNT: Family = { count: linear(1) }
const RATE_PER_MIN: Family = {
  'count/min': linear(1),
  '1/min': linear(1),
  '/min': linear(1),
  Hz: linear(60),
  'count/s': linear(60),
}
const TEMPERATURE_C: Family = {
  degC: linear(1),
  degF: (v) => ((v - 32) * 5) / 9,
  K: (v) => v - 273.15,
}

/** mmol/L to mg/dL uses the molar mass of glucose, 180.156 g/mol. */
const GLUCOSE_MOLAR_MASS = 180.156

export function glucoseConverter(unit: string): Converter | null {
  if (unit === 'mg/dL') return linear(1)
  if (unit === 'mmol/L') return linear(GLUCOSE_MOLAR_MASS / 10)
  // HealthKit spells molar units with an explicit molar mass: 'mmol<180.1558800000541>/L'.
  const m = /^mmol<([0-9.]+)>\/L$/.exec(unit)
  if (m) {
    const mass = Number(m[1])
    if (Number.isFinite(mass) && mass > 0) return linear(mass / 10)
  }
  return null
}

export const FAMILIES = {
  volumeMl: VOLUME_ML,
  massMg: MASS_MG,
  massG: MASS_G,
  massKg: MASS_KG,
  energyKcal: ENERGY_KCAL,
  count: COUNT,
  ratePerMin: RATE_PER_MIN,
  temperatureC: TEMPERATURE_C,
} as const

/** Convert a value using a family table; null when the unit is not recognised. */
export function convert(family: Family, unit: string | undefined, value: number): number | null {
  // Own-property check: a unit attribute such as 'valueOf' or 'constructor' must not
  // resolve to an Object.prototype method (which would throw or return garbage).
  if (unit === undefined || !Object.hasOwn(family, unit)) return null
  const fn = family[unit]
  return fn ? fn(value) : null
}

export type { Converter, Family }
