import type {
  BaselinePoint,
  ColorSample,
  DerivedDataset,
  DerivedDay,
  DerivedSession,
  MetricDef,
  MetricValue,
  QmaxFit,
  StoolRecord,
  UpdateEpoch,
  VoidRecord,
} from '../../contracts/derived.ts'
import { MAX_COLOR_SAMPLES, decimateEvenly } from '../../contracts/derived.ts'
import { DEFAULT_SETTINGS, toDatasetSettings } from '../../contracts/settings.ts'
import { accessHeaders } from './access.ts'

export const DATA_URL = './data/derived.json'

export class DataLoadError extends Error {}

/** The server has no derived.json yet (HTTP 404): a first run, not a broken file. */
export class DataMissingError extends DataLoadError {}

/** The server needs the key of this serve run (HTTP 401): this tab was opened without it. */
export class DataLockedError extends DataLoadError {}

export const LOCKED_MESSAGE =
  'This dashboard needs the key for this serve run. Open the address that "opentoiletemetry serve" ' +
  'printed (http://127.0.0.1:<port>/#k=...) in this tab; the key is kept per tab and per address.'

type Obj = Record<string, unknown>

const isObj = (x: unknown): x is Obj => typeof x === 'object' && x !== null && !Array.isArray(x)
const obj = <T>(x: unknown): T => (isObj(x) ? x : {}) as T
const arr = <T>(x: unknown): T[] => (Array.isArray(x) ? (x as T[]) : [])
const str = (x: unknown, fallback: string): string => (typeof x === 'string' ? x : fallback)
const num = (x: unknown, fallback: number): number => (typeof x === 'number' && Number.isFinite(x) ? x : fallback)
const numOrNull = (x: unknown): number | null => (typeof x === 'number' && Number.isFinite(x) ? x : null)
const strArr = (x: unknown): string[] => arr<unknown>(x).filter((s): s is string => typeof s === 'string')

/**
 * Notices about entries validateDataset dropped or repaired, per returned dataset. The
 * dashboard shows them so a malformed entry is never silently lost. Kept out of the
 * DerivedDataset object itself, whose shape is a contract.
 */
const NOTICES = new WeakMap<object, string[]>()

/** What validateDataset dropped or repaired in this dataset (empty when nothing). */
export function datasetNotices(ds: DerivedDataset): readonly string[] {
  return NOTICES.get(ds) ?? []
}

/** A strict #rgb or #rrggbb colour as the contract's lowercase '#rrggbb', else null (ui-01). */
export function normaliseHexColor(x: unknown): string | null {
  if (typeof x !== 'string') return null
  if (/^#[0-9a-fA-F]{6}$/.test(x)) return x.toLowerCase()
  if (/^#[0-9a-fA-F]{3}$/.test(x)) {
    const [r = '', g = '', b = ''] = x.slice(1).toLowerCase()
    return `#${r}${r}${g}${g}${b}${b}`
  }
  return null
}

type Counter = { n: number }

const MALFORMED_REASON = 'The value in derived.json was malformed and was not shown.'

/**
 * One metric value, or a placeholder with a reason when the entry is not a usable
 * MetricValue. A band is kept only when both bounds are finite numbers with lo <= hi.
 */
function normMetricValue(x: unknown, bad: Counter): MetricValue {
  if (!isObj(x)) {
    bad.n += 1
    return { v: null, reason: MALFORMED_REASON }
  }
  const m = x as Partial<MetricValue> & Obj
  const raw = m.v
  const v = raw === null || raw === undefined ? null : typeof raw === 'string' ? raw : numOrNull(raw)
  if (raw !== null && raw !== undefined && v === null) bad.n += 1
  const out: MetricValue = { ...(m as MetricValue), v }
  if (v === null) out.reason = typeof m.reason === 'string' && m.reason ? m.reason : MALFORMED_REASON
  else if (m.reason !== undefined && typeof m.reason !== 'string') delete out.reason
  const lo = numOrNull(m.lo)
  const hi = numOrNull(m.hi)
  if (lo !== null && hi !== null && lo <= hi) {
    out.lo = lo
    out.hi = hi
  } else {
    delete out.lo
    delete out.hi
  }
  if (m.kind !== undefined && typeof m.kind !== 'string') delete out.kind
  if (m.src !== undefined && typeof m.src !== 'string') delete out.src
  return out
}

/** A metric map with every entry normalised (never null entries that a view would dereference). */
function normMetrics(x: unknown, bad: Counter): Record<string, MetricValue> {
  const out: Record<string, MetricValue> = {}
  for (const [k, v] of Object.entries(obj<Obj>(x))) {
    if (k === '__proto__') continue
    out[k] = normMetricValue(v, bad)
  }
  return out
}

function normEpochs(x: unknown, bad: Counter): UpdateEpoch[] {
  const list = arr<unknown>(x)
  const out = list.flatMap((e): UpdateEpoch[] =>
    isObj(e) && typeof e.day === 'string' ? [{ ...(e as Obj), day: e.day, sessionsAffected: num(e.sessionsAffected, 0) } as UpdateEpoch] : [],
  )
  bad.n += list.length - out.length
  return out
}

function normBaselines(x: unknown, bad: Counter): Record<string, BaselinePoint[]> {
  const out: Record<string, BaselinePoint[]> = {}
  for (const [id, series] of Object.entries(obj<Obj>(x))) {
    if (id === '__proto__') continue
    if (!Array.isArray(series)) {
      bad.n += 1
      continue
    }
    const points = series.flatMap((b): BaselinePoint[] => {
      if (!isObj(b) || typeof b.day !== 'string') return []
      return [{ day: b.day, value: numOrNull(b.value), median: numOrNull(b.median), mad: numOrNull(b.mad), n: num(b.n, 0) }]
    })
    bad.n += series.length - points.length
    out[id] = points
  }
  return out
}

/** Keep the first entry per key: views key their lists by id, and a duplicate key would abort rendering. */
function uniqueBy<T>(xs: readonly T[], key: (x: T) => string): T[] {
  const seen = new Set<string>()
  return xs.filter((x) => {
    const k = key(x)
    if (seen.has(k)) return false
    seen.add(k)
    return true
  })
}

function normDef(x: unknown): MetricDef | null {
  if (!isObj(x) || typeof x.id !== 'string') return null
  const d = x as Partial<MetricDef>
  const cite = isObj(d.citation) && typeof d.citation.text === 'string' ? d.citation : undefined
  const out: MetricDef = {
    ...(d as MetricDef),
    label: str(d.label, d.id as string),
    unit: str(d.unit, '1'),
    scope: str(d.scope, 'session') as MetricDef['scope'],
    valueType: d.valueType === 'class' ? 'class' : 'number',
    trendable: d.trendable === true,
    description: str(d.description, ''),
    formula: str(d.formula, ''),
    inputs: strArr(d.inputs),
    guard: str(d.guard, ''),
  }
  if (cite) out.citation = cite
  else delete out.citation
  return out
}

function normColorSamples(x: unknown, bad: Counter): ColorSample[] {
  const out: ColorSample[] = []
  for (const item of arr(x)) {
    const sample = obj<Partial<ColorSample>>(item)
    const hex = normaliseHexColor(sample.hex)
    if (hex === null || typeof sample.offsetS !== 'number' || !Number.isFinite(sample.offsetS)) {
      bad.n += 1
      continue
    }
    out.push({ offsetS: sample.offsetS, hex })
  }
  return decimateEvenly(out, MAX_COLOR_SAMPLES)
}

function normVoid(x: unknown, sessionId: string, i: number, bad: Counter): VoidRecord {
  const v = obj<Partial<VoidRecord>>(x)
  if (v.colorHex !== undefined && v.colorHex !== null && normaliseHexColor(v.colorHex) === null) bad.n += 1
  return {
    ...(v as VoidRecord),
    key: str(v.key, `${sessionId}#v${i}`),
    index: num(v.index, i),
    t: typeof v.t === 'string' ? v.t : null,
    volumeMl: numOrNull(v.volumeMl),
    qAvgMlS: numOrNull(v.qAvgMlS),
    qMaxMlS: numOrNull(v.qMaxMlS),
    activeS: numOrNull(v.activeS),
    osmolality: numOrNull(v.osmolality),
    // only a strict hex colour survives: a dataset string never reaches CSS (ui-01)
    colorHex: normaliseHexColor(v.colorHex),
    // the measured colour series the replay colours the stream from: only strict hex
    // colours with a finite offset survive, at most MAX_COLOR_SAMPLES, so a dataset string
    // never reaches CSS or the renderer (ui-01); a file without the field keeps none
    ...(v.colorSamples !== undefined ? { colorSamples: normColorSamples(v.colorSamples, bad) } : {}),
    flowAvailable: v.flowAvailable === true,
    // a file written before the field existed: the rule derive applies (the pair, or a
    // positive average with no peak), which is what the field would have said
    avgFlowAvailable:
      typeof v.avgFlowAvailable === 'boolean'
        ? v.avgFlowAvailable
        : v.flowAvailable === true || (numOrNull(v.qMaxMlS) === null && (numOrNull(v.qAvgMlS) ?? 0) > 0),
    metrics: normMetrics(v.metrics, bad),
  }
}

function normStool(x: unknown): StoolRecord | null {
  if (!isObj(x)) return null
  const s = x as Partial<StoolRecord>
  const strOrNull = <T extends string>(v: unknown): T | null => (typeof v === 'string' ? (v as T) : null)
  return {
    ...(s as StoolRecord),
    bristol: numOrNull(s.bristol),
    bristolSource: strOrNull(s.bristolSource),
    buoyancy: strOrNull(s.buoyancy),
    diameter: strOrNull(s.diameter),
    volume: strOrNull(s.volume),
    activeS: numOrNull(s.activeS),
    evacuations: numOrNull(s.evacuations),
    timeToFirstS: numOrNull(s.timeToFirstS),
    activeEvacuationS: numOrNull(s.activeEvacuationS),
    wrapUpS: numOrNull(s.wrapUpS),
    tpWads: numOrNull(s.tpWads),
    userFeatures: strArr(s.userFeatures),
    userSymptoms: strArr(s.userSymptoms),
  }
}

function normSession(x: unknown, i: number, bad: Counter): DerivedSession | null {
  if (!isObj(x) || typeof x.id !== 'string') return null
  const s = x as Partial<DerivedSession>
  const id = s.id as string
  return {
    ...(s as DerivedSession),
    localDay: str(s.localDay, ''),
    localHour: Math.min(Math.max(num(s.localHour, 0), 0), 23.9999),
    // a missing or unusable duration stays null ("not measured"); it is never turned into 0
    durationS: s.durationS === null || (typeof s.durationS === 'number' && Number.isFinite(s.durationS) && s.durationS >= 0) ? (s.durationS ?? null) : null,
    totalSessionS: numOrNull(s.totalSessionS),
    type: str(s.type, 'unknown'),
    hasStool: s.hasStool === true,
    hasUrination: s.hasUrination === true,
    tags: strArr(s.tags),
    night: s.night === true,
    voids: uniqueBy(
      arr(s.voids).map((v, vi) => normVoid(v, id || `session-${i}`, vi, bad)),
      (v) => v.key,
    ),
    stool: normStool(s.stool),
    scores: obj(s.scores),
    insights: Object.fromEntries(Object.entries(obj<Obj>(s.insights)).filter(([, v]) => typeof v === 'string')) as Record<
      string,
      string
    >,
    metrics: normMetrics(s.metrics, bad),
    lateUpdate: s.lateUpdate === true,
    rawSeries: obj(s.rawSeries),
  }
}

function normDay(x: unknown, bad: Counter): DerivedDay | null {
  if (!isObj(x) || typeof x.day !== 'string') return null
  const d = x as Partial<DerivedDay>
  return {
    ...(d as DerivedDay),
    sessionCount: num(d.sessionCount, 0),
    voidCount: num(d.voidCount, 0),
    stoolCount: num(d.stoolCount, 0),
    coverageOk: d.coverageOk === true,
    inGap: d.inGap === true,
    metrics: normMetrics(d.metrics, bad),
  }
}

/** A fit missing its coefficients is unusable and becomes null; a missing readout gets a reason. */
function normFit(x: unknown): QmaxFit | null {
  if (!isObj(x)) return null
  const f = x as Partial<QmaxFit>
  const b0 = numOrNull(f.b0)
  const b1 = numOrNull(f.b1)
  if (b0 === null || b1 === null) return null
  const r = arr<unknown>(f.volumeRange)
  const at = obj<Partial<MetricValue>>(f.qmaxAt300)
  const v = at.v
  return {
    ...(f as QmaxFit),
    n: num(f.n, 0),
    b0,
    b1,
    residualSd: Math.max(0, num(f.residualSd, 0)),
    volumeRange: [num(r[0], Number.NaN), num(r[1], Number.NaN)],
    qmaxAt300:
      typeof v === 'number' && Number.isFinite(v)
        ? (at as MetricValue)
        : { ...at, v: null, reason: str(at.reason, 'No value at 300 mL in this dataset.') },
  }
}

/** Keep coverage.sessionsDropped only when it is well formed; unknown counts become 0. */
function sessionsDropped(x: unknown): Pick<DerivedDataset['coverage'], 'sessionsDropped'> {
  if (!isObj(x)) return {}
  const count = (v: unknown): number => (typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : 0)
  return { sessionsDropped: { implausibleStart: count(x.implausibleStart), unparseableStart: count(x.unparseableStart) } }
}

/**
 * Structural check plus defensive normalisation. Fails clearly on the wrong file, and
 * otherwise fills every collection a view reads (missing arrays, objects and coverage
 * fields) so a dataset from a newer or partial derive stage never crashes a view.
 * Session and day entries without an id or day are dropped; unknown keys are kept.
 */
export function validateDataset(x: unknown): DerivedDataset {
  if (!isObj(x)) throw new DataLoadError('derived.json is not an object.')
  const d = x as Partial<DerivedDataset>
  if (d.schemaVersion !== 1) throw new DataLoadError(`Unsupported schemaVersion: ${String(d.schemaVersion)}.`)
  for (const key of ['registry', 'sessions', 'days'] as const) {
    if (!Array.isArray(d[key])) throw new DataLoadError(`derived.json is missing "${key}".`)
  }
  const notices: string[] = []
  const note = (n: number, what: string): void => {
    if (n > 0) notices.push(`${n} ${what}`)
  }
  const rawSessions = arr<unknown>(d.sessions)
  const rawDays = arr<unknown>(d.days)
  const metricBad: Counter = { n: 0 }
  const sessions = uniqueBy(
    rawSessions.flatMap((s, i) => normSession(s, i, metricBad) ?? []),
    (s) => s.id,
  )
  const days = uniqueBy(
    rawDays.flatMap((day) => normDay(day, metricBad) ?? []),
    (day) => day.day,
  )
  note(rawSessions.length - sessions.length, 'session entries without a usable id (or repeating one) were left out.')
  note(rawDays.length - days.length, 'day entries without a usable day (or repeating one) were left out.')
  const epochBad: Counter = { n: 0 }
  const epochs = normEpochs(d.epochs, epochBad)
  note(epochBad.n, 'update-epoch entries were malformed and left out.')
  const baselineBad: Counter = { n: 0 }
  const baselines = normBaselines(d.baselines, baselineBad)
  note(baselineBad.n, 'baseline entries were malformed and left out.')
  const lifetime = normMetrics(d.lifetime, metricBad)
  const cov = obj<Partial<DerivedDataset['coverage']>>(d.coverage)
  const settings = obj<Partial<DerivedDataset['settings']>>(d.settings)
  const defaults = toDatasetSettings(DEFAULT_SETTINGS)
  const out: DerivedDataset = {
    ...(d as DerivedDataset),
    generatedAt: str(d.generatedAt, ''),
    demo: d.demo === true,
    settings: {
      ...defaults,
      ...settings,
      sleepWindow: { ...defaults.sleepWindow, ...obj<Obj>(settings.sleepWindow) },
    },
    registry: uniqueBy(
      arr(d.registry).flatMap((r) => normDef(r) ?? []),
      (r) => r.id,
    ),
    sessions,
    days,
    baselines,
    lifetime,
    epochs,
    qmaxFit: normFit(d.qmaxFit),
    coverage: {
      firstDay: typeof cov.firstDay === 'string' ? cov.firstDay : (days[0]?.day ?? null),
      lastDay: typeof cov.lastDay === 'string' ? cov.lastDay : (days[days.length - 1]?.day ?? null),
      daysWithSessions: num(cov.daysWithSessions, days.filter((day) => day.sessionCount > 0).length),
      daysTotal: num(cov.daysTotal, days.length),
      flowCoverage: numOrNull(cov.flowCoverage),
      ...(cov.avgFlowCoverage === undefined ? {} : { avgFlowCoverage: numOrNull(cov.avgFlowCoverage) }),
      ...sessionsDropped(cov.sessionsDropped),
    },
  }
  note(metricBad.n, 'metric values or colours were malformed and are shown as unavailable.')
  if (notices.length > 0) NOTICES.set(out, notices)
  return out
}

/**
 * Shown when the server answers 409 without a usable text: serve refuses a derived.json
 * that was built before the current list of excluded sessions (src/cli/exclusion-revision.ts).
 */
export const STALE_DATASET_MESSAGE =
  'The derived data was not built from the current list of excluded sessions. Run "opentoiletemetry derive" again, then reload this page.'

/** The server's own refusal text (value-free by contract), trimmed and bounded, else the fallback. */
async function refusalText(res: Response, fallback: string): Promise<string> {
  try {
    const text = (await res.text()).trim()
    return text && text.length <= 600 && !text.startsWith('<') ? text : fallback
  } catch {
    return fallback
  }
}

/** The address the page's dataset was loaded from; null until a load succeeds. */
let loadedFrom: string | null = null

export async function loadDataset(url: string = DATA_URL, fetchFn: typeof fetch = fetch): Promise<DerivedDataset> {
  let res: Response
  try {
    res = await fetchFn(url, { cache: 'no-store', headers: accessHeaders() })
  } catch (e) {
    throw new DataLoadError(`Could not read ${url}: ${e instanceof Error ? e.message : String(e)}`)
  }
  if (res.status === 404) throw new DataMissingError(`No ${url} yet (HTTP 404).`)
  if (res.status === 401) throw new DataLockedError(LOCKED_MESSAGE)
  if (res.status === 409) throw new DataLoadError(await refusalText(res, STALE_DATASET_MESSAGE))
  if (!res.ok) throw new DataLoadError(`Could not read ${url} (HTTP ${res.status}). Run the derive stage first.`)
  let json: unknown
  try {
    json = await res.json()
  } catch {
    throw new DataLoadError(`${url} is not valid JSON.`)
  }
  const out = validateDataset(json)
  loadedFrom = url
  return out
}

/**
 * Before an export (PNG, GIF, video, share card) built from the loaded dataset: ask the
 * server again whether it still serves that file (release-S2). A tab that loaded the
 * dataset before an `exclude` keeps it in memory, and exports run in the page, so the
 * server-side check cannot see them. A HEAD request is enough: serve runs the same
 * exclusion check for HEAD. Returns null when the export may go ahead, else the reason
 * to refuse it. A page that never loaded the dataset (the playground with made-up
 * inputs) has nothing to check.
 */
export async function datasetExportRefusal(fetchFn?: typeof fetch): Promise<string | null> {
  if (loadedFrom === null) return null
  let res: Response
  try {
    res = await (fetchFn ?? fetch)(loadedFrom, { method: 'HEAD', cache: 'no-store', headers: accessHeaders() })
  } catch {
    return 'Could not confirm with the local server that the dataset is still current, so the export was not made. Check that "opentoiletemetry serve" is running, then reload this page.'
  }
  if (res.status === 200) return null
  if (res.status === 409) return STALE_DATASET_MESSAGE
  if (res.status === 401) return LOCKED_MESSAGE
  if (res.status === 404) return 'The local server no longer has derived.json, so the export was not made. Run the derive stage, then reload this page.'
  return `The local server refused the dataset (HTTP ${res.status}), so the export was not made. Reload this page and try again.`
}

/** Test seam: forget which dataset was loaded. */
export function resetLoadedDatasetForTests(): void {
  loadedFrom = null
}
