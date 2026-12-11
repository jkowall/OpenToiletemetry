import type { DerivedDataset, MetricDef, MetricValue } from '../../../src/contracts/derived.ts'
import { M } from '../../../src/contracts/metric-ids.ts'
import { trendValueOf } from '../../../src/derive/baselines.ts'
import { effectiveKind, fmtNumber, fmtUnit, OSMOLALITY_UNIT_HEDGED, parseDay, validBand } from '#source/ui-core/lib/format.ts'
import { isExplicitlyUnobserved, ordinalWindows, ORDINAL_WINDOW_DAYS, trendSeries, trendView, type TrendPoint } from '#source/ui-core/lib/shape.ts'
import { median } from '#source/ui-core/lib/stats.ts'

const dayMs = 86_400_000
const gapTotals = new Set<string>([M.daySessionCount, M.daySeatedTime, M.dayVoidCount, M.dayNightVoidCount, M.dayStoolCount, M.dayUrineVolume])
const coverageTotals = new Set<string>([M.dayVoidCount, M.dayNightVoidCount, M.dayUrineVolume])

export interface DailyPoint extends TrendPoint {
  dailyMedian: boolean
  kind: 'derived' | 'measured'
  baselineReason: string | null
  windowDays: number | null
  lateUpdates: number | null
  /** The day total's own `src` note (e.g. photo or manual entries left out), shown with the value. */
  src?: string | null
}

/** Cached medians normally come straight from derive. Recheck days containing
 * a per-observation provenance override so a stale cache cannot expose a model. */
function sourceEvidence(ds: DerivedDataset, def: MetricDef, base: ReadonlyMap<string, TrendPoint>, ordinal: boolean) {
  const corrected = new Map<string, { adjusted?: number | null; reason?: string }>()
  if (def.scope !== 'session' && def.scope !== 'void') return corrected
  const values = new Map<string, MetricValue[]>()
  for (const s of ds.sessions) {
    const group = values.get(s.localDay) ?? []
    const items = def.scope === 'session' ? [s.metrics[def.id]] : s.voids.map(v => v.metrics[def.id])
    for (const value of items) if (value) group.push(value)
    values.set(s.localDay, group)
  }
  for (const [day, group] of values) {
    const revised = group.some(isExplicitlyUnobserved)
    const readings = group.map(value => trendValueOf(def, value)).filter((v): v is number =>
      v !== null && (!ordinal || (Number.isInteger(v) && v >= 1 && v <= 7)))
    if (revised || !readings.length || base.get(day)?.value == null) {
      const reasons = [...new Set(group.map(v => v.reason).filter((s): s is string => Boolean(s)))]
      if (!readings.length && def.id === M.sessionDuration) reasons.unshift('Session duration was not measured.')
      // A retained null with a guard is evidence too. An older cached median
      // cannot turn an explicitly missing observation back into a reading.
      corrected.set(day, { adjusted: group.length ? median(readings) : undefined, reason: reasons.join(' ') || undefined })
    }
  }
  return corrected
}

export function dailyPoints(ds: DerivedDataset, def: MetricDef): DailyPoint[] {
  if (def.kind === 'modeled' || !def.trendable || Object.hasOwn(Object.prototype, def.id)) return []
  const base = new Map(trendSeries(ds, def.id).map(p => [p.day, p]))
  const epochs = new Map(ds.epochs.map(epoch => [epoch.day, epoch.sessionsAffected]))
  const { dailyMedian, ordinal } = trendView(def)
  const evidence = sourceEvidence(ds, def, base, ordinal)
  const cachedDays = new Set((ds.baselines[def.id] ?? []).map(p => p.day))
  const missingWindowDays = ordinal ? ds.days.filter(d => !cachedDays.has(d.day)).map(d => d.day) : []
  const extraWindows = missingWindowDays.length ? ordinalWindows(ds, def, missingWindowDays) : null
  const points: DailyPoint[] = []
  let lastChanged = -Infinity
  for (const d of [...ds.days].sort((a, b) => a.day.localeCompare(b.day))) {
    const date = parseDay(d.day)
    if (!date) continue
    const p = base.get(d.day)
    const own = d.metrics[def.id]
    const dayValue = def.scope === 'day'
    const kind = dayValue ? effectiveKind(def, own) : 'derived'
    let value = p?.value ?? null
    let reason = p?.reason ?? 'No daily observation is available.'
    if (dayValue && own) {
      value = trendValueOf(def, own)
      reason = own.reason || (kind === 'modeled' ? 'Only modeled data is available for this day.' : reason)
    } else {
      const source = evidence.get(d.day)
      if (source?.adjusted !== undefined) value = source.adjusted
      if (source?.reason) reason = source.reason
      else if (source?.adjusted === null) reason = 'No measured or derived observation on this day.'
    }
    if (d.inGap && (!dayValue || gapTotals.has(def.id))) {
      value = null
      reason = own?.reason || 'no sessions recorded (observed gap)'
    } else if (!d.coverageOk && coverageTotals.has(def.id)) {
      value = null
      reason = own?.reason || 'Daily total withheld because coverage is incomplete.'
    }
    if (ordinal && value !== null && (value < 1 || value > 7)) {
      value = null
      reason = 'Daily median outside the Bristol category scale.'
    }
    // If a supplied daily value disagrees with its source, its cached contribution
    // to the next rolling windows is unverifiable. Resume after it leaves the window.
    const stale = +date - lastChanged <= ORDINAL_WINDOW_DAYS * dayMs
    const cached = cachedDays.has(d.day)
    const baselineReason = !cached ? 'No rolling baseline supplied for this day.' :
      stale ? 'Cached window includes a revised daily value.' :
      !p || p.n < 7 ? 'The baseline needs seven prior days with values.' :
      p.median === null ? 'No rolling median supplied for this window.' : null
    const hasBaseline = baselineReason === null
    const hasBand = hasBaseline && validBand(p?.lo, p?.hi)
    const counts = p?.counts ?? extraWindows?.get(d.day)?.counts ?? null
    const occupied = counts?.flatMap((count, i) => count > 0 ? [i + 1] : []) ?? []
    points.push({
      day: d.day, date, value, dailyMedian, reason: value === null ? reason : null, kind: kind === 'measured' ? kind : 'derived',
      // Ordinal ranges and counts come from individual observations, even in short windows.
      median: hasBaseline && !ordinal ? p?.median ?? null : null,
      mad: hasBaseline && !ordinal ? p?.mad ?? null : null,
      lo: ordinal ? occupied.at(0) ?? null : hasBand ? p?.lo ?? null : null,
      hi: ordinal ? occupied.at(-1) ?? null : hasBand ? p?.hi ?? null : null,
      src: dayValue && value !== null && typeof own?.src === 'string' && own.src ? own.src : null,
      n: p?.n ?? 0, counts, windowDays: !stale && cached ? p?.n ?? null : null, baselineReason, lateUpdates: epochs.get(d.day) ?? null,
    })
    if (cached && p && value !== p.value) lastChanged = +date
  }
  return points
}

export function visibleDays(points: DailyPoint[], window: string): DailyPoint[] {
  const last = points.at(-1)
  if (!last || (window !== '28' && window !== '90')) return points
  const start = +last.date - (Number(window) - 1) * dayMs
  return points.filter(p => +p.date >= start)
}

export function displayUnit(def: MetricDef): string {
  return def.unit === 'mosm/kg' ? OSMOLALITY_UNIT_HEDGED : fmtUnit(def.unit)
}

export function trendNumber(value: number | null, unit: string, median: boolean): string {
  return fmtNumber(value, median && unit === 'mL' ? 0 : 2)
}

export function dayReading(p: DailyPoint, unit: string): string {
  if (p.value === null) return p.reason ?? 'No daily observation is available.'
  const reading = [trendNumber(p.value, unit, p.dailyMedian), unit, '(' + p.kind + ')'].filter(Boolean).join(' ')
  // A labelled day total says what it covers next to the number (contract, round two).
  return p.src ? reading + '; ' + p.src : reading
}

export function rangeText(p: DailyPoint, ordinal: boolean): string {
  if (p.lo === null || p.hi === null) return ordinal ? 'No types observed in this window.' : p.baselineReason ?? 'Spread unavailable.'
  return (ordinal ? 'Types ' : '') + fmtNumber(p.lo, 2) + ' to ' + fmtNumber(p.hi, 2)
}

/**
 * Honesty F6: the "Latest available" value and the prior baseline beside it describe the
 * same day. When the last visible day has no value, the baseline is taken from the day
 * of the latest value (whose window does not contain it), and the withheld day is named.
 */
export function summaryDays(visible: readonly DailyPoint[]) {
  const latest = visible.findLast(d => d.value !== null)
  const end = visible.at(-1)
  const reference = latest ?? end
  const withheld = latest && end && end.day !== latest.day ? end : undefined
  return { latest, end, reference, withheld }
}
