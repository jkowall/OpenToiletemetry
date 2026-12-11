import type { DerivedDataset, MetricDef } from '../../../src/contracts/derived.ts'
import { readableReason } from '../../lib/reason.ts'
import { M } from '../../../src/contracts/metric-ids.ts'
import { trendValueOf } from '../../../src/derive/baselines.ts'
import { effectiveKind, fmtDay } from '#source/ui-core/lib/format.ts'
import { lastDays } from '#source/ui-core/lib/shape.ts'
import { coverageLabel } from '../../lib/coverage.ts'

export interface ActivityDay {
  day: string
  label: string
  count: number | null
  reason: string
  coverage: string
}

/** Keep recorded zero distinct from a withheld count, including before the current
 * derive schema began withholding daily metrics for observed gap days. */
export function activityDays(dataset: DerivedDataset, def: MetricDef | undefined): ActivityDay[] {
  return lastDays(dataset, 14).map(d => {
    const value = d.metrics[M.daySessionCount]
    const raw = trendValueOf(def ?? { kind: 'derived' }, value)
    const count = !d.inGap && raw !== null && Number.isInteger(raw) && raw >= 0 ? raw : null
    let reason = ''
    if (count === null) {
      if (typeof value?.reason === 'string' && value.reason) reason = readableReason(value.reason) ?? ''
      else if (d.inGap) reason = 'No sessions recorded (observed gap).'
      else if (effectiveKind(def, value) === 'modeled') reason = 'Modeled values are shown only for individual sessions.'
      else reason = 'Daily session count is unavailable.'
    }
    return {
      day: d.day, label: fmtDay(d.day), count, reason,
      coverage: coverageLabel(d),
    }
  })
}
