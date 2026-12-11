/**
 * Urine: one VoidRecord -> a plan (what is known, how long it takes) -> a UrineEvent.
 *
 * Eligibility and timing follow the header of src/contracts/script.ts:
 *  - a void with a volume becomes a UrineEvent whose flow time is ALWAYS T = V / Qavg;
 *  - the device's average flow is used whenever it is reported, also without a peak (about
 *    18% of real flow voids, F2); the peak is then modeled from the default shape;
 *  - a void without a usable volume (a combined visit, F1, or a volume derive rejected) is
 *    drawn as a MODELED stream: the default average flow over the measured active time
 *    (less the device's usual onset and tail overhead), or over a default flow time, with
 *    volumeSource 'modeled'; the volume and flow are never shown as measured;
 *  - only values so extreme that no finite curve can carry them become a caption alone;
 *  - active time is normally about T / 0.91 (the device's onset and tail detection, F4),
 *    and that overhead is never drawn; only active time beyond it, by more than a
 *    margin, becomes gaps between lobes, never a slower curve.
 *
 * One bound keeps the replay finite: a void is never drawn for longer than
 * MAX_VOID_DRAWN_S. Real voids are far shorter, so this only meets corrupt or extreme
 * values. Pauses are shortened first; if the flow time alone is too long the whole
 * volume is drawn within the cap at a proportionally higher flow (same shape factor).
 * The plan records which of the two happened (`capped`) and the HUD says so; the drawn
 * curve still integrates to the measured volume (or, for a modeled stream, to its
 * modeled volume).
 */
import type { VoidRecord } from '../contracts/derived.ts'
import { MAX_COLOR_SAMPLES, decimateEvenly } from '../contracts/derived.ts'
import type { CurvePoint, UrineEvent } from '../contracts/script.ts'

type ColorSampleOnEvent = NonNullable<UrineEvent['colorSamples']>[number]
import {
  DEFAULT_SHAPE_FACTOR,
  DEFAULT_URINE_HEX,
  FLOW_PEAK_POSITION,
} from '../contracts/models.ts'
import {
  CURVE_SAMPLES,
  DEFAULT_MODELED_FLOW_TIME_S,
  DEFAULT_QAVG_ML_S,
  EXPECTED_ACTIVE_FLOW_RATIO,
  LOBE_FRACTIONS,
  LOBE_SAMPLES,
  LOBE_SPLIT_MARGIN,
  LOBE_TRIPLE_MARGIN,
  MAX_VOID_DRAWN_S,
  UNMEASURED_VOID_CAPTION_S,
} from './constants.ts'
import { FINE_SHAPE_FACTOR_RANGE, curveGridFor, flowEnvelope, reconstructFlowCurve } from './flow.ts'

/** A void that is drawn as a stream: everything needed to draw it. */
export interface DrawnVoidPlan {
  kind: 'void'
  source: VoidRecord
  /**
   * 'measured': volumeMl is the device's void volume. 'modeled': the void had no usable
   * volume and the whole stream is modeled (volumeMl = DEFAULT_QAVG_ML_S x flow time);
   * copied to the event as volumeMeasured false.
   */
  volumeSource: 'measured' | 'modeled'
  /**
   * For a modeled stream, what its flow time rests on: 'active-time' (the measured active
   * time less the device's usual overhead) or 'default' (DEFAULT_MODELED_FLOW_TIME_S).
   * `bounded` is true when [UNMEASURED_VOID_CAPTION_S, MAX_VOID_DRAWN_S], or for the
   * default the recorded session length, changed it. null for a measured volume.
   */
  modeledFlowTime: { basis: 'active-time' | 'default'; bounded: boolean } | null
  /**
   * For a modeled stream, the device's own flow values when it reported a usable average
   * (a volume derive rejected beside a measured flow): measurements the readouts show as
   * measured, but that the stream does NOT draw, since without a volume they cannot be
   * checked against one. null when the device reported no usable flow (a combined visit,
   * F1) and always null for a measured volume (whose flow is drawn).
   */
  deviceFlowNotDrawn: { qAvgMlS: number; qMaxMlS: number | null } | null
  volumeMl: number
  qAvgMlS: number
  qMaxMlS: number
  /** true when Qavg and Qmax are BOTH the device values (the pair, flowAvailable) */
  flowMeasured: boolean
  /**
   * Where Qavg came from: the device ('measured', also when it sent no peak), V / active
   * time ('active-time') or the contract default of DEFAULT_QAVG_ML_S ('default'). Copied
   * to the event.
   */
  avgFlowSource: NonNullable<UrineEvent['avgFlowSource']>
  /**
   * Where Qmax came from: the device ('measured'), or Qavg / DEFAULT_SHAPE_FACTOR
   * ('modeled') when the device sent no usable peak. Copied to the event.
   */
  peakFlowSource: NonNullable<UrineEvent['peakFlowSource']>
  /**
   * true when the device delivered an average and a peak flow that contradict each other
   * (average above peak, or not positive) although it flagged the flow as available. The
   * void is then drawn with the default shape and the HUD says why.
   */
  flowInconsistent: boolean
  /** T = V / Qavg (the real flow time, also when the drawing is capped) */
  flowTimeS: number
  /** flow time actually drawn: flowTimeS unless `capped` is 'flow-time' */
  drawnFlowTimeS: number
  /** average and peak flow the drawn curve is built for; the plan's own unless capped */
  drawnQAvgMlS: number
  drawnQMaxMlS: number
  /**
   * 'none': drawn as planned. 'pauses': the pauses were shortened to fit
   * MAX_VOID_DRAWN_S. 'flow-time': the flow time itself exceeds it, so the volume is
   * drawn within the cap at a higher flow than measured.
   */
  capped: 'none' | 'pauses' | 'flow-time'
  /** flow time of each lobe; sums to drawnFlowTimeS; one entry when there are no pauses */
  lobeDurationsS: number[]
  /** length of each pause between consecutive lobes (0 with a single lobe) */
  pauseS: number
  /** whole event as drawn: drawnFlowTimeS plus all pauses */
  durationS: number
}

/**
 * A void whose values are so extreme that no finite curve can carry them: shown as a
 * caption only.
 */
export interface UnmeasuredVoidPlan {
  kind: 'unmeasured'
  source: VoidRecord
  durationS: number
}

export type VoidPlan = DrawnVoidPlan | UnmeasuredVoidPlan

function isPositive(x: number | null | undefined): x is number {
  return typeof x === 'number' && Number.isFinite(x) && x > 0
}

/**
 * The device flow values, re-checked rather than trusted from the flags alone, by the rule
 * derive applies (VoidRecord.flowAvailable and avgFlowAvailable): the average is usable
 * when it is positive and no present peak contradicts it; the peak only as part of a
 * usable pair. A peak that contradicts the average (below it, or not positive) makes the
 * pair unusable, so neither value is drawn as measured. null when there is no usable
 * device average.
 */
function measuredFlow(v: VoidRecord): { qAvg: number; qMax: number | null } | null {
  const claimed = v.flowAvailable === true || v.avgFlowAvailable === true
  if (!claimed || !isPositive(v.qAvgMlS)) return null
  const qMax = typeof v.qMaxMlS === 'number' && Number.isFinite(v.qMaxMlS) ? v.qMaxMlS : null
  if (qMax === null) return { qAvg: v.qAvgMlS, qMax: null }
  if (qMax <= 0 || v.qAvgMlS > qMax) return null
  // the pair needs the pair flag; without it the peak is not trusted (drawn modeled)
  return { qAvg: v.qAvgMlS, qMax: v.flowAvailable === true ? qMax : null }
}

/**
 * Lobes for a void: one, unless the active time exceeds the EXPECTED active time (the flow
 * time times EXPECTED_ACTIVE_FLOW_RATIO, the device's usual onset and tail detection) by
 * more than LOBE_SPLIT_MARGIN; three above LOBE_TRIPLE_MARGIN.
 */
function lobeCount(activeS: number | null, flowTimeS: number): 1 | 2 | 3 {
  if (!isPositive(activeS)) return 1
  const expectedS = EXPECTED_ACTIVE_FLOW_RATIO * flowTimeS
  if (activeS > LOBE_TRIPLE_MARGIN * expectedS) return 3
  if (activeS > LOBE_SPLIT_MARGIN * expectedS) return 2
  return 1
}

/**
 * The caption-only fallback, for values no finite curve can carry. Its slot spans the
 * measured active time when there is one (bounded to [UNMEASURED_VOID_CAPTION_S,
 * MAX_VOID_DRAWN_S]); otherwise a fixed slot.
 */
function unmeasured(v: VoidRecord): UnmeasuredVoidPlan {
  const durationS = isPositive(v.activeS)
    ? Math.min(Math.max(v.activeS, UNMEASURED_VOID_CAPTION_S), MAX_VOID_DRAWN_S)
    : UNMEASURED_VOID_CAPTION_S
  return { kind: 'unmeasured', source: v, durationS }
}

/**
 * A void without a usable volume (a combined visit: the device reports no volume or flow
 * when stool is present, F1; or a supplied volume derive rejected) is drawn as a modeled
 * stream, so the urination is visible without a number posing as a measurement. Its flow
 * time is the measured active time less the device's usual onset and tail overhead
 * (activeS / EXPECTED_ACTIVE_FLOW_RATIO, so that overhead is not drawn as flow), else
 * DEFAULT_MODELED_FLOW_TIME_S, shortened to the recorded session length when that is
 * known and shorter (a drawing default has no basis to run the replay past the recorded
 * end); either way bounded to [UNMEASURED_VOID_CAPTION_S, MAX_VOID_DRAWN_S].
 * It flows at the default average DEFAULT_QAVG_ML_S with the default shape, in one lobe
 * (no pauses: there is no flow time to compare the active time with). The device's flow
 * values are never drawn here, even when present: without a volume they cannot be
 * checked against one. They are kept in deviceFlowNotDrawn so the readouts still show
 * them as the measurements they are. The measured colour is kept (buildUrineEvent reads
 * it from the source).
 */
function modeledStream(v: VoidRecord, recordedS: number): DrawnVoidPlan {
  const basis = isPositive(v.activeS) ? 'active-time' : 'default'
  const rawS = basis === 'active-time' ? v.activeS! / EXPECTED_ACTIVE_FLOW_RATIO : DEFAULT_MODELED_FLOW_TIME_S
  // a known length of 0 (a record whose end equals its start) is still known: the 3 s floor applies
  const recordedKnown = Number.isFinite(recordedS) && recordedS >= 0
  const fitS = basis === 'default' && recordedKnown ? Math.min(rawS, recordedS) : rawS
  const flowTimeS = Math.min(Math.max(fitS, UNMEASURED_VOID_CAPTION_S), MAX_VOID_DRAWN_S)
  const device = measuredFlow(v)
  const qAvgMlS = DEFAULT_QAVG_ML_S
  const qMaxMlS = qAvgMlS / DEFAULT_SHAPE_FACTOR
  return {
    kind: 'void',
    source: v,
    volumeSource: 'modeled',
    modeledFlowTime: { basis, bounded: flowTimeS !== rawS },
    deviceFlowNotDrawn: device === null ? null : { qAvgMlS: device.qAvg, qMaxMlS: device.qMax },
    volumeMl: qAvgMlS * flowTimeS,
    qAvgMlS,
    qMaxMlS,
    flowMeasured: false,
    avgFlowSource: 'default',
    peakFlowSource: 'modeled',
    flowInconsistent: false,
    flowTimeS,
    drawnFlowTimeS: flowTimeS,
    drawnQAvgMlS: qAvgMlS,
    drawnQMaxMlS: qMaxMlS,
    capped: 'none',
    lobeDurationsS: [flowTimeS],
    pauseS: 0,
    durationS: flowTimeS,
  }
}

/**
 * `recordedS` is the session's recorded length in seconds (absent or not positive when it
 * is not known); only the modeled stream's default flow time uses it. An options object,
 * so `voids.map(planVoid)` cannot pass the array index as a length.
 */
export function planVoid(v: VoidRecord, opts: { recordedS?: number } = {}): VoidPlan {
  if (!isPositive(v.volumeMl)) return modeledStream(v, opts.recordedS ?? Infinity)
  const volumeMl = v.volumeMl
  const device = measuredFlow(v)
  // Without a device average, the only timing the data supports is the active time.
  const avgFlowSource: DrawnVoidPlan['avgFlowSource'] =
    device !== null ? 'measured' : isPositive(v.activeS) ? 'active-time' : 'default'
  const qAvgMlS =
    device?.qAvg ?? (avgFlowSource === 'active-time' ? volumeMl / v.activeS! : DEFAULT_QAVG_ML_S)
  // F2: an average without a peak is still a measurement; only the peak is modeled.
  const peakFlowSource: DrawnVoidPlan['peakFlowSource'] =
    device !== null && device.qMax !== null ? 'measured' : 'modeled'
  const qMaxMlS = device?.qMax ?? qAvgMlS / DEFAULT_SHAPE_FACTOR
  const flowTimeS = volumeMl / qAvgMlS
  // Values so extreme that the flow time underflows, or that no finite curve can carry
  // the volume within the cap, cannot be drawn. (An overflowing flow time can: capped.)
  const drawnFlowTimeS = Math.min(flowTimeS, MAX_VOID_DRAWN_S)
  const drawnQAvgMlS = volumeMl / drawnFlowTimeS
  const cappedFlow = flowTimeS > MAX_VOID_DRAWN_S
  const drawnQMaxMlS = cappedFlow ? drawnQAvgMlS * (qMaxMlS / qAvgMlS) : qMaxMlS
  if (
    !(flowTimeS > 0) ||
    !isPositive(drawnFlowTimeS) ||
    !isPositive(drawnQAvgMlS) ||
    !isPositive(drawnQMaxMlS) ||
    !Number.isFinite(drawnQAvgMlS / FINE_SHAPE_FACTOR_RANGE.lo)
  ) {
    return unmeasured(v)
  }

  const continuous: DrawnVoidPlan = {
    kind: 'void',
    source: v,
    volumeSource: 'measured',
    modeledFlowTime: null,
    deviceFlowNotDrawn: null,
    volumeMl,
    qAvgMlS,
    qMaxMlS,
    flowMeasured: peakFlowSource === 'measured',
    avgFlowSource,
    peakFlowSource,
    flowInconsistent: device === null && (v.flowAvailable === true || v.avgFlowAvailable === true),
    flowTimeS,
    drawnFlowTimeS,
    drawnQAvgMlS,
    drawnQMaxMlS,
    capped: cappedFlow ? 'flow-time' : 'none',
    lobeDurationsS: [drawnFlowTimeS],
    pauseS: 0,
    durationS: drawnFlowTimeS,
  }
  const lobes = lobeCount(v.activeS, flowTimeS)
  if (cappedFlow || lobes === 1 || !isPositive(v.activeS)) return continuous
  // Only the active time BEYOND the expected overhead is drawn as gaps: the device's
  // usual onset and tail time (about 9% of the active time, F4) is never a gap. The gaps
  // are shortened when the whole void would run past MAX_VOID_DRAWN_S.
  const excessS = v.activeS - EXPECTED_ACTIVE_FLOW_RATIO * flowTimeS
  const roomS = MAX_VOID_DRAWN_S - flowTimeS
  const gapsS = Math.min(excessS, roomS)
  if (!(gapsS > 0)) return continuous
  return {
    ...continuous,
    capped: excessS > roomS ? 'pauses' : 'none',
    lobeDurationsS: LOBE_FRACTIONS[lobes].map((f) => f * flowTimeS),
    pauseS: gapsS / (lobes - 1),
    durationS: flowTimeS + gapsS,
  }
}

/** The same void drawn as one continuous lobe (used when pauses do not fit the session). */
export function withoutPauses(plan: DrawnVoidPlan): DrawnVoidPlan {
  return {
    ...plan,
    capped: plan.capped === 'pauses' ? 'none' : plan.capped,
    lobeDurationsS: [plan.drawnFlowTimeS],
    pauseS: 0,
    durationS: plan.drawnFlowTimeS,
  }
}

const HEX_RE = /^#[0-9a-fA-F]{6}$/

/** The peak the drawn curve of an event actually reaches, mL/s. */
export function drawnPeakMlS(event: Pick<UrineEvent, 'curve'>): number {
  let top = 0
  for (const point of event.curve) if (point.q > top) top = point.q
  return top
}

/**
 * Build the UrineEvent for a plan starting at sim time t0.
 *
 * Every lobe is its own reconstructed curve with the void's Qavg and Qmax and a volume
 * proportional to its duration, so each lobe (and so the whole event) integrates to its
 * share of V and the measured peak is reached in every lobe. The rate is 0 in pauses.
 */
/**
 * The void's measured colour samples as the event carries them (O5): each sample's offset
 * moved from the void instant to the drawn start (`shiftS`, real seconds: void instant
 * minus drawn start), only the samples taken while the stream is drawn (0 <= offset <=
 * the event's length), in time order, at most MAX_COLOR_SAMPLES of them spread evenly.
 * Invalid entries are dropped. Empty when the void has none.
 */
function eventColorSamples(plan: DrawnVoidPlan, shiftS: number): ColorSampleOnEvent[] {
  const lengthS = plan.durationS
  const inside: ColorSampleOnEvent[] = []
  for (const s of plan.source.colorSamples ?? []) {
    if (s === null || typeof s !== 'object') continue
    const offsetS = s.offsetS + shiftS
    if (typeof s.offsetS !== 'number' || !Number.isFinite(offsetS) || typeof s.hex !== 'string' || !HEX_RE.test(s.hex)) continue
    if (offsetS < -SAMPLE_EPS_S || offsetS > lengthS + SAMPLE_EPS_S) continue
    inside.push({ offsetS: Math.min(Math.max(offsetS, 0), lengthS), hex: s.hex.toLowerCase(), kind: 'measured' })
  }
  inside.sort((a, b) => a.offsetS - b.offsetS)
  return decimateEvenly(inside, MAX_COLOR_SAMPLES)
}

/** Slack when comparing a sample instant with the event's ends (timestamps carry ms). */
const SAMPLE_EPS_S = 1e-6

export function buildUrineEvent(
  plan: DrawnVoidPlan,
  t0: number,
  exitAreaMm2: number,
  timing: NonNullable<UrineEvent['timing']> = 'delivered',
  colorShiftS = 0,
): UrineEvent {
  const t1 = t0 + plan.durationS
  // An unusually peaked or box-like void gets a finer grid, so its peak is still reached.
  const grid = curveGridFor(
    plan.drawnQAvgMlS,
    plan.drawnQMaxMlS,
    plan.lobeDurationsS.length > 1 ? LOBE_SAMPLES : CURVE_SAMPLES,
  )
  const curve: CurvePoint[] = []
  const lo: CurvePoint[] = []
  const hi: CurvePoint[] = []

  let lobeStart = t0
  for (const lobeS of plan.lobeDurationsS) {
    const input = {
      volumeMl: plan.volumeMl * (lobeS / plan.drawnFlowTimeS),
      qAvgMlS: plan.drawnQAvgMlS,
      qMaxMlS: plan.drawnQMaxMlS,
      samples: grid.samples,
      shapeRange: grid.shapeRange,
    }
    const central = reconstructFlowCurve({ ...input, peakPosition: FLOW_PEAK_POSITION.mid })
    const envelope = flowEnvelope(input)
    for (let i = 0; i < central.points.length; i++) {
      const t = lobeStart + central.points[i]!.t
      curve.push({ t, q: central.points[i]!.q })
      lo.push({ t, q: envelope.lo[i]!.q })
      hi.push({ t, q: envelope.hi[i]!.q })
    }
    lobeStart += lobeS + plan.pauseS
  }
  // Pin the last sample to the event end so accumulated rounding cannot leave a gap.
  const last = curve.length - 1
  if (last >= 0) {
    curve[last]!.t = t1
    lo[last]!.t = t1
    hi[last]!.t = t1
  }

  const hex = plan.source.colorHex
  const colorMeasured = typeof hex === 'string' && HEX_RE.test(hex)
  return {
    kind: 'urine',
    t0,
    t1,
    voidIndex: plan.source.index,
    volumeMl: plan.volumeMl,
    curve,
    envelope: { lo, hi },
    exitAreaMm2,
    colorHex: colorMeasured ? hex.toLowerCase() : DEFAULT_URINE_HEX,
    colorMeasured,
    // A void drawn faster than measured no longer shows the device's Qavg and Qmax.
    flowMeasured: plan.flowMeasured && plan.capped !== 'flow-time',
    timing,
    avgFlowSource: plan.avgFlowSource,
    peakFlowSource: plan.peakFlowSource,
    capped: plan.capped === 'flow-time',
    // written only when false, so a measured void's event is unchanged from older scripts
    ...(plan.volumeSource === 'modeled' ? { volumeMeasured: false } : {}),
    colorSamples: colorMeasured ? eventColorSamples(plan, colorShiftS) : [],
  }
}
