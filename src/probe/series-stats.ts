/** One pass over every metric row, producing the per-series aggregates the report prints. */
import { DOCUMENTED_SERIES, SERIES_PARSE } from '../contracts/throne.ts'
import type { SeriesParse } from '../contracts/throne.ts'
import { CLASS_TOKENS, classifyValue, failsParseRule, jsonShape } from './classify.ts'
import { CategoryCounter, K_MIN_SESSIONS, categoryPolicy, schemaKeyLike } from './kanon.ts'
import type { CategoryPolicy } from './kanon.ts'
import { inPopulation, populationOf } from './model.ts'
import type { Population, ProbeModel } from './model.ts'
import { inc, magnitude } from './stats.ts'

/** Where a metric timestamp falls relative to its session's start and end. */
export interface Placement {
  before: number
  atStart: number
  inside: number
  atEnd: number
  after: number
  /** the row's timestamp, or the session's start or end, is unreadable or zone-less */
  unplaced: number
}

export interface SeriesStats {
  name: string
  documented: boolean
  population: Population | null
  parseRule: SeriesParse | null
  /** sessions carrying at least one row */
  sessions: number
  /** of those, sessions that belong to `population` */
  populationSessions: number
  rows: number
  /** sessions with exactly 1, exactly 2, and 3 or more rows */
  once: number
  twice: number
  thricePlus: number
  maxPerSession: number
  classes: Map<string, number>
  numericRows: number
  magnitudes: Map<string, { order: number; count: number }>
  failingRule: number
  shapes: Map<string, number>
  /**
   * Row counts per printable label, only for the series whose values may be listed.
   * Values that fail the minimum-count rule carry the label OTHER_VALUE.
   */
  distinct: Map<string, number> | null
  /** which values of a listable series may be named */
  distinctPolicy: CategoryPolicy | null
  placement: Placement
}

/** The only series whose distinct values the report may list. */
export const LISTABLE_SERIES: readonly string[] = ['poo.buoyancy', 'poo.diameter', 'poo.volume']

export function emptyPlacement(): Placement {
  return { before: 0, atStart: 0, inside: 0, atEnd: 0, after: 0, unplaced: 0 }
}

export function place(
  placement: Placement,
  tsMs: number | null,
  startMs: number | null,
  endMs: number | null,
): void {
  if (tsMs === null || startMs === null || endMs === null) placement.unplaced += 1
  else if (tsMs === startMs) placement.atStart += 1
  else if (tsMs === endMs) placement.atEnd += 1
  else if (tsMs < startMs) placement.before += 1
  else if (tsMs > endMs) placement.after += 1
  else placement.inside += 1
}

function newStats(name: string): SeriesStats {
  return {
    name,
    documented: DOCUMENTED_SERIES.includes(name),
    population: populationOf(name),
    parseRule: Object.hasOwn(SERIES_PARSE, name) ? (SERIES_PARSE[name] ?? null) : null,
    sessions: 0,
    populationSessions: 0,
    rows: 0,
    once: 0,
    twice: 0,
    thricePlus: 0,
    maxPerSession: 0,
    classes: new Map(),
    numericRows: 0,
    magnitudes: new Map(),
    failingRule: 0,
    shapes: new Map(),
    distinct: LISTABLE_SERIES.includes(name) ? new Map() : null,
    distinctPolicy: null,
    placement: emptyPlacement(),
  }
}

function parsedJson(value: unknown): unknown {
  if (typeof value !== 'string') return undefined
  const text = value.trim()
  if (!text.startsWith('{') && !text.startsWith('[')) return undefined
  try {
    return JSON.parse(text) as unknown
  } catch {
    return undefined
  }
}

function collectKeys(value: unknown, into: Set<string>, depth = 1): void {
  if (depth > 3 || value === null || typeof value !== 'object') return
  if (Array.isArray(value)) {
    for (const item of value) collectKeys(item, into, depth + 1)
    return
  }
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    into.add(key)
    collectKeys(child, into, depth + 1)
  }
}

/**
 * Key names inside the JSON values of undocumented series that may be printed: schema
 * identifiers seen in at least K_MIN_SESSIONS sessions. Keyed by series name.
 */
function nameableJsonKeys(model: ProbeModel): Map<string, Set<string>> {
  const counts = new Map<string, Map<string, number>>()
  for (const session of model.sessions) {
    for (const [name, rows] of session.bySeries) {
      if (DOCUMENTED_SERIES.includes(name)) continue
      const keys = new Set<string>()
      for (const row of rows) collectKeys(parsedJson(row.value), keys)
      if (keys.size === 0) continue
      const perSeries = counts.get(name) ?? new Map<string, number>()
      for (const key of keys) inc(perSeries, key)
      counts.set(name, perSeries)
    }
  }
  const result = new Map<string, Set<string>>()
  for (const [name, perSeries] of counts) {
    result.set(
      name,
      new Set([...perSeries].filter(([key, n]) => n >= K_MIN_SESSIONS && schemaKeyLike(key)).map(([key]) => key)),
    )
  }
  return result
}

export function computeSeriesStats(model: ProbeModel): Map<string, SeriesStats> {
  const all = new Map<string, SeriesStats>()
  const jsonKeys = nameableJsonKeys(model)
  const classValues = new Map<string, CategoryCounter>()
  for (const session of model.sessions) {
    for (const [name, rows] of session.bySeries) {
      if (!LISTABLE_SERIES.includes(name)) continue
      const counter = classValues.get(name) ?? new CategoryCounter()
      counter.addSession(rows.map((row) => row.value))
      classValues.set(name, counter)
    }
  }
  const policies = new Map<string, CategoryPolicy>()
  for (const [name, counter] of classValues) {
    const allow = Object.hasOwn(CLASS_TOKENS, name) ? CLASS_TOKENS[name] : undefined
    policies.set(name, categoryPolicy(counter, allow ?? new Set(), model.guard))
  }
  for (const session of model.sessions) {
    for (const [name, rows] of session.bySeries) {
      let stats = all.get(name)
      if (stats === undefined) {
        stats = newStats(name)
        all.set(name, stats)
      }
      stats.sessions += 1
      if (stats.population !== null && inPopulation(session, stats.population)) stats.populationSessions += 1
      if (rows.length === 1) stats.once += 1
      else if (rows.length === 2) stats.twice += 1
      else stats.thricePlus += 1
      stats.maxPerSession = Math.max(stats.maxPerSession, rows.length)

      // Key names inside user-entered JSON may themselves be what the user typed. Inside
      // an undocumented series a key is named only when it passes the minimum-count rule.
      const showKeys = !name.startsWith('user-input.')
      const allowedKeys = stats.documented ? undefined : (jsonKeys.get(name) ?? new Set<string>())
      const keyAllowed = allowedKeys === undefined ? undefined : (key: string): boolean => allowedKeys.has(key)
      for (const row of rows) {
        stats.rows += 1
        const classified = classifyValue(row.value, stats.parseRule ?? undefined)
        inc(stats.classes, classified.label)
        if (classified.numeric !== null) {
          stats.numericRows += 1
          const bucket = magnitude(classified.numeric)
          const seen = stats.magnitudes.get(bucket.label)
          if (seen === undefined) stats.magnitudes.set(bucket.label, { order: bucket.order, count: 1 })
          else seen.count += 1
        }
        if (classified.json !== undefined) {
          inc(stats.shapes, jsonShape(classified.json, {
              showKeys,
              name: model.guard.name,
              ...(keyAllowed === undefined ? {} : { keyAllowed }),
            }))
        }
        if (stats.parseRule !== null && failsParseRule(name, stats.parseRule, row.value)) stats.failingRule += 1
        const policy = policies.get(name)
        if (stats.distinct !== null && policy !== undefined) {
          stats.distinctPolicy = policy
          inc(stats.distinct, policy.label(row.value))
        }
        place(stats.placement, row.tsMs, session.startMs, session.endMs)
      }
    }
  }
  return all
}
