import type { ProbeModel } from './model.ts'
import type { SeriesStats } from './series-stats.ts'
import { K_MIN_SESSIONS, MIN_SUMMARY_N } from './kanon.ts'
import { MIN_SHARE_DENOMINATOR, SMALL_SESSIONS, byCountDesc, compareText, fewSessions, pct, rowsPhrase } from './stats.ts'

/** Everything a report section needs. Sections are pure functions of this. */
export interface ProbeContext {
  model: ProbeModel
  series: ReadonlyMap<string, SeriesStats>
}

export type Section = (ctx: ProbeContext) => string[]

/** Sessions that carry at least one metric row: the gate for any count over all rows. */
export function rowSessions(ctx: ProbeContext): number {
  return ctx.model.sessions.filter((s) => s.rows.length > 0).length
}

/**
 * "label 90.0% (9); other 10.0% (1)", largest first. Labels must already be printable.
 * `sessions` is the number of sessions behind the counts when they count rows: below
 * 5 only the labels are printed, in name order, since the counts are per-session counts.
 */
export function formatCounts(counts: ReadonlyMap<string, number>, total: number, sessions?: number): string {
  if (counts.size === 0) return 'none'
  if (fewSessions(sessions)) {
    return `${[...counts.keys()].sort(compareText).join('; ')} (counts and shares ${SMALL_SESSIONS})`
  }
  // Below MIN_SHARE_DENOMINATOR the percentage is withheld and only the count is printed.
  return byCountDesc(counts)
    .map(([label, n]) => (total < MIN_SHARE_DENOMINATOR ? `${label} (${n})` : `${label} ${pct(n, total)} (${n})`))
    .join('; ')
}

/** Magnitude buckets in ascending numeric order. */
export function formatMagnitudes(stats: SeriesStats): string {
  if (stats.numericRows === 0) return 'n/a (no numeric values)'
  // On fewer than 5 sessions a bucket is close to one visit's own value.
  if (fewSessions(stats.sessions)) return `withheld (${SMALL_SESSIONS})`
  if (stats.numericRows < MIN_SUMMARY_N) return `withheld (${stats.numericRows} numeric values, fewer than ${MIN_SUMMARY_N})`
  return [...stats.magnitudes.entries()]
    .sort((a, b) => a[1].order - b[1].order)
    .map(([label, bucket]) => `${label}: ${pct(bucket.count, stats.numericRows)} (${bucket.count})`)
    .join('; ')
}

export interface VisibleSeries {
  /** series whose name may be printed, sorted by name, with their printable label */
  shown: { stats: SeriesStats; label: string }[]
  /** undocumented series that may not be named (see kanon.ts) */
  hidden: number
  hiddenRows: number
  /** sessions carrying at least one of the hidden series */
  hiddenSessions: number
}

/** Splits the series into those that may be named and a count of the rest. */
export function visibleSeries(ctx: ProbeContext, filter: (stats: SeriesStats) => boolean = () => true): VisibleSeries {
  const out: VisibleSeries = { shown: [], hidden: 0, hiddenRows: 0, hiddenSessions: 0 }
  const hiddenNames = new Set<string>()
  for (const stats of ctx.series.values()) {
    if (!filter(stats)) continue
    const label = ctx.model.names.series.label(stats.name)
    if (label === null) {
      out.hidden += 1
      out.hiddenRows += stats.rows
      hiddenNames.add(stats.name)
    } else out.shown.push({ stats, label })
  }
  if (hiddenNames.size > 0) {
    out.hiddenSessions = ctx.model.sessions.filter((s) => [...s.bySeries.keys()].some((name) => hiddenNames.has(name))).length
  }
  out.shown.sort((a, b) => (a.stats.name < b.stats.name ? -1 : a.stats.name > b.stats.name ? 1 : 0))
  return out
}

/** The line under a table that left out series it may not name; empty when none. */
export function hiddenSeriesLines(v: VisibleSeries): string[] {
  if (v.hidden === 0) return []
  return [
    '',
    `Undocumented series counted but not named: ${v.hidden} (${rowsPhrase(v.hiddenRows, v.hiddenSessions)}; fewer than ${K_MIN_SESSIONS} sessions, or not shaped like a schema series name).`,
  ]
}
