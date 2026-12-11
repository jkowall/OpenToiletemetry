/**
 * HUD: every number shown during a replay, each with its provenance.
 *
 * Values come from the session's metric values (DerivedSession.metrics and
 * VoidRecord.metrics), falling back to the normalised record fields the replay itself
 * is driven by. Labels, units and kinds come from the registry; a small local table
 * covers ids the registry does not (yet) contain. Three rules keep the HUD honest:
 *
 *  - a missing measurement is shown as 'not measured', never as a guess;
 *  - anything the replay had to assume (Bristol type, size class, timing, colour, curve
 *    shape) gets its own item of kind 'modeled' that says so;
 *  - modeled quantities are shown as their band ('lo to hi'), never as a point value;
 *  - whenever the replay draws something other than the numbers say (a void moved off
 *    its timestamp, a peak the curve cannot reach, a void or an evacuation shortened to
 *    bound the replay, a long log drawn in pieces, a capped count), its own 'modeled'
 *    item says so in words.
 */
import type {
  DerivedSession,
  MetricDef,
  MetricKind,
  MetricValue,
  StoolRecord,
} from '../contracts/derived.ts'
import type { HudItem, StoolEvent, UrineEvent } from '../contracts/script.ts'
import { M } from '../contracts/metric-ids.ts'
import { knownSessionType } from '../contracts/throne.ts'
import {
  DEFAULT_BRISTOL,
  EXTRUSION_SPEED_CM_S,
  STOOL_MASS_G,
  URETHRA_ALPHA,
  exitAreaMm2,
  exitSpeedMS,
} from '../contracts/models.ts'
import { MAX_STOOL_PIECE_CM, MAX_VOID_DRAWN_S, UNMEASURED_VOID_CAPTION_S } from './constants.ts'
import { peakMatches } from './flow.ts'
import { displayUnit, formatBand, formatDuration, formatNumber } from './format.ts'
import { DEFAULT_BUOYANCY, DEFAULT_SIZE_CLASS, longStoolPieces } from './stool.ts'
import type { StoolModel } from './stool.ts'
import { drawnPeakMlS } from './urine.ts'
import type { VoidPlan } from './urine.ts'

export const NOT_MEASURED = 'not measured'

/** Void volume readout of a void drawn as a modeled stream: text only, never the modeled number. */
export const VOLUME_STREAM_MODELED = 'not measured (stream modeled)'

/** hud.urine.flow_curve of a modeled stream, by what its flow time rests on. */
export const MODELED_STREAM_CURVE_TEXT = {
  activeTime: 'modeled (default flow over the measured active time; volume and flow not measured)',
  activeTimeBounded: `modeled (default flow over the measured active time, drawn within ${formatDuration(UNMEASURED_VOID_CAPTION_S)} to ${formatDuration(MAX_VOID_DRAWN_S)}; volume and flow not measured)`,
  default: 'modeled (default flow and duration; volume, flow and timing of the stream not measured)',
} as const

/**
 * hud.urine.flow_curve of a modeled stream whose device flow is measured but not drawn (a
 * volume derive rejected beside a measured flow): the same, without calling that flow not
 * measured.
 */
export const MODELED_STREAM_FLOW_MEASURED_CURVE_TEXT = {
  activeTime: 'modeled (default flow over the measured active time; volume not measured, measured flow not drawn without a volume)',
  activeTimeBounded: `modeled (default flow over the measured active time, drawn within ${formatDuration(UNMEASURED_VOID_CAPTION_S)} to ${formatDuration(MAX_VOID_DRAWN_S)}; volume not measured, measured flow not drawn without a volume)`,
  default: 'modeled (default flow and duration; volume and timing of the stream not measured, measured flow not drawn without a volume)',
} as const

/** Label of the modeled stool length when the session reported more than one evacuation (C1). */
export const STOOL_LENGTH_ALL_EVACUATIONS_LABEL = 'Stool length, all evacuations combined (modeled)'

/** Local ids for readouts that have no registry metric. */
/** The registry's reason for a loose-stool value that is not modeled (src/derive/metrics/session.ts). */
export const LOOSE_STOOL_REASON = 'not modeled for loose stool (Bristol 6 to 7)'
/** The registry's reason for a stool length with no known Bristol type (src/derive/metrics/session.ts). */
export const BRISTOL_UNKNOWN_LENGTH_REASON = 'not modeled without a Bristol type (needs type 1 to 5)'

export const HUD_LOCAL = {
  flowCurve: 'hud.urine.flow_curve',
  urineColor: 'hud.urine.color',
  /** the void is not drawn at its delivered timestamp, or has none */
  urineTiming: 'hud.urine.timing',
  /** the drawn curve does not reach the measured peak flow */
  urinePeakDrawn: 'hud.urine.peak_drawn',
  /** the void is drawn shorter than measured (MAX_VOID_DRAWN_S) */
  urineReplayLength: 'hud.urine.replay_length',
  stoolTiming: 'hud.stool.timing',
  /** a log longer than MAX_STOOL_PIECE_CM is drawn in several pieces */
  stoolPieces: 'hud.stool.pieces',
  /** an evacuation is extruded faster than the modeled band to bound the replay */
  stoolReplaySpeed: 'hud.stool.replay_speed',
  /** fewer evacuations are drawn than were reported (MAX_EVACUATIONS) */
  stoolEvacuationsDrawn: 'hud.stool.evacuations_drawn',
  /** fewer paper events are drawn than were reported (MAX_PAPER_EVENTS) */
  stoolPaperDrawn: 'hud.stool.paper_drawn',
  /** fewer voids are drawn than were reported (MAX_VOIDS_DRAWN) */
  urineVoidsDrawn: 'hud.urine.voids_drawn',
  /** the replay runs past the recorded end, or the session length is not measured */
  sessionClock: 'hud.session.clock',
  /** the record did not come from the device (a photo, a manual entry, an unknown type) */
  sessionSource: 'hud.session.source',
} as const

/**
 * Where a session record came from, by DerivedSession.type: the device itself, a photo
 * logged in the app (APP_IMAGE: a Bristol type and a gut score, no device timing), a
 * manual entry, or a type this version does not recognise. Matched by knownSessionType
 * (trimmed, upper case), as the OTLP and MCP exports match it; the probe's report uses its
 * own lower-case tokens, which never reach a session.
 */
export type SessionSource = 'device' | 'photo' | 'manual' | 'unrecognised'

export function sessionSource(type: unknown): SessionSource {
  const t = knownSessionType(type)
  if (t === null) return 'unrecognised'
  return t === 'THRONE_DEVICE' ? 'device' : t === 'APP_IMAGE' ? 'photo' : 'manual'
}

/**
 * The hud.session.source value for a record the device did not produce. Nothing observed
 * the posture of such a visit, so it is always assumed. An unrecognised type is never
 * echoed: the raw string may be free text (the session metadata panel shows it).
 */
export const SESSION_SOURCE_TEXT: Readonly<Record<Exclude<SessionSource, 'device'>, string>> = {
  photo: 'photo logged in the app (no device timing, size or posture; posture assumed)',
  manual: 'manual entry (no device measurements; posture assumed)',
  unrecognised: 'unrecognised record type (shown as other; posture assumed)',
}

/**
 * How a void's drawn start relates to its delivered timestamp:
 *  'delivered': drawn at the timestamp (measured timing);
 *  'none':      the void has no timestamp, the placement is modeled;
 *  'as-end':    the timestamp was read as the end of the void, because reading it as
 *               the start overruns the session;
 *  'fitted':    moved to fit the session or to follow the previous void.
 */
export type VoidTiming = 'delivered' | 'none' | 'as-end' | 'fitted'

export const VOID_TIMING_TEXT: Readonly<Record<Exclude<VoidTiming, 'delivered'>, string>> = {
  none: `not measured (modeled placement)`,
  'as-end': 'timestamp read as the end of the void',
  fitted: 'placed to fit the session',
}

interface Presentation {
  label: string
  unit: string
  kind: MetricKind
}

/** Used only when the registry has no entry for the id. */
const FALLBACK: Readonly<Record<string, Presentation>> = {
  [M.urineVolume]: { label: 'Void volume', unit: 'mL', kind: 'measured' },
  [M.urineFlowAvg]: { label: 'Average flow', unit: 'mL/s', kind: 'measured' },
  [M.urineFlowMax]: { label: 'Peak flow', unit: 'mL/s', kind: 'measured' },
  [M.urineActiveTime]: { label: 'Void active time', unit: 's', kind: 'measured' },
  [M.urineFlowTime]: { label: 'Flow time', unit: 's', kind: 'derived' },
  [M.urineShapeFactor]: { label: 'Flow shape factor', unit: '1', kind: 'derived' },
  [M.urineExitVelocityPeak]: { label: 'Exit speed at peak (modeled)', unit: 'm/s', kind: 'modeled' },
  [M.sessionDuration]: { label: 'Session duration', unit: 's', kind: 'measured' },
  [M.dwellRatio]: { label: 'Dwell ratio', unit: '1', kind: 'derived' },
  [M.stoolBristol]: { label: 'Bristol type', unit: '{type}', kind: 'measured' },
  [M.stoolBuoyancy]: { label: 'Buoyancy', unit: '{class}', kind: 'measured' },
  [M.stoolDiameterClass]: { label: 'Diameter class', unit: '{class}', kind: 'measured' },
  [M.stoolVolumeClass]: { label: 'Volume class', unit: '{class}', kind: 'measured' },
  [M.stoolEvacuations]: { label: 'Evacuations', unit: '{evacuation}', kind: 'measured' },
  [M.stoolTimeToFirst]: { label: 'Time to first movement', unit: 's', kind: 'measured' },
  [M.stoolActiveEvacuationTime]: { label: 'Active evacuation time', unit: 's', kind: 'measured' },
  [M.stoolWrapUpTime]: { label: 'Wrap-up time', unit: 's', kind: 'measured' },
  [M.stoolTpWads]: { label: 'Toilet paper uses', unit: '{wad}', kind: 'measured' },
  [M.stoolMassBand]: { label: 'Stool mass band (modeled)', unit: 'g', kind: 'modeled' },
  [M.stoolExtrusionSpeed]: { label: 'Extrusion speed (modeled)', unit: 'cm/s', kind: 'modeled' },
  [M.stoolLength]: { label: 'Stool length (modeled)', unit: 'cm', kind: 'modeled' },
}

const KINDS: readonly MetricKind[] = ['measured', 'derived', 'modeled']

function isKind(x: unknown): x is MetricKind {
  return KINDS.includes(x as MetricKind)
}

function finite(x: unknown): x is number {
  return typeof x === 'number' && Number.isFinite(x)
}

/** Timings and counts below zero are corrupt, and are treated as absent everywhere. */
function nonNegative(x: unknown): x is number {
  return finite(x) && x >= 0
}

function numberOf(mv: MetricValue | undefined): number | null {
  return mv !== undefined && finite(mv.v) ? mv.v : null
}

/**
 * The session's measured wrap-up in seconds (the registry value, else the stool record),
 * or null. The HUD row and the wrap-up caption both read it, so they cannot disagree.
 */
export function measuredWrapUpS(session: {
  metrics?: Record<string, MetricValue | undefined> | undefined
  stool?: Pick<StoolRecord, 'wrapUpS'> | null | undefined
}): number | null {
  const w = numberOf(session.metrics?.[M.stoolWrapUpTime]) ?? session.stool?.wrapUpS
  return nonNegative(w) ? w : null
}

/**
 * Caption text for a compressed wrap-up of a stool session: the measured wrap-up, never
 * the drawn remainder (session end minus the end of the last drawn span, which for a stool
 * session is the modeled extrusion, not the measured active evacuation).
 */
export function stoolWrapUpCaption(measuredS: number | null): string {
  return measuredS === null
    ? 'Wrap-up (duration not measured; time compressed)'
    : `Wrap-up ${formatDuration(measuredS)} (measured; time compressed)`
}

function bandOf(mv: MetricValue | undefined): { lo: number; hi: number } | null {
  return mv !== undefined && finite(mv.lo) && finite(mv.hi) ? { lo: mv.lo, hi: mv.hi } : null
}

/** Sim-time window [t0, t1]. */
type Window = readonly [number, number]

export interface HudVoid {
  plan: VoidPlan
  /** null for a void whose values no finite curve can carry (caption only) */
  event: UrineEvent | null
  t0: number
  t1: number
  /** how the drawn start relates to the delivered timestamp; omitted means 'delivered' */
  timing?: VoidTiming
}

export interface HudStool {
  record: StoolRecord
  model: StoolModel
  /** in evacuation order; never empty */
  events: StoolEvent[]
  timingMeasured: boolean
}

export interface HudInput {
  session: DerivedSession
  registry: readonly MetricDef[]
  bodyMassKg: number
  voids: readonly HudVoid[]
  stool: HudStool | null
  wrapStartS: number
  flushS: number
  /** the replay runs past the recorded session length (see TimeMap.clockHeld) */
  clockHeld: boolean
  /**
   * the session length is unknown (no vendor total, no usable end time): the real clock
   * covers the events only. Omitted means false.
   */
  clockUnknown?: boolean
  /** voids the session reported; more than input.voids.length means the count was capped */
  voidsReported?: number
  /**
   * paper events actually in the script; omitted means the reported count. Paper is drawn
   * whether or not the session counts as a stool, so its readouts are too (H1).
   */
  papersDrawn?: number
}

/**
 * True for a value that stands in for a missing number or class ("not measured",
 * "not available" from formatNumber, "unavailable", "unknown ...") rather than being one.
 */
export function isPlaceholder(value: string): boolean {
  return value.trim() === '' || /\b(not measured|not available|unavailable|unknown)\b/i.test(value)
}

export function buildHud(input: HudInput): HudItem[] {
  const defs = new Map<string, MetricDef>()
  for (const def of input.registry) defs.set(def.id, def)
  const items: HudItem[] = []

  /** An item for a registry metric. `kind` overrides the registry (per-value kinds, assumptions). */
  const metric: MetricItemFn = (id, value, opts = {}) => {
    const def = defs.get(id)
    const fallback = FALLBACK[id]
    const resolved = [opts.kind, def?.kind, fallback?.kind].find(isKind) ?? 'modeled'
    // A placeholder is not a measurement (contract, script.ts round two): a missing
    // measured quantity is shown as derived "not measured", never with a measured badge.
    const kind = resolved === 'measured' && isPlaceholder(value) ? 'derived' : resolved
    const item: HudItem = {
      id,
      label: (opts.label ?? (def?.label || fallback?.label || id)) + (opts.labelSuffix ?? ''),
      value,
      unit: opts.textOnly === true ? '' : displayUnit(def?.unit ?? fallback?.unit ?? ''),
      kind,
    }
    if (opts.window !== undefined) {
      item.t0 = opts.window[0]
      item.t1 = opts.window[1]
    }
    items.push(item)
  }

  /** An item with no registry metric behind it: always an assumption, so always 'modeled'. */
  const local: LocalItemFn = (id, label, value, window) => {
    const item: HudItem = { id, label, value, unit: '', kind: 'modeled' }
    if (window !== undefined) {
      item.t0 = window[0]
      item.t1 = window[1]
    }
    items.push(item)
  }

  const source = sessionSource(input.session.type)
  if (source !== 'device') local(HUD_LOCAL.sessionSource, 'Record source', SESSION_SOURCE_TEXT[source])
  addSessionItems(input, metric)
  if (input.clockUnknown === true) {
    local(
      HUD_LOCAL.sessionClock,
      'Session clock',
      `${NOT_MEASURED} (session length unknown; real time shown covers the events only)`,
    )
  } else if (input.clockHeld) {
    local(HUD_LOCAL.sessionClock, 'Session clock', 'held at the recorded end (replay runs past it)')
  }
  if (input.voidsReported !== undefined && input.voidsReported > input.voids.length) {
    local(
      HUD_LOCAL.urineVoidsDrawn,
      'Voids drawn',
      `${input.voids.length} of ${input.voidsReported} (count capped for the replay)`,
    )
  }
  input.voids.forEach((v, i) => {
    const labelSuffix = input.voids.length > 1 ? ` (void ${i + 1})` : ''
    addVoidItems(v, input.bodyMassKg, labelSuffix, metric, local)
  })
  if (input.stool !== null) addStoolItems(input, input.stool, metric, local)
  // The paper count and its cap are shown whenever paper is drawn, also on a visit that
  // does not count as a stool (a timing-only record with paper uses).
  if (input.stool !== null || (input.papersDrawn !== undefined && input.papersDrawn > 0)) addPaperItems(input, metric, local)
  return items
}

interface MetricItemOptions {
  /** forces the provenance; otherwise the registry's (then the local table's) kind */
  kind?: MetricKind | undefined
  window?: Window
  labelSuffix?: string
  /** replaces the registry label (labelSuffix is still appended) */
  label?: string
  /** the value is words such as 'not measured', so no unit is shown */
  textOnly?: boolean
}
type MetricItemFn = (id: string, value: string, opts?: MetricItemOptions) => void
type LocalItemFn = (id: string, label: string, value: string, window?: Window) => void

function addSessionItems(input: HudInput, metric: MetricItemFn): void {
  const { session } = input
  const metrics: Record<string, MetricValue | undefined> = session.metrics ?? {}
  const duration = metrics[M.sessionDuration]
  const vendorDuration = finite(session.totalSessionS) ? session.totalSessionS : null
  const durationS = numberOf(duration) ?? vendorDuration ?? session.durationS
  if (finite(durationS)) {
    // The vendor field is a measurement; end minus start is arithmetic on two timestamps.
    const kind = isKind(duration?.kind)
      ? duration.kind
      : vendorDuration === null
        ? 'derived'
        : undefined
    metric(M.sessionDuration, formatNumber(durationS), { kind })
  } else if (input.clockUnknown === true) {
    metric(M.sessionDuration, NOT_MEASURED, { textOnly: true })
  }
  const dwell = metrics[M.dwellRatio]
  const dwellRatio = numberOf(dwell)
  if (dwellRatio !== null) {
    metric(M.dwellRatio, formatNumber(dwellRatio), { kind: dwell?.kind })
  }
}

function addVoidItems(
  v: HudVoid,
  bodyMassKg: number,
  labelSuffix: string,
  metric: MetricItemFn,
  local: LocalItemFn,
): void {
  const window: Window = [v.t0, v.t1]
  const { plan } = v
  const metrics: Record<string, MetricValue | undefined> = plan.source.metrics ?? {}
  /** `kind` forces the provenance; otherwise the value's own kind, then the registry's. */
  const show = (id: string, value: string, kind?: MetricKind): void =>
    metric(id, value, { kind: kind ?? metrics[id]?.kind, window, labelSuffix })
  const missing = (id: string): void =>
    metric(id, NOT_MEASURED, { window, labelSuffix, textOnly: true })

  const addTiming = (): void => {
    if (v.timing === undefined || v.timing === 'delivered') return
    local(HUD_LOCAL.urineTiming, `Void timing${labelSuffix}`, VOID_TIMING_TEXT[v.timing], window)
  }

  if (plan.kind === 'unmeasured' || v.event === null) {
    missing(M.urineVolume)
    // A combined visit (stool and urination) has no volume or flow, but its active time
    // is still a measurement, and the caption slot spans it (O1).
    const activeS = numberOf(metrics[M.urineActiveTime]) ?? plan.source.activeS
    if (finite(activeS) && activeS > 0) show(M.urineActiveTime, formatNumber(activeS))
    addTiming()
    return
  }

  if (plan.volumeSource === 'modeled') {
    // A void without a usable volume, drawn as a modeled stream: the volume is not
    // measured, so no number of the drawing is shown (not the modeled volume, not a drawn
    // flow, an exit speed or a shape factor). The active time is still a measurement, and
    // so is a device flow reported beside a rejected volume: it is shown as measured, and
    // the flow curve item says the stream does not draw it. Only an absent flow reads
    // 'not measured'.
    metric(M.urineVolume, VOLUME_STREAM_MODELED, { window, labelSuffix, textOnly: true })
    const device = plan.deviceFlowNotDrawn
    if (device !== null) {
      show(M.urineFlowAvg, formatNumber(numberOf(metrics[M.urineFlowAvg]) ?? device.qAvgMlS))
    } else {
      missing(M.urineFlowAvg)
    }
    if (device !== null && device.qMaxMlS !== null) {
      show(M.urineFlowMax, formatNumber(numberOf(metrics[M.urineFlowMax]) ?? device.qMaxMlS))
    } else {
      missing(M.urineFlowMax)
    }
    const activeS = numberOf(metrics[M.urineActiveTime]) ?? plan.source.activeS
    if (finite(activeS) && activeS > 0) show(M.urineActiveTime, formatNumber(activeS))
    const basis = plan.modeledFlowTime
    const texts = device === null ? MODELED_STREAM_CURVE_TEXT : MODELED_STREAM_FLOW_MEASURED_CURVE_TEXT
    local(
      HUD_LOCAL.flowCurve,
      `Flow curve${labelSuffix}`,
      basis?.basis === 'active-time' ? (basis.bounded ? texts.activeTimeBounded : texts.activeTime) : texts.default,
      window,
    )
    addTiming()
    if (!v.event.colorMeasured) {
      local(HUD_LOCAL.urineColor, `Urine colour${labelSuffix}`, `${NOT_MEASURED} (default shown)`, window)
    }
    return
  }

  // What the drawn curve does, as opposed to what the device reported.
  const drawnPeak = drawnPeakMlS(v.event)
  const peakHonoured = peakMatches(drawnPeak, plan.qMaxMlS)
  // F2: the average is a measurement whenever the device sent it, also without a peak;
  // what needs the peak (shape factor, peak exit speed, the drawn-peak check) needs a
  // measured peak.
  const avgMeasured = plan.avgFlowSource === 'measured'
  const peakMeasured = plan.flowMeasured && plan.peakFlowSource === 'measured'

  show(M.urineVolume, formatNumber(numberOf(metrics[M.urineVolume]) ?? plan.volumeMl))
  if (avgMeasured) {
    show(M.urineFlowAvg, formatNumber(numberOf(metrics[M.urineFlowAvg]) ?? plan.qAvgMlS))
  } else {
    missing(M.urineFlowAvg)
  }
  if (peakMeasured) {
    show(M.urineFlowMax, formatNumber(numberOf(metrics[M.urineFlowMax]) ?? plan.qMaxMlS))
  } else if (avgMeasured) {
    metric(M.urineFlowMax, `${NOT_MEASURED} (default shape)`, { window, labelSuffix, textOnly: true })
  } else {
    missing(M.urineFlowMax)
  }
  const activeS = numberOf(metrics[M.urineActiveTime]) ?? plan.source.activeS
  if (finite(activeS) && activeS > 0) show(M.urineActiveTime, formatNumber(activeS))

  if (avgMeasured) {
    // V / Qavg: derived from the measured volume and average
    show(M.urineFlowTime, formatNumber(numberOf(metrics[M.urineFlowTime]) ?? plan.flowTimeS))
  }
  if (peakMeasured) {
    show(
      M.urineShapeFactor,
      formatNumber(numberOf(metrics[M.urineShapeFactor]) ?? plan.qAvgMlS / plan.qMaxMlS),
    )
    // A wider flowing cross-section means a slower jet, so the band ends swap. The band
    // describes the stream the replay shows: when the drawn curve does not reach the
    // measured peak, it is computed from the peak actually drawn.
    const fromPeak = (qMlS: number): { lo: number; hi: number } => ({
      lo: exitSpeedMS(qMlS, exitAreaMm2(bodyMassKg, URETHRA_ALPHA.hi)),
      hi: exitSpeedMS(qMlS, exitAreaMm2(bodyMassKg, URETHRA_ALPHA.lo)),
    })
    const velocity = peakHonoured
      ? (bandOf(metrics[M.urineExitVelocityPeak]) ?? fromPeak(plan.qMaxMlS))
      : fromPeak(drawnPeak)
    show(M.urineExitVelocityPeak, formatBand(velocity.lo, velocity.hi), 'modeled')
  }

  local(
    HUD_LOCAL.flowCurve,
    `Flow curve${labelSuffix}`,
    peakMeasured
      ? 'reconstructed'
      : avgMeasured
        ? // "no usable peak" covers both an absent peak row and a peak derive rejected
          'reconstructed from the measured average (default shape; no usable peak)'
        : plan.flowInconsistent
          ? 'default shape (delivered flow values are inconsistent)'
          : 'default shape',
    window,
  )
  if (plan.capped === 'flow-time') {
    local(
      HUD_LOCAL.urineReplayLength,
      `Replay length${labelSuffix}`,
      `shortened to ${formatDuration(MAX_VOID_DRAWN_S)} (flow drawn faster than measured)`,
      window,
    )
  } else if (plan.capped === 'pauses') {
    local(
      HUD_LOCAL.urineReplayLength,
      `Replay length${labelSuffix}`,
      `pauses shortened to fit ${formatDuration(MAX_VOID_DRAWN_S)}`,
      window,
    )
  }
  if (peakMeasured && plan.capped !== 'flow-time' && !peakHonoured) {
    // The measured average and peak lie outside the curve family: say what is drawn.
    local(
      HUD_LOCAL.urinePeakDrawn,
      `Peak flow drawn${labelSuffix}`,
      `${formatNumber(drawnPeak)} mL/s (the measured peak does not fit the measured average)`,
      window,
    )
  }
  addTiming()
  if (!v.event.colorMeasured) {
    local(HUD_LOCAL.urineColor, `Urine colour${labelSuffix}`, `${NOT_MEASURED} (default shown)`, window)
  }
}

function addStoolItems(
  input: HudInput,
  stool: HudStool,
  metric: MetricItemFn,
  local: LocalItemFn,
): void {
  const { record, model, events } = stool
  const metrics: Record<string, MetricValue | undefined> = input.session.metrics ?? {}
  const first = events[0]
  const last = events[events.length - 1]
  if (first === undefined || last === undefined) return
  const during: Window = [first.t0, last.t1]
  const wrapUp: Window = [input.wrapStartS, input.flushS]

  /** A measured class or count, or the assumption the replay drew instead. */
  const measuredOrDrawn = (id: string, assumed: boolean, value: string, drawnAs: string): void => {
    if (assumed) {
      metric(id, `${NOT_MEASURED} (drawn as ${drawnAs})`, {
        kind: 'modeled',
        window: during,
        textOnly: true,
      })
    } else {
      metric(id, value, { window: during })
    }
  }

  if (model.bristolAssumed) {
    metric(M.stoolBristol, `unknown (drawn as type ${DEFAULT_BRISTOL})`, {
      kind: 'modeled',
      window: during,
      textOnly: true,
    })
  } else {
    metric(M.stoolBristol, String(model.bristol), { window: during })
  }
  measuredOrDrawn(M.stoolBuoyancy, model.buoyancyAssumed, model.buoyancy, DEFAULT_BUOYANCY)
  measuredOrDrawn(M.stoolDiameterClass, model.diameterAssumed, model.diameterClass, DEFAULT_SIZE_CLASS)
  measuredOrDrawn(M.stoolVolumeClass, model.volumeAssumed, model.volumeClass, DEFAULT_SIZE_CLASS)
  measuredOrDrawn(
    M.stoolEvacuations,
    model.evacuationsAssumed,
    formatNumber(numberOf(metrics[M.stoolEvacuations]) ?? record.evacuations ?? model.evacuations),
    '1',
  )
  if (model.evacuationsCapped) {
    local(
      HUD_LOCAL.stoolEvacuationsDrawn,
      'Evacuations drawn',
      `${model.evacuations} (count capped for the replay)`,
      during,
    )
  }
  const pieces = longStoolPieces(model.preset, model.lengthCm)
  const lengthUnpublished =
    (numberOf(metrics[M.stoolLength]) === null && typeof metrics[M.stoolLength]?.reason === 'string') ||
    (bandOf(metrics[M.stoolLength]) === null && model.bristolAssumed)
  if (pieces > 1) {
    local(
      HUD_LOCAL.stoolPieces,
      'Long stool',
      // when the dataset publishes no length (a reason instead), the length is only the
      // replay's own drawing assumption, and the text says so
      // (as with no Bristol type, where no length is published either)
      `drawn in ${pieces} pieces (${lengthUnpublished ? 'drawn' : 'modeled'} length is over ${MAX_STOOL_PIECE_CM} cm)`,
      during,
    )
  }

  const timeToFirstS = numberOf(metrics[M.stoolTimeToFirst]) ?? record.timeToFirstS
  if (nonNegative(timeToFirstS)) {
    // Relevant from the start of the wait until the first evacuation is over.
    metric(M.stoolTimeToFirst, formatNumber(timeToFirstS), { window: [0, first.t1] })
  }
  const activeEvacuationS = numberOf(metrics[M.stoolActiveEvacuationTime]) ?? record.activeEvacuationS
  if (nonNegative(activeEvacuationS)) {
    metric(M.stoolActiveEvacuationTime, formatNumber(activeEvacuationS), { window: during })
  }
  if (!stool.timingMeasured) {
    local(HUD_LOCAL.stoolTiming, 'Evacuation timing', `${NOT_MEASURED} (modeled spacing)`, during)
  }

  // A dataset that says why there is no mass band (no volume class) is shown as that
  // reason, never as the band of the class the replay assumed to draw something.
  const massMv = metrics[M.stoolMassBand]
  const massReason = typeof massMv?.reason === 'string' && massMv.reason.trim() !== '' ? massMv.reason.trim() : null
  const mass = bandOf(massMv)
  if (mass === null && massReason !== null) {
    metric(M.stoolMassBand, massReason, { kind: 'modeled', window: during, textOnly: true })
  } else {
    const band = mass ?? STOOL_MASS_G[model.volumeClass]
    metric(M.stoolMassBand, formatBand(band.lo, band.hi), { kind: 'modeled', window: during })
  }

  // Loose stool (Bristol 6 to 7) has no modeled extrusion speed or length: the readout is
  // the reason, never a number worked out here. A reason the dataset gives is used as is.
  const loose = model.bristol >= 6
  const reasonOf = (mv: MetricValue | undefined): string | null => {
    const r = typeof mv?.reason === 'string' ? mv.reason.trim() : ''
    return r !== '' ? r : loose ? LOOSE_STOOL_REASON : null
  }

  // The registry band for the Bristol type drawn, not the capped speed of an event.
  const speedMv = metrics[M.stoolExtrusionSpeed]
  const speedReason = bandOf(speedMv) === null ? reasonOf(speedMv) : null
  if (speedReason !== null) {
    metric(M.stoolExtrusionSpeed, speedReason, { kind: 'modeled', window: during, textOnly: true })
  } else {
    const speed =
      bandOf(speedMv) ?? EXTRUSION_SPEED_CM_S[model.bristol] ?? EXTRUSION_SPEED_CM_S[DEFAULT_BRISTOL]!
    metric(M.stoolExtrusionSpeed, formatBand(speed.lo, speed.hi), { kind: 'modeled', window: during })
    const modelBand = EXTRUSION_SPEED_CM_S[model.bristol] ?? EXTRUSION_SPEED_CM_S[DEFAULT_BRISTOL]!
    if (events.some((ev) => ev.extrusionSpeedCmS > modelBand.hi * (1 + 1e-9))) {
      local(
        HUD_LOCAL.stoolReplaySpeed,
        'Extrusion in replay',
        'faster than the modeled band (shortened to fit the replay)',
        during,
      )
    }
  }

  const lengthMv = metrics[M.stoolLength]
  // Like the registry (stoolLengthCm): no length is modeled without a known Bristol type
  // 1 to 5, so a session that carries no dataset length and no Bristol type gets the
  // registry's reason, never a band worked out from the type the replay assumed to draw.
  const lengthReason =
    bandOf(lengthMv) === null
      ? (reasonOf(lengthMv) ?? (model.bristolAssumed ? BRISTOL_UNKNOWN_LENGTH_REASON : null))
      : null
  if (lengthReason !== null) {
    metric(M.stoolLength, lengthReason, { kind: 'modeled', window: during, textOnly: true })
  } else {
    // No value from the dataset at all (a hand-written or what-if session): the same
    // formula the registry uses, from the mass band, bulk density and diameter drawn.
    const crossSectionCm2 = (Math.PI * model.diameterCm * model.diameterCm) / 4
    const length = bandOf(lengthMv) ?? {
      lo: STOOL_MASS_G[model.volumeClass].lo / model.bulkDensity / crossSectionCm2,
      hi: STOOL_MASS_G[model.volumeClass].hi / model.bulkDensity / crossSectionCm2,
    }
    // The band is the session's total. Bristol 1 is separate lumps, so the band is their
    // combined length, not one body (visual D8); otherwise, with several evacuations it is
    // all of them together, never the length of one drawn piece (C1). Same wording as the
    // session view (web/views/session/records.ts stoolLengthLabel).
    const evacuations = numberOf(metrics[M.stoolEvacuations]) ?? record.evacuations
    const label =
      model.preset === 'pellets'
        ? 'Stool length, all pieces combined (modeled)'
        : finite(evacuations) && evacuations > 1
          ? STOOL_LENGTH_ALL_EVACUATIONS_LABEL
          : undefined
    metric(M.stoolLength, formatBand(length.lo, length.hi), {
      kind: 'modeled',
      window: during,
      ...(label !== undefined ? { label } : {}),
    })
  }

  const wrapUpS = measuredWrapUpS({ metrics, stool: record })
  if (wrapUpS !== null) metric(M.stoolWrapUpTime, formatNumber(wrapUpS), { window: wrapUp })
}

/** The measured paper count over the wrap-up, and the drawn count when the replay capped it. */
function addPaperItems(input: HudInput, metric: MetricItemFn, local: LocalItemFn): void {
  const metrics: Record<string, MetricValue | undefined> = input.session.metrics ?? {}
  const wrapUp: Window = [input.wrapStartS, input.flushS]
  const wads = numberOf(metrics[M.stoolTpWads]) ?? input.session.stool?.tpWads ?? null
  if (nonNegative(wads)) metric(M.stoolTpWads, formatNumber(wads), { window: wrapUp })
  if (input.papersDrawn !== undefined && nonNegative(wads) && Math.floor(wads) > input.papersDrawn) {
    local(
      HUD_LOCAL.stoolPaperDrawn,
      'Paper uses drawn',
      `${input.papersDrawn} (count capped for the replay)`,
      wrapUp,
    )
  }
}
