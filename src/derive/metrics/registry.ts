/** The metric registry: every metric definition, in ALL_METRIC_IDS order. */
import type { MetricDef } from '../../contracts/derived.ts'
import { DAY_METRICS } from './day.ts'
import { LIFETIME_METRICS } from './lifetime.ts'
import { SESSION_METRICS } from './session.ts'
import { VOID_METRICS } from './void.ts'

export { DAY_METRICS, LIFETIME_METRICS, SESSION_METRICS, VOID_METRICS }

export const REGISTRY: MetricDef[] = [
  ...VOID_METRICS,
  ...SESSION_METRICS,
  ...DAY_METRICS,
  ...LIFETIME_METRICS,
].map((e) => deepFreeze(e.def))

/**
 * Registry entries (and their inputs and shared citation objects) are frozen: they are
 * module-level constants handed to every consumer, so nobody may mutate them in place.
 * derive() returns its own deep copies in dataset.registry.
 */
function deepFreeze(d: MetricDef): MetricDef {
  Object.freeze(d.inputs)
  if (d.citation !== undefined) Object.freeze(d.citation)
  return Object.freeze(d)
}

const BY_ID = new Map(REGISTRY.map((d) => [d.id, d]))

export function metricDef(id: string): MetricDef | undefined {
  return BY_ID.get(id)
}

/** Ids of trendable metrics, in registry order. */
export const TRENDABLE_IDS: readonly string[] = REGISTRY.filter((d) => d.trendable).map((d) => d.id)
