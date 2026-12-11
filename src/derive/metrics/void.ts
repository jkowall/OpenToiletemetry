/** Void-scope metrics (VoidRecord.metrics). See docs/METRIC_SPEC.md, "Void scope". */
import { M } from '../../contracts/metric-ids.ts'
import {
  MIN_VALID_VOID_ML,
  URETHRA_ALPHA,
  exitAreaMm2,
  exitSpeedMS,
} from '../../contracts/models.ts'
import { THRONE_SERIES as S } from '../../contracts/throne.ts'
import type { MetricValue } from '../../contracts/derived.ts'
import { fromNumberFact, none, num } from '../values.ts'
import { BRAY_2016, CIE_LAB, ICS_TERMINOLOGY_2002, YANG_2014 } from './citations.ts'
import { NEEDS_DATASET_REASON, defineMetric, type MetricEntry, type VoidInput } from './types.ts'

const FLOW_UNAVAILABLE = 'flow not available (needs urine.flow.avg > 0, urine.flow.max > 0 and avg <= max)'

/**
 * The reason of a metric that needs only the average flow (flow time, intermittency, mean
 * exit speed). About 18% of real flow voids carry urine.flow.avg without urine.flow.max
 * (F2); those metrics do not use the peak, so a missing peak does not null them.
 */
const AVG_FLOW_UNAVAILABLE =
  'average flow not available (needs urine.flow.avg > 0, and avg <= urine.flow.max when max is present)'

/**
 * The reason of a metric that needs the average AND peak pair. When the average is usable
 * and only the peak is missing, the reason is the peak's own ("urine.flow.max not
 * present", or why its rows were not usable), so a measured average is never described as
 * unusable.
 */
function pairReason(input: VoidInput): string {
  const r = input.record
  if (!r.avgFlowAvailable || r.qMaxMlS !== null) return FLOW_UNAVAILABLE
  const why = input.facts.qMaxMlS.reason ?? 'urine.flow.max not present'
  return `${why} (the average flow alone does not give the peak)`
}

/**
 * Tolerance of the intermittency proxy: the flow time may exceed the detected active time
 * by up to 5% (values in [-0.05, 0) are clipped to 0); beyond that the two inputs
 * contradict each other and the value is null.
 */
/**
 * The osmolality unit is believed to be mOsm/kg but is not verified against vendor
 * documentation. Every registry description of an osmolality series carries this, so the
 * machine-readable outputs (MCP, OTLP) say it too.
 */
export const OSMOLALITY_UNIT_HEDGE = 'Unit as delivered (believed mOsm/kg, unverified).'

export const INTERMITTENCY_TOLERANCE = 0.05

/**
 * Relative floating-point slack at the 5% boundary. The test is "flow time <= 1.05 x
 * active time"; both sides are rounded results (a quotient and a product), so an exact
 * tie can land a few units in the last place on either side. The slack scales with the
 * operands, so it means the same at 0.2 s and at 2000 s, and it is about a millionth of
 * a millionth of the value: far below anything the inputs resolve.
 */
export const BOUNDARY_REL_EPS = 1e-12

const FLOW_TIME_EXCEEDS = 'flow time exceeds active time'

/** true when a exceeds b by more than rounding noise at their own scale. */
function clearlyGreater(a: number, b: number): boolean {
  return a - b > BOUNDARY_REL_EPS * Math.max(Math.abs(a), Math.abs(b))
}

/**
 * Eligible for the personal Qmax fit: flow available and volume >= MIN_VALID_VOID_ML.
 * The cutoff is this project's choice (a common uroflow convention for comparing peak
 * flows), not a step of the method in Bray et al.
 */
export function isFitEligible(r: VoidInput['record']): boolean {
  return r.flowAvailable && r.volumeMl !== null && r.volumeMl >= MIN_VALID_VOID_ML
}

export const FLOW_TIME_OVERFLOW = 'flow time is too large to represent (volume / average flow is not a finite number)'
export const FLOW_TIME_UNDERFLOW =
  'flow time is too small to represent (a nonzero volume / average flow that converts to zero)'

/**
 * Flow time T_Q = V / Q_avg, or a reason. The quotient is validated HERE, so every metric
 * that depends on it gets the same reason: a quotient that overflows is not a flow time
 * (and must never reach a comparison or a clamp, where Infinity turns into a plausible
 * 0), and a positive volume whose quotient converts to 0 is not a measured zero.
 */
function flowTime(r: VoidInput['record']): { value: number } | { reason: string } {
  if (!r.avgFlowAvailable || r.qAvgMlS === null) return { reason: AVG_FLOW_UNAVAILABLE }
  if (r.volumeMl === null) return { reason: 'urine.volume not present' }
  if (!(r.volumeMl > 0)) return { reason: 'urine.volume is not greater than 0' }
  const t = r.volumeMl / r.qAvgMlS
  if (!Number.isFinite(t)) return { reason: FLOW_TIME_OVERFLOW }
  if (!(t > 0)) return { reason: FLOW_TIME_UNDERFLOW }
  return { value: t }
}

/**
 * Modeled exit speed at `which` flow. The peak variant needs the pair (flowAvailable); the
 * mean variant needs only a usable average (avgFlowAvailable).
 */
function exitVelocity(which: 'peak' | 'mean', input: VoidInput): MetricValue {
  const r = input.record
  const usable = which === 'peak' ? r.flowAvailable : r.avgFlowAvailable
  const flow = which === 'peak' ? r.qMaxMlS : r.qAvgMlS
  const reason = which === 'peak' ? pairReason(input) : AVG_FLOW_UNAVAILABLE
  if (!usable || flow === null) return none(reason)
  const mass = input.bodyMassKg
  if (!Number.isFinite(mass) || mass <= 0) return none('settings.bodyMassKg must be a positive number')
  const mid = exitSpeedMS(flow, exitAreaMm2(mass, URETHRA_ALPHA.mid))
  // a smaller flowing fraction gives a smaller area and so a faster jet
  const lo = exitSpeedMS(flow, exitAreaMm2(mass, URETHRA_ALPHA.hi))
  const hi = exitSpeedMS(flow, exitAreaMm2(mass, URETHRA_ALPHA.lo))
  return num(mid, reason, { lo, hi })
}

export const VOID_METRICS: readonly MetricEntry<VoidInput>[] = [
  defineMetric<VoidInput>(
    {
      id: M.urineVolume,
      label: 'Void volume',
      unit: 'mL',
      kind: 'measured',
      scope: 'void',
      valueType: 'number',
      trendable: true,
      description: 'Voided volume reported by the device for this void.',
      formula: '`urine.volume`',
      inputs: [S.urineVolume],
      guard: 'urine.volume present',
    },
    (i) => fromNumberFact(i.facts.volumeMl),
  ),
  defineMetric<VoidInput>(
    {
      id: M.urineFlowAvg,
      label: 'Average flow',
      unit: 'mL/s',
      kind: 'measured',
      scope: 'void',
      valueType: 'number',
      trendable: false,
      description: 'Average urine flow rate reported by the device (acoustic estimate).',
      formula: '`urine.flow.avg`',
      inputs: [S.urineFlowAvg],
      guard: 'urine.flow.avg present',
      citation: ICS_TERMINOLOGY_2002,
    },
    (i) => fromNumberFact(i.facts.qAvgMlS),
  ),
  defineMetric<VoidInput>(
    {
      id: M.urineFlowMax,
      label: 'Peak flow',
      unit: 'mL/s',
      kind: 'measured',
      scope: 'void',
      valueType: 'number',
      trendable: false,
      description:
        'Peak urine flow rate reported by the device. Not trended on its own because peak flow depends on volume; see the volume-corrected residual instead.',
      formula: '`urine.flow.max`',
      inputs: [S.urineFlowMax],
      guard: 'urine.flow.max present',
    },
    (i) => fromNumberFact(i.facts.qMaxMlS),
  ),
  defineMetric<VoidInput>(
    {
      id: M.urineActiveTime,
      label: 'Void active time',
      unit: 's',
      kind: 'measured',
      scope: 'void',
      valueType: 'number',
      trendable: true,
      description: 'Time the device detected urination, converted from microseconds.',
      formula: '`active-time.pee` / 1e6',
      inputs: [S.activeTimePee],
      guard: 'active-time.pee present',
    },
    (i) => fromNumberFact(i.facts.activeS),
  ),
  defineMetric<VoidInput>(
    {
      id: M.urineOsmolality,
      label: 'Osmolality estimate',
      unit: 'mosm/kg',
      kind: 'measured',
      scope: 'void',
      valueType: 'number',
      trendable: true,
      description:
        `Throne optical estimate of urine concentration. ${OSMOLALITY_UNIT_HEDGE} Use for within-person trends only.`,
      formula: '`urine.osmolality.max-estimate`',
      inputs: [S.urineOsmolality],
      guard: 'urine.osmolality.max-estimate present',
    },
    (i) => fromNumberFact(i.facts.osmolality),
  ),
  defineMetric<VoidInput>(
    {
      id: M.urineColorBStar,
      label: 'Colour yellowness (b*)',
      unit: '1',
      kind: 'derived',
      scope: 'void',
      valueType: 'number',
      trendable: true,
      description:
        'CIELAB b* of the void urine colour: higher is more yellow. urine.color.avg is a series of colour samples taken during the visit, assigned to the void by time window; b* is read from the per-channel CIELAB median of the valid samples, so it need not match any single sample. A descriptive colour coordinate only.',
      formula:
        'each valid `urine.color.avg` sample: hex to sRGB to linear RGB to XYZ (D65) to CIELAB; per-channel median of $L^*$, $a^*$, $b^*$ over the samples in the void window; take $b^*$ of the median',
      inputs: [S.urineColor],
      guard: 'at least one valid urine.color.avg sample in the void window',
      citation: CIE_LAB,
    },
    (i) => {
      const lab = i.facts.colorLab
      if (lab.value === null) return none(lab.reason ?? 'urine.color.avg not present')
      return num(lab.value.b, 'b* not computable', lab.src === undefined ? {} : { src: lab.src })
    },
  ),
  defineMetric<VoidInput>(
    {
      id: M.urineFlowTime,
      label: 'Flow time',
      unit: 's',
      kind: 'derived',
      scope: 'void',
      valueType: 'number',
      trendable: true,
      description: 'Time over which measurable flow occurs, implied by volume and average flow.',
      formula: '$T_Q = V / Q_{avg}$',
      inputs: [M.urineVolume, M.urineFlowAvg],
      guard:
        'average flow available (urine.flow.avg > 0, and <= urine.flow.max when max is present; the peak is not needed), V > 0, and a quotient that is a finite number greater than 0',
      citation: ICS_TERMINOLOGY_2002,
    },
    (i) => {
      const t = flowTime(i.record)
      return 'value' in t ? num(t.value, 'flow time not computable') : none(t.reason)
    },
  ),
  defineMetric<VoidInput>(
    {
      id: M.urineShapeFactor,
      label: 'Flow shape factor',
      unit: '1',
      kind: 'derived',
      scope: 'void',
      valueType: 'number',
      trendable: true,
      description:
        'Ratio of average to peak flow. Near 1 is a flat, plateau-like stream; lower values mean a more peaked stream.',
      formula: '$S = Q_{avg} / Q_{max}$',
      inputs: [M.urineFlowAvg, M.urineFlowMax],
      guard: 'flow available (average and peak) and 0 < S <= 1',
    },
    (i) => {
      const r = i.record
      if (!r.flowAvailable || r.qAvgMlS === null || r.qMaxMlS === null) return none(pairReason(i))
      const s = r.qAvgMlS / r.qMaxMlS
      // flowAvailable guarantees 0 < Qavg <= Qmax, so a quotient of 0 is an underflow
      if (s === 0) return none('shape factor is too small to represent (a nonzero ratio that converts to zero)')
      if (!(s > 0 && s <= 1)) return none('shape factor outside (0, 1]')
      return num(s, 'shape factor not computable')
    },
  ),
  defineMetric<VoidInput>(
    {
      id: M.urineIntermittency,
      label: 'Flow intermittency proxy',
      unit: '1',
      kind: 'derived',
      scope: 'void',
      valueType: 'number',
      trendable: true,
      description: `An intermittency proxy: the share of the detected urination time that the flow time (volume / average flow) does not account for, such as pauses, dribble and start-up. It is computed from three summary numbers, not from a flow curve, so it does not count interruptions. A flow time up to ${INTERMITTENCY_TOLERANCE * 100}% longer than the detected time is within the timing tolerance of the inputs and is clipped to 0, so a 0 means "no pause time detectable", not a proven continuous stream. On the one real account checked so far, a continuous void reads about 0.09 (flow time is about 0.91 of the detected time) because of the device's onset and tail detection, so values near 0.09 are device overhead, not pauses.`,
      formula: `$1 - T_Q / T_{active}$, clipped to 0 when $T_{active} < T_Q \\le ${1 + INTERMITTENCY_TOLERANCE}\\,T_{active}$`,
      inputs: [M.urineFlowTime, M.urineActiveTime],
      guard: `flow time and active time available, active time > 0; null when the flow time exceeds ${1 + INTERMITTENCY_TOLERANCE} x the active time (compared with a relative floating-point tolerance of ${BOUNDARY_REL_EPS}, so an exact ${INTERMITTENCY_TOLERANCE * 100}% overrun clips to 0)`,
    },
    (i) => {
      const t = flowTime(i.record)
      if (!('value' in t)) return none(t.reason)
      const active = i.record.activeS
      if (active === null) return none(i.facts.activeS.reason ?? 'active-time.pee not present')
      if (!(active > 0)) return none('active-time.pee is not greater than 0')
      // the boundary is tested on the durations themselves, not on 1 - T_Q / T_active:
      // the subtraction would turn an exact 5% overrun into -0.050000000000000044
      const limit = (1 + INTERMITTENCY_TOLERANCE) * active
      if (!Number.isFinite(limit)) return none('active-time.pee is too large for the tolerance test')
      if (clearlyGreater(t.value, limit)) {
        return none(FLOW_TIME_EXCEEDS)
      }
      // both durations are finite and positive here and T_Q <= 1.05 T_active (within
      // rounding), so the ratio is a finite number of at most about 1.05
      const share = t.value / active
      if (!Number.isFinite(share)) return none('the computation produced a non-finite number')
      return num(Math.max(0, 1 - share), 'intermittency not computable')
    },
  ),
  defineMetric<VoidInput>(
    {
      id: M.urineFitEligible,
      label: 'Eligible for personal flow fit',
      unit: '1',
      kind: 'derived',
      scope: 'void',
      valueType: 'number',
      trendable: false,
      description: `1 when the void can enter the personal peak-flow fit (average and peak flow available and at least ${MIN_VALID_VOID_ML} mL), else 0. The fit is adapted from Bray et al.; the ${MIN_VALID_VOID_ML} mL cutoff is this project's eligibility rule.`,
      formula: `1 when average and peak flow available and $V \\ge ${MIN_VALID_VOID_ML}$ mL, else 0`,
      inputs: [M.urineVolume, M.urineFlowAvg, M.urineFlowMax],
      guard: 'always',
      citation: BRAY_2016,
    },
    (i) => num(isFitEligible(i.record) ? 1 : 0, 'not computable'),
  ),
  defineMetric<VoidInput>(
    {
      id: M.urineQmaxResidualZ,
      label: 'Volume-corrected peak flow (z)',
      unit: '1',
      kind: 'derived',
      scope: 'void',
      valueType: 'number',
      trendable: true,
      description:
        'How far this void peak flow sits from your own volume-corrected expectation, in residual standard deviations of your personal fit (a least-squares line adapted from Bray et al., fitted to your eligible voids only).',
      formula: '$(\\sqrt{Q_{max}} - (b_1\\sqrt{V} + b_0)) / s$ from the personal fit',
      inputs: [M.urineFlowMax, M.urineVolume, M.urineFitEligible],
      guard: 'personal fit exists, residual SD > 0 (a fit that passes through every point has no scale for a z), and the void is eligible',
      citation: BRAY_2016,
    },
    (i) => {
      if (i.fit === undefined) return none(NEEDS_DATASET_REASON)
      if (i.fit === null) return none(i.fitReason ?? 'no personal fit')
      const r = i.record
      if (!isFitEligible(r) || r.volumeMl === null || r.qMaxMlS === null) {
        return none(`void not eligible for the fit (needs flow and at least ${MIN_VALID_VOID_ML} mL)`)
      }
      if (!(i.fit.residualSd > 0)) return none('personal fit residual SD is zero')
      const expected = i.fit.b1 * Math.sqrt(r.volumeMl) + i.fit.b0
      return num((Math.sqrt(r.qMaxMlS) - expected) / i.fit.residualSd, 'residual not computable')
    },
    { needsDataset: true },
  ),
  defineMetric<VoidInput>(
    {
      id: M.urineExitVelocityPeak,
      label: 'Exit speed at peak (modeled)',
      unit: 'm/s',
      kind: 'modeled',
      scope: 'void',
      valueType: 'number',
      trendable: false,
      description:
        'Modeled jet speed at the urethral exit at peak flow, from an assumed exit area scaled by body mass. Not a measurement.',
      formula: '$Q_{max} / A_{eff}$, $A_{eff} = \\alpha \\pi D^2 / 4$, $D = 2.0 M^{0.39}$ mm; band over $\\alpha$',
      inputs: [M.urineFlowMax, 'settings.bodyMassKg'],
      guard: 'flow available (average and peak) and body mass positive',
      citation: YANG_2014,
    },
    (i) => exitVelocity('peak', i),
  ),
  defineMetric<VoidInput>(
    {
      id: M.urineExitVelocityMean,
      label: 'Mean exit speed (modeled)',
      unit: 'm/s',
      kind: 'modeled',
      scope: 'void',
      valueType: 'number',
      trendable: false,
      description:
        'Modeled jet speed at the urethral exit at average flow, from an assumed exit area scaled by body mass. Not a measurement.',
      formula: '$Q_{avg} / A_{eff}$, band over $\\alpha$',
      inputs: [M.urineFlowAvg, 'settings.bodyMassKg'],
      guard: 'average flow available (the peak is not needed) and body mass positive',
      citation: YANG_2014,
    },
    (i) => exitVelocity('mean', i),
  ),
]
