/**
 * The derive stage: raw Throne sessions to one DerivedDataset. Pure: no I/O, no clock;
 * generatedAt comes from the caller.
 */
import type { DeriveFn, DerivedDataset, DerivedSession, MetricDef } from '../contracts/derived.ts'
import { toDatasetSettings } from '../contracts/settings.ts'
import { buildBaselines } from './baselines.ts'
import { buildDays } from './days.ts'
import { buildEpochs } from './epochs.ts'
import { fitQmax } from './fit.ts'
import { buildHistories } from './history.ts'
import { LIFETIME_METRICS, REGISTRY, SESSION_METRICS, VOID_METRICS } from './metrics/registry.ts'
import type { EligibleVoid } from './metrics/types.ts'
import { isFitEligible } from './metrics/void.ts'
import { evaluateAll, normaliseOutcome, type NormalisedSession } from './normalise.ts'
import { compareInstants, isRecord, parseInstant, parseTime, type Instant } from './parse.ts'
import { effectiveSettings } from './settings.ts'

/** Oldest first by (start, id); the start is compared at full wire precision. */
function compareSessions(a: NormalisedSession, b: NormalisedSession): number {
  const c = compareInstants(a.start, b.start)
  if (c !== 0) return c
  return a.session.id < b.session.id ? -1 : a.session.id > b.session.id ? 1 : 0
}

/** Earliest plausible session start: Throne launched long after this. */
export const MIN_PLAUSIBLE_START_MS = Date.UTC(2015, 0, 1)
/** How far past generatedAt a session start may lie (clock skew, zones). */
export const MAX_FUTURE_START_MS = 2 * 86_400_000
/** Upper bound when generatedAt itself is unparseable. */
const FALLBACK_MAX_START_MS = Date.UTC(2100, 0, 1)

/**
 * Canonical JSON (keys sorted by UTF-16 code units, arrays in order), used only to break
 * ties between versions of one id deterministically. Never throws.
 */
function canonical(value: unknown, seen: Set<unknown> = new Set()): string {
  if (value === null || typeof value !== 'object') {
    if (typeof value === 'bigint') return `"${String(value)}n"`
    try {
      return JSON.stringify(value) ?? 'null'
    } catch {
      return 'null'
    }
  }
  if (seen.has(value)) return '"[cycle]"'
  seen.add(value)
  let out: string
  if (Array.isArray(value)) {
    out = `[${value.map((v) => canonical(v, seen)).join(',')}]`
  } else {
    const keys = Object.keys(value).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
    out = `{${keys.map((k) => `${JSON.stringify(k)}:${canonical((value as Record<string, unknown>)[k], seen)}`).join(',')}}`
  }
  seen.delete(value)
  return out
}

interface Candidate {
  raw: Record<string, unknown>
  /** `updated` at full wire precision; null when unparseable (counts as oldest) */
  updated: Instant | null
  key?: string
}

/** Order of two revisions by `updated` alone: unparseable is oldest, two unparseable tie. */
function compareUpdated(a: Instant | null, b: Instant | null): number {
  if (a === null || b === null) return a === b ? 0 : a === null ? -1 : 1
  return compareInstants(a, b)
}

function candidateKey(c: Candidate): string {
  return (c.key ??= canonical(c.raw))
}

/**
 * Pick one raw record per id BEFORE normalising: the version with the greatest parsed
 * `updated` (compared at full wire precision; unparseable counts as oldest); only
 * genuinely equal instants tie, and ties go to the greater canonical JSON, so the choice
 * never depends on input order. The winner alone is then normalised, so a
 * winning tombstone (deletedAt), an excluded id or an unusable start drops the id even
 * when an older live version exists.
 */
function pickLatest(raw: readonly unknown[]): Record<string, unknown>[] {
  const byId = new Map<string, Candidate>()
  for (const r of raw) {
    if (!isRecord(r) || typeof r.id !== 'string' || r.id === '') continue
    const c: Candidate = { raw: r, updated: parseInstant(r.updated) }
    const prev = byId.get(r.id)
    if (prev === undefined) {
      byId.set(r.id, c)
      continue
    }
    const order = compareUpdated(c.updated, prev.updated)
    if (order > 0 || (order === 0 && candidateKey(c) > candidateKey(prev))) byId.set(r.id, c)
  }
  return [...byId.values()].map((c) => c.raw)
}

/**
 * Normalise the latest version of every id and drop sessions whose start lies outside
 * the plausible span [2015-01-01, generatedAt + 2 days]. Such a start is a placeholder
 * or a corrupt value; keeping it would stretch the day table over decades (or exhaust
 * memory for year 9999) and its local day would not be a real visit day.
 */
function normaliseAll(
  raw: readonly unknown[],
  settings: ReturnType<typeof effectiveSettings>,
  generatedAt: unknown,
): { sessions: NormalisedSession[]; dropped: SessionsDropped } {
  const genMs = parseTime(generatedAt)
  const maxStart = genMs === null ? FALLBACK_MAX_START_MS : genMs + MAX_FUTURE_START_MS
  const out: NormalisedSession[] = []
  const dropped: SessionsDropped = { implausibleStart: 0, unparseableStart: 0 }
  for (const r of pickLatest(raw)) {
    const o = normaliseOutcome(r, settings)
    if (o.session === null) {
      if (o.dropped === 'unparseable-start') dropped.unparseableStart++
      continue
    }
    const n = o.session
    if (n.startMs < MIN_PLAUSIBLE_START_MS || n.startMs > maxStart) {
      dropped.implausibleStart++
      continue
    }
    out.push(n)
  }
  return { sessions: out.sort(compareSessions), dropped }
}

/**
 * Sessions left out because their start time was unusable, one count per id (the winning
 * revision). Excluded and deleted ids are not counted: they were left out on purpose.
 */
type SessionsDropped = NonNullable<DerivedDataset['coverage']['sessionsDropped']>

/** Deep copy of a registry entry, so a consumer mutating the dataset cannot reach REGISTRY. */
function copyDef(d: MetricDef): MetricDef {
  const { citation, ...rest } = d
  const out: MetricDef = { ...rest, inputs: [...d.inputs] }
  if (citation !== undefined) {
    out.citation = citation.url === undefined ? { text: citation.text } : { text: citation.text, url: citation.url }
  }
  return out
}

export const derive: DeriveFn = (sessions, settings, opts) => {
  const eff = effectiveSettings(settings)
  const { sessions: normalised, dropped } = normaliseAll(
    Array.isArray(sessions) ? sessions : [],
    eff,
    opts?.generatedAt,
  )

  // Dataset-wide personal fit, then the void metrics that depend on it.
  const eligible: EligibleVoid[] = []
  for (const n of normalised) {
    for (const vi of n.voidInputs) {
      const r = vi.record
      if (isFitEligible(r) && r.volumeMl !== null && r.qMaxMlS !== null) {
        eligible.push({ volumeMl: r.volumeMl, qMaxMlS: r.qMaxMlS })
      }
    }
  }
  const fitOutcome = fitQmax(eligible)
  const voidContextEntries = VOID_METRICS.filter((e) => e.needsDataset)
  const sessionContextEntries = SESSION_METRICS.filter((e) => e.needsDataset)
  const histories = buildHistories(normalised)

  const out: DerivedSession[] = normalised.map((n, k) => {
    n.session.voids.forEach((v, j) => {
      const vi = n.voidInputs[j]
      if (vi === undefined) return
      const input = { ...vi, fit: fitOutcome.fit, fitReason: fitOutcome.reason }
      for (const e of voidContextEntries) v.metrics[e.def.id] = e.evaluate(input)
    })
    const input = { session: n.session, facts: n.facts, history: histories[k] }
    for (const e of sessionContextEntries) n.session.metrics[e.def.id] = e.evaluate(input)
    return n.session
  })

  // the day builder measures gaps on the full-precision instants, not on the emitted strings
  const days = buildDays(
    out,
    eff,
    normalised.map((n) => ({ start: n.start, voids: n.voidInstants })),
  )
  const voids = out.flatMap((s) => s.voids)
  const flowCount = voids.filter((v) => v.flowAvailable).length
  const avgFlowCount = voids.filter((v) => v.avgFlowAvailable).length

  const dataset: DerivedDataset = {
    schemaVersion: 1,
    generatedAt: opts.generatedAt,
    demo: opts.demo,
    settings: toDatasetSettings(eff),
    registry: REGISTRY.map(copyDef),
    sessions: out,
    days,
    baselines: buildBaselines(REGISTRY, days, out),
    qmaxFit: fitOutcome.fit,
    lifetime: evaluateAll(LIFETIME_METRICS, { sessions: out }),
    epochs: buildEpochs(
      normalised.map((n) => ({ lateUpdate: n.session.lateUpdate, updatedMs: n.updatedMs })),
      eff.timezone,
    ),
    coverage: {
      firstDay: days[0]?.day ?? null,
      lastDay: days[days.length - 1]?.day ?? null,
      daysWithSessions: days.filter((d) => d.sessionCount > 0).length,
      daysTotal: days.length,
      flowCoverage: voids.length === 0 ? null : flowCount / voids.length,
      avgFlowCoverage: voids.length === 0 ? null : avgFlowCount / voids.length,
    },
  }
  // the field is omitted when nothing was dropped
  if (dropped.implausibleStart > 0 || dropped.unparseableStart > 0) dataset.coverage.sessionsDropped = dropped
  return dataset
}
