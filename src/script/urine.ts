/**
 * Urine: one VoidRecord -> a plan (what is known, how long it takes) -> a UrineEvent.
 *
 * Eligibility and timing follow the header of src/contracts/script.ts:
 *  - a void with a volume becomes a UrineEvent whose flow time is ALWAYS T = V / Qavg;
 *  - a void without a volume becomes a caption, never a physical event;
 *  - measured active time beyond T becomes pauses between lobes, never a slower curve.
 *
 * One bound keeps the replay finite: a void is never drawn for longer than
 * MAX_VOID_DRAWN_S. Real voids are far shorter, so this only meets corrupt or extreme
 * values. Pauses are shortened first; if the flow time alone is too long the whole
 * volume is drawn within the cap at a proportionally higher flow (same shape factor).
 * The plan records which of the two happened (`capped`) and the HUD says so; the drawn
 * curve still integrates to the measured volume.
 */
import type { VoidRecord } from '../contracts/derived.ts'
import type { CurvePoint, UrineEvent } from '../contracts/script.ts'
import {
  DEFAULT_SHAPE_FACTOR,
  DEFAULT_URINE_HEX,
  FLOW_PEAK_POSITION,
} from '../contracts/models.ts'
import {
  CURVE_SAMPLES,
  DEFAULT_QAVG_ML_S,
  LOBE_FRACTIONS,
  LOBE_SAMPLES,
  LOBE_SPLIT_RATIO,
  LOBE_TRIPLE_RATIO,
  MAX_VOID_DRAWN_S,
  UNMEASURED_VOID_CAPTION_S,
} from './constants.ts'
import { FINE_SHAPE_FACTOR_RANGE, curveGridFor, flowEnvelope, reconstructFlowCurve } from './flow.ts'

/** A void with a volume: everything needed to draw it. */
export interface MeasuredVoidPlan {
  kind: 'void'
  source: VoidRecord
  volumeMl: number
  qAvgMlS: number
  qMaxMlS: number
  /** true when Qavg and Qmax are the device values */
  flowMeasured: boolean
  /**
   * Where Qavg came from: the device ('measured'), V / active time ('active-time') or
   * the contract default of DEFAULT_QAVG_ML_S ('default'). Copied to the event.
   */
  avgFlowSource: NonNullable<UrineEvent['avgFlowSource']>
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

/** A void the device detected but could not size: shown as a caption only. */
export interface UnmeasuredVoidPlan {
  kind: 'unmeasured'
  source: VoidRecord
  durationS: number
}

export type VoidPlan = MeasuredVoidPlan | UnmeasuredVoidPlan

function isPositive(x: number | null | undefined): x is number {
  return typeof x === 'number' && Number.isFinite(x) && x > 0
}

/** The device flow values, re-checked rather than trusted from the flag alone. */
function measuredFlow(v: VoidRecord): { qAvg: number; qMax: number } | null {
  if (!v.flowAvailable) return null
  if (!isPositive(v.qAvgMlS) || !isPositive(v.qMaxMlS) || v.qAvgMlS > v.qMaxMlS) return null
  return { qAvg: v.qAvgMlS, qMax: v.qMaxMlS }
}

function lobeCount(activeS: number | null, flowTimeS: number): 1 | 2 | 3 {
  if (!isPositive(activeS)) return 1
  if (activeS > LOBE_TRIPLE_RATIO * flowTimeS) return 3
  if (activeS > LOBE_SPLIT_RATIO * flowTimeS) return 2
  return 1
}

/**
 * A void without a volume (a combined visit: the device reports no volume or flow when
 * stool is present) is a caption, never a stream. Its slot spans the measured active
 * time when there is one (bounded to [UNMEASURED_VOID_CAPTION_S, MAX_VOID_DRAWN_S]), so
 * the replay keeps the one void quantity the device measured; otherwise a fixed slot.
 */
function unmeasured(v: VoidRecord): UnmeasuredVoidPlan {
  const durationS = isPositive(v.activeS)
    ? Math.min(Math.max(v.activeS, UNMEASURED_VOID_CAPTION_S), MAX_VOID_DRAWN_S)
    : UNMEASURED_VOID_CAPTION_S
  return { kind: 'unmeasured', source: v, durationS }
}

export function planVoid(v: VoidRecord): VoidPlan {
  if (!isPositive(v.volumeMl)) return unmeasured(v)
  const volumeMl = v.volumeMl
  const device = measuredFlow(v)
  // Without device flow, the only timing the data supports is the active time.
  const avgFlowSource: MeasuredVoidPlan['avgFlowSource'] =
    device !== null ? 'measured' : isPositive(v.activeS) ? 'active-time' : 'default'
  const qAvgMlS =
    device?.qAvg ?? (avgFlowSource === 'active-time' ? volumeMl / v.activeS! : DEFAULT_QAVG_ML_S)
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

  const continuous: MeasuredVoidPlan = {
    kind: 'void',
    source: v,
    volumeMl,
    qAvgMlS,
    qMaxMlS,
    flowMeasured: device !== null,
    avgFlowSource,
    flowInconsistent: device === null && v.flowAvailable === true,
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
  const durationS = Math.min(v.activeS, MAX_VOID_DRAWN_S)
  return {
    ...continuous,
    capped: v.activeS > MAX_VOID_DRAWN_S ? 'pauses' : 'none',
    lobeDurationsS: LOBE_FRACTIONS[lobes].map((f) => f * flowTimeS),
    pauseS: (durationS - flowTimeS) / (lobes - 1),
    durationS,
  }
}

/** The same void drawn as one continuous lobe (used when pauses do not fit the session). */
export function withoutPauses(plan: MeasuredVoidPlan): MeasuredVoidPlan {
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
export function buildUrineEvent(
  plan: MeasuredVoidPlan,
  t0: number,
  exitAreaMm2: number,
  timing: NonNullable<UrineEvent['timing']> = 'delivered',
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
  }
}
