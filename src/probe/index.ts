/**
 * Day-one field-coverage probe.
 *
 * Turns one account's raw sessions into a markdown report that answers the open
 * questions about how the Throne Personal API behaves in practice, without revealing
 * the owner's health data. The report holds counts, percentages, key and series names,
 * format classes, order-of-magnitude buckets and quartiles of dimensionless ratios.
 * It never holds a measurement value, an id, a name, insight text, a user-entered
 * value, or an exact date or time, so it is safe to hand to an assistant or paste
 * into a public issue.
 *
 * Pure: no I/O, no clock, no randomness. The same input always gives the same report.
 */
import { NON_AFFILIATION, WELLNESS_NOTE } from '../contracts/legal.ts'
import { asDict } from './access.ts'
import type { ProbeContext, Section } from './context.ts'
import { buildProbeModel } from './model.ts'
import type { ProbeInput } from './model.ts'
import { collectSensitive, scrubReport } from './redact.ts'
import { dayOneAnswers } from './sections/answers.ts'
import { habitsSection } from './sections/habits.ts'
import { keysSection } from './sections/keys.ts'
import { scoresSection } from './sections/scores.ts'
import { seriesSection } from './sections/series.ts'
import { sessionsSection } from './sections/sessions.ts'
import { summarySection } from './sections/summary.ts'
import { timestampsSection } from './sections/timestamps.ts'
import { computeSeriesStats } from './series-stats.ts'
import { K_MIN_SESSIONS, MIN_SUMMARY_N } from './kanon.ts'
import type { ProbeModel } from './model.ts'

function foldedValues(model: ProbeModel, ctx: ProbeContext): number {
  const { type, status, tags } = model.categories
  let n = type.otherDistinct + status.otherDistinct + tags.otherDistinct
  for (const stats of ctx.series.values()) n += stats.distinctPolicy?.otherDistinct ?? 0
  return n
}

function hiddenNames(model: ProbeModel): number {
  return Object.values(model.names).reduce((n, policy) => n + policy.hidden, 0)
}

export type { ProbeInput } from './model.ts'

const TITLE = '# OpenToiletemetry field-coverage probe'

/** A plain version string such as 0.1.0 or 1.2.3-rc.1+build.5; nothing date- or id-like. */
const VERSION_RE = /^v?\d{1,4}(?:\.\d{1,4}){0,3}(?:[-+][0-9A-Za-z]{1,16}(?:\.[0-9A-Za-z]{1,16}){0,3}){0,2}$/

function versionText(toolVersion: unknown): string {
  return typeof toolVersion === 'string' && VERSION_RE.test(toolVersion) && !/\d{4}-\d{2}-\d{2}/.test(toolVersion)
    ? ` ${toolVersion}`
    : ''
}

/**
 * The opening lines. The first paragraph carries the full non-affiliation line and the
 * wellness note from legal.ts (HON-06): the report is often pasted outside the app.
 */
function preamble(toolVersion: unknown): string[] {
  return [
    `Generated locally by OpenToiletemetry${versionText(toolVersion)}, an unofficial client for the Throne Personal API, from the raw data on this machine. Nothing was sent anywhere to produce it; it describes the shape of one account's raw data so the open questions about the API can be answered. ${NON_AFFILIATION} ${WELLNESS_NOTE}`,
    '',
    '**Contains:** counts, shares, key and series names, format classes, order-of-magnitude buckets, quartiles of dimensionless ratios, and months (YYYY-MM).',
    '',
    '**Does not contain:** any measurement value, score, user-entered value, insight text, id, name, token, or exact date or time.',
    '',
    `**Privacy rules:** tags are never named; a categorical value (type, status, class value) is named only when it occurs in at least ${K_MIN_SESSIONS} sessions and is documented or enum-shaped; an undocumented key or series name only when it occurs in at least ${K_MIN_SESSIONS} sessions and looks like a schema identifier; a share needs a denominator of at least ${K_MIN_SESSIONS}, and any share, row count or magnitude summary of metric rows needs at least ${K_MIN_SESSIONS} contributing sessions; quartiles, ranges and ratio summaries need at least ${MIN_SUMMARY_N} values. Zone-less timestamps are treated as unusable.`,
  ]
}

const SECTIONS: readonly Section[] = [
  dayOneAnswers,
  sessionsSection,
  summarySection,
  keysSection,
  seriesSection,
  timestampsSection,
  habitsSection,
  scoresSection,
]

function noDataReport(skippedSessions: number, indexSupplied: boolean, toolVersion: unknown): string {
  return [
    TITLE,
    '',
    ...preamble(toolVersion),
    '',
    '## No data',
    '',
    `There is no data to describe: no sessions were supplied${indexSupplied ? ' and the raw index has no entries' : ' and no raw index was supplied'}. Run a sync first, then run the probe again.`,
    ...(skippedSessions > 0
      ? ['', `Entries skipped because they were not JSON objects: ${skippedSessions}.`]
      : []),
    '',
  ].join('\n')
}

/**
 * Builds the probe report as markdown.
 *
 * `sessions` are the current detail bodies (one per id). `index` is the raw store
 * index when available; without it the list summary comparisons are skipped.
 * Every field of every session may be missing or of the wrong type.
 */
export function buildProbeReport(input: ProbeInput): string {
  const model = buildProbeModel(input)
  const toolVersion = asDict(input)?.['toolVersion']
  const indexEntries = model.index?.entries.length ?? 0
  if (model.sessions.length === 0 && indexEntries === 0) {
    return noDataReport(model.skippedSessions, model.index !== null, toolVersion)
  }

  const ctx: ProbeContext = { model, series: computeSeriesStats(model) }
  const body = [
    TITLE,
    '',
    ...preamble(toolVersion),
    '',
    `Sessions analysed: ${model.sessions.length}. Raw index: ${model.index === null ? 'not supplied' : `${indexEntries} entries`}.`,
    ...SECTIONS.flatMap((section) => ['', ...section(ctx)]),
  ].join('\n')

  const raw = asDict(input) ?? {}
  const scrubbed = scrubReport(body, collectSensitive(raw['sessions'], raw['index']))
  return [
    scrubbed.text,
    '',
    '---',
    '',
    `Privacy filter: ${model.guard.withheldNames()} key or series names and ${model.guard.withheldValues()} distinct categorical values were withheld because they did not look like plain identifiers. ${foldedValues(model, ctx)} distinct categorical values were not named because they are tags (never named), occur in fewer than ${K_MIN_SESSIONS} sessions, or are not documented or enum-shaped. ${hiddenNames(model)} undocumented key or series names were counted but not named because they occur in fewer than ${K_MIN_SESSIONS} sessions or are not shaped like schema identifiers. Shares over fewer than ${K_MIN_SESSIONS}, and shares, row counts and magnitude summaries of metric rows from fewer than ${K_MIN_SESSIONS} sessions, are not shown. Quartiles, ranges and ratio summaries over fewer than ${MIN_SUMMARY_N} values are withheld. The final scrub for ids, insight text, dates and times removed ${scrubbed.removed} strings (0 is the expected result).`,
    '',
  ].join('\n')
}
