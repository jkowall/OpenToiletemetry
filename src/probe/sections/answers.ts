/** Section 1: one short computed answer per day-one question. */
import { THRONE_SERIES } from '../../contracts/throne.ts'
import { toNumber } from '../access.ts'
import { formatCounts, formatMagnitudes, hiddenSeriesLines, visibleSeries } from '../context.ts'
import type { ProbeContext } from '../context.ts'
import { show, table, yesNo } from '../markdown.ts'
import { agreement, latestNumber, ranked, rowsOf } from '../model.ts'
import type { SessionView } from '../model.ts'
import { SMALL_SESSIONS, compareText, fewSessions, formatRatio, numbersAgree, quartiles, rowCount, rowsPhrase, share } from '../stats.ts'
import { K_MIN_SESSIONS, MIN_SUMMARY_N } from '../kanon.ts'
import { wireFormatAnswers } from './questions.ts'

const S = THRONE_SERIES
/** A void is called slower than its flow implies when the ratio exceeds this. */
const RATIO_HIGH = 1.05
const RATIO_LOW = 0.95

function repeats(ctx: ProbeContext): string[] {
  const visible = visibleSeries(ctx, (stats) => stats.maxPerSession > 1)
  const total = visible.shown.length + visible.hidden
  if (total === 0) {
    return ['**(a) Does any series repeat within a session?** No. Every series seen has at most one row per session.']
  }
  // A series on fewer than 5 sessions is not named here: that it repeats, and how often,
  // is then one visit's own count of voids or evacuations.
  const named = visible.shown.filter(({ stats }) => !fewSessions(stats.sessions))
  const few = visible.shown.length - named.length
  return [
    `**(a) Does any series repeat within a session?** Yes, ${total} series:`,
    '',
    ...named.map(({ stats, label }) => {
      const sessionsRepeated = stats.twice + stats.thricePlus
      return `- ${show(label)}: max ${stats.maxPerSession} rows in one session; repeated in ${share(sessionsRepeated, stats.sessions)} of the sessions that carry it`
    }),
    ...(few > 0 ? [`- Series carried by fewer than ${K_MIN_SESSIONS} sessions that repeat: ${few} (not named; ${SMALL_SESSIONS})`] : []),
    ...hiddenSeriesLines(visible),
  ]
}

function flowPresence(ctx: ProbeContext): string[] {
  const urination = ctx.model.sessions.filter((s) => s.hasUrination === true)
  const has = (session: SessionView, series: string): boolean => rowsOf(session, series).length > 0
  const hasAnyFlow = (session: SessionView): boolean => has(session, S.urineFlowAvg) || has(session, S.urineFlowMax)

  const groups = new Map<string, { type: string; stool: boolean; sessions: SessionView[] }>()
  for (const session of urination) {
    const stool = session.hasStool === true
    const key = `${session.type}\u0000${stool}`
    const group = groups.get(key) ?? { type: session.type, stool, sessions: [] }
    group.sessions.push(session)
    groups.set(key, group)
  }
  const rows = [...groups.values()]
    .sort((a, b) => compareText(a.type, b.type) || Number(a.stool) - Number(b.stool))
    .map((group) => {
      const n = group.sessions.length
      return [
        show(group.type),
        yesNo(group.stool),
        String(n),
        share(group.sessions.filter((s) => has(s, S.urineFlowAvg)).length, n),
        share(group.sessions.filter((s) => has(s, S.urineFlowMax)).length, n),
        share(group.sessions.filter((s) => has(s, S.urineFlowAvg) && has(s, S.urineFlowMax)).length, n),
      ]
    })
  const elsewhere = ctx.model.sessions.filter((s) => s.hasUrination !== true && hasAnyFlow(s)).length
  return [
    `**(b) Are \`urine.flow.*\` series present?** In ${share(urination.filter(hasAnyFlow).length, urination.length)} of urination sessions (hasUrination true). Split by session type and by whether the session also has stool:`,
    '',
    ...table(
      ['session type', 'also has stool', 'urination sessions', 'with urine.flow.avg', 'with urine.flow.max', 'with both'],
      rows,
    ),
    '',
    `Sessions without hasUrination true that still carry a flow row: ${elsewhere}.`,
  ]
}

interface RatioSample {
  ratios: number[]
  sessionsUsed: number
  /** sessions carrying all three series, usable or not */
  sessionsSeen: number
  /** sessions carrying all three series but with different row counts */
  ambiguous: number
  /** matched rows where a value was missing, not numeric or not positive */
  unusable: number
}

/**
 * (V / Qavg) / activeSeconds per void. Rows are matched by rank, and only where the
 * three series have the same number of rows, mirroring the contract's void rule.
 */
export function activeTimeRatios(sessions: readonly SessionView[]): RatioSample {
  const sample: RatioSample = { ratios: [], sessionsUsed: 0, sessionsSeen: 0, ambiguous: 0, unusable: 0 }
  for (const session of sessions) {
    const volume = ranked(rowsOf(session, S.urineVolume))
    const flow = ranked(rowsOf(session, S.urineFlowAvg))
    const active = ranked(rowsOf(session, S.activeTimePee))
    if (volume.length === 0 || flow.length === 0 || active.length === 0) continue
    sample.sessionsSeen += 1
    if (flow.length !== volume.length || active.length !== volume.length) {
      sample.ambiguous += 1
      continue
    }
    let used = false
    for (const [k, volumeRow] of volume.entries()) {
      const v = toNumber(volumeRow.value)
      const q = toNumber(flow[k]?.value)
      const micros = toNumber(active[k]?.value)
      if (v === null || q === null || micros === null || v <= 0 || q <= 0 || micros <= 0) {
        sample.unusable += 1
        continue
      }
      sample.ratios.push(v / q / (micros / 1e6))
      used = true
    }
    if (used) sample.sessionsUsed += 1
  }
  return sample
}

function activeTime(ctx: ProbeContext): string[] {
  const question = '**(c) How does `active-time.pee` compare with volume / flow.avg?**'
  const sample = activeTimeRatios(ctx.model.sessions)
  const q = quartiles(sample.ratios)
  const skipped = `Skipped: sessions with unequal row counts across the three series ${sample.ambiguous}; matched rows with a missing, non-numeric or non-positive value ${rowCount(sample.unusable, sample.sessionsSeen)}.`
  if (q !== null && fewSessions(sample.sessionsUsed)) {
    // Voids from fewer than 5 sessions: the void count is a per-visit count and the
    // ratios are close to one visit's own values, whatever the number of voids.
    return [
      `${question} ${sample.sessionsUsed} sessions carry all three series; the number of voids, quartiles and shares are ${SMALL_SESSIONS}. ${skipped}`,
    ]
  }
  if (q === null) {
    return [
      `${question} Not answerable from this data: no void carries a usable \`urine.volume\`, \`urine.flow.avg\` and \`active-time.pee\` together. ${skipped}`,
    ]
  }
  if (q.n < MIN_SUMMARY_N) {
    // With fewer values each individual ratio can be solved for from the quartiles.
    return [
      `${question} ${q.n} voids in ${sample.sessionsUsed} sessions carry all three series. Quartiles and shares are withheld below ${MIN_SUMMARY_N} voids. ${skipped}`,
    ]
  }
  const above = sample.ratios.filter((r) => r > RATIO_HIGH).length
  const below = sample.ratios.filter((r) => r < RATIO_LOW).length
  return [
    `${question} Ratio (V / Qavg) / activeSeconds, reading \`active-time.pee\` as microseconds, over ${q.n} voids in ${sample.sessionsUsed} sessions: Q1 ${formatRatio(q.q1)}, median ${formatRatio(q.median)}, Q3 ${formatRatio(q.q3)}. Share above ${RATIO_HIGH}: ${share(above, q.n)}. Share below ${RATIO_LOW}: ${share(below, q.n)}. A ratio near 1 means active time is the flow time; above 1 means the active time is shorter than volume / average flow implies. ${skipped}`,
  ]
}

function formatOf(ctx: ProbeContext, series: string): string {
  const stats = ctx.series.get(series)
  if (stats === undefined) return `- \`${series}\`: not seen in any session.`
  return `- \`${series}\` (${rowsPhrase(stats.rows, stats.sessions)}): format ${formatCounts(stats.classes, stats.rows, stats.sessions)}. Magnitude: ${formatMagnitudes(stats)}.`
}

function formats(ctx: ProbeContext): string[] {
  return [
    '**(d) What do osmolality and colour look like?**',
    '',
    formatOf(ctx, S.urineOsmolality),
    formatOf(ctx, S.urineColor),
  ]
}

function evacuations(ctx: ProbeContext): string[] {
  const stool = ctx.model.sessions.filter((s) => s.hasStool === true)
  const field = (session: SessionView): number | null => toNumber(session.habits?.['numberOfEvacuations'])
  const usable = stool.map(field).filter((n): n is number => n !== null)
  const vsSeries = agreement(ctx.model.sessions, field, (s) => latestNumber(s, S.habitsEvacuations), numbersAgree)
  const vsVolumeRows = agreement(
    ctx.model.sessions,
    field,
    (s) => {
      const count = rowsOf(s, S.pooVolume).length
      return count > 0 ? count : null
    },
    numbersAgree,
  )
  return [
    '**(e) What does `numberOfEvacuations` look like?**',
    '',
    `- Stool sessions (hasStool true) with a numeric \`bathroomHabits.numberOfEvacuations\`: ${share(usable.length, stool.length)}.`,
    `- Of those, share with a value above 1: ${share(usable.filter((n) => n > 1).length, usable.length)}.`,
    `- Equal to the \`${S.habitsEvacuations}\` series, where a session has both: ${share(vsSeries.agree, vsSeries.both)}.`,
    `- Equal to the number of \`${S.pooVolume}\` rows, where a session has both: ${share(vsVolumeRows.agree, vsVolumeRows.both)}.`,
  ]
}

export function dayOneAnswers(ctx: ProbeContext): string[] {
  return [
    '## 1. Day-one answers',
    '',
    ...repeats(ctx),
    '',
    ...flowPresence(ctx),
    '',
    ...activeTime(ctx),
    '',
    ...formats(ctx),
    '',
    ...evacuations(ctx),
    '',
    ...wireFormatAnswers(ctx),
  ]
}
