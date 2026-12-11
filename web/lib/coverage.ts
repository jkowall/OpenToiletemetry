import type { DerivedDay, DerivedSession } from '../../src/contracts/derived.ts'
import { M } from '../../src/contracts/metric-ids.ts'
import { isStoolSession } from '#source/ui-core/lib/shape.ts'

/**
 * Systematic device behaviour seen on a real account (F1): urine volume and flow arrive
 * only on urination-only visits, never when the visit also has stool. Views say so instead
 * of presenting those voids as failed measurements.
 */
export const NO_FLOW_WITH_STOOL = 'The device does not report flow or volume for urination in sessions with stool.'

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

/**
 * Flow coverage over voids from sessions without stool (H8). The overall ratio stays as it
 * is; these figures exclude the voids where the device never reports flow, so a low overall
 * share is not read as a capture problem. Two counts, each labelled with what it counts:
 * - `usable` (`share`): the average and peak pair (flowAvailable), the same rule as
 *   DerivedDataset.coverage.flowCoverage;
 * - `avgUsable` (`avgShare`): a usable average with or without a peak (avgFlowAvailable),
 *   the same rule as DerivedDataset.coverage.avgFlowCoverage. About 18% of real flow voids
 *   have an average and no peak; RecordDetail calls their average usable (H3), so this share
 *   counts them too. flowAvailable implies avgFlowAvailable, which covers older files.
 */
export function stoolFreeFlowCoverage(sessions: readonly Pick<DerivedSession, 'hasStool' | 'stool' | 'voids'>[]) {
  let total = 0
  let usable = 0
  let avgUsable = 0
  let withStool = 0
  for (const s of sessions) {
    if (isStoolSession(s)) { withStool += s.voids.length; continue }
    for (const v of s.voids) {
      total++
      if (v.flowAvailable) usable++
      if (v.flowAvailable || v.avgFlowAvailable) avgUsable++
    }
  }
  return {
    total, usable, avgUsable, withStool,
    share: total === 0 ? null : usable / total,
    avgShare: total === 0 ? null : avgUsable / total,
  }
}
