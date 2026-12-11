/**
 * Normalised, tolerant view of the probe input. Raw values are kept here so the
 * sections can classify and compare them; only the sections decide what is printed.
 */
import type { RawIndex } from '../contracts/settings.ts'
import type { ThroneSession } from '../contracts/throne.ts'
import { asArray, asBoolean, asDict, asString, parseTimeMs, toNumber } from './access.ts'
import type { Dict } from './access.ts'
import { NON_STRING_SERIES, collectIds, createGuard } from './redact.ts'
import type { Guard } from './redact.ts'
import { DOCUMENTED_SERIES } from '../contracts/throne.ts'
import {
  CategoryCounter,
  DOCUMENTED_SESSION_TYPES,
  OTHER_VALUE,
  categoryPolicy,
  namePolicy,
  schemaKeyLike,
  seriesNameLike,
} from './kanon.ts'
import type { CategoryPolicy, NamePolicy } from './kanon.ts'

export interface ProbeInput {
  sessions: ThroneSession[]
  index: RawIndex | null
  /**
   * Optional version of the tool that produced the report (for example package.json's
   * "version"). Printed in the opening lines only when it is a plain version string.
   */
  toolVersion?: string
}

export interface MetricRow {
  series: string
  value: unknown
  timestamp: unknown
  tsMs: number | null
  /** position in the body's metrics array */
  index: number
  keys: string[]
}

export interface SessionView {
  body: Dict
  /**
   * printable label, for example 'throne_device', '(missing or not a string)' or
   * '(other value)' when the value may not be named (see kanon.ts)
   */
  type: string
  /** printable label, as for `type` */
  status: string
  hasStool: boolean | null
  hasUrination: boolean | null
  startMs: number | null
  endMs: number | null
  createdMs: number | null
  updatedMs: number | null
  /**
   * printable labels of the tags that may be named, sorted, without duplicates.
   * Tags that may not be named are only counted in `otherTags`.
   */
  tags: string[]
  /** distinct tags on this session that may not be named */
  otherTags: number
  rows: MetricRow[]
  bySeries: Map<string, MetricRow[]>
  /** entries of the metrics array that were not objects */
  malformedRows: number
  habits: Dict | null
  scores: Dict | null
  insights: Dict | null
}

export interface IndexEntryView {
  summary: Dict | null
  versions: Dict[]
  missing: boolean
}

export interface IndexView {
  entries: IndexEntryView[]
}

export interface ProbeModel {
  sessions: SessionView[]
  /** entries of the sessions array that were not objects */
  skippedSessions: number
  index: IndexView | null
  guard: Guard
  /** which categorical values may be named, per field */
  categories: { type: CategoryPolicy; status: CategoryPolicy; tags: CategoryPolicy }
  /** which key and series names may be printed, per namespace (see kanon.ts) */
  names: ProbeNames
}

export interface ProbeNames {
  topLevel: NamePolicy
  insight: NamePolicy
  habits: NamePolicy
  scores: NamePolicy
  metricRow: NamePolicy
  series: NamePolicy
}

/** Top-level keys of a session detail body in the published schema. */
export const DOCUMENTED_TOP_LEVEL_KEYS: readonly string[] = [
  'bathroomHabits',
  'created',
  'deletedAt',
  'endTime',
  'hasStool',
  'hasUrination',
  'id',
  'insights',
  'metrics',
  'scores',
  'startTime',
  'status',
  'tags',
  'type',
  'updated',
  'userId',
]

export const DOCUMENTED_INSIGHT_KEYS: readonly string[] = [
  'title',
  'subtitle',
  'gut_health',
  'bathroom_habits',
  'hydration',
  'flow_rate',
]

export const DOCUMENTED_HABIT_KEYS: readonly string[] = [
  'activeEvacuationTimeS',
  'numberOfEvacuations',
  'score',
  'timeToFirstEvacuationS',
  'totalSessionTimeS',
  'totalTpWads',
  'wrapUpTimeS',
]

export const DOCUMENTED_SCORE_KEYS: readonly string[] = [
  'bathroomHabitsScore',
  'bristolStoolScale',
  'gutHealthScore',
  'hydrationScore',
]

export const DOCUMENTED_METRIC_ROW_KEYS: readonly string[] = ['series', 'timestamp', 'value']

/** Sessions in which each name occurs, per namespace. */
function nameCounts(sessions: readonly SessionView[]): Record<keyof ProbeNames, Map<string, number>> {
  const out = {
    topLevel: new Map<string, number>(),
    insight: new Map<string, number>(),
    habits: new Map<string, number>(),
    scores: new Map<string, number>(),
    metricRow: new Map<string, number>(),
    series: new Map<string, number>(),
  }
  const addAll = (map: Map<string, number>, keys: Iterable<string>): void => {
    for (const key of new Set(keys)) map.set(key, (map.get(key) ?? 0) + 1)
  }
  for (const s of sessions) {
    addAll(out.topLevel, Object.keys(s.body))
    addAll(out.insight, Object.keys(s.insights ?? {}))
    addAll(out.habits, Object.keys(s.habits ?? {}))
    addAll(out.scores, Object.keys(s.scores ?? {}))
    addAll(out.metricRow, s.rows.flatMap((row) => row.keys))
    addAll(out.series, s.bySeries.keys())
  }
  return out
}

function buildNames(sessions: readonly SessionView[], guard: Guard): ProbeNames {
  const counts = nameCounts(sessions)
  const policy = (key: keyof ProbeNames, documented: readonly string[], shape: (raw: string) => boolean): NamePolicy =>
    namePolicy(counts[key], new Set(documented), shape, guard)
  return {
    topLevel: policy('topLevel', DOCUMENTED_TOP_LEVEL_KEYS, schemaKeyLike),
    insight: policy('insight', DOCUMENTED_INSIGHT_KEYS, schemaKeyLike),
    habits: policy('habits', DOCUMENTED_HABIT_KEYS, schemaKeyLike),
    scores: policy('scores', DOCUMENTED_SCORE_KEYS, schemaKeyLike),
    metricRow: policy('metricRow', DOCUMENTED_METRIC_ROW_KEYS, schemaKeyLike),
    series: policy('series', DOCUMENTED_SERIES, seriesNameLike),
  }
}

function viewSession(body: Dict, categories: ProbeModel['categories']): SessionView {
  const rows: MetricRow[] = []
  const bySeries = new Map<string, MetricRow[]>()
  let malformedRows = 0
  for (const [index, raw] of (asArray(body['metrics']) ?? []).entries()) {
    const fields = asDict(raw)
    if (fields === null) {
      malformedRows += 1
      continue
    }
    const row: MetricRow = {
      series: asString(fields['series']) ?? NON_STRING_SERIES,
      value: fields['value'],
      timestamp: fields['timestamp'],
      tsMs: parseTimeMs(fields['timestamp']),
      index,
      keys: Object.keys(fields),
    }
    rows.push(row)
    const group = bySeries.get(row.series)
    if (group === undefined) bySeries.set(row.series, [row])
    else group.push(row)
  }
  const tagLabels = new Set((asArray(body['tags']) ?? []).map((tag) => categories.tags.label(tag)))
  const otherTags = new Set(
    (asArray(body['tags']) ?? []).flatMap((tag) =>
      typeof tag === 'string' && categories.tags.label(tag) === OTHER_VALUE ? [tag.trim().toLowerCase()] : [],
    ),
  ).size
  tagLabels.delete(OTHER_VALUE)
  const tags = [...tagLabels].sort()
  return {
    body,
    type: categories.type.label(body['type']),
    status: categories.status.label(body['status']),
    hasStool: asBoolean(body['hasStool']),
    hasUrination: asBoolean(body['hasUrination']),
    startMs: parseTimeMs(body['startTime']),
    endMs: parseTimeMs(body['endTime']),
    createdMs: parseTimeMs(body['created']),
    updatedMs: parseTimeMs(body['updated']),
    tags,
    otherTags,
    rows,
    bySeries,
    malformedRows,
    habits: asDict(body['bathroomHabits']),
    scores: asDict(body['scores']),
    insights: asDict(body['insights']),
  }
}

function viewIndex(index: unknown): IndexView | null {
  const root = asDict(index)
  if (root === null) return null
  const entries: IndexEntryView[] = []
  for (const raw of Object.values(asDict(root['sessions']) ?? {})) {
    const entry = asDict(raw) ?? {}
    entries.push({
      summary: asDict(entry['summary']),
      versions: (asArray(entry['versions']) ?? []).flatMap((v) => {
        const version = asDict(v)
        return version === null ? [] : [version]
      }),
      missing: entry['missingSince'] !== undefined && entry['missingSince'] !== null,
    })
  }
  return { entries }
}

export function buildProbeModel(input: ProbeInput): ProbeModel {
  const root = asDict(input) ?? {}
  const rawSessions = asArray(root['sessions']) ?? []
  const guard = createGuard(collectIds(rawSessions, root['index']))
  const bodies: Dict[] = []
  let skippedSessions = 0
  for (const raw of rawSessions) {
    const body = asDict(raw)
    if (body === null) skippedSessions += 1
    else bodies.push(body)
  }
  const types = new CategoryCounter()
  const statuses = new CategoryCounter()
  const tags = new CategoryCounter()
  for (const body of bodies) {
    types.addSession([body['type']])
    statuses.addSession([body['status']])
    tags.addSession(asArray(body['tags']) ?? [])
  }
  const none: ReadonlySet<string> = new Set()
  const categories = {
    type: categoryPolicy(types, DOCUMENTED_SESSION_TYPES, guard),
    // The API documents no status values, so only enum-shaped tokens can be named.
    status: categoryPolicy(statuses, none, guard),
    // Tags are never named, whatever their shape: a tag is a label about the person (a
    // condition, a medication, a pregnancy), and every session of an account is one person.
    tags: categoryPolicy(tags, none, guard, false),
  }
  const sessions = bodies.map((body) => viewSession(body, categories))
  const names = buildNames(sessions, guard)
  return { sessions, skippedSessions, index: viewIndex(root['index']), guard, categories, names }
}

/** Sessions the series percentages are measured against. */
export type Population = 'urination' | 'stool'

export function populationOf(series: string): Population | null {
  if (series.startsWith('urine.') || series === 'active-time.pee') return 'urination'
  if (
    series.startsWith('poo.') ||
    series.startsWith('bathroom-habits.') ||
    series === 'bss' ||
    series === 'user-input.bss' ||
    series === 'active-time.poo'
  ) {
    return 'stool'
  }
  return null
}

export function inPopulation(session: SessionView, population: Population): boolean {
  return population === 'urination' ? session.hasUrination === true : session.hasStool === true
}

export function rowsOf(session: SessionView, series: string): readonly MetricRow[] {
  return session.bySeries.get(series) ?? []
}

/**
 * Rows in (timestamp, original index) order, the order the contract uses to match rows
 * to voids. Rows without a usable timestamp (unreadable or zone-less) sort first.
 */
export function ranked(rows: readonly MetricRow[]): MetricRow[] {
  return [...rows].sort(
    (a, b) => (a.tsMs ?? Number.NEGATIVE_INFINITY) - (b.tsMs ?? Number.NEGATIVE_INFINITY) || a.index - b.index,
  )
}

/** The row that wins when a series repeats: the latest by (timestamp, index). */
export function latestRow(session: SessionView, series: string): MetricRow | null {
  return ranked(rowsOf(session, series)).at(-1) ?? null
}

/** The winning row's value as a number, or null when absent or not numeric. */
export function latestNumber(session: SessionView, series: string): number | null {
  const row = latestRow(session, series)
  return row === null ? null : toNumber(row.value)
}

export interface Agreement {
  both: number
  agree: number
  onlyA: number
  onlyB: number
}

/** Compares two optional readings of the same quantity across sessions. */
export function agreement(
  sessions: readonly SessionView[],
  readA: (session: SessionView) => number | null,
  readB: (session: SessionView) => number | null,
  equal: (a: number, b: number) => boolean,
): Agreement {
  const result: Agreement = { both: 0, agree: 0, onlyA: 0, onlyB: 0 }
  for (const session of sessions) {
    const a = readA(session)
    const b = readB(session)
    if (a !== null && b !== null) {
      result.both += 1
      if (equal(a, b)) result.agree += 1
    } else if (a !== null) {
      result.onlyA += 1
    } else if (b !== null) {
      result.onlyB += 1
    }
  }
  return result
}
