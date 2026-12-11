/**
 * Which HealthKit record types we read, where they land, and how they aggregate.
 * Everything else in the export is ignored without cost.
 */
import type { Converter } from './units.ts'
import { FAMILIES, convert, glucoseConverter } from './units.ts'

export interface QuantitySpec {
  /** context metric id */
  metric: string
  /** UCUM target unit */
  unit: string
  /**
   * sum: cumulative quantity totalled per source day. Phone and watch often both record
   * the same steps, so the source with the larger daily total is kept instead of adding
   * the sources together.
   * mean: spot readings averaged per source day across all sources.
   */
  mode: 'sum' | 'mean'
  /** convert a raw value in the export's unit to the target unit; null if unit unknown */
  toTarget: (unit: string | undefined, value: number) => number | null
}

const fam = (family: Parameters<typeof convert>[0]) => (unit: string | undefined, value: number) =>
  convert(family, unit, value)

export const QUANTITY_SPECS: Readonly<Record<string, QuantitySpec>> = {
  HKQuantityTypeIdentifierDietaryWater: { metric: 'nutrition.water', unit: 'mL', mode: 'sum', toTarget: fam(FAMILIES.volumeMl) },
  HKQuantityTypeIdentifierDietaryCaffeine: { metric: 'nutrition.caffeine', unit: 'mg', mode: 'sum', toTarget: fam(FAMILIES.massMg) },
  HKQuantityTypeIdentifierDietaryFiber: { metric: 'nutrition.fiber', unit: 'g', mode: 'sum', toTarget: fam(FAMILIES.massG) },
  HKQuantityTypeIdentifierNumberOfAlcoholicBeverages: {
    metric: 'nutrition.alcohol',
    unit: '{drink}',
    mode: 'sum',
    toTarget: fam(FAMILIES.count),
  },
  HKQuantityTypeIdentifierStepCount: { metric: 'activity.steps', unit: '{step}', mode: 'sum', toTarget: fam(FAMILIES.count) },
  HKQuantityTypeIdentifierActiveEnergyBurned: {
    metric: 'activity.energy.active',
    unit: 'kcal',
    mode: 'sum',
    toTarget: fam(FAMILIES.energyKcal),
  },
  HKQuantityTypeIdentifierRestingHeartRate: {
    metric: 'body.heart_rate.resting',
    unit: '{beat}/min',
    mode: 'mean',
    toTarget: fam(FAMILIES.ratePerMin),
  },
  HKQuantityTypeIdentifierBodyMass: { metric: 'body.mass', unit: 'kg', mode: 'mean', toTarget: fam(FAMILIES.massKg) },
  HKQuantityTypeIdentifierBloodGlucose: {
    metric: 'body.glucose',
    unit: 'mg/dL',
    mode: 'mean',
    toTarget: (unit, value) => {
      const fn: Converter | null = unit === undefined ? null : glucoseConverter(unit)
      return fn ? fn(value) : null
    },
  },
  HKQuantityTypeIdentifierBodyTemperature: {
    metric: 'body.temperature',
    unit: 'Cel',
    mode: 'mean',
    toTarget: fam(FAMILIES.temperatureC),
  },
}

export const SLEEP_TYPE = 'HKCategoryTypeIdentifierSleepAnalysis'
export const SLEEP_METRIC = 'body.sleep.duration'
export const SLEEP_UNIT = 'h'

/** Sleep category values that count as asleep. InBed and Awake are excluded. */
export const ASLEEP_VALUES: ReadonlySet<string> = new Set([
  'HKCategoryValueSleepAnalysisAsleep',
  'HKCategoryValueSleepAnalysisAsleepUnspecified',
  'HKCategoryValueSleepAnalysisAsleepCore',
  'HKCategoryValueSleepAnalysisAsleepDeep',
  'HKCategoryValueSleepAnalysisAsleepREM',
])

export function isWantedType(type: string): boolean {
  return type === SLEEP_TYPE || Object.hasOwn(QUANTITY_SPECS, type)
}
