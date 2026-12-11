import type { DerivedDay } from '../../src/contracts/derived.ts'
import { M } from '../../src/contracts/metric-ids.ts'

/**
 * Release C4. DerivedDay.coverageOk is a timing check only (at least 3 voids and no gap
 * over 6 h in the awake interval; docs/METRIC_SPEC.md). It says nothing about whether
 * every field is present, so it is never called "complete". Field completeness (a volume
 * for every void) is reported on its own, from the day's urine.day.volume.
 */
export const COVERAGE_MET = 'Timing coverage met'
export const COVERAGE_NOT_MET = 'Timing coverage not met'
export const COVERAGE_GAP = 'Observed gap'

export function coverageLabel(day: Pick<DerivedDay, 'coverageOk' | 'inGap'>): string {
  return day.inGap ? COVERAGE_GAP : day.coverageOk ? COVERAGE_MET : COVERAGE_NOT_MET
}

/** Why a day that meets timing coverage still has no volume total, or null when it has one. */
export function missingFieldsNote(day: Pick<DerivedDay, 'coverageOk' | 'inGap' | 'metrics'>): string | null {
  if (!day.coverageOk || day.inGap) return null
  const volume = day.metrics?.[M.dayUrineVolume]
  if (!volume || volume.v !== null) return null
  return typeof volume.reason === 'string' && volume.reason.trim() ? volume.reason.trim() : 'Daily volume total unavailable.'
}

/** Days meeting timing coverage, and how many of those also have a volume for every void. */
export function coverageCounts(days: readonly Pick<DerivedDay, 'coverageOk' | 'inGap' | 'metrics'>[]) {
  const met = days.filter(d => d.coverageOk)
  return { met: met.length, withVolumes: met.filter(d => typeof d.metrics?.[M.dayUrineVolume]?.v === 'number').length }
}
