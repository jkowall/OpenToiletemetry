/**
 * Rolling robust baselines for trendable metrics. One value per local day (the day-scope
 * value, or the DAILY MEDIAN of void or session values), so every day weighs the same.
 * Window: the 28 local days BEFORE the day; median and MAD need n >= 7.
 *
 * Provenance of a series (BaselinePoint has no field for it, so it is fixed here and
 * stated in every affected registry description): the points of a void- or session-scope
 * metric are daily medians, which are arithmetic on the day's observations and therefore
 * DERIVED even when the single observation is measured. With an even number of
 * observations a daily median can be a value no observation has (Bristol 3.5).
 */
import type {
  BaselinePoint,
  DerivedDay,
  DerivedSession,
  MetricDef,
  MetricKind,
  MetricValue,
} from '../contracts/derived.ts'
import { mad, median } from './stats.ts'
import { numberOf } from './values.ts'

export const BASELINE_WINDOW_DAYS = 28
export const BASELINE_MIN_DAYS = 7

/** What one point of a metric's baseline series is. */
export interface BaselineSeriesInfo {
  /** 'day-value': the day-scope metric itself; 'daily-median': median of the day's void or session values */
  aggregate: 'day-value' | 'daily-median'
  /** effective kind of the points: 'derived' for every daily median, the metric's own kind otherwise */
  kind: MetricKind
  /** how to name the series, e.g. 'daily median of Void volume' */
  label: string
}

/** Provenance and name of the baseline (trend) series of a metric. */
export function baselineSeriesInfo(def: Pick<MetricDef, 'scope' | 'kind' | 'label'>): BaselineSeriesInfo {
  if (def.scope === 'void' || def.scope === 'session') {
    return { aggregate: 'daily-median', kind: 'derived', label: `daily median of ${def.label}` }
  }
  return { aggregate: 'day-value', kind: def.kind, label: def.label }
}

function finiteOrNull(x: number | null): number | null {
  return x !== null && Number.isFinite(x) ? x : null
}

/**
 * The kind that applies to ONE value: its own `kind` when it carries one (a metric with
 * more than one production path), else the kind of its registry entry. A kind outside the
 * three contract values counts as 'modeled', the most cautious label (contract).
 */
export function effectiveKind(
  def: { kind?: MetricKind | string } | undefined,
  mv: Pick<MetricValue, 'kind'> | undefined,
): MetricKind {
  const k: unknown = mv?.kind ?? def?.kind
  return k === 'measured' || k === 'derived' ? k : 'modeled'
}

/**
 * The number a value contributes to a trend, a baseline or a join with context data, or
 * null. A value whose EFFECTIVE kind is modeled contributes nothing, exactly like a value
 * of a registry-modeled metric: a modeled number is shown per session with its band and
 * is never trended, whichever way it became modeled.
 */
export function trendValueOf(
  def: { kind?: MetricKind | string } | undefined,
  mv: MetricValue | undefined,
): number | null {
  if (mv === undefined || effectiveKind(def, mv) === 'modeled') return null
  return numberOf(mv)
}

/**
 * One value per day for a metric, aligned with `days`. Values whose effective kind is
 * modeled are left out (trendValueOf). `def.kind` is the registry kind; when it is not
 * given, only a value's own `kind` can mark it as modeled.
 */
export function dailyValues(
  def: Pick<MetricDef, 'id' | 'scope'> & { kind?: MetricKind },
  days: readonly DerivedDay[],
  sessionsByDay: ReadonlyMap<string, readonly DerivedSession[]>,
): Array<number | null> {
  // with no registry kind the value's own kind decides; an unmarked value is trendable
  const kindDef = { kind: def.kind ?? 'derived' }
  return days.map((d) => {
    if (def.scope === 'day') return trendValueOf(kindDef, d.metrics[def.id])
    const values: number[] = []
    for (const s of sessionsByDay.get(d.day) ?? []) {
      if (def.scope === 'session') {
        const v = trendValueOf(kindDef, s.metrics[def.id])
        if (v !== null) values.push(v)
      } else if (def.scope === 'void') {
        for (const vr of s.voids) {
          const v = trendValueOf(kindDef, vr.metrics[def.id])
          if (v !== null) values.push(v)
        }
      }
    }
    return finiteOrNull(median(values))
  })
}

/** Baseline points for one aligned series of daily values. */
export function baselineSeries(days: readonly DerivedDay[], values: ReadonlyArray<number | null>): BaselinePoint[] {
  return days.map((d, k) => {
    const window: number[] = []
    for (let j = Math.max(0, k - BASELINE_WINDOW_DAYS); j < k; j++) {
      const v = values[j]
      if (v !== null && v !== undefined) window.push(v)
    }
    const n = window.length
    const enough = n >= BASELINE_MIN_DAYS
    return {
      day: d.day,
      value: finiteOrNull(values[k] ?? null),
      median: enough ? finiteOrNull(median(window)) : null,
      mad: enough ? finiteOrNull(mad(window)) : null,
      n,
    }
  })
}

export function buildBaselines(
  registry: readonly MetricDef[],
  days: readonly DerivedDay[],
  sessions: readonly DerivedSession[],
): Record<string, BaselinePoint[]> {
  const sessionsByDay = new Map<string, DerivedSession[]>()
  for (const s of sessions) {
    const list = sessionsByDay.get(s.localDay)
    if (list === undefined) sessionsByDay.set(s.localDay, [s])
    else list.push(s)
  }
  const out: Record<string, BaselinePoint[]> = {}
  for (const def of registry) {
    // a modeled metric is never trended, whatever its `trendable` flag says
    if (!def.trendable || effectiveKind(def, undefined) === 'modeled') continue
    out[def.id] = baselineSeries(days, dailyValues(def, days, sessionsByDay))
  }
  return out
}
