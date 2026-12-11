import type { DerivedDataset, DerivedDay, DerivedSession, MetricDef } from '../../../src/contracts/derived.ts'
import { M } from '../../../src/contracts/metric-ids.ts'
import { effectiveKind, trendValueOf } from '../../../src/derive/baselines.ts'
import { fmtHour, localClock, parseDay } from '#source/ui-core/lib/format.ts'
import { sessionDuration } from '../session/records.ts'
import { coverageLabel, missingFieldsNote } from '../../lib/coverage.ts'
import { sessionKind, type SessionKind } from '#source/ui-core/lib/shape.ts'

export const kindLabels: Record<SessionKind, string> = {
  urine: 'Urination', stool: 'Bowel movement', both: 'Combined', other: 'Other',
}
export const undated = 'Date unavailable'

export interface TraceDay {
  day: string
  summary?: DerivedDay
  sessions: DerivedSession[]
  epoch: boolean
  coverage: string
}

export function traceDays(dataset: DerivedDataset): TraceDay[] {
  const entries = new Map<string, TraceDay>()
  const epochDays = new Set(dataset.epochs.map(e => e.day))
  function row(key: string): TraceDay {
    const day = parseDay(key) ? key : undated
    let entry = entries.get(day)
    if (!entry) {
      entry = { day, epoch: epochDays.has(day), sessions: [], coverage: 'No day summary' }
      entries.set(day, entry)
    }
    return entry
  }
  for (const day of dataset.days) {
    const entry = row(day.day)
    entry.summary = day
    entry.coverage = coverageLabel(day)
  }
  for (const s of dataset.sessions) {
    const day = parseDay(s.localDay) ? s.localDay : traceClock(s, dataset.settings.timezone)?.day
    row(day ?? undated).sessions.push(s)
  }
  return [...entries.values()].sort((a, b) => a.day === undated ? 1 : b.day === undated ? -1 : b.day.localeCompare(a.day))
}

export function coverageNote(row: TraceDay): string {
  if (!row.summary) return row.coverage
  if (row.summary.inGap || !row.summary.coverageOk) {
    return row.summary.metrics[M.dayUrineVolume]?.reason ?? row.coverage
  }
  // Timing coverage met does not mean every field is present (release C4).
  const missing = missingFieldsNote(row.summary)
  return missing ? row.coverage + '; ' + missing : row.coverage
}

function traceClock(s: DerivedSession, timezone: string) {
  // Validation uses midnight for a missing hour. Compute the local time from the recorded instant.
  return typeof s.start === 'string' && /^\d{4}-\d\d-\d\dT.*(?:Z|[+-]\d\d:\d\d)$/i.test(s.start)
    ? localClock(s.start, timezone) : null
}

export function dayTotal(row: TraceDay, id: string, def: MetricDef | undefined): string | number {
  const day = row.summary
  const value = day?.metrics[id]
  if (day?.inGap || (id === M.dayVoidCount && !day?.coverageOk) || value?.v === null) {
    return value?.reason ?? coverageNote(row)
  }
  const n = trendValueOf(def ?? { kind: 'derived' }, value)
  if (n === null) return 'No observed day total'
  return effectiveKind(def, value) === 'measured' ? n + ' (measured)' : n
}

export function windowSpans(days: TraceDay[], filter: string, timezone: string) {
  return days.flatMap(d => d.sessions.flatMap(s => {
    const kind = sessionKind(s)
    if (filter !== 'all' && kind !== filter) return []
    const hour = traceClock(s, timezone)?.hour ?? null
    const duration = sessionDuration(s)
    const end = hour === null || duration.seconds === null || duration.kind === 'modeled' ? null : Math.min(24, hour + duration.seconds / 3600)
    const startText = hour === null ? 'Time unavailable' : fmtHour(hour)
    const durationText = duration.text
    const label = [d.day, startText + (hour === null ? '' : ' (derived local time)'), kindLabels[kind],
      durationText + (duration.kind ? ` elapsed (${duration.kind})` : ''), s.lateUpdate ? 'Record updated late' : ''].filter(Boolean).join('\n')
    return [{ id: s.id, day: d.day, hour, end, kind, durationKind: duration.kind, startText, durationText, late: s.lateUpdate, label }]
  }))
}
export type TraceSpan = ReturnType<typeof windowSpans>[number]

/** Keep sessions already in progress at the left edge of an inspected hour. */
export function hourWindow(spans: TraceSpan[], hour: number): TraceSpan[] {
  if (hour < 0) return spans
  return spans.filter(s => s.hour !== null && s.hour < hour + 1 && (s.hour >= hour || (s.end !== null && s.end > hour)))
}
