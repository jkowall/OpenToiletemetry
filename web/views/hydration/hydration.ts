import type { DerivedDataset, DerivedDay, MetricDef, MetricValue } from '../../../src/contracts/derived.ts'
import { M } from '../../../src/contracts/metric-ids.ts'
import { trendValueOf } from '../../../src/derive/baselines.ts'
import { effectiveKind, fmtHour, fmtNumber, OSMOLALITY_UNIT_HEDGED, parseDay } from '#source/ui-core/lib/format.ts'
import { colorRibbon, flatVoids, registryIndex, trendSeries, type TrendPoint } from '#source/ui-core/lib/shape.ts'
import { median } from '#source/ui-core/lib/stats.ts'
import { observation } from '../session/records.ts'

export const signals = [
  { id: M.dayUrineVolume, control: 'Volume', title: 'Daily voided volume', axis: 'Volume (mL)', unit: 'mL', digits: 1 },
  { id: M.dayColorBStarMedian, control: 'Colour b*', title: 'Daily median of colour b*', axis: 'CIELAB b*', unit: 'b*', digits: 2 },
  { id: M.dayOsmolalityMedian, control: 'Osmolality', title: 'Daily median of osmolality estimate', axis: 'Optical estimate', unit: OSMOLALITY_UNIT_HEDGED, digits: 1 },
] as const
export type Signal = (typeof signals)[number]

const dayMs = 86_400_000
const totals = new Set<string>([M.dayUrineVolume, M.dayVoidCount, M.dayNightVoidCount])

function dailyValue(day: DerivedDay, id: string, def: MetricDef | undefined): MetricValue {
  const value = day.metrics[id]
  const reason = value?.v === null ? value.reason : undefined
  if (day.inGap) return { v: null, reason: reason ?? 'No sessions recorded (observed gap).' }
  if (totals.has(id) && !day.coverageOk) return { v: null, reason: reason ?? 'Timing coverage not met for this day.' }
  if (value?.v === null) return { v: null, reason: reason || 'No value supplied for this day.' }
  if (def?.kind !== 'derived' || effectiveKind(def, value) !== 'derived') {
    return { v: null, reason: 'A derived daily observation is unavailable.' }
  }
  if (typeof value?.v !== 'number' || !Number.isFinite(value.v)) return { v: null, reason: 'No numeric daily observation.' }
  if (totals.has(id) && (value.v < 0 || (id !== M.dayUrineVolume && !Number.isSafeInteger(value.v)))) {
    return { v: null, reason: 'The daily total is outside the supported range.' }
  }
  return value
}

/** The day metric owns coverage and guard failures. A stale baseline copy of its value
 * cannot fill a gap. Suppress a window's statistics if its saved inputs disagree. */
export function dailySignal(ds: DerivedDataset, signal: Signal): TrendPoint[] {
  const def = ds.registry.find(d => d.id === signal.id)
  const base = new Map(trendSeries(ds, signal.id).map(p => [p.day, p]))
  let lastMismatch = -Infinity
  return ds.days.flatMap(day => {
    const date = parseDay(day.day)
    if (!date) return []
    const point = base.get(day.day)
    const mv = dailyValue(day, signal.id, def)
    const value = typeof mv.v === 'number' ? mv.v : null
    const usable = point && def?.kind === 'derived' && +date - lastMismatch > 28 * dayMs && point.n >= 7
    if (point && point.value !== value) lastMismatch = +date
    return [{ day: day.day, date, value, reason: mv.reason ?? null,
      median: usable ? point.median : null, mad: usable ? point.mad : null,
      lo: usable ? point.lo : null, hi: usable ? point.hi : null, n: point?.n ?? 0 }]
  })
}

export function countSeries(ds: DerivedDataset, days: readonly DerivedDay[]) {
  const defs = registryIndex(ds.registry)
  return days.flatMap(day => {
    const date = parseDay(day.day)
    if (!date) return []
    const total = dailyValue(day, M.dayVoidCount, defs.get(M.dayVoidCount))
    const night = dailyValue(day, M.dayNightVoidCount, defs.get(M.dayNightVoidCount))
    const all = typeof total.v === 'number' ? total.v : null
    const asleep = typeof night.v === 'number' ? night.v : null
    const validSplit = all !== null && asleep !== null && asleep <= all
    const splitReason = total.reason ?? night.reason ?? 'The two recorded counts are inconsistent.'
    return [{ date, end: new Date(+date + dayMs), day: day.day, total: all,
      awake: validSplit ? all - asleep : null, night: validSplit ? asleep : null,
      totalReason: total.reason, splitReason }]
  })
}

export function opticalReadings(ds: DerivedDataset, days: ReadonlySet<string>) {
  const def = ds.registry.find(d => d.id === M.urineOsmolality) ?? { kind: 'measured' as const }
  return flatVoids(ds).filter(r => days.has(r.day)).map(({ v, session, day, hour }) => {
    const mv = observation(v.metrics[M.urineOsmolality], v.osmolality)
    const kind = effectiveKind(def, mv)
    const observed = trendValueOf(def, mv)
    const value = observed !== null && observed >= 0 ? observed : null
    return { day, hour, value, kind, sessionId: session.id,
      reason: mv.reason ?? (kind === 'modeled' ? 'Modeled estimates are excluded from this series.' : 'No usable optical estimate.') }
  })
}

export function blockMedians(readings: ReturnType<typeof opticalReadings>) {
  return Array.from({ length: 8 }, (_, i) => {
    const start = i * 3
    const values = readings.filter(d => d.value !== null && d.hour >= start && d.hour < start + 3)
    return { start, end: start + 3, label: `${fmtHour(start)} to ${fmtHour(start + 3)}`, n: values.length,
      value: median(values.map(d => d.value)) }
  })
}

export function colourSamples(ds: DerivedDataset, days: ReadonlySet<string>) {
  const ranks = new Map<string, number>()
  return colorRibbon(ds).filter(swatch => days.has(swatch.day)).flatMap(swatch => {
    const date = parseDay(swatch.day)
    if (!date) return []
    const rank = (ranks.get(swatch.day) ?? 0) + 1
    ranks.set(swatch.day, rank)
    return [{ ...swatch, rank, date, end: new Date(+date + dayMs) }]
  })
}

export function cell(value: number | null, reason: string | null | undefined, digits = 1): string {
  return value === null ? (reason || 'No value available.') : fmtNumber(value, digits)
}
