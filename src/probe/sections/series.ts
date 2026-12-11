/** Section 5: the field-coverage matrix, one row per metric series. */
import { DOCUMENTED_SERIES } from '../../contracts/throne.ts'
import { formatCounts, formatMagnitudes, hiddenSeriesLines, visibleSeries } from '../context.ts'
import type { ProbeContext } from '../context.ts'
import { code, show, table } from '../markdown.ts'
import { LISTABLE_SERIES } from '../series-stats.ts'
import type { SeriesStats } from '../series-stats.ts'
import { MIN_SHARE_DENOMINATOR, SMALL_SESSIONS, byCountDesc, compareText, fewSessions, inc, pct, rowCount, share } from '../stats.ts'
import { K_MIN_SESSIONS, OTHER_VALUE, otherValuesLabel } from '../kanon.ts'

const MAX_DISTINCT = 12
const MAX_SHAPES = 4

function populationCell(stats: SeriesStats, urination: number, stool: number): string {
  if (stats.population === null) return 'n/a'
  const total = stats.population === 'urination' ? urination : stool
  if (total > 0 && total < MIN_SHARE_DENOMINATOR) return `${pct(stats.populationSessions, total)} (of ${total} ${stats.population})`
  return `${pct(stats.populationSessions, total)} of ${stats.population}`
}

function listed(
  counts: ReadonlyMap<string, number>,
  total: number,
  cap: number,
  format: (label: string) => string,
  sessions: number,
): string {
  if (fewSessions(sessions)) {
    // Row counts from fewer than 5 sessions are per-visit counts: labels only, in name order.
    const labels = [...counts.keys()].sort(compareText)
    const shown = labels.slice(0, cap).map(format)
    if (labels.length > cap) shown.push(`${labels.length - cap} more not shown`)
    return `${shown.join('; ')} (counts and shares ${SMALL_SESSIONS})`
  }
  const entries = byCountDesc(counts)
  const shown = entries
    .slice(0, cap)
    .map(([label, n]) => (total < MIN_SHARE_DENOMINATOR ? `${format(label)} (${n})` : `${format(label)} ${pct(n, total)} (${n})`))
  if (entries.length > cap) shown.push(`${entries.length - cap} more not shown`)
  return shown.join('; ')
}

/**
 * The vocabulary of a stool class series: the values that may be named, in name order,
 * with no count or share. A count or share per value is the account owner's own stool
 * profile ("`floating` 100.0%" is every visit's buoyancy). A single nameable value is not
 * named either, since naming the only value would give every visit's value.
 */
function vocabulary(stats: SeriesStats): string {
  const named = [...(stats.distinct?.keys() ?? [])].filter((label) => label !== OTHER_VALUE).sort(compareText)
  const other = stats.distinctPolicy?.otherDistinct ?? 0
  if (named.length < 2) {
    const n = named.length + other
    const why =
      named.length === 0
        ? `none is a documented or enum token seen in at least ${K_MIN_SESSIONS} sessions`
        : 'only one value may be named, and naming it would give every visit\'s value'
    return `${n} distinct ${n === 1 ? 'value' : 'values'}, none named (${why})`
  }
  const shown = named.slice(0, MAX_DISTINCT).map(show)
  const more = named.length - shown.length
  return `${shown.join(', ')}${more > 0 ? `, and ${more} more not shown` : ''}; ${otherValuesLabel(other).slice(1, -1)} not named. Counts and shares per value are not shown.`
}

export function seriesSection(ctx: ProbeContext): string[] {
  const { sessions } = ctx.model
  const total = sessions.length
  const urination = sessions.filter((s) => s.hasUrination === true).length
  const stool = sessions.filter((s) => s.hasStool === true).length
  const visible = visibleSeries(ctx)
  const all = visible.shown.map((v) => v.stats)
  const labels = new Map(visible.shown.map((v) => [v.stats.name, v.label]))
  const label = (stats: SeriesStats): string => show(labels.get(stats.name) ?? '(not named)')

  const presence = all.map((stats) => [
    label(stats),
    stats.documented ? 'documented' : '**UNKNOWN**',
    String(stats.sessions),
    pct(stats.sessions, total),
    populationCell(stats, urination, stool),
    // How many rows one visit carried is that visit's count of voids or evacuations.
    rowCount(stats.once, stats.sessions),
    rowCount(stats.twice, stats.sessions),
    rowCount(stats.thricePlus, stats.sessions),
    rowCount(stats.maxPerSession, stats.sessions),
  ])
  const formats = all.map((stats) => [
    label(stats),
    rowCount(stats.rows, stats.sessions),
    formatCounts(stats.classes, stats.rows, stats.sessions),
    formatMagnitudes(stats),
    stats.parseRule ?? 'none',
    stats.parseRule === null ? 'n/a' : share(stats.failingRule, stats.rows, stats.sessions),
  ])

  const shapes = all
    .filter((stats) => stats.shapes.size > 0)
    .map((stats) => `- ${label(stats)}: ${listed(stats.shapes, stats.rows, MAX_SHAPES, code, stats.sessions)}`)
  const categoricals = LISTABLE_SERIES.map((name) => {
    const stats = ctx.series.get(name)
    return stats === undefined || stats.distinct === null
      ? `- ${code(name)}: not seen`
      : `- ${code(name)}: ${vocabulary(stats)}`
  })
  const neverSeen = DOCUMENTED_SERIES.filter((name) => !ctx.series.has(name))

  return [
    '## 5. Series',
    '',
    `Denominators: ${total} sessions, ${urination} urination sessions (hasUrination true), ${stool} stool sessions (hasStool true).`,
    '',
    '### Presence and multiplicity',
    '',
    ...table(
      ['series', 'status', 'sessions', '% of all', '% of relevant sessions', 'sessions with 1 row', '2 rows', '3+ rows', 'max rows'],
      presence,
    ),
    ...hiddenSeriesLines(visible),
    '',
    `Documented series never seen: ${neverSeen.length === 0 ? 'none' : neverSeen.map(code).join(', ')}.`,
    '',
    '### Value formats',
    '',
    'Magnitude buckets are powers of ten: "1e2 to 1e3" means from 100 up to, not including, 1000. "failing parse rule" is the share of rows that would become null under the rule in SERIES_PARSE.',
    '',
    ...table(['series', 'rows', 'format classes', 'magnitude buckets', 'parse rule', 'failing parse rule'], formats),
    ...hiddenSeriesLines(visible),
    '',
    '### JSON value shapes',
    '',
    ...(shapes.length === 0 ? ['No series carried JSON values.'] : shapes),
    '',
    `Key names inside \`user-input.*\` values are withheld; only their number and value types are shown. Inside an undocumented series a key is named only when it looks like a schema identifier and occurs in at least ${K_MIN_SESSIONS} sessions.`,
    '',
    '### Distinct values of the stool class series',
    '',
    `A value is named only when it is a documented class token (or an enum token), occurs in at least ${K_MIN_SESSIONS} sessions, and at least 2 values may be named. Values are listed without counts or shares.`,
    '',
    ...categoricals,
  ]
}
