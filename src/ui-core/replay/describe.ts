/**
 * Plain-language description of a compiled flush script: the accessible "what you are
 * seeing" list under the replay canvas, the text fallback when canvas is unavailable,
 * the poster frame for reduced motion, and the replay / real clock arithmetic.
 *
 * Pure: no DOM, no clock. Every fact carries the provenance a reader needs to judge it.
 * The rule of thumb mirrors the HUD: a value the device reported is 'measured', simple
 * arithmetic on such values is 'derived', and anything the replay had to assume or
 * reconstruct (curve shape, sizes, densities, speeds, timing of paper and flush) is
 * 'modeled'.
 */
import type { DerivedSession, MetricKind, MetricValue } from '../../contracts/derived.ts'
import { isStoolSession } from '../../contracts/derived.ts'
import { M } from '../../contracts/metric-ids.ts'
import { DEFAULT_SHAPE_FACTOR, EXTRUSION_SPEED_CM_S, STOOL_DENSITY, STOOL_DIAMETER_CM, STOOL_MASS_G, URETHRA_ALPHA } from '../../contracts/models.ts'
import type { Band } from '../../contracts/models.ts'
import type {
  CaptionEvent,
  FlushScript,
  HudItem,
  PaperEvent,
  ScriptEvent,
  StoolEvent,
  UrineEvent,
} from '../../contracts/script.ts'
import { realClockMeasured } from '../../skins/shared/scene-info.ts'

/**
 * The session the script was compiled from, when there is one (not in the playground).
 * Its modeled metric values are read for their bands; its voids and stool record, when
 * given, for the measured values a replay cap changed (average flow, paper uses).
 */
export type DescribeSession =
  | (Pick<DerivedSession, 'metrics'> & Partial<Pick<DerivedSession, 'voids' | 'stool' | 'hasStool'>>)
  | null
  | undefined

/**
 * The session's stool record when the session counts as a stool (isStoolSession, the rule
 * the compiler draws by), else null. A record that holds only timing (the zero
 * active-time.poo row the API sends on nearly every visit) is not a stool, so its fields
 * never describe one. Paper uses are read from the raw record: they are real either way.
 */
function stoolOf(session: DescribeSession): NonNullable<DerivedSession['stool']> | null {
  if (!session || !session.stool) return null
  return isStoolSession({ hasStool: session.hasStool === true, stool: session.stool }) ? session.stool : null
}

export interface ReplayFact {
  label: string
  value: string
  kind: MetricKind
  /** true for HUD readouts this list has no special wording for, shown as they come */
  generic?: boolean
  /**
   * Metric or HUD id the fact shows, when it has one. The playground uses it to tell a
   * value the user set from a default (HON-08).
   */
  id?: string
  /**
   * True when the value stands in for a missing number ("not measured", a reason): it is
   * shown with its reason and no provenance badge. `kind` stays a contract kind (never
   * 'measured') for callers that read it.
   */
  unavailable?: boolean
  /** The dataset field a measured value came from (MetricValue.src), e.g. 'user-input.bss'. */
  src?: string
}

export interface ReplayItem {
  /** position in script.events (the contract's eventIndex) */
  index: number
  kind: ScriptEvent['kind']
  /** sim seconds */
  t0: number
  t1: number
  /** real session seconds at t0 */
  realT0: number
  /**
   * True when realT0 is a placement the replay chose (paper, flush, a void without a
   * delivered timestamp, a later evacuation, or any event when the session length was
   * not measured), not a time the device reported.
   */
  realModeled?: boolean
  title: string
  facts: ReplayFact[]
  /** caption text or a short remark; no provenance of its own */
  note?: string
}

function finite(x: unknown): x is number {
  return typeof x === 'number' && Number.isFinite(x)
}

/** Fixed-point with trailing zeros trimmed; '?' for non-finite input. */
export function fmtNum(v: number, digits = 1): string {
  if (!finite(v)) return '?'
  const s = v.toFixed(digits)
  return s.includes('.') ? s.replace(/\.?0+$/, '') : s
}

function numberOf(mv: MetricValue | undefined): number | null {
  return mv !== undefined && finite(mv.v) ? mv.v : null
}

function bandOf(mv: MetricValue | undefined): { lo: number; hi: number } | null {
  return mv !== undefined && finite(mv.lo) && finite(mv.hi) ? { lo: mv.lo, hi: mv.hi } : null
}

/** The engine's reason for a loose-stool session without a modeled length (src/derive/metrics/session.ts). */
export const LOOSE_STOOL_LENGTH_TEXT = 'not modeled for loose stool (Bristol 6 to 7)'

/**
 * Why this session has no modeled stool length because it is loose stool (Bristol 6 or 7),
 * or null when the length applies. A length the dataset does publish (a value or a band) is
 * always kept; the reason comes from the dataset when it gives one.
 */
export function looseStoolLengthReason(session: {
  metrics?: Record<string, MetricValue | undefined>
  stool?: Pick<NonNullable<DerivedSession['stool']>, 'bristol'> | null
}): string | null {
  const mv: MetricValue | undefined = session.metrics?.[M.stoolLength]
  if (mv && (finite(mv.v) || (finite(mv.lo) && finite(mv.hi)))) return null
  const reason = typeof mv?.reason === 'string' && mv.reason.trim() ? mv.reason.trim() : null
  if (reason && /loose stool/i.test(reason)) return reason
  const bristolMv = session.metrics?.[M.stoolBristol]?.v
  const bristol = finite(bristolMv) ? bristolMv : session.stool?.bristol
  return bristol === 6 || bristol === 7 ? (reason ?? LOOSE_STOOL_LENGTH_TEXT) : null
}

/** The phrase for a modeled number that has no band (the same words as format.ts NO_BAND). */
export const NO_BAND_TEXT = 'no band available'

/** '(no band available: reason)' appended to a modeled number that has no band. */
export function noBandSuffix(reason: string): string {
  const r = reason.trim().replace(/\.$/, '')
  return ` (${NO_BAND_TEXT}${r ? `: ${r}` : ''})`
}

/**
 * A modeled quantity as the event list shows it. The replay draws one value; the
 * session's modeled MetricValue (when given) carries the value the model produced and
 * its band. Rules:
 *  - no modeled value or band to compare with: the drawn value with '(no band available:
 *    <noBandReason>)', never a bare number;
 *  - drawn value equals the modeled value (at the shown precision) and lies inside its
 *    band: '18.9 cm (12.6 to 28.3)';
 *  - otherwise, for example a duration capped to keep the replay short:
 *    'drawn at 4.1 cm/s; modeled 2 cm/s (1 to 3)'.
 * `scale` divides the modeled value and band (a session total split over evacuations).
 */
export function modeledText(
  drawn: number,
  unit: string,
  mv: MetricValue | undefined,
  digits = 1,
  scale = 1,
  noBandReason = 'the session gives no band for this value',
): string {
  const u = unit ? ` ${unit}` : ''
  const k = finite(scale) && scale > 0 ? scale : 1
  const v = numberOf(mv)
  const band = bandOf(mv)
  const modeled = v === null ? null : v / k
  const lo = band ? band.lo / k : null
  const hi = band ? band.hi / k : null
  const bandText = lo !== null && hi !== null ? ` (${fmtNum(lo, digits)} to ${fmtNum(hi, digits)})` : ''
  if (modeled === null && bandText === '') return `${fmtNum(drawn, digits)}${u}${noBandSuffix(noBandReason)}`
  const tol = 0.5 * 10 ** -digits
  const inBand = lo === null || hi === null || (drawn >= lo - tol && drawn <= hi + tol)
  const same = modeled === null || fmtNum(drawn, digits) === fmtNum(modeled, digits)
  if (same && inBand) return `${fmtNum(modeled ?? drawn, digits)}${u}${bandText || noBandSuffix(noBandReason)}`
  if (modeled === null) return `drawn at ${fmtNum(drawn, digits)}${u}; modeled range${bandText.replace(/^ \(/, ' ').replace(/\)$/, '')}${u}`
  return `drawn at ${fmtNum(drawn, digits)}${u}; modeled ${fmtNum(modeled, digits)}${u}${bandText || noBandSuffix(noBandReason)}`
}

/** A band as a MetricValue with no point value, for modeledText. */
function bandValue(lo: number, hi: number): MetricValue {
  return { v: null, lo, hi, reason: 'band only' }
}

/** The class band whose mid is the drawn value (the compiler draws class mids), else the band containing it. */
function classBand(table: Readonly<Record<string, Band>>, x: number): Band | null {
  const bands = Object.values(table)
  const tol = 1e-6
  return bands.find((b) => Math.abs(b.mid - x) <= tol * Math.max(1, Math.abs(x))) ?? bands.find((b) => x >= b.lo && x <= b.hi) ?? null
}

/**
 * Whether the window [a, b] shares time with [s, e]. Windows that only touch (one ends
 * where the other starts) do not: consecutive voids must not read each other's values.
 * A zero-length window counts at its start instant only.
 */
export function windowsOverlap(a: number, b: number, s: number, e: number): boolean {
  const end = Math.max(b, a)
  const evEnd = Math.max(e, s)
  return (a < evEnd || a === s) && (s < end || s === a)
}

/** A HUD value of a metric id whose window overlaps [t0, t1], as a number, or null. */
function hudNumber(hud: readonly HudItem[] | undefined, id: string, t0: number, t1: number): number | null {
  for (const h of hud ?? []) {
    if (!h || h.id !== id || h.kind !== 'measured') continue
    // each supplied bound counts on its own; an omitted bound is open on that side
    const a = finite(h.t0) ? h.t0 : -Infinity
    const b = finite(h.t1) ? h.t1 : Infinity
    if (!windowsOverlap(a, b, t0, t1)) continue
    const x = typeof h.value === 'number' ? h.value : Number(String(h.value).replace(/,/g, ''))
    if (finite(x)) return x
  }
  return null
}

/** Seconds as 'm:ss' or, with tenths, 'm:ss.s'. Negative and non-finite input read as 0. */
export function fmtClock(seconds: number, tenths = false): string {
  const s = finite(seconds) && seconds > 0 ? seconds : 0
  const scaled = tenths ? Math.floor(s * 10 + 1e-6) : Math.floor(s + 1e-6)
  const whole = tenths ? Math.floor(scaled / 10) : scaled
  const m = Math.floor(whole / 60)
  const sec = String(whole % 60).padStart(2, '0')
  return tenths ? `${m}:${sec}.${scaled % 10}` : `${m}:${sec}`
}

/** Real session seconds at sim time t, by linear interpolation of script.timeline. */
export function realTimeAt(script: Pick<FlushScript, 'timeline'>, t: number): number {
  const tl = Array.isArray(script.timeline) ? script.timeline : []
  const first = tl[0]
  if (!first) return 0
  if (!finite(t) || t <= first.simT) return first.realT
  for (let i = 1; i < tl.length; i++) {
    const a = tl[i - 1]!
    const b = tl[i]!
    if (t <= b.simT) {
      const span = b.simT - a.simT
      return span > 0 ? a.realT + ((t - a.simT) / span) * (b.realT - a.realT) : b.realT
    }
  }
  return tl[tl.length - 1]!.realT
}

/**
 * The real-clock readout beside the replay clock. Only a measured session length gives a
 * real clock; otherwise the real time is the span of the events the compiler placed
 * (partly modeled), so it is never called real (script.ts: hud.session.clock).
 */
export function realClockText(script: Pick<FlushScript, 'timeline' | 'hud' | 'realDurationS'>, t: number): string {
  return realClockMeasured(script) ? `real ${fmtClock(realTimeAt(script, t))}` : 'real time not measured'
}

/** The scrubber's aria-valuetext: replay position and, only when measured, the real session clock. */
export function scrubValueText(script: Pick<FlushScript, 'timeline' | 'hud' | 'realDurationS' | 'durationS'>, t: number): string {
  const replay = `Replay ${fmtClock(t)} of ${fmtClock(script.durationS)}`
  return realClockMeasured(script)
    ? `${replay}, real session clock ${fmtClock(realTimeAt(script, t))}`
    : `${replay}, session length not measured`
}

export function startOf(ev: ScriptEvent): number {
  return ev.kind === 'paper' || ev.kind === 'flush' ? ev.t : ev.t0
}

export function endOf(ev: ScriptEvent): number {
  return ev.kind === 'paper' || ev.kind === 'flush' ? ev.t : ev.t1
}

/** True when the script draws anything physical: urine, stool or paper. */
export function isReplayable(script: Pick<FlushScript, 'events'>): boolean {
  return (script.events ?? []).some((e) => e.kind === 'urine' || e.kind === 'stool' || e.kind === 'paper')
}

/** Why there is nothing to draw, in one or two sentences. */
export function emptyReason(script: Pick<FlushScript, 'events'>): string {
  const captions = (script.events ?? []).filter((e): e is CaptionEvent => e.kind === 'caption')
  if (captions.some((c) => /volume not measured/i.test(c.text))) {
    return 'Urination was detected in this session, but its volume was not measured, so there is no stream to reconstruct. The replay never invents an event the data does not support.'
  }
  return 'This session has no measured urination, stool or paper use, so there is nothing to reconstruct. The replay never invents an event the data does not support.'
}

/**
 * The first meaningful frame, for a still poster (reduced motion, first paint): a moment
 * shortly after the first physical event starts, so the bowl is not empty.
 */
export function posterTime(script: Pick<FlushScript, 'events' | 'durationS'>): number {
  const duration = finite(script.durationS) && script.durationS > 0 ? script.durationS : 0
  for (const ev of script.events ?? []) {
    if (ev.kind === 'urine' || ev.kind === 'stool') {
      const len = Math.max(0, ev.t1 - ev.t0)
      return Math.min(duration, ev.t0 + Math.min(2, len * 0.4))
    }
    if (ev.kind === 'paper') return Math.min(duration, ev.t + 0.6)
  }
  return 0
}

/** Indices of the events whose span contains t (point events count for 1 s). */
export function activeEventIndices(script: Pick<FlushScript, 'events'>, t: number): number[] {
  const out: number[] = []
  ;(script.events ?? []).forEach((ev, i) => {
    const a = startOf(ev)
    const b = Math.max(endOf(ev), a + 1)
    if (t >= a && t < b) out.push(i)
  })
  return out
}

/** Seconds during which the curve is above zero: the flow time T = V / Qavg. */
function flowingSeconds(ev: UrineEvent): number {
  let total = 0
  for (let i = 1; i < ev.curve.length; i++) {
    const a = ev.curve[i - 1]!
    const b = ev.curve[i]!
    if (a.q > 0 || b.q > 0) total += b.t - a.t
  }
  return total
}

/** Short phrases for a urine event placed other than at its delivered timestamp (modeled timing). */
export const URINE_TIMING_TEXT: Readonly<Record<'as-end' | 'fitted' | 'none', string>> = {
  none: 'no timestamp, placement modeled',
  'as-end': 'timestamp read as the end of the void',
  fitted: 'moved to fit the session',
}

/**
 * True for a value that stands in for a missing number or class ("not measured",
 * "unavailable", "unknown ...") rather than being one. Mirrors the compiler's rule.
 */
export function isPlaceholderValue(value: string): boolean {
  return value.trim() === '' || /\b(not measured|not available|unavailable|unknown)\b/i.test(value) || isDatasetReason(value)
}

/**
 * True for a value that is only a reason the dataset gives in place of a number
 * ('poo.volume not present', 'not modeled for loose stool (Bristol 6 to 7)'): outside a note in
 * parentheses it holds no digit, so nothing was measured, derived or modeled in its place (honesty-F9).
 */
export function isDatasetReason(value: string): boolean {
  const head = value.replace(/\([^)]*\)/g, '')
  // 'not reported; drawn with an assumed size class' says what was drawn instead: not just a reason
  return !/\d/.test(head) && /\bnot (present|reported|modeled)\b/i.test(head) && !/\b(drawn|assumed)\b/i.test(head)
}

/** The fact the HUD shows for a measured quantity the device did not report. */
export const NOT_MEASURED_TEXT = 'not measured'

/** Label of the drawing rate of a void whose flow the device did not report (volume / active time). */
export const DRAWN_FLOW_ACTIVE_TIME_LABEL = 'Drawn flow rate (replay input: volume / active time; not the average flow)'

/**
 * Label of the drawing rate of a void with no flow and no active time: an assumed default.
 * It never starts with 'Average flow', which names only the device's value (honesty-F1).
 */
export const DRAWN_FLOW_DEFAULT_LABEL = 'Drawn flow rate (assumed default, not measured)'

/** Label of the drawing rate in an older script that does not say its source (honesty-F1). */
export const DRAWN_FLOW_UNKNOWN_SOURCE_LABEL = 'Drawn flow rate (from active time or an assumed default, not measured)'

/** Label of that drawing rate when the replay also capped the void (honesty-F1). */
export const DRAWN_FLOW_CAPPED_LABEL = 'Drawn flow rate in capped model'

const CAPPED_DRAWING_REASON = 'a drawing choice to keep the replay short, not an estimate'

/**
 * True when the compiler shortened this void and drew its flow faster than measured
 * (the hud.urine.replay_length row over the event's window says 'flow drawn faster').
 */
function flowDrawnFaster(ev: UrineEvent, hud: readonly HudItem[] | undefined): boolean {
  const near = (a: number | undefined, b: number): boolean => typeof a === 'number' && Math.abs(a - b) < 1e-6
  return (hud ?? []).some(
    (h) => !!h && h.id === 'hud.urine.replay_length' && near(h.t0, ev.t0) && near(h.t1, ev.t1) &&
      typeof h.value === 'string' && h.value.includes('flow drawn faster'),
  )
}

/**
 * True when the compiler drew this void faster than measured (flow time over its bound).
 * Read from UrineEvent.capped; an older script without the field implied it with
 * flowMeasured false and avgFlowSource 'measured' (which, since the peak may be modeled,
 * a newer script no longer means).
 */
export function isCappedUrine(ev: Pick<UrineEvent, 'capped' | 'flowMeasured' | 'avgFlowSource' | 'peakFlowSource'>): boolean {
  if (typeof ev.capped === 'boolean') return ev.capped
  return !ev.flowMeasured && ev.avgFlowSource === 'measured' && ev.peakFlowSource === undefined
}

/**
 * True when the average flow the curve is drawn with is the device's own value, drawn as
 * measured: a measured average (with or without a measured peak) on a void that was not
 * capped. An older script without avgFlowSource falls back to flowMeasured.
 */
function avgFlowDrawnMeasured(ev: UrineEvent): boolean {
  const source = ev.avgFlowSource ?? (ev.flowMeasured ? 'measured' : undefined)
  return source === 'measured' && !isCappedUrine(ev)
}

/** The peak the replay drew: the device's value, unless the script says it was modeled. */
function peakDrawnMeasured(ev: UrineEvent): boolean {
  return ev.flowMeasured && ev.peakFlowSource !== 'modeled'
}

/**
 * Facts for the average flow, from UrineEvent.avgFlowSource when present. A measured
 * badge needs a device value drawn as measured (not capped) and a usable number; otherwise the
 * list says "Average flow: not measured" with no badge (unavailable), as the dataset
 * does, and lists the rate the drawing used under its own label, never under the
 * urine.flow.avg id: volume / active time is not the average flow (volume / flow time).
 */
function avgFlowFacts(ev: UrineEvent, avg: number, measuredAvg: number | null = null, drawnFaster = false): ReplayFact[] {
  const value = `${fmtNum(avg, 1)} mL/s`
  const usable = finite(avg) && avg > 0
  const source = ev.avgFlowSource ?? (ev.flowMeasured ? 'measured' : undefined)
  if (avgFlowDrawnMeasured(ev) && usable) return [{ label: 'Average flow', value, kind: 'measured', id: M.urineFlowAvg }]
  // The device measured the average flow, but the replay capped the flow time and drew the
  // stream faster (NUM-02): the measured value stays measured, the drawn one is modeled.
  if (source === 'measured' && isCappedUrine(ev)) {
    const out: ReplayFact[] = []
    if (measuredAvg !== null && measuredAvg > 0) out.push({ label: 'Average flow', value: `${fmtNum(measuredAvg, 1)} mL/s`, kind: 'measured', id: M.urineFlowAvg })
    if (usable) {
      out.push({
        label: 'Average flow drawn (capped: the replay shortens a long void, so it is drawn faster than measured)',
        value: `${value}${noBandSuffix('a drawing choice to keep the replay short, not an estimate')}`,
        kind: 'modeled',
      })
    }
    return out
  }
  const notMeasured: ReplayFact = { label: 'Average flow', value: NOT_MEASURED_TEXT, kind: 'derived', unavailable: true }
  let drawn: ReplayFact
  // When the compiler also capped the void ('flow drawn faster'), the drawn rate is volume /
  // capped drawn duration, not volume / active time: a drawing choice, labelled as such.
  if (source === 'active-time' && drawnFaster) drawn = { label: DRAWN_FLOW_CAPPED_LABEL, value: `${value}${noBandSuffix(CAPPED_DRAWING_REASON)}`, kind: 'modeled' }
  else if (source === 'active-time') drawn = { label: DRAWN_FLOW_ACTIVE_TIME_LABEL, value, kind: 'derived' }
  else if (source === 'default') drawn = { label: DRAWN_FLOW_DEFAULT_LABEL, value: `${value}${noBandSuffix('an assumed default, not a measurement')}`, kind: 'modeled' }
  else drawn = { label: DRAWN_FLOW_UNKNOWN_SOURCE_LABEL, value: `${value}${noBandSuffix('an assumed default, not a measurement')}`, kind: 'modeled' }
  if (!usable) return [ev.flowMeasured || source === 'measured' ? { label: 'Average flow', value: 'not available', kind: 'derived', unavailable: true } : notMeasured]
  // the device reported flow but the drawing used another source: name that source only
  return ev.flowMeasured ? [drawn] : [drawn, notMeasured]
}

/** The measured average flow of the void an event depicts: the session's void, else the HUD. */
function measuredAvgFlow(ev: UrineEvent, session: DescribeSession, hud: readonly HudItem[] | undefined): number | null {
  const v = (session?.voids ?? []).find((x) => x && x.index === ev.voidIndex)
  const own = v?.metrics?.[M.urineFlowAvg]
  if (own && finite(own.v) && (own.kind === undefined || own.kind === 'measured')) return own.v
  if (v && finite(v.qAvgMlS) && v.qAvgMlS > 0) return v.qAvgMlS
  return hudNumber(hud, M.urineFlowAvg, ev.t0, ev.t1)
}

/** Volume fact of a void drawn as a modeled stream: no number, no badge. */
export const VOLUME_STREAM_MODELED_TEXT = 'not measured (stream modeled)'

/** Note under a void drawn as a modeled stream (UrineEvent.volumeMeasured false). */
export const MODELED_STREAM_NOTE =
  'The device did not measure the volume or flow of this urination, so the whole stream is modeled from a default flow. Only values labelled measured, such as the colour, come from the device.'

/**
 * Note under a modeled stream whose device flow is measured but not drawn (a volume derive
 * rejected beside a measured flow): the flow is a measurement, so it is not called missing.
 */
export const MODELED_STREAM_FLOW_MEASURED_NOTE =
  'The device did not measure the volume of this urination, so the whole stream is modeled from a default flow. Its measured flow is listed but not drawn, because without a volume it cannot be checked. Only values labelled measured come from the device.'

/** Label of the measured average flow of a modeled stream, which the stream does not draw. */
export const MODELED_STREAM_MEASURED_AVG_LABEL = 'Average flow (measured, not drawn without a volume)'

/**
 * The device's usable average flow of a void drawn as a modeled stream: the HUD's
 * measured readout over the event, else the session's void when derive marked its
 * average usable. null when the device reported none (a combined visit).
 */
function modeledStreamDeviceAvg(ev: UrineEvent, session: DescribeSession, hud: readonly HudItem[] | undefined): number | null {
  const fromHud = hudNumber(hud, M.urineFlowAvg, ev.t0, ev.t1)
  if (fromHud !== null && fromHud > 0) return fromHud
  const v = (session?.voids ?? []).find((x) => x && x.index === ev.voidIndex)
  if (!v || !(v.flowAvailable === true || v.avgFlowAvailable === true)) return null
  if (!finite(v.qAvgMlS) || v.qAvgMlS <= 0) return null
  // the compiler's validity rule (src/script/urine.ts measuredFlow): a peak that is not
  // positive or below the average makes the pair inconsistent, so neither is a usable
  // measurement and the event list must not bring back a flow the compiler rejected
  if (finite(v.qMaxMlS) && (v.qMaxMlS <= 0 || v.qAvgMlS > v.qMaxMlS)) return null
  return v.qAvgMlS
}

function describeUrine(ev: UrineEvent, session?: DescribeSession, hud?: readonly HudItem[]): Pick<ReplayItem, 'title' | 'facts' | 'note'> {
  // a void without a usable volume, drawn as a modeled stream (absent: an older script, measured)
  const volumeModeled = ev.volumeMeasured === false
  // a modeled stream beside a measured device flow (a rejected volume): the flow stays a measurement
  const modeledDeviceAvg = volumeModeled ? modeledStreamDeviceAvg(ev, session, hud) : null
  const flowS = flowingSeconds(ev)
  const peak = ev.curve.reduce((m, p) => (p.q > m ? p.q : m), 0)
  const avg = flowS > 0 ? ev.volumeMl / flowS : 0
  const capped = ev.avgFlowSource === 'measured' && isCappedUrine(ev)
  const avgMeasured = avgFlowDrawnMeasured(ev)
  const peakMeasured = peakDrawnMeasured(ev)
  const drawnFaster = !ev.flowMeasured && ev.avgFlowSource === 'active-time' && flowDrawnFaster(ev, hud)
  const measuredAvg = capped ? measuredAvgFlow(ev, session, hud) : null
  const area = finite(ev.exitAreaMm2) ? ev.exitAreaMm2 : Number.NaN
  // exit area is linear in the flowing fraction alpha, drawn at its mid: band over alpha
  const areaText = modeledText(
    area,
    'mm²',
    bandValue((area * URETHRA_ALPHA.lo) / URETHRA_ALPHA.mid, (area * URETHRA_ALPHA.hi) / URETHRA_ALPHA.mid),
    1,
  )
  const peakReason = peakMeasured
    ? 'one reconstructed curve; only its shape is assumed, its peak follows the measured peak flow'
    : `one reconstructed curve with the default shape (peak = average / ${DEFAULT_SHAPE_FACTOR})`
  // F2: the device sent an average without a peak; the peak is the default shape's. It
  // carries the urine.flow.max id, so the HUD row with that id is not attached again.
  const peakFacts: ReplayFact[] =
    avgMeasured && ev.peakFlowSource === 'modeled'
      ? [{ label: 'Peak flow', value: `${NOT_MEASURED_TEXT} (default shape)`, kind: 'derived', unavailable: true, id: M.urineFlowMax }]
      : []
  const cappedDrawn: ReplayFact = {
    label: 'Flow time drawn (capped for the replay)',
    value: `${fmtNum(flowS, 1)} s${noBandSuffix('a drawing choice to keep the replay short, not an estimate')}`,
    kind: 'modeled',
  }
  // Flow time is volume / average flow, so it exists only when the device reported the
  // average flow. Without it the dataset's flow time is null: the list says so (no badge)
  // and names the time the stream is drawn for as a drawing choice.
  const flowTimeFacts: ReplayFact[] = avgMeasured
    ? [{ label: 'Flow time (volume / average flow)', value: `${fmtNum(flowS, 1)} s`, kind: 'derived' }]
    : capped
      ? measuredAvg !== null && measuredAvg > 0
        ? [{ label: 'Flow time (volume / average flow)', value: `${fmtNum(ev.volumeMl / measuredAvg, 1)} s`, kind: 'derived' }, cappedDrawn]
        : [cappedDrawn]
      : [
          { label: 'Flow time', value: NOT_MEASURED_TEXT, kind: 'derived', unavailable: true },
          {
            label: drawnFaster ? 'Stream drawn for (capped model)' : 'Stream drawn for',
            value: `${fmtNum(flowS, 1)} s${noBandSuffix(
              drawnFaster
                ? CAPPED_DRAWING_REASON
                : volumeModeled
                  ? modeledDeviceAvg !== null
                    ? 'a modeled stream; the device did not report the volume or the flow time'
                    : 'a modeled stream; the device did not report the volume, the flow or the flow time'
                  : ev.avgFlowSource === 'active-time'
                  ? 'the stream is drawn over the measured active time; the device did not report the flow time'
                  : 'drawn from an assumed default flow; the device did not report the flow time',
            )}`,
            kind: 'modeled',
          },
        ]
  const timing = ev.timing
  const timingFact: ReplayFact[] =
    timing === 'none' || timing === 'as-end' || timing === 'fitted'
      ? [{ label: 'Timing (modeled)', value: URINE_TIMING_TEXT[timing], kind: 'modeled' }]
      : []
  const facts: ReplayFact[] = [
    volumeModeled
      ? { label: 'Volume', value: VOLUME_STREAM_MODELED_TEXT, kind: 'derived', unavailable: true, id: M.urineVolume }
      : { label: 'Volume', value: `${fmtNum(ev.volumeMl, 0)} mL`, kind: 'measured', id: M.urineVolume },
    ...(modeledDeviceAvg !== null
      ? [
          ...avgFlowFacts(ev, avg, measuredAvg, drawnFaster).filter((f) => !f.unavailable),
          { label: MODELED_STREAM_MEASURED_AVG_LABEL, value: `${fmtNum(modeledDeviceAvg, 1)} mL/s`, kind: 'measured' as const, id: M.urineFlowAvg },
        ]
      : avgFlowFacts(ev, avg, measuredAvg, drawnFaster)),
    ...peakFacts,
    ...flowTimeFacts,
    { label: 'Peak of the drawn curve', value: `${fmtNum(peak, 1)} mL/s${noBandSuffix(peakReason)}`, kind: 'modeled' },
    {
      label: ev.colorMeasured ? 'Colour' : 'Colour (default, not measured)',
      value: ev.colorHex,
      kind: ev.colorMeasured ? 'measured' : 'modeled',
    },
    { label: 'Exit area', value: areaText, kind: 'modeled' },
    ...timingFact,
  ]
  const gapped = ev.t1 - ev.t0 > flowS + 0.05
  return {
    title: `Urination ${ev.voidIndex + 1}`,
    facts,
    note: volumeModeled
      ? modeledDeviceAvg !== null
        ? MODELED_STREAM_FLOW_MEASURED_NOTE
        : MODELED_STREAM_NOTE
      : gapped
        ? DRAWN_WITH_GAP_NOTE
        : 'The curve shape is a reconstruction that honours the measured volume.',
  }
}

/**
 * Note on a void drawn with zero-rate gaps between lobes (H4). The device's usual onset
 * and tail time is never drawn as a gap; only active time beyond it is, and the gap is a
 * modeled reading of the active time, not a measured interruption.
 */
export const DRAWN_WITH_GAP_NOTE =
  "Drawn with a gap: active time exceeds flow time by more than the device's usual onset and tail time. The gap and the curve shape are a reconstruction."

/** Appended to a stool length label when the pieces are separate lumps (Bristol 1). */
export const PELLETS_LENGTH_SUFFIX = ', all pieces combined'

const BUOYANCY_CLASSES = ['floating', 'sinking', 'mixed'] as const
type BuoyancyClass = (typeof BUOYANCY_CLASSES)[number]

/** The reported buoyancy class: the session record first, else the HUD's measured row. */
export function reportedBuoyancy(session: DescribeSession, hud: readonly HudItem[] | undefined): BuoyancyClass | null {
  const own = stoolOf(session)?.buoyancy
  if (typeof own === 'string' && (BUOYANCY_CLASSES as readonly string[]).includes(own)) return own as BuoyancyClass
  const row = (hud ?? []).find((h) => !!h && h.id === M.stoolBuoyancy && h.kind === 'measured')
  const v = typeof row?.value === 'string' ? row.value.trim().toLowerCase() : ''
  return (BUOYANCY_CLASSES as readonly string[]).includes(v) ? (v as BuoyancyClass) : null
}

/**
 * "In the water" follows the reported buoyancy class, never only the drawn densities
 * (visual D8): a 'mixed' class drawn as one piece must not read "sinks".
 */
export function buoyancyText(ev: Pick<StoolEvent, 'pieceDensity'>, reported: BuoyancyClass | null = null): string {
  const d = Array.isArray(ev.pieceDensity) ? ev.pieceDensity : []
  const floats = d.filter((x) => x < 1).length
  const drawn =
    d.length === 0
      ? ''
      : d.length === 1
        ? `drawn as one ${floats ? 'floating' : 'sinking'} piece`
        : `${floats} of ${d.length} pieces drawn floating`
  if (reported === 'floating') return 'floats (reported buoyancy class)'
  if (reported === 'sinking') return 'sinks (reported buoyancy class)'
  if (reported === 'mixed') {
    return `some float, some sink (reported buoyancy class: mixed)${drawn ? `; ${drawn}${noBandSuffix('a drawing choice from the buoyancy class')}` : ''}`
  }
  if (d.length === 0) return 'unknown'
  return `buoyancy not reported; ${drawn}${noBandSuffix('a drawing choice, not a measurement')}`
}

/**
 * The dataset's reason when it publishes a metric as missing (no value, no band, a reason),
 * else null. A value or a band the dataset does publish is never replaced.
 */
function datasetReason(mv: MetricValue | undefined): string | null {
  if (!mv || finite(mv.v) || bandOf(mv) !== null) return null
  return typeof mv.reason === 'string' && mv.reason.trim() ? mv.reason.trim() : null
}

function describeStool(
  ev: StoolEvent,
  session: DescribeSession,
  evacuations: number,
  hud?: readonly HudItem[],
): Pick<ReplayItem, 'title' | 'facts' | 'note'> {
  const metrics: Record<string, MetricValue | undefined> = session?.metrics ?? {}
  // The dataset says the size could not be modeled (for example no size classes were
  // reported): show its reason, never a length or volume the replay assumed to draw.
  const lengthReason = datasetReason(metrics[M.stoolLength])
  const massReason = datasetReason(metrics[M.stoolMassBand])
  const bristolSrc = typeof metrics[M.stoolBristol]?.src === 'string' ? metrics[M.stoolBristol]!.src : undefined
  // the session's modeled length is the total; each evacuation draws an even share of it
  const share = evacuations > 1 ? evacuations : 1
  // Bristol 1 is separate lumps: the modeled length is the pieces laid end to end, not
  // the length of one body (visual D8), so the label says so.
  // With several evacuations the fact is one evacuation's share, so a Bristol 1 label
  // names this evacuation's pieces, never "all pieces" (which reads as the session's).
  const lengthLabel =
    ev.preset === 'pellets' && share > 1
      ? `Length of this evacuation's pieces combined (1 of ${share} evacuations)`
      : 'Length' + (ev.preset === 'pellets' ? PELLETS_LENGTH_SUFFIX : '') + (share > 1 ? ` (1 of ${share} evacuations)` : '')
  // Bands for the modeled stool quantities (HON-02, NUM-03), from the same constants the
  // compiler draws with: diameter from its class band; volume from the mass class band over
  // the drawn density; extrusion speed from the Bristol band when the session has none.
  const dBand = finite(ev.diameterCm) ? classBand(STOOL_DIAMETER_CM, ev.diameterCm) : null
  const densities = Array.isArray(ev.pieceDensity) ? ev.pieceDensity.filter(finite) : []
  const density = densities.length > 0 ? densities.reduce((a, b) => a + b, 0) / densities.length : STOOL_DENSITY.mixed
  const massEach = finite(ev.volumeMl) ? ev.volumeMl * density * share : Number.NaN
  const mBand = finite(massEach) ? classBand(STOOL_MASS_G, massEach) : null
  const volumeMv =
    mBand && mBand.mid > 0 ? bandValue((ev.volumeMl * mBand.lo) / mBand.mid, (ev.volumeMl * mBand.hi) / mBand.mid) : undefined
  // length = 4 V / (pi d^2), as the compiler computes it: band from the volume and diameter bands
  const usable = (mv: MetricValue | undefined): MetricValue | undefined =>
    mv !== undefined && (finite(mv.v) || bandOf(mv) !== null) ? mv : undefined
  const looseReason = looseStoolLengthReason({ metrics, stool: stoolOf(session) })
  const lengthMv =
    usable(metrics[M.stoolLength]) ??
    (volumeMv && dBand && dBand.lo > 0 && finite(volumeMv.lo) && finite(volumeMv.hi)
      ? bandValue(
          ((4 * volumeMv.lo) / (Math.PI * dBand.hi * dBand.hi)) * share,
          ((4 * volumeMv.hi) / (Math.PI * dBand.lo * dBand.lo)) * share,
        )
      : undefined)
  const speedBand = EXTRUSION_SPEED_CM_S[ev.bristol]
  const speedMv = usable(metrics[M.stoolExtrusionSpeed]) ?? (speedBand && speedBand.hi > 0 ? bandValue(speedBand.lo, speedBand.hi) : undefined)
  const facts: ReplayFact[] = [
    ev.bristolAssumed
      ? { label: 'Bristol type', value: `unknown, drawn as type ${ev.bristol}`, kind: 'modeled' }
      : { label: 'Bristol type', value: String(ev.bristol), kind: 'measured', id: M.stoolBristol, ...(bristolSrc ? { src: bristolSrc } : {}) },
    // loose stool (Bristol 6 to 7) is not a body: no modeled diameter, pieces or extrusion speed
    ...(looseReason
      ? []
      : [
          ev.sizeAssumed && (lengthReason || massReason)
            ? { label: 'Diameter', value: 'size not reported; drawn with an assumed size class', kind: 'modeled' as const }
            : {
                label: ev.sizeAssumed ? 'Diameter (size class assumed)' : 'Diameter',
                value: modeledText(ev.diameterCm, 'cm', dBand ? bandValue(dBand.lo, dBand.hi) : undefined, 1, 1, 'the diameter matches no size class'),
                kind: 'modeled' as const,
              },
        ]),
    // loose stool (Bristol 6 to 7) has no modeled length: the reason, never a drawn number;
    // nor has a session whose dataset gives a reason instead of a length
    (looseReason ?? lengthReason) !== null
      ? { label: lengthLabel, value: (looseReason ?? lengthReason)!, kind: 'modeled', unavailable: true }
      : {
          label: lengthLabel,
          value: modeledText(ev.lengthCm, 'cm', lengthMv, 1, share, 'this session has no modeled length with a band'),
          kind: 'modeled',
        },
    massReason !== null
      ? { label: 'Stool volume (modeled)', value: massReason, kind: 'modeled', unavailable: true }
      : {
          label: 'Stool volume (modeled)',
          value: modeledText(ev.volumeMl, 'mL', volumeMv, 0, 1, 'the drawn volume matches no stool mass class'),
          kind: 'modeled',
        },
    ...(looseReason
      ? []
      : [{ label: 'Pieces', value: `${ev.pieces}${noBandSuffix('a drawing choice from the size class')}`, kind: 'modeled' as const }]),
    { label: 'In the water', value: buoyancyText(ev, reportedBuoyancy(session, hud)), kind: 'modeled' },
    {
      label: 'Extrusion speed',
      ...(looseReason !== null
        ? { value: looseReason, unavailable: true }
        : { value: modeledText(ev.extrusionSpeedCmS, 'cm/s', speedMv, 1, 1, 'no speed band for this Bristol type') }),
      kind: 'modeled',
    },
  ]
  return {
    title: `Stool ${ev.evacuationIndex + 1}`,
    facts,
    note: 'Sizes, densities and speeds are modeled from the measured classes; the shape follows the Bristol preset.',
  }
}

/**
 * HUD ids whose content the event list already states in its own words (the event
 * facts and notes). Every other HUD item, including ids added to the compiler later,
 * is shown as it comes: label, value, unit and provenance badge.
 */
export const DESCRIBED_HUD_IDS: ReadonlySet<string> = new Set([
  M.urineVolume,
  M.urineFlowAvg,
  M.urineFlowTime,
  'hud.urine.color',
  'hud.urine.flow_curve',
  M.stoolBristol,
  M.stoolBuoyancy,
  M.stoolExtrusionSpeed,
  M.stoolLength,
  M.stoolTpWads,
  'hud.stool.paper_drawn',
  // stated by the 'Stool volume (modeled)' fact, with its band or the dataset's reason
  M.stoolMassBand,
])

const KINDS: readonly MetricKind[] = ['measured', 'derived', 'modeled']

/** A value that already states a band ('12 to 18') or that it has none. */
const HAS_BAND = /-?\d[\d.,]*\s+to\s+-?\d|no band available/i

function hudFact(h: HudItem): ReplayFact {
  const value = typeof h.value === 'string' ? h.value : String(h.value ?? '')
  const known: MetricKind = KINDS.includes(h.kind) ? h.kind : 'modeled'
  // A placeholder ("not measured") is not a measurement: never badge it measured, even
  // when an older script says so (contract, script.ts round two).
  const placeholder = isPlaceholderValue(value)
  const kind: MetricKind = known === 'measured' && placeholder ? 'derived' : known
  const unit = typeof h.unit === 'string' && h.unit !== '' && !placeholder ? ` ${h.unit}` : ''
  // a modeled number is never shown bare: without a band or the explicit 'no band
  // available' it says it has none. A note in parentheses ('modeled length is over 20 cm')
  // is not a band, so it does not count as one (release C7).
  const bare = kind === 'modeled' && !placeholder && /\d/.test(value) && !HAS_BAND.test(value) && !/^#[\da-f]{6}$/i.test(value.trim())
  return {
    label: typeof h.label === 'string' && h.label ? h.label : String(h.id),
    value: `${value}${unit}${bare ? noBandSuffix('a single value the replay draws') : ''}`,
    kind,
    generic: true,
    id: String(h.id),
    ...(placeholder ? { unavailable: true } : {}),
  }
}

function isGenericHud(h: unknown): h is HudItem {
  return typeof h === 'object' && h !== null && typeof (h as HudItem).id === 'string' && !DESCRIBED_HUD_IDS.has((h as HudItem).id)
}

/**
 * HUD readouts that the event list has no wording for and that are not tied to a
 * single event: those without a time window, or whose window overlaps no physical
 * event. Shown once above the list as "Throughout the replay".
 */
export function describeReadouts(script: Pick<FlushScript, 'events' | 'hud'>): ReplayFact[] {
  const events = script.events ?? []
  return (Array.isArray(script.hud) ? script.hud : [])
    .filter(isGenericHud)
    .filter((h) => hostEventIndex(events, h) === -1)
    .map(hudFact)
}

/**
 * The event kinds a HUD item may be listed under, by its id: urine readouts under a
 * urination, stool readouts under a stool or the toilet paper of its wrap-up; anything else
 * under any physical event. A modeled stream on a combined visit overlaps the stool's
 * windows, so time overlap alone would put stool readouts under the urination.
 */
export function hudOwnerKinds(id: string): readonly ScriptEvent['kind'][] | null {
  if (id.startsWith('urine.') || id.startsWith('hud.urine.')) return ['urine']
  if (id.startsWith('stool.') || id.startsWith('hud.stool.')) return ['stool', 'paper']
  return null
}

/** The first physical event of an owning kind whose span overlaps the HUD item's window, or -1. */
function hostEventIndex(events: readonly ScriptEvent[], h: HudItem): number {
  if (!finite(h.t0) || !finite(h.t1)) return -1
  const a = h.t0
  const b = Math.max(h.t1, a)
  const owners = hudOwnerKinds(h.id)
  return events.findIndex((ev) => {
    if (ev.kind === 'caption') return false
    if (owners !== null && !owners.includes(ev.kind)) return false
    const s = startOf(ev)
    const e = Math.max(endOf(ev), s + 1)
    return s <= b && a < e
  })
}

/**
 * The paper count the device reported: the session's stool record, else its metric, else
 * the measured HUD readout. null when none is known.
 */
function measuredPaperUses(session: DescribeSession, hud: readonly HudItem[] | undefined): number | null {
  const own = session?.metrics?.[M.stoolTpWads]
  if (own && finite(own.v) && (own.kind === undefined || own.kind === 'measured')) return own.v
  const st = session?.stool
  if (st && finite(st.tpWads)) return st.tpWads
  for (const h of hud ?? []) {
    if (!h || h.id !== M.stoolTpWads || h.kind !== 'measured') continue
    const x = typeof h.value === 'number' ? h.value : Number(String(h.value).replace(/,/g, ''))
    if (finite(x)) return x
  }
  return null
}

/**
 * Paper facts (NUM-01): the measured count comes from the session, never from the number
 * of paper events, which the replay caps. The drawn count is shown as modeled when it
 * differs, with the phrase that it was capped.
 */
function describePaper(ev: PaperEvent, n: number, drawn: number, measured: number | null): Pick<ReplayItem, 'title' | 'facts' | 'note'> {
  void ev
  const facts: ReplayFact[] = []
  if (measured !== null) {
    facts.push({ label: 'Paper uses', value: fmtNum(measured, 0), kind: 'measured', id: M.stoolTpWads })
    if (drawn !== measured) {
      facts.push({ label: 'Paper uses drawn', value: `${drawn}${noBandSuffix('count capped for the replay')}`, kind: 'modeled' })
    }
  } else {
    facts.push({ label: 'Paper uses drawn', value: `${drawn}${noBandSuffix('the paper count was not reported; a drawing choice')}`, kind: 'modeled' })
  }
  facts.push({ label: 'Timing', value: 'spread over the wrap-up', kind: 'modeled' })
  return { title: `Toilet paper ${n} of ${drawn}`, facts }
}

/**
 * One item per script event, in script order. HUD readouts the list has no wording for
 * are attached to the first event their time window overlaps (see describeReadouts for
 * the rest). With the session, modeled facts show the session's band and say when the
 * drawn value differs from the modeled one.
 */
export function describeEvents(
  script: Pick<FlushScript, 'events' | 'timeline'> & Partial<Pick<FlushScript, 'hud' | 'realDurationS'>>,
  session?: DescribeSession,
): ReplayItem[] {
  const events = script.events ?? []
  // Without a measured session length every placement on the real clock is modeled.
  const clockKnown = script.realDurationS === undefined
    ? !(script.hud ?? []).some((h) => !!h && h.id === 'hud.session.clock' && typeof h.value === 'string' && /^\s*not measured/i.test(h.value))
    : realClockMeasured({ hud: script.hud ?? [], realDurationS: script.realDurationS })
  const ttf = stoolOf(session)?.timeToFirstS
  const placementModeled = (ev: ScriptEvent, realT0: number): boolean => {
    if (!clockKnown) return true
    switch (ev.kind) {
      case 'urine':
        return ev.timing === 'none' || ev.timing === 'as-end' || ev.timing === 'fitted'
      case 'stool':
        // only the first evacuation sits at a reported time (time to first)
        return !(ev.evacuationIndex === 0 && finite(ttf) && Math.abs(realT0 - ttf) <= 1)
      default:
        return true
    }
  }
  const paperTotal = events.filter((e) => e.kind === 'paper').length
  const hud = Array.isArray(script.hud) ? script.hud : undefined
  const paperMeasured = paperTotal > 0 ? measuredPaperUses(session, hud) : null
  const stoolTotal = events.filter((e) => e.kind === 'stool').length
  const attached = new Map<number, ReplayFact[]>()
  for (const h of (Array.isArray(script.hud) ? script.hud : []).filter(isGenericHud)) {
    const host = hostEventIndex(events, h)
    if (host < 0) continue
    // a urine event that carries its own timing already states it in the list's words
    const ev = events[host]
    if (h.id === 'hud.urine.timing' && ev?.kind === 'urine' && ev.timing !== undefined && ev.timing !== 'delivered') continue
    attached.set(host, [...(attached.get(host) ?? []), hudFact(h)])
  }
  let paperSeen = 0
  const items = events.map((ev, index): ReplayItem => {
    const t0 = startOf(ev)
    const realT0 = realTimeAt(script, t0)
    const base = { index, kind: ev.kind, t0, t1: endOf(ev), realT0, ...(placementModeled(ev, realT0) ? { realModeled: true } : {}) }
    switch (ev.kind) {
      case 'urine':
        return { ...base, ...describeUrine(ev, session, hud) }
      case 'stool':
        return { ...base, ...describeStool(ev, session, stoolTotal, hud) }
      case 'paper':
        paperSeen++
        return { ...base, ...describePaper(ev, paperSeen, paperTotal, paperMeasured) }
      case 'flush':
        return {
          ...base,
          title: 'Flush',
          facts: [{ label: 'Flush', value: 'added by the replay; the device does not report it', kind: 'modeled' as const }],
        }
      case 'caption':
        return { ...base, title: 'Caption', facts: [], note: typeof ev.text === 'string' ? ev.text : '' }
      default: {
        // a kind this list does not know yet: show it by name rather than hide it
        const unknown = ev as { kind?: unknown; text?: unknown }
        const name = typeof unknown.kind === 'string' && unknown.kind ? unknown.kind : 'event'
        return {
          ...base,
          title: name.charAt(0).toUpperCase() + name.slice(1),
          facts: [],
          ...(typeof unknown.text === 'string' ? { note: unknown.text } : {}),
        }
      }
    }
  })
  return items.map((item) => {
    // a HUD readout whose id the event's own facts already state is not listed twice
    const own = new Set(item.facts.map((f) => f.id).filter((id): id is string => typeof id === 'string'))
    const extra = (attached.get(item.index) ?? []).filter((f) => f.id === undefined || !own.has(f.id))
    return extra.length > 0 ? { ...item, facts: [...item.facts, ...extra] } : item
  })
}

/** Summary counts for a heading or the text fallback. */
export function summarize(
  script: Pick<FlushScript, 'events' | 'durationS' | 'realDurationS'> & Partial<Pick<FlushScript, 'hud'>>,
): string {
  const events = script.events ?? []
  const n = (k: ScriptEvent['kind']): number => events.filter((e) => e.kind === k).length
  const parts: string[] = []
  const u = n('urine')
  const s = n('stool')
  const p = n('paper')
  if (u) parts.push(`${u} urination${u === 1 ? '' : 's'}`)
  if (s) parts.push(`${s} stool evacuation${s === 1 ? '' : 's'}`)
  if (p) parts.push(`${p} paper use${p === 1 ? '' : 's'}`)
  const what = parts.length ? parts.join(', ') : 'no physical events'
  // A session whose length was not measured must not read as a real session of N seconds.
  const clockUnknown = !realClockMeasured({ hud: script.hud ?? [], realDurationS: script.realDurationS })
  if (clockUnknown) {
    return `${what}; replay ${fmtClock(script.durationS)}. Session length not measured; the events alone span ${fmtClock(script.realDurationS)} (modeled).`
  }
  return `${what}; replay ${fmtClock(script.durationS)} for a real session of ${fmtClock(script.realDurationS)}.`
}

/** One fact as text: a missing value carries its reason and no provenance word. */
function factText(f: ReplayFact): string {
  return f.unavailable ? `${f.label} ${f.value}` : `${f.label} ${f.value} (${f.kind})`
}

/**
 * Where an event sits on the session clock: 'real m:ss' for a reported time, 'session
 * time m:ss, modeled' for a placement the replay chose.
 */
export function realPlacementText(item: Pick<ReplayItem, 'realT0' | 'realModeled'>): string {
  return item.realModeled ? `session time ${fmtClock(item.realT0)}, modeled` : `real ${fmtClock(item.realT0)}`
}

/**
 * Text lines describing the whole script, used when the canvas cannot be drawn and as
 * the canvas's accessible description.
 */
export function describeAsText(script: FlushScript, session?: DescribeSession): string[] {
  const lines = [`Replay of ${summarize(script)}`]
  const readouts = describeReadouts(script)
  if (readouts.length) {
    lines.push(`Throughout: ${readouts.map(factText).join('; ')}.`)
  }
  for (const item of describeEvents(script, session)) {
    if (item.kind === 'caption') {
      lines.push(`At ${fmtClock(item.t0)}: "${item.note ?? ''}"`)
      continue
    }
    const facts = item.facts.map(factText).join('; ')
    lines.push(`At ${fmtClock(item.t0)} (${realPlacementText(item)}): ${item.title}. ${facts}.`)
  }
  return lines
}
