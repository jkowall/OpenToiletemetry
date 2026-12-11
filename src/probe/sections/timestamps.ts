/** Section 6: where metric timestamps sit inside a session, and what format they use. */
import { THRONE_SERIES } from '../../contracts/throne.ts'
import { timestampFormat } from '../classify.ts'
import { formatCounts, hiddenSeriesLines, rowSessions, visibleSeries } from '../context.ts'
import type { ProbeContext } from '../context.ts'
import { code, show, table } from '../markdown.ts'
import { rowsOf } from '../model.ts'
import type { MetricRow, SessionView } from '../model.ts'
import { inc, pct, rowCount, share } from '../stats.ts'
import { isZoneless } from '../access.ts'

/** Identity of a timestamp: the instant when readable, otherwise the raw text. */
function instantKey(row: MetricRow): string {
  return row.tsMs !== null ? `t:${row.tsMs}` : `raw:${JSON.stringify(row.timestamp) ?? 'absent'}`
}

function earliest(rows: readonly MetricRow[]): number | null {
  const times = rows.flatMap((row) => (row.tsMs === null ? [] : [row.tsMs]))
  return times.length === 0 ? null : Math.min(...times)
}

function sharedTimestamp(sessions: readonly SessionView[]): string[] {
  const multiRow = sessions.filter((s) => s.rows.length >= 2)
  const single = multiRow.filter((s) => new Set(s.rows.map(instantKey)).size === 1)
  const atStart = single.filter((s) => s.startMs !== null && s.rows[0]?.tsMs === s.startMs).length
  const atEnd = single.filter((s) => s.endMs !== null && s.rows[0]?.tsMs === s.endMs).length
  return [
    `- Sessions where every metric row shares one identical timestamp: ${share(single.length, multiRow.length)} of sessions with 2 or more rows`,
    `- Of those, the shared timestamp equals startTime in ${atStart} and endTime in ${atEnd}`,
  ]
}

function ordering(sessions: readonly SessionView[]): string[] {
  let withBoth = 0
  let comparable = 0
  let differ = 0
  for (const session of sessions) {
    const urine = rowsOf(session, THRONE_SERIES.urineVolume)
    const stool = session.rows.filter((row) => row.series.startsWith('poo.'))
    if (urine.length === 0 || stool.length === 0) continue
    withBoth += 1
    const firstUrine = earliest(urine)
    const firstStool = earliest(stool)
    if (firstUrine === null || firstStool === null) continue
    comparable += 1
    if (firstUrine !== firstStool) differ += 1
  }
  return [
    `- Sessions with both \`urine.volume\` and at least one \`poo.*\` row: ${withBoth} (${comparable} with readable timestamps on both)`,
    `- Of those, earliest \`urine.volume\` timestamp differs from the earliest \`poo.*\` timestamp, so the order of events is recoverable: ${share(differ, comparable)}`,
  ]
}

const SESSION_TIME_FIELDS = ['startTime', 'endTime', 'created', 'updated', 'deletedAt'] as const

/** How many zone-less timestamps were left out of placement and ordering. */
function zonelessExcluded(sessions: readonly SessionView[], withRows: number): string {
  let rows = 0
  let fields = 0
  for (const session of sessions) {
    for (const field of SESSION_TIME_FIELDS) if (isZoneless(session.body[field])) fields += 1
    for (const row of session.rows) if (isZoneless(row.timestamp)) rows += 1
  }
  return `Zone-less timestamps are unusable under the contract and are excluded from every placement and ordering statistic in this report. Excluded: metric row timestamps ${rowCount(rows, withRows)}; session times (${SESSION_TIME_FIELDS.join(', ')}) ${fields}.`
}

function formatsTable(sessions: readonly SessionView[], withRows: number): string[] {
  const rows = SESSION_TIME_FIELDS.map((field) => {
    const formats = new Map<string, number>()
    for (const session of sessions) inc(formats, timestampFormat(session.body[field]))
    return [code(field), formatCounts(formats, sessions.length)]
  })
  const metricFormats = new Map<string, number>()
  let metricRows = 0
  for (const session of sessions) {
    for (const row of session.rows) {
      metricRows += 1
      inc(metricFormats, timestampFormat(row.timestamp))
    }
  }
  rows.push(['metric row `timestamp`', formatCounts(metricFormats, metricRows, withRows)])
  return table(['field', 'formats seen'], rows)
}

export function timestampsSection(ctx: ProbeContext): string[] {
  const { sessions } = ctx.model
  const withRows = rowSessions(ctx)
  const visible = visibleSeries(ctx)
  const placementRows = visible.shown
    .map(({ stats, label }) => {
      const p = stats.placement
      return [
        show(label),
        rowCount(stats.rows, stats.sessions),
        pct(p.before, stats.rows, stats.sessions),
        pct(p.atStart, stats.rows, stats.sessions),
        pct(p.inside, stats.rows, stats.sessions),
        pct(p.atEnd, stats.rows, stats.sessions),
        pct(p.after, stats.rows, stats.sessions),
        pct(p.unplaced, stats.rows, stats.sessions),
      ]
    })
  return [
    '## 6. Metric timestamps',
    '',
    'Share of each series\' rows by where the row timestamp falls relative to the session. "unplaced" means the row timestamp, startTime or endTime could not be read or has no zone. Shares are shown only for series carried by at least 5 sessions.',
    '',
    zonelessExcluded(sessions, withRows),
    '',
    ...table(
      ['series', 'rows', 'before start', 'equal to startTime', 'strictly inside', 'equal to endTime', 'after end', 'unplaced'],
      placementRows,
    ),
    ...hiddenSeriesLines(visible),
    '',
    ...sharedTimestamp(sessions),
    ...ordering(sessions),
    '',
    '### Timestamp formats',
    '',
    ...formatsTable(sessions, withRows),
  ]
}
