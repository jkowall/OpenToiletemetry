import type { DerivedDataset, MetricDef, MetricKind, MetricValue } from '../../../src/contracts/derived.ts'
import { M } from '../../../src/contracts/metric-ids.ts'
import { dayMetricChoices } from '#source/ui-core/lib/context.ts'
import { isReconstructable, voidParam } from '#source/ui-core/lib/flowcurve.ts'
import { asKind, effectiveKind, fmtUnit, OSMOLALITY_UNIT_HEDGED } from '#source/ui-core/lib/format.ts'
import { filterRegistry, numeric, registryIndex, trendableGroups } from '#source/ui-core/lib/shape.ts'
import { sessionHref } from '../../routes.ts'

export const kinds = ['measured', 'derived', 'modeled'] as const
export const provenance: Record<MetricKind, string> = {
  measured: 'A reported observation, with units normalized.',
  derived: 'Arithmetic on recorded observations.',
  modeled: 'An estimate that depends on assumptions.',
}

export function visibleDefinitions(
  registry: readonly MetricDef[], search: string, scope: string, kind: MetricKind | null,
): MetricDef[] {
  return filterRegistry(registry, search).filter(d =>
    (!scope || d.scope === scope) && (!kind || asKind(d.kind) === kind))
}

export function unitLabel(unit: string): string {
  if (unit === 'mosm/kg') return OSMOLALITY_UNIT_HEDGED
  if (unit === '1') return 'dimensionless'
  return fmtUnit(unit) || unit
}

function queryId(id: string, key = 'm'): string {
  // URLSearchParams accepts any JSON string. The shared hash parser decodes
  // percent escapes literally, so encode a space as %20 rather than a plus.
  return new URLSearchParams({ [key]: id }).toString().replaceAll('+', '%20')
}

export function metricHref(id: string): string {
  return '#/metrics?' + queryId(id)
}

export function canTrend(def: MetricDef): boolean {
  return def.scope !== 'lifetime' && !Object.hasOwn(Object.prototype, def.id) && trendableGroups([def]).length > 0
}

const overviewTotals = new Set<string>([
  M.lifetimeUrineVolume, M.lifetimeVoidCount, M.lifetimeStoolCount,
  M.lifetimeSeatedTime, M.lifetimeTpWads, M.lifetimeStoolLength,
])

const flowChannels = new Set<string>([M.urineVolume, M.urineFlowAvg, M.urineFlowMax, M.urineActiveTime, M.urineFlowTime])
const dailyCounts = new Set<string>([M.dayVoidCount, M.daySessionCount, M.dayStoolCount])
const hydrationChannels = new Set<string>([
  M.urineOsmolality, M.dayUrineVolume, M.dayOsmolalityMedian, M.dayColorBStarMedian,
  M.dayVoidCount, M.dayNightVoidCount,
])

/** Link directly to a void only when its required inputs have usable source
 * values. Finding an example should not build fits and charts for the dataset. */
function exampleVoid(dataset: DerivedDataset, metric: string): string | undefined {
  const defs = registryIndex(dataset.registry)
  const required: string[] = [M.urineVolume, M.urineFlowAvg, M.urineFlowMax]
  if (metric === M.urineActiveTime) required.push(metric)
  for (const session of dataset.sessions) {
    const sample = session.voids.find(v => isReconstructable(v) && v.qAvgMlS! <= v.qMaxMlS! &&
      (metric !== M.urineActiveTime || (v.activeS ?? 0) > 0) && required.every(id => {
        const value = v.metrics[id]
        return numeric(value) !== null && effectiveKind(defs.get(id), value) === 'measured'
      }))
    if (sample) return voidParam({ sessionId: session.id, index: sample.index })
  }
}

export function locationFor(def: MetricDef, dataset: DerivedDataset) {
  const key = '[' + JSON.stringify(def.id) + ']'
  const links: { label: string; href: string }[] = []
  let path = ''
  let note = ''
  let value: MetricValue | undefined

  if (def.scope === 'void' || def.scope === 'session') {
    const perVoid = def.scope === 'void'
    path = (perVoid ? 'sessions[].voids[].metrics' : 'sessions[].metrics') + key
    const record = dataset.sessions.findLast(s => perVoid
      ? s.voids.some(v => Object.hasOwn(v.metrics, def.id))
      : Object.hasOwn(s.metrics, def.id))
    if (record && record.id) {
      value = perVoid ? record.voids.find(v => Object.hasOwn(v.metrics, def.id))?.metrics[def.id] : record.metrics[def.id]
      note = 'In the linked session, expand “Inspect values and provenance” under All metric values.'
      // Skip an unusable record link if an id contains unpaired UTF-16 surrogates.
      try { links.push({ label: 'Open session detail', href: sessionHref(record.id) }) }
      catch { note = 'This record has an unusable session identifier.' }
    } else {
      note = 'No session in this dataset carries this field.'
    }
  } else if (def.scope === 'day') {
    path = 'days[].metrics' + key
    if (dayMetricChoices([def]).length > 0) {
      links.push({ label: 'Open in Context', href: '#/context?' + queryId(def.id) })
      note = 'Available in the daily series picker when a context source is connected.'
    }
    if (def.id === M.daySessionCount) links.push({ label: 'Overview activity', href: '#/' })
  } else if (def.scope === 'lifetime') {
    path = 'lifetime' + key
    if (Object.hasOwn(dataset.lifetime, def.id)) value = dataset.lifetime[def.id]
    if (overviewTotals.has(def.id)) links.push({ label: 'Lifetime on Overview', href: '#/' })
  }
  if (dataset.days.length && canTrend(def)) links.push({ label: 'Open in Trends', href: '#/trends?' + queryId(def.id) })
  if (def.kind !== 'modeled') {
    if (flowChannels.has(def.id)) {
      const sample = exampleVoid(dataset, def.id)
      if (sample) links.push({ label: 'Inspect a void in Flow lab', href: '#/flow?' + queryId(sample, 'void') })
    }
    if (def.id === M.urineShapeFactor) links.push({ label: 'Shape factor in Flow lab', href: '#/flow' })
    if (dataset.days.length && dailyCounts.has(def.id)) links.push({ label: 'Day totals in Timeline', href: '#/timeline' })
    if (dataset.days.length && hydrationChannels.has(def.id)) links.push({ label: 'Hydration observations', href: '#/hydration' })
    if (def.id === M.stoolBristol) links.push({ label: 'Bristol types in Stool ledger', href: '#/stool' })
  }
  return { path, note, links, value }
}
