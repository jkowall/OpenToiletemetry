/**
 * Pure mapping from a DerivedDataset to OTLP/HTTP JSON metrics requests.
 *
 * The data is historical, so each point carries its own timestamp. We therefore build the
 * ExportMetricsServiceRequest by hand instead of going through the SDK's MeterProvider,
 * which would stamp every point with the collection time.
 *
 * Timestamps:
 *  - void scope:    the void's own time (VoidRecord.t), else the session start
 *  - session scope: the session start
 *  - day scope:     12:00:00 UTC of the local day label. Converting local noon to UTC needs
 *                   timezone maths we deliberately avoid here; the point is a daily value,
 *                   so the day label at 12:00 UTC is stable and within +-14 h of true noon.
 *  - lifetime scope: not exported (cumulative totals have no historical timestamp).
 * Every point keeps its historical time, up to the age of the oldest synced session. Some
 * backends refuse samples that old or that arrive out of order (Prometheus OTLP ingestion,
 * for example, needs an out-of-order window); that is a backend setting, not a bug here.
 *
 * Naming (OpenTelemetry style: lowercase, dot-separated namespaces, snake_case words, UCUM
 * units in the `unit` field and never in a name):
 *  - Metric names are `otm.<metric id>`, for example otm.urine.volume.
 *  - Every custom attribute lives under the one project namespace `otm.*`, so nothing can
 *    collide with a semantic-convention namespace (session.*, user.*, host.* and so on):
 *      otm.provenance    measured | derived | modeled, on every point
 *      otm.session.type  a documented session type, else 'other'
 *      otm.void.index    position of the void in its session
 *      otm.stool.bristol Bristol class 1..7, on stool metrics and the per-type day counts
 *  - The Bristol type is an ordinal class, and a gauge invites a backend to average it
 *    (3.5 is not a type). So stool.bristol is NOT exported as a gauge. Instead each local
 *    day gets `otm.stool.day.bristol.session_count` (unit {session}): the number of stool
 *    sessions of each type that day, one point per type seen, with the type in the
 *    otm.stool.bristol attribute. Counts can be summed and compared safely.
 *  - Bands: a value's band is NOT an attribute (a distinct band per point would make every
 *    point its own time series). It is exported as two companion gauges, `otm.<id>.lo` and
 *    `otm.<id>.hi`, with exactly the attributes and timestamp of the value's point. A
 *    modeled value always has a band; one that arrives without one is not exported.
 *  - A null value (unknown duration, incomplete day total, failed guard) is never exported:
 *    no point at all, never a 0.
 *  - The resource carries service.name and service.version (semantic conventions) and
 *    otm.demo. No host, process, user or session identifier is ever added.
 *
 * Provenance: a per-value kind outside the three contract values is treated as 'modeled'
 * (contract clarification in derived.ts), so it is excluded unless includeModeled is set.
 *
 * Privacy and cardinality: attributes carry only low-cardinality classes. Session
 * ids, user ids, tags and free text never appear.
 */
import { ATTR_SERVICE_NAME, ATTR_SERVICE_VERSION } from '@opentelemetry/semantic-conventions'
import type { DerivedDataset, MetricDef, MetricKind, MetricValue } from '../contracts/derived.ts'
import { KNOWN_SESSION_TYPES } from '../contracts/throne.ts'
import type { OtlpExportMetricsServiceRequest, OtlpKeyValue, OtlpMetric, OtlpNumberDataPoint } from './types.ts'

/** Attribute keys. All custom keys share the project namespace `otm.`. */
export const ATTR = {
  provenance: 'otm.provenance',
  sessionType: 'otm.session.type',
  voidIndex: 'otm.void.index',
  stoolBristol: 'otm.stool.bristol',
  demo: 'otm.demo',
} as const

/** The project namespace for metric names and custom attributes. */
export const OTM_NAMESPACE = 'otm'

const KINDS: readonly MetricKind[] = ['measured', 'derived', 'modeled']

/** A kind outside the contract values is read as 'modeled', the most cautious label. */
export function normaliseKind(kind: unknown): MetricKind {
  return KINDS.includes(kind as MetricKind) ? (kind as MetricKind) : 'modeled'
}

export interface BuildOptions {
  includeModeled?: boolean
  /** Upper bound on data points per request. Default 2000. */
  maxPointsPerRequest?: number
  /** service.version resource attribute and scope version. Default 'unknown'. */
  version?: string
}

export const SERVICE_NAME = 'opentoiletemetry'
export const DEFAULT_MAX_POINTS = 2000

/** Metric id that is never exported as a gauge (an ordinal class). */
const BRISTOL_ID = 'stool.bristol'

/** Per-day, per-type stool session counts that replace the Bristol gauge. */
export const BRISTOL_DAY_COUNT_NAME = `${OTM_NAMESPACE}.stool.day.bristol.session_count`
export const BRISTOL_DAY_COUNT_UNIT = '{session}'
export const BRISTOL_DAY_COUNT_DESCRIPTION =
  'Stool sessions of each Bristol type that day, by the otm.stool.bristol attribute. The Bristol type is an ordinal class, so it is exported as counts per type and never as a gauge to average.'

/** Suffixes of the companion gauges that carry a value's band. */
export const BAND_LO_SUFFIX = '.lo'
export const BAND_HI_SUFFIX = '.hi'

interface Pending {
  timeMs: number
  attrs: OtlpKeyValue[]
  value: number
}

const str = (key: string, value: string): OtlpKeyValue => ({ key, value: { stringValue: value } })
const int = (key: string, value: number): OtlpKeyValue => ({ key, value: { intValue: String(Math.trunc(value)) } })
const bool = (key: string, value: boolean): OtlpKeyValue => ({ key, value: { boolValue: value } })

/**
 * Session types the Throne API documents today. Any other string is reported as 'other',
 * so an unexpected or free-text value can never reach the backend or blow up cardinality.
 */
const KNOWN_TYPES: ReadonlySet<string> = new Set(KNOWN_SESSION_TYPES)

/** otm.session.type attribute value: a known type, else 'other'. */
export function sessionTypeAttr(type: unknown): string {
  return typeof type === 'string' && KNOWN_TYPES.has(type) ? type : 'other'
}

/** Bristol class 1..7 as an integer, else null (never a free-form number). */
function bristolClass(v: unknown): number | null {
  return typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 7 ? v : null
}

/** Resolve maxPointsPerRequest: a positive integer, else the default. */
function resolveMax(v: number | undefined): number {
  if (typeof v !== 'number' || Number.isNaN(v)) return DEFAULT_MAX_POINTS
  if (v === Number.POSITIVE_INFINITY) return Number.MAX_SAFE_INTEGER
  return Math.max(1, Math.floor(v))
}

/** 'urine.volume' -> 'otm.urine.volume': every metric lives under the project namespace. */
export function otlpMetricName(id: string): string {
  return `${OTM_NAMESPACE}.${id}`
}

/** Epoch milliseconds to unix nanoseconds as a decimal string (int64 JSON mapping). */
export function toUnixNano(ms: number): string {
  return (BigInt(Math.trunc(ms)) * 1_000_000n).toString()
}

function parseMs(iso: string | null | undefined): number | null {
  if (!iso) return null
  const ms = Date.parse(iso)
  return Number.isFinite(ms) ? ms : null
}

export function buildOtlpRequests(dataset: DerivedDataset, opts: BuildOptions = {}): object[] {
  const includeModeled = opts.includeModeled === true
  const max = resolveMax(opts.maxPointsPerRequest)
  const version = opts.version ?? 'unknown'
  const defs = new Map<string, MetricDef>()
  for (const d of dataset.registry ?? []) defs.set(d.id, d)

  /** keyed by OTLP metric name: the value gauges and their band companions */
  const byMetric = new Map<string, { description: string; unit: string; points: Pending[] }>()
  const seen = new Set<string>()

  const push = (name: string, description: string, unit: string, point: Pending): void => {
    let entry = byMetric.get(name)
    if (!entry) byMetric.set(name, (entry = { description, unit, points: [] }))
    entry.points.push(point)
  }

  const add = (id: string, mv: MetricValue | undefined, timeMs: number | null, extra: OtlpKeyValue[]): void => {
    const def = defs.get(id)
    if (!def || def.valueType !== 'number' || !mv || timeMs === null) return
    // null (unknown, incomplete, guard failed) and non-finite values produce no point.
    if (typeof mv.v !== 'number' || !Number.isFinite(mv.v)) return
    const kind = normaliseKind(mv.kind ?? def.kind)
    if (kind === 'modeled' && !includeModeled) return
    const hasBand = typeof mv.lo === 'number' && typeof mv.hi === 'number' && Number.isFinite(mv.lo) && Number.isFinite(mv.hi)
    // A modeled value is only ever shown with its band; without one it is not exported.
    if (kind === 'modeled' && !hasBand) return
    const attrs = [str(ATTR.provenance, kind), ...extra]
    // Two points of one series at one instant would collide at the backend: keep the first.
    const dedupe = `${id}|${timeMs}|${JSON.stringify(extra)}`
    if (seen.has(dedupe)) return
    seen.add(dedupe)
    const name = otlpMetricName(id)
    push(name, def.description, def.unit, { timeMs, attrs, value: mv.v })
    if (hasBand) {
      push(`${name}${BAND_LO_SUFFIX}`, `Lower end of the band of ${name}. ${def.description}`, def.unit, { timeMs, attrs, value: mv.lo as number })
      push(`${name}${BAND_HI_SUFFIX}`, `Upper end of the band of ${name}. ${def.description}`, def.unit, { timeMs, attrs, value: mv.hi as number })
    }
  }

  /** local day -> Bristol type -> stool sessions of that type */
  const bristolDays = new Map<string, Map<number, number>>()
  const countBristol = (s: { localDay?: unknown; metrics?: Record<string, MetricValue> }): void => {
    const def = defs.get(BRISTOL_ID)
    const mv = s.metrics?.[BRISTOL_ID]
    const type = bristolClass(mv?.v)
    if (!def || !mv || type === null) return
    // only observed types are counted; a modeled type (none exists today) has no band to send
    if (normaliseKind(mv.kind ?? def.kind) === 'modeled') return
    if (typeof s.localDay !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s.localDay)) return
    let byType = bristolDays.get(s.localDay)
    if (!byType) bristolDays.set(s.localDay, (byType = new Map()))
    byType.set(type, (byType.get(type) ?? 0) + 1)
  }

  for (const s of dataset.sessions ?? []) {
    const startMs = parseMs(s.start)
    const sessionAttrs = [str(ATTR.sessionType, sessionTypeAttr(s.type))]
    const bristol = bristolClass(s.stool?.bristol)
    countBristol(s)
    for (const [id, mv] of Object.entries(s.metrics ?? {})) {
      if (id === BRISTOL_ID) continue
      const extra = [...sessionAttrs]
      if (id.startsWith('stool.') && bristol !== null) {
        extra.push(int(ATTR.stoolBristol, bristol))
      }
      add(id, mv, startMs, extra)
    }
    for (const v of s.voids ?? []) {
      if (!Number.isSafeInteger(v.index) || v.index < 0) continue
      const t = parseMs(v.t) ?? startMs
      for (const [id, mv] of Object.entries(v.metrics ?? {})) {
        add(id, mv, t, [...sessionAttrs, int(ATTR.voidIndex, v.index)])
      }
    }
  }
  for (const d of dataset.days ?? []) {
    const t = /^\d{4}-\d{2}-\d{2}$/.test(d.day) ? parseMs(`${d.day}T12:00:00Z`) : null
    for (const [id, mv] of Object.entries(d.metrics ?? {})) add(id, mv, t, [])
  }
  for (const [day, byType] of [...bristolDays].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    const t = parseMs(`${day}T12:00:00Z`)
    if (t === null) continue
    for (const [type, n] of [...byType].sort(([a], [b]) => a - b)) {
      // a count of observations is arithmetic on them: derived
      push(BRISTOL_DAY_COUNT_NAME, BRISTOL_DAY_COUNT_DESCRIPTION, BRISTOL_DAY_COUNT_UNIT, {
        timeMs: t,
        attrs: [str(ATTR.provenance, 'derived'), int(ATTR.stoolBristol, type)],
        value: n,
      })
    }
  }

  const resource = {
    attributes: [
      str(ATTR_SERVICE_NAME, SERVICE_NAME),
      str(ATTR_SERVICE_VERSION, version),
      bool(ATTR.demo, dataset.demo === true),
    ],
  }
  const scope = { name: SERVICE_NAME, version }

  const requests: OtlpExportMetricsServiceRequest[] = []
  let current: OtlpMetric[] = []
  let count = 0
  const flush = (): void => {
    if (count === 0) return
    requests.push({ resourceMetrics: [{ resource, scopeMetrics: [{ scope, metrics: current }] }] })
    current = []
    count = 0
  }

  const names = [...byMetric.keys()].sort()
  for (const name of names) {
    const { description, unit, points } = byMetric.get(name)!
    points.sort((a, b) => a.timeMs - b.timeMs)
    const allInt = points.every((p) => Number.isSafeInteger(p.value))
    let i = 0
    while (i < points.length) {
      const room = max - count
      const slice = points.slice(i, i + room)
      i += slice.length
      const dataPoints: OtlpNumberDataPoint[] = slice.map((p) => ({
        attributes: p.attrs,
        timeUnixNano: toUnixNano(p.timeMs),
        ...(allInt ? { asInt: String(p.value) } : { asDouble: p.value }),
      }))
      current.push({
        name,
        description,
        unit,
        gauge: { dataPoints },
      })
      count += slice.length
      if (count >= max) flush()
    }
  }
  flush()
  return requests
}
