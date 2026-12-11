/** Section 2: how many sessions, of what kind, over what stretch of calendar. */
import type { ProbeContext } from '../context.ts'
import { asArray, isZoneless } from '../access.ts'
import { show, table } from '../markdown.ts'
import { populationOf } from '../model.ts'
import type { SessionView } from '../model.ts'
import { byCountDesc, inc, pct, share } from '../stats.ts'
import { CategoryCounter, MIN_SUMMARY_N, OTHER_VALUE, otherValuesLabel } from '../kanon.ts'

const MAX_LISTED = 12
const DAY_MS = 86_400_000
const MIN_EMPTY_RUN = 3

function frequencyTable(
  heading: string,
  counts: ReadonlyMap<string, number>,
  total: number,
  otherDistinct = 0,
): string[] {
  const relabelled = new Map<string, number>()
  for (const [label, n] of counts) inc(relabelled, label === OTHER_VALUE ? otherValuesLabel(otherDistinct) : label, n)
  const entries = byCountDesc(relabelled)
  const rows = entries.slice(0, MAX_LISTED).map(([label, n]) => [label, String(n), pct(n, total)])
  const lines = table([heading, 'sessions', 'share'], rows)
  if (entries.length > MAX_LISTED) lines.push('', `${entries.length - MAX_LISTED} more distinct values not shown.`)
  return lines
}

function flagLabel(flag: boolean | null): string {
  return flag === null ? 'missing or not boolean' : String(flag)
}

function crossTab(sessions: readonly SessionView[]): string[] {
  const counts = new Map<string, number>()
  for (const s of sessions) inc(counts, `${flagLabel(s.hasStool)}|${flagLabel(s.hasUrination)}`)
  const present = (pick: (s: SessionView) => boolean | null): (boolean | null)[] =>
    [true, false, null].filter((flag) => flag !== null || sessions.some((s) => pick(s) === null))
  const columns = present((s) => s.hasUrination)
  return table(
    ['', ...columns.map((flag) => `hasUrination ${flagLabel(flag)}`)],
    present((s) => s.hasStool).map((stool) => [
      `hasStool ${flagLabel(stool)}`,
      ...columns.map((urination) => String(counts.get(`${flagLabel(stool)}|${flagLabel(urination)}`) ?? 0)),
    ]),
  )
}

export const NO_TAGS = '(no tags)'
export const OTHER_TAGS = '(other tags)'

/** A session's tags as one label, naming only the tags in `named`. */
export function tagSetLabel(tags: readonly string[], named: ReadonlySet<string>): string {
  if (tags.length === 0) return NO_TAGS
  const shown = tags.filter((tag) => named.has(tag)).map(show)
  if (shown.length < tags.length) shown.push(OTHER_TAGS)
  return shown.join(' + ')
}

interface Calendar {
  firstMonth: string
  lastMonth: string
  /** never printed: with the month range it can pin the first and last session dates */
  daysSpanned: number
  daysWithSessions: number
  /** days from the first day of firstMonth to the last day of lastMonth */
  daysInMonthRange: number
  emptyRuns: number
}

/**
 * Coverage of the month range as a coarse band. The exact share is not printed: with
 * the month range, an exact count of days can pin dates (2 days spanned across a month
 * boundary are the last and first day of those months).
 */
export function coverageBand(daysWithSessions: number, daysInMonthRange: number): string {
  const r = daysInMonthRange > 0 ? daysWithSessions / daysInMonthRange : 0
  if (r < 0.25) return 'under 25%'
  if (r < 0.5) return '25% to under 50%'
  if (r < 0.75) return '50% to under 75%'
  return '75% or more'
}

/** Calendar coverage in UTC days, from each session's startTime. */
export function calendarOf(startTimes: readonly number[]): Calendar | null {
  const days = [...new Set(startTimes.map((ms) => Math.floor(ms / DAY_MS)))].sort((a, b) => a - b)
  const first = days[0]
  const last = days.at(-1)
  if (first === undefined || last === undefined) return null
  let emptyRuns = 0
  for (const [i, day] of days.entries()) {
    const next = days[i + 1]
    if (next !== undefined && next - day - 1 >= MIN_EMPTY_RUN) emptyRuns += 1
  }
  const month = (day: number): string => new Date(day * DAY_MS).toISOString().slice(0, 7)
  const firstDate = new Date(first * DAY_MS)
  const lastDate = new Date(last * DAY_MS)
  const rangeStart = Date.UTC(firstDate.getUTCFullYear(), firstDate.getUTCMonth(), 1) / DAY_MS
  const rangeEnd = Date.UTC(lastDate.getUTCFullYear(), lastDate.getUTCMonth() + 1, 1) / DAY_MS
  return {
    firstMonth: month(first),
    lastMonth: month(last),
    daysSpanned: last - first + 1,
    daysWithSessions: days.length,
    daysInMonthRange: rangeEnd - rangeStart,
    emptyRuns,
  }
}

export function sessionsSection(ctx: ProbeContext): string[] {
  const { sessions, skippedSessions, categories } = ctx.model
  const total = sessions.length

  const byType = new Map<string, number>()
  const byStatus = new Map<string, number>()
  const byTag = new Map<string, number>()
  for (const s of sessions) {
    inc(byType, show(s.type))
    inc(byStatus, show(s.status))
    for (const tag of s.tags) inc(byTag, tag)
  }
  // Tags are never named (see model.ts): only how many there are, their shape, and how
  // many each session carries.
  const tagCounter = new CategoryCounter()
  const byTagCount = new Map<string, number>()
  for (const s of sessions) {
    const raw = asArray(s.body['tags']) ?? []
    tagCounter.addSession(raw)
    const n = new Set(raw.flatMap((t) => (typeof t === 'string' && t.trim() !== '' ? [t.trim().toLowerCase()] : []))).size
    inc(byTagCount, n === 0 ? NO_TAGS : n >= 3 ? '3 or more tags' : `${n} ${n === 1 ? 'tag' : 'tags'}`)
  }
  const distinctTags = tagCounter.tallies.size
  const enumTags = [...tagCounter.tallies.values()].filter((t) => t.enumLike).length

  const hasRowsFor = (s: SessionView, population: 'urination' | 'stool'): boolean =>
    [...s.bySeries.keys()].some((series) => populationOf(series) === population && !series.startsWith('bathroom-habits.'))
  const urineRowsNoFlag = sessions.filter((s) => s.hasUrination !== true && hasRowsFor(s, 'urination')).length
  const stoolRowsNoFlag = sessions.filter((s) => s.hasStool !== true && hasRowsFor(s, 'stool')).length
  const deleted = sessions.filter((s) => s.body['deletedAt'] !== undefined && s.body['deletedAt'] !== null).length

  const starts = sessions.flatMap((s) => (s.startMs === null ? [] : [s.startMs]))
  const calendar = calendarOf(starts)
  const zonelessStarts = sessions.filter((s) => isZoneless(s.body['startTime'])).length

  return [
    '## 2. Sessions',
    '',
    `- Sessions analysed: ${total}`,
    `- Entries skipped because they were not JSON objects: ${skippedSessions}`,
    `- Sessions with \`deletedAt\` set: ${share(deleted, total)}`,
    '',
    '### By type',
    '',
    ...frequencyTable('type', byType, total, categories.type.otherDistinct),
    '',
    '### hasStool by hasUrination',
    '',
    ...crossTab(sessions),
    '',
    `- Sessions carrying urine or pee rows without hasUrination true: ${urineRowsNoFlag}`,
    `- Sessions carrying stool rows without hasStool true: ${stoolRowsNoFlag}`,
    '',
    '### Tag sets',
    '',
    `Distinct tags: ${distinctTags} (${enumTags} shaped like enum tokens, ${distinctTags - enumTags} other). Tags are never named, whatever their shape or frequency: a tag can describe the person's health or habits.`,
    '',
    ...frequencyTable('tags on the session', byTagCount, total),
    '',
    '### Status values',
    '',
    ...frequencyTable('status', byStatus, total, categories.status.otherDistinct),
    '',
    '### Calendar coverage (UTC days, from startTime)',
    '',
    ...(calendar === null
      ? ['No session has a readable startTime.']
      : starts.length < MIN_SUMMARY_N
        ? [`- Calendar coverage withheld: ${starts.length} sessions with a readable startTime, fewer than ${MIN_SUMMARY_N}.`]
        : [
          `- Month range: ${calendar.firstMonth} to ${calendar.lastMonth}`,
          `- Days with at least one session, as a share of all days in those months: ${coverageBand(calendar.daysWithSessions, calendar.daysInMonthRange)}`,
          `- Runs of ${MIN_EMPTY_RUN} or more consecutive empty days: ${calendar.emptyRuns}`,
        ]),
    `- Sessions without a readable startTime: ${total - starts.length} (${zonelessStarts} of them zone-less)`,
  ]
}
