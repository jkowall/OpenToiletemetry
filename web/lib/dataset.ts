import type { DerivedDataset, DerivedSession, MetricValue } from '../../src/contracts/derived.ts'
import { M } from '../../src/contracts/metric-ids.ts'
import { THRONE_SERIES } from '../../src/contracts/throne.ts'
import { knownRealDurationOf } from '../../src/script/index.ts'
import { DataMissingError, datasetNotices, loadDataset } from '#source/ui-core/lib/data.ts'
import { asKind, isMetricKind } from '#source/ui-core/lib/format.ts'

/** data.ts validates the dataset containers. Some exporters of schema v1 leave a
 * bare null or an invalid interval inside a metric map. The compiler and event
 * descriptions expect an actual MetricValue at every present key. */
export function metricLeaf(raw: MetricValue | undefined): MetricValue {
  if (!raw || typeof raw !== 'object' ||
      !(raw.v === null || Number.isFinite(raw.v) || typeof raw.v === 'string')) {
    return { v: null, reason: 'The dataset contains no usable value for this metric.' }
  }
  const interval = Number.isFinite(raw.lo) && Number.isFinite(raw.hi) && raw.lo! <= raw.hi!
  if ((raw.kind === undefined || isMetricKind(raw.kind)) &&
      (raw.src === undefined || typeof raw.src === 'string') &&
      (raw.reason === undefined || typeof raw.reason === 'string') &&
      (interval || (raw.lo === undefined && raw.hi === undefined))) return raw
  const clean: MetricValue = { v: raw.v }
  if (raw.kind !== undefined) clean.kind = asKind(raw.kind)
  if (typeof raw.src === 'string') clean.src = raw.src
  if (typeof raw.reason === 'string') clean.reason = raw.reason
  if (interval) { clean.lo = raw.lo; clean.hi = raw.hi }
  return clean
}

function metricMap(map: Record<string, MetricValue>): Record<string, MetricValue> {
  let result = map
  for (const [id, value] of Object.entries(map)) {
    const checked = metricLeaf(value)
    if (checked === value) continue
    if (result === map) result = Object.assign(Object.create(null), map)
    result[id] = checked
  }
  return result
}

/** Older datasets can contain a raw duration without the resolved metric, or only
 * the resolved metric. Fill missing inputs without replacing published values. */
function presentationSession(session: DerivedSession): DerivedSession {
  const metrics = metricMap(session.metrics)
  const voids = session.voids.map(v => ({ ...v, metrics: metricMap(v.metrics) }))
  const saved = metrics[M.sessionDuration]
  const seconds = knownRealDurationOf(session)
  if (!saved && seconds !== null) {
    const duration: MetricValue = seconds === session.totalSessionS
      ? { v: seconds, kind: 'measured', src: 'device session total' }
      : { v: seconds, kind: 'derived', src: 'endTime-startTime' }
    return { ...session, metrics: { ...metrics, [M.sessionDuration]: duration }, voids }
  }
  if (seconds === null && typeof saved?.v === 'number' && saved.v >= 0) {
    const fromTimestamps = saved.src === 'endTime-startTime' || saved.kind === 'derived'
    const fromVendor = saved.kind === 'measured' || saved.src === 'bathroomHabits.totalSessionTimeS' ||
      saved.src === THRONE_SERIES.habitsTotalSessionTime
    return { ...session, durationS: fromTimestamps ? saved.v : null,
      totalSessionS: fromVendor && !fromTimestamps ? saved.v : null, metrics, voids }
  }
  return { ...session, metrics, voids }
}

export function presentationDataset(dataset: DerivedDataset): DerivedDataset {
  return {
    ...dataset,
    registry: dataset.registry.map(def => isMetricKind(def.kind) ? def : { ...def, kind: 'modeled', trendable: false }),
    lifetime: metricMap(dataset.lifetime),
    days: dataset.days.map(day => ({ ...day, metrics: metricMap(day.metrics) })),
    sessions: dataset.sessions.map(presentationSession),
  }
}

export type DatasetResult =
  | { status: 'ready'; dataset: DerivedDataset; notices: readonly string[] }
  | { status: 'locked' }
  | { status: 'missing' }
  | { status: 'failed'; detail: string }

/** Capture the HTTP status before the shared loader turns it into a DataLoadError. */
export async function loadWebDataset(signal: AbortSignal, fetchFn: typeof fetch = fetch): Promise<DatasetResult> {
  let status: number | undefined
  try {
    const data = await loadDataset(undefined, async (url, init) => {
      const response = await fetchFn(url, { ...init, signal, redirect: 'error', mode: 'same-origin' })
      status = response.status
      return response
    })
    const notices = datasetNotices(data)
    return { status: 'ready', notices, dataset: presentationDataset(data) }
  } catch (error) {
    if (status === 401) return { status: 'locked' }
    if (error instanceof DataMissingError) return { status: 'missing' }
    return { status: 'failed', detail: error instanceof Error ? error.message : 'Could not read the local dataset.' }
  }
}
