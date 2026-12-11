/**
 * Data prep for the "Reconstructed flow curves" section of the Flow lab. Pure functions.
 *
 * The API gives three numbers per void (volume, average flow, peak flow). Everything this
 * module returns for a curve is MODELED: one plausible shape that honours those numbers
 * (src/script reconstructFlowCurve) and the family of shapes consistent with them
 * (flowEnvelope). The inputs stay measured; the shape between them is a reconstruction.
 */
import type { DerivedDataset, VoidRecord } from '../../contracts/derived.ts'
import { FLOW_PEAK_POSITION } from '../../contracts/models.ts'
import { curveGridFor, flowEnvelope, integrateCurve, peakMatches, reconstructFlowCurve } from '../../script/index.ts'
import { fmtDay, fmtHour } from './format.ts'
import { voidHour } from './shape.ts'

/** How many voids the picker offers and how many small multiples are drawn. */
export const PICKER_SIZE = 20
export const MULTIPLES_SIZE = 12
/** Curve resolution for the charts; the solvers use their own default elsewhere. */
export const CHART_SAMPLES = 101

export interface FlowVoid {
  key: string
  sessionId: string
  index: number
  t: string | null
  day: string
  hour: number
  volumeMl: number
  qAvgMlS: number
  qMaxMlS: number
  /** device-reported active time; shown for comparison with the reconstructed flow time */
  activeS: number | null
}

const positive = (x: number | null | undefined): x is number => typeof x === 'number' && Number.isFinite(x) && x > 0

/** A void the reconstruction can use: usable flow flag and all three numbers present and positive. */
export function isReconstructable(v: VoidRecord): boolean {
  return v.flowAvailable && positive(v.volumeMl) && positive(v.qAvgMlS) && positive(v.qMaxMlS)
}

function sortKey(v: FlowVoid): number {
  const ms = v.t === null ? Number.NaN : Date.parse(v.t)
  if (Number.isFinite(ms)) return ms
  const day = Date.parse(`${v.day}T00:00:00Z`)
  return (Number.isFinite(day) ? day : 0) + v.hour * 3_600_000
}

/** Every reconstructable void in the dataset, most recent first. */
export function flowVoids(ds: DerivedDataset): FlowVoid[] {
  const out: FlowVoid[] = []
  for (const s of ds.sessions) {
    for (const v of s.voids) {
      if (!isReconstructable(v)) continue
      out.push({
        key: v.key,
        sessionId: s.id,
        index: v.index,
        t: v.t,
        day: s.localDay,
        hour: voidHour(s, v, ds.settings?.timezone),
        volumeMl: v.volumeMl as number,
        qAvgMlS: v.qAvgMlS as number,
        qMaxMlS: v.qMaxMlS as number,
        activeS: positive(v.activeS) ? v.activeS : null,
      })
    }
  }
  return out.sort((a, b) => sortKey(b) - sortKey(a) || b.index - a.index)
}

/** Route query value for one void: "<sessionId>:<voidIndex>". */
export function voidParam(v: Pick<FlowVoid, 'sessionId' | 'index'>): string {
  return `${v.sessionId}:${v.index}`
}

/** Parse "<sessionId>:<voidIndex>"; the index is after the LAST colon. Null when malformed. */
export function parseVoidParam(param: string | undefined): { sessionId: string; index: number } | null {
  if (!param) return null
  const i = param.lastIndexOf(':')
  if (i <= 0) return null
  const tail = param.slice(i + 1)
  if (!/^\d{1,6}$/.test(tail)) return null
  return { sessionId: param.slice(0, i), index: Number(tail) }
}

/**
 * The void to show: the one named by the route parameter if it is reconstructable (any
 * such void, not only the last 20), otherwise the most recent one. Null with no eligible void.
 */
export function pickVoid(list: readonly FlowVoid[], param: string | undefined): FlowVoid | null {
  const want = parseVoidParam(param)
  if (want) {
    const hit = list.find((v) => v.sessionId === want.sessionId && v.index === want.index)
    if (hit) return hit
  }
  return list[0] ?? null
}

/** The picker entries: the most recent PICKER_SIZE voids, plus the selected one if it is older. */
export function pickerList(list: readonly FlowVoid[], selected: FlowVoid | null): FlowVoid[] {
  const head = list.slice(0, PICKER_SIZE)
  return selected && !head.includes(selected) ? [selected, ...head] : head
}

/** "Mon 7 Dec 14:32, 312 mL" */
export function voidLabel(v: FlowVoid): string {
  return `${fmtDay(v.day)} ${fmtHour(v.hour)}${v.index > 0 ? ` (void ${v.index + 1})` : ''}, ${Math.round(v.volumeMl)} mL`
}

export interface FlowRow {
  t: number
  /** relative time t / flow time, 0..1 */
  s: number
  q: number
  lo: number
  hi: number
}

export interface FlowModel {
  void: FlowVoid
  /** reconstructed flow time V / Qavg, seconds */
  durationS: number
  rows: FlowRow[]
  /** trapezoid area under the central curve; equals the measured volume to rounding */
  areaMl: number
  /** peak of the central curve (equals the measured peak unless the shape factor was clamped) */
  curvePeakMlS: number
  /** Qavg / Qmax as measured */
  shapeFactor: number
  /**
   * the shape factor lay outside what the reconstruction supports on the replay's grid and
   * was clamped, so the drawn peak misses the measured one (peakMatches is false)
   */
  shapeClamped: boolean
  /** when clamped: whether the drawn peak is lower or higher than the measured peak */
  peakOffset: 'lower' | 'higher' | null
  /** highest value of the envelope, for a y domain that fits the whole band */
  envelopeMaxMlS: number
}

/**
 * Central curve plus envelope for one void; null when the inputs cannot be reconstructed.
 * Uses the same grid and clamping rule as the replay (curveGridFor): a shape factor
 * outside the ordinary range is drawn on the fine grid, so the chart and the replay agree
 * on whether the measured peak is honoured.
 */
export function flowModel(v: FlowVoid, samples: number = CHART_SAMPLES): FlowModel | null {
  const grid = curveGridFor(v.qAvgMlS, v.qMaxMlS, samples)
  const base = { volumeMl: v.volumeMl, qAvgMlS: v.qAvgMlS, qMaxMlS: v.qMaxMlS, samples: grid.samples, shapeRange: grid.shapeRange }
  const curve = reconstructFlowCurve({ ...base, peakPosition: FLOW_PEAK_POSITION.mid })
  const env = flowEnvelope(base)
  if (curve.points.length === 0 || env.lo.length !== curve.points.length || env.hi.length !== curve.points.length) {
    return null
  }
  const rows: FlowRow[] = curve.points.map((p, i) => ({
    t: p.t,
    s: curve.durationS > 0 ? p.t / curve.durationS : 0,
    q: p.q,
    lo: env.lo[i]!.q,
    hi: env.hi[i]!.q,
  }))
  const shapeFactor = v.qAvgMlS / v.qMaxMlS
  const curvePeakMlS = Math.max(...rows.map((r) => r.q))
  const shapeClamped = !peakMatches(curvePeakMlS, v.qMaxMlS)
  return {
    void: v,
    durationS: curve.durationS,
    rows,
    areaMl: integrateCurve(curve.points),
    curvePeakMlS,
    shapeFactor,
    shapeClamped,
    peakOffset: shapeClamped ? (curvePeakMlS < v.qMaxMlS ? 'lower' : 'higher') : null,
    envelopeMaxMlS: Math.max(...rows.map((r) => r.hi)),
  }
}

export interface MultipleRow extends FlowRow {
  col: number
  row: number
  label: string
}

export interface MultiplesData {
  rows: MultipleRow[]
  /** one entry per panel, for the panel captions */
  panels: { col: number; row: number; label: string; param: string }[]
  columns: number
  panelCount: number
  /** shared y domain top so panels compare in absolute flow */
  yMax: number
}

/**
 * Small multiples of the most recent voids (newest first, up to MULTIPLES_SIZE) on a
 * shared y scale, with relative time on x so the SHAPE is what differs between panels.
 */
export function multiplesData(list: readonly FlowVoid[], columns = 4, limit = MULTIPLES_SIZE): MultiplesData {
  const rows: MultipleRow[] = []
  const panels: MultiplesData['panels'] = []
  let yMax = 0
  const cols = Math.max(1, Math.floor(columns))
  for (const v of list.slice(0, Math.max(0, limit))) {
    const m = flowModel(v, 51)
    if (!m) continue
    const k = panels.length
    const col = k % cols
    const row = Math.floor(k / cols)
    const label = `${fmtDay(v.day).slice(4)} ${fmtHour(v.hour)}`
    panels.push({ col, row, label, param: voidParam(v) })
    for (const r of m.rows) rows.push({ ...r, col, row, label })
    yMax = Math.max(yMax, m.envelopeMaxMlS)
  }
  return { rows, panels, columns: cols, panelCount: panels.length, yMax }
}
