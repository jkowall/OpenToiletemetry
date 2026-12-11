/** Section 4: which keys the detail bodies really carry. Key names and counts only. */
import { jsType } from '../access.ts'
import type { ProbeContext } from '../context.ts'
import { code, show, table } from '../markdown.ts'
import { byCountDesc, compareText, inc, pct, rowCount } from '../stats.ts'
import { hiddenNamesLine } from '../kanon.ts'
import type { NamePolicy } from '../kanon.ts'
import { DOCUMENTED_INSIGHT_KEYS, DOCUMENTED_METRIC_ROW_KEYS, DOCUMENTED_TOP_LEVEL_KEYS } from '../model.ts'

export { DOCUMENTED_TOP_LEVEL_KEYS } from '../model.ts'

interface KeyTally {
  sessions: number
  types: Map<string, number>
}

function typeSummary(types: ReadonlyMap<string, number>): string {
  return byCountDesc(types)
    .map(([type, n]) => `${type} ${n}`)
    .join(', ')
}

function documentedCell(key: string, documented: readonly string[]): string {
  return documented.includes(key) ? 'yes' : '**NOT DOCUMENTED**'
}

function neverSeen(documented: readonly string[], seen: ReadonlySet<string>): string {
  const absent = documented.filter((key) => !seen.has(key))
  return absent.length === 0 ? 'none' : absent.map(code).join(', ')
}

export function keysSection(ctx: ProbeContext): string[] {
  const { sessions, names } = ctx.model
  const total = sessions.length

  const topLevel = new Map<string, KeyTally>()
  const insightKeys = new Map<string, number>()
  const rowKeys = new Map<string, number>()
  let withInsights = 0
  let rows = 0
  let malformedRows = 0
  let sessionsWithRows = 0
  for (const session of sessions) {
    for (const [key, value] of Object.entries(session.body)) {
      const tally = topLevel.get(key) ?? { sessions: 0, types: new Map<string, number>() }
      tally.sessions += 1
      inc(tally.types, jsType(value))
      topLevel.set(key, tally)
    }
    if (session.insights !== null) {
      withInsights += 1
      for (const key of Object.keys(session.insights)) inc(insightKeys, key)
    }
    malformedRows += session.malformedRows
    if (session.rows.length > 0) sessionsWithRows += 1
    for (const row of session.rows) {
      rows += 1
      for (const key of row.keys) inc(rowKeys, key)
    }
  }

  /** Rows whose key may be printed, and the number of keys that may not. */
  const visible = <T,>(entries: Iterable<[string, T]>, policy: NamePolicy): { rows: [string, string, T][]; hidden: number } => {
    const rows: [string, string, T][] = []
    let hidden = 0
    for (const [key, value] of entries) {
      const label = policy.label(key)
      if (label === null) hidden += 1
      else rows.push([key, label, value])
    }
    rows.sort((a, b) => compareText(a[0], b[0]))
    return { rows, hidden }
  }
  const top = visible(topLevel.entries(), names.topLevel)
  const topRows = top.rows.map(([key, label, tally]) => [
    show(label),
    String(tally.sessions),
    pct(tally.sessions, total),
    documentedCell(key, DOCUMENTED_TOP_LEVEL_KEYS),
    typeSummary(tally.types),
  ])
  /** `sessions` gates counts that are not themselves session counts (see rowCount). */
  const countRows = (
    counts: ReadonlyMap<string, number>,
    denominator: number,
    documented: readonly string[],
    policy: NamePolicy,
    sessions?: number,
  ) => {
    const v = visible(counts.entries(), policy)
    return {
      rows: v.rows.map(([key, label, n]) => [
        show(label),
        sessions === undefined ? String(n) : rowCount(n, sessions),
        pct(n, denominator, sessions),
        documentedCell(key, documented),
      ]),
      hidden: v.hidden,
    }
  }
  const insight = countRows(insightKeys, withInsights, DOCUMENTED_INSIGHT_KEYS, names.insight)
  const rowKeyRows = countRows(rowKeys, rows, DOCUMENTED_METRIC_ROW_KEYS, names.metricRow, sessionsWithRows)
  const hiddenLine = (n: number, what: string): string[] => (n > 0 ? ['', hiddenNamesLine(n, what)] : [])

  return [
    '## 4. Keys seen in detail bodies',
    '',
    '### Top-level keys',
    '',
    ...table(['key', 'sessions', 'share', 'documented', 'JS types of the value'], topRows),
    ...hiddenLine(top.hidden, 'top-level keys'),
    '',
    `Documented top-level keys never seen: ${neverSeen(DOCUMENTED_TOP_LEVEL_KEYS, new Set(topLevel.keys()))}.`,
    '',
    '### Insight keys (keys only, the text is never read into this report)',
    '',
    `Sessions with an insights object: ${withInsights} of ${total}.`,
    '',
    ...table(['insight key', 'sessions', 'share of sessions with insights', 'documented'], insight.rows),
    ...hiddenLine(insight.hidden, 'insight keys'),
    '',
    '### Metric row keys',
    '',
    `Metric rows: ${rowCount(rows, sessionsWithRows)}. Entries of a metrics array that were not objects: ${malformedRows}.`,
    '',
    ...table(['row key', 'rows', 'share of rows', 'documented'], rowKeyRows.rows),
    ...hiddenLine(rowKeyRows.hidden, 'metric row keys'),
  ]
}
