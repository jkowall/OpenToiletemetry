import type { DerivedDataset, MetricValue, VoidRecord } from '../../../src/contracts/derived.ts'
import { M } from '../../../src/contracts/metric-ids.ts'
import { MIN_VALID_VOID_ML, MIN_VOIDS_FOR_FIT } from '../../../src/contracts/models.ts'
import { fitDrawRange, fittedQmaxAt, qmaxCurve, residualBand } from '#source/ui-core/lib/fit.ts'
import { flowVoids, voidParam } from '#source/ui-core/lib/flowcurve.ts'
import { effectiveKind, localClock } from '#source/ui-core/lib/format.ts'
import { flowPoints, isStoolSession, registryIndex, shapeFactors } from '#source/ui-core/lib/shape.ts'
import { histogram } from '#source/ui-core/lib/stats.ts'

/** Check the physical fields before handing a partial dataset to the shared plotting
 * helpers. A stale flowAvailable flag alone does not constitute two measurements. */
export function flowStudy(dataset: DerivedDataset) {
  const defs = registryIndex(dataset.registry)
  let total = 0
  let usable = 0
  // H8: the device never reports flow for urination in a visit that also has stool, so the
  // same share is also given over voids from sessions without stool. `usable` is the average
  // and peak pair (the Qmax fit needs it); `avgUsable` is a usable average with or without a
  // peak, the voids RecordDetail calls usable (H3).
  const withoutStool = { total: 0, usable: 0, avgUsable: 0 }
  let withStool = 0
  let excludedFitInput = false
  const activeTimes = new Map<string, MetricValue>()
  let residualReason: string | undefined
  const measured = (v: VoidRecord, id: string, field: number | null): number | null => {
    const mv = v.metrics[id]
    const kind = effectiveKind(defs.get(id) ?? { kind: 'measured' }, mv)
    return kind === 'measured' && (!mv || mv.v === field) &&
      typeof field === 'number' && Number.isFinite(field) && field >= 0 ? field : null
  }
  const sessions = dataset.sessions.map(s => {
    const stool = isStoolSession(s)
    return { ...s, voids: s.voids.map(v => {
      const avg = measured(v, M.urineFlowAvg, v.qAvgMlS)
      const peak = measured(v, M.urineFlowMax, v.qMaxMlS)
      const volumeMl = measured(v, M.urineVolume, v.volumeMl)
      const flowAvailable = v.flowAvailable && avg !== null && peak !== null && avg > 0 && avg <= peak
      const avgFlowAvailable = flowAvailable ||
        ((v.avgFlowAvailable ?? false) && avg !== null && avg > 0 && (peak === null || avg <= peak))
      total++
      if (flowAvailable) usable++
      if (stool) withStool++
      else {
        withoutStool.total++
        if (flowAvailable) withoutStool.usable++
        if (avgFlowAvailable) withoutStool.avgUsable++
      }
      if (v.flowAvailable && (v.volumeMl ?? 0) >= MIN_VALID_VOID_ML && (!flowAvailable || volumeMl === null)) excludedFitInput = true
      const residual = v.metrics[M.urineQmaxResidualZ]
      if (!dataset.qmaxFit && residual?.v === null && residual.reason) residualReason ??= residual.reason
      const activeS = measured(v, M.urineActiveTime, v.activeS)
      activeTimes.set(voidParam({ sessionId: s.id, index: v.index }), { v: activeS, reason: v.metrics[M.urineActiveTime]?.reason ?? 'No usable device active time was supplied.' })
      return { ...v, flowAvailable, volumeMl, activeS }
    }) }
  })
  const source = { ...dataset, sessions }
  const points = flowPoints(source)
  const voids = flowVoids(source).map(v => ({
    ...v, day: (v.t && localClock(v.t, dataset.settings.timezone)?.day) || v.day,
    activeTime: activeTimes.get(voidParam(v))!,
  }))
  const candidates = points.filter(p => p.eligible)
  const eligible = candidates.length
  const shapes = shapeFactors(source).filter(x => x >= 0 && x <= 1)
  const bins = histogram(shapes, 0, 1, 20)
  const fit = dataset.qmaxFit
  const range = fit && fitDrawRange(fit)
  const observedMin = candidates.reduce((lo, p) => Math.min(lo, p.v), Infinity)
  const observedMax = candidates.reduce((hi, p) => Math.max(hi, p.v), -Infinity)
  const consistent = fit && range && !excludedFitInput && fit.n === eligible && fit.n >= MIN_VOIDS_FOR_FIT &&
    range[0] === observedMin && range[1] === observedMax && [fit.b0, fit.b1, fit.residualSd].every(Number.isFinite)
  const curve = consistent ? qmaxCurve(fit, ...range) : []
  const band = consistent ? residualBand(fit, ...range) : []
  const finiteOrGap = (v: number | null) => v === null || Number.isFinite(v)
  const usableFit = consistent && curve.every(p => finiteOrGap(p.q)) && band.every(p => finiteOrGap(p.lo) && finiteOrGap(p.hi)) ? fit : null
  let reference: MetricValue
  if (!usableFit || !range) {
    const reason = residualReason ?? (eligible < MIN_VOIDS_FOR_FIT
      ? `The fit requires at least ${MIN_VOIDS_FOR_FIT} eligible voids. This dataset has ${eligible}.`
      : 'The dataset has no usable personal fit for these observations.')
    reference = { v: null, reason }
  } else if (usableFit.qmaxAt300.v === null) {
    reference = usableFit.qmaxAt300
  } else if (300 < range[0] || 300 > range[1]) {
    reference = { v: null, reason: 'The reference volume lies outside the observed range.' }
  } else if (fittedQmaxAt(usableFit, 300) === null || Number(usableFit.qmaxAt300.v) <= 0) {
    reference = { v: null, reason: 'The reference volume has no positive fitted response.' }
  } else if (effectiveKind({ kind: 'derived' }, usableFit.qmaxAt300) !== 'derived' || typeof usableFit.qmaxAt300.v !== 'number') {
    reference = { v: null, reason: 'No derived reference value was supplied for this fit.' }
  } else {
    reference = usableFit.qmaxAt300
  }
  return { total, usable, withoutStool, withStool, eligible, points, voids, bins, shapeCount: shapes.length, fit: usableFit, curve: usableFit ? curve : [], band: usableFit ? band : [], reference }
}

export type FlowStudy = ReturnType<typeof flowStudy>

/** Release M3 and honesty F5: say what the reference value is, and which voids it covers. */
export const FIT_SCOPE_TEXT = 'all eligible voids'

export function referenceHeading(n: number | null | undefined): string {
  return 'Peak flow at 300 mL, ' + FIT_SCOPE_TEXT + (typeof n === 'number' && n > 0 ? ` (n = ${n})` : '')
}

/** The trailing window of the daily metric urine.day.qmax_at_300, read from its registry description. */
export function dailyFitWindowDays(dataset: Pick<DerivedDataset, 'registry'>): number | null {
  const def = dataset.registry.find(d => d.id === M.dayQmaxAt300)
  const match = typeof def?.description === 'string' ? /trailing (\d+) days/.exec(def.description) : null
  return match ? Number(match[1]) : null
}

/** How the daily trend's window differs from this one fit over every eligible void. */
export function dailyWindowNote(dataset: Pick<DerivedDataset, 'registry'>): string {
  const days = dailyFitWindowDays(dataset)
  return 'One fit over ' + FIT_SCOPE_TEXT + ', with no time window. The daily metric in Trends refits over the trailing ' +
    (days === null ? 'window' : days + ' days') + ', so the two values can differ.'
}

export function referenceIntervalText(reference: MetricValue): string {
  const band = Number.isFinite(reference.lo) && Number.isFinite(reference.hi) && reference.lo! <= reference.hi!
  return band
    ? 'The fit is made on the square-root scale and squared back to mL/s, so the value is near the median peak flow at 300 mL, not the mean. The range is the 95% confidence interval on the square-root scale, squared.'
    : 'The fit is made on the square-root scale and squared back to mL/s (near the median, not the mean). The dataset supplies no confidence interval for it.'
}
