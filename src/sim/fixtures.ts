/**
 * Hand-written synthetic flush scripts for tests, the harness and demos. They follow
 * every invariant in contracts/script.ts (checked by validate.ts in the tests). All
 * values are synthetic.
 */
import { fnv1a32, urineSpeedCmS } from '../contracts/emission.ts'
import {
  BRISTOL_PRESET,
  DEFAULT_URINE_HEX,
  EXTRUSION_SPEED_CM_S,
  FLOW_PEAK_POSITION,
  STOOL_DENSITY,
  STOOL_DIAMETER_CM,
  exitAreaMm2,
} from '../contracts/models.ts'
import type { CurvePoint, FlushScript, HudItem, ScriptEvent, StoolEvent, StoolPreset, UrineEvent } from '../contracts/script.ts'

export const FIXTURE_DISCLAIMER =
  'Unofficial replay built from synthetic demo data. Modeled values are estimates, not measurements. General wellness curiosity only, not medical advice.'

/** Body mass used for the modeled exit area of every fixture, kg. */
const FIXTURE_BODY_MASS_KG = 75
const CURVE_POINTS = 41

function round(v: number, dp = 4): number {
  const f = 10 ** dp
  return Math.round(v * f) / f
}

/** Asymmetric rise and fall with the peak at fraction `peak` of the duration. */
function shape(u: number, peak: number): number {
  if (u <= 0 || u >= 1) return 0
  return u < peak ? Math.sin((Math.PI / 2) * (u / peak)) : Math.cos((Math.PI / 2) * ((u - peak) / (1 - peak)))
}

function curveFor(t0: number, durationS: number, volumeMl: number, peak: number): CurvePoint[] {
  const ts = Array.from({ length: CURVE_POINTS }, (_, k) => round(t0 + (durationS * k) / (CURVE_POINTS - 1)))
  const raw = ts.map((t, k) => ({ t, q: shape(k / (CURVE_POINTS - 1), peak) }))
  let integral = 0
  for (let k = 1; k < raw.length; k++) integral += 0.5 * (raw[k - 1]!.q + raw[k]!.q) * (raw[k]!.t - raw[k - 1]!.t)
  const scale = volumeMl / integral
  return raw.map((pt) => ({ t: pt.t, q: pt.q * scale }))
}

/**
 * A modeled urine event: duration T = V / Qavg, curve integrating to V, envelope over
 * the unknown peak position.
 */
export function makeUrineEvent(opts: {
  t0: number
  volumeMl: number
  qAvg: number
  voidIndex?: number
  colorHex?: string
  flowMeasured?: boolean
}): UrineEvent {
  const T = opts.volumeMl / opts.qAvg
  const t1 = round(opts.t0 + T)
  const curve = curveFor(opts.t0, t1 - opts.t0, opts.volumeMl, FLOW_PEAK_POSITION.mid)
  const early = curveFor(opts.t0, t1 - opts.t0, opts.volumeMl, FLOW_PEAK_POSITION.lo)
  const late = curveFor(opts.t0, t1 - opts.t0, opts.volumeMl, FLOW_PEAK_POSITION.hi)
  const lo = curve.map((pt, k) => ({ t: pt.t, q: Math.min(pt.q, early[k]!.q, late[k]!.q) }))
  const hi = curve.map((pt, k) => ({ t: pt.t, q: Math.max(pt.q, early[k]!.q, late[k]!.q) }))
  return {
    kind: 'urine',
    t0: opts.t0,
    t1,
    voidIndex: opts.voidIndex ?? 0,
    volumeMl: opts.volumeMl,
    curve,
    envelope: { lo, hi },
    exitAreaMm2: exitAreaMm2(FIXTURE_BODY_MASS_KG),
    colorHex: opts.colorHex ?? DEFAULT_URINE_HEX,
    colorMeasured: opts.colorHex !== undefined,
    flowMeasured: opts.flowMeasured ?? true,
  }
}

export function makeStoolEvent(opts: {
  t0: number
  bristol: number
  lengthCm: number
  diameterClass?: 'small' | 'medium' | 'large'
  evacuationIndex?: number
  pieces?: number
  densities?: number[]
  speedCmS?: number
  volumeMl?: number
}): StoolEvent {
  const preset = (BRISTOL_PRESET[opts.bristol] ?? 'log') as StoolPreset
  const band = EXTRUSION_SPEED_CM_S[opts.bristol]!
  let speed = opts.speedCmS ?? band.mid
  // cap the event at 20 s of sim time by raising the speed (contract rule)
  if (opts.lengthCm / speed > 20) speed = opts.lengthCm / 20
  const diameterCm = STOOL_DIAMETER_CM[opts.diameterClass ?? 'medium'].mid
  const pieces = opts.pieces ?? 1
  const densities = opts.densities ?? Array.from({ length: pieces }, () => STOOL_DENSITY.sinking)
  const volumeMl = opts.volumeMl ?? round(Math.PI * (diameterCm / 2) ** 2 * opts.lengthCm, 1)
  return {
    kind: 'stool',
    t0: opts.t0,
    t1: opts.t0 + opts.lengthCm / speed,
    evacuationIndex: opts.evacuationIndex ?? 0,
    bristol: opts.bristol,
    bristolAssumed: false,
    sizeAssumed: false,
    preset,
    diameterCm,
    lengthCm: opts.lengthCm,
    volumeMl,
    pieces,
    pieceDensity: densities,
    extrusionSpeedCmS: speed,
  }
}

function peakFlow(ev: UrineEvent): number {
  return ev.curve.reduce((m, pt) => Math.max(m, pt.q), 0)
}

function urineHud(ev: UrineEvent): HudItem[] {
  const T = ev.t1 - ev.t0
  const qMax = peakFlow(ev)
  const exit = urineSpeedCmS(qMax, ev.exitAreaMm2) / 100
  return [
    { id: 'urine.volume', label: 'Void volume', value: String(ev.volumeMl), unit: 'mL', kind: 'measured', t0: ev.t0 },
    { id: 'urine.flow.avg', label: 'Average flow', value: (ev.volumeMl / T).toFixed(1), unit: 'mL/s', kind: 'measured', t0: ev.t0 },
    { id: 'urine.flow.max', label: 'Peak flow', value: qMax.toFixed(1), unit: 'mL/s', kind: 'measured', t0: ev.t0 },
    { id: 'urine.flow.time', label: 'Flow time', value: T.toFixed(1), unit: 's', kind: 'derived', t0: ev.t0 },
    { id: 'urine.exit_velocity.peak', label: 'Exit speed (peak)', value: exit.toFixed(2), unit: 'm/s', kind: 'modeled', t0: ev.t0 },
    { id: 'hud.flow_curve', label: 'Flow curve', value: 'reconstructed', unit: '', kind: 'modeled', t0: ev.t0, t1: ev.t1 },
  ]
}

function stoolHud(ev: StoolEvent, sizeLabel: string): HudItem[] {
  return [
    { id: 'stool.bristol', label: 'Bristol type', value: String(ev.bristol), unit: '', kind: 'measured', t0: ev.t0 },
    { id: 'stool.diameter.class', label: 'Diameter', value: sizeLabel, unit: '', kind: 'measured', t0: ev.t0 },
    { id: 'stool.length', label: 'Length', value: ev.lengthCm.toFixed(0), unit: 'cm', kind: 'modeled', t0: ev.t0 },
    { id: 'stool.extrusion_speed', label: 'Extrusion speed', value: ev.extrusionSpeedCmS.toFixed(1), unit: 'cm/s', kind: 'modeled', t0: ev.t0, t1: ev.t1 },
  ]
}

function build(
  partial: Omit<FlushScript, 'version' | 'seed' | 'disclaimer' | 'demo' | 'realDurationS'> & { realDurationS?: number },
): FlushScript {
  const last = partial.timeline[partial.timeline.length - 1]!
  return {
    version: 1,
    seed: fnv1a32(partial.sessionId),
    disclaimer: FIXTURE_DISCLAIMER,
    demo: true,
    realDurationS: partial.realDurationS ?? last.realT,
    ...partial,
  }
}

function standingVoid(): FlushScript {
  const urine = makeUrineEvent({ t0: 1, volumeMl: 420, qAvg: 15 })
  const flushT = 31
  const durationS = flushT + 8
  const events: ScriptEvent[] = [urine, { kind: 'flush', t: flushT }]
  return build({
    sessionId: 'fixture-standing-void',
    posture: 'standing',
    dropHeightCm: 18,
    durationS,
    timeline: [
      { simT: 0, realT: 0 },
      { simT: flushT, realT: flushT },
      { simT: durationS, realT: flushT },
    ],
    events,
    hud: [
      { id: 'session.duration', label: 'Session', value: String(flushT), unit: 's', kind: 'measured' },
      ...urineHud(urine),
    ],
  })
}

function seatedBristol4(): FlushScript {
  const pre = 2
  const preReal = 60
  const offset = preReal - pre
  const urine = makeUrineEvent({ t0: 2, volumeMl: 250, qAvg: 12.5, colorHex: '#efd56a' })
  const log = makeStoolEvent({ t0: 24, bristol: 4, lengthCm: 19, densities: [STOOL_DENSITY.sinking] })
  const second = makeStoolEvent({ t0: 36, bristol: 4, lengthCm: 8, evacuationIndex: 1, densities: [STOOL_DENSITY.floating] })
  const flushT = 45
  const durationS = flushT + 8
  const events: ScriptEvent[] = [
    { kind: 'caption', t0: 0, t1: pre, text: 'Settling in (time compressed)' },
    urine,
    log,
    second,
    { kind: 'paper', t: 41 },
    { kind: 'paper', t: 42.2 },
    { kind: 'paper', t: 43.4 },
    { kind: 'flush', t: flushT },
  ]
  return build({
    sessionId: 'fixture-seated-bristol4',
    posture: 'seated',
    dropHeightCm: 17,
    durationS,
    timeline: [
      { simT: 0, realT: 0 },
      { simT: pre, realT: preReal },
      { simT: flushT, realT: flushT + offset },
      { simT: durationS, realT: flushT + offset },
    ],
    events,
    hud: [
      { id: 'session.duration', label: 'Session', value: String(flushT + offset), unit: 's', kind: 'measured' },
      { id: 'stool.time_to_first', label: 'Time to first', value: String(24 + offset), unit: 's', kind: 'measured' },
      ...urineHud(urine),
      ...stoolHud(log, 'medium'),
      { id: 'stool.mass.band', label: 'Mass band', value: '80 to 180', unit: 'g', kind: 'modeled', t0: 24 },
      { id: 'stool.tp_wads', label: 'Paper wads', value: '3', unit: '', kind: 'measured', t0: 41 },
    ],
  })
}

function seatedBristol1(): FlushScript {
  const pre = 2
  const preReal = 90
  const offset = preReal - pre
  const pieces = 7
  const pellets = makeStoolEvent({
    t0: pre,
    bristol: 1,
    lengthCm: 10.5,
    diameterClass: 'small',
    pieces,
    densities: Array.from({ length: pieces }, () => STOOL_DENSITY.sinking),
  })
  const flushT = pellets.t1 + 4
  const durationS = flushT + 8
  const events: ScriptEvent[] = [
    { kind: 'caption', t0: 0, t1: pre, text: 'Waiting (time compressed)' },
    pellets,
    { kind: 'paper', t: pellets.t1 + 1 },
    { kind: 'paper', t: pellets.t1 + 2.2 },
    { kind: 'flush', t: flushT },
  ]
  return build({
    sessionId: 'fixture-seated-bristol1',
    posture: 'seated',
    dropHeightCm: 18,
    durationS,
    timeline: [
      { simT: 0, realT: 0 },
      { simT: pre, realT: preReal },
      { simT: flushT, realT: flushT + offset },
      { simT: durationS, realT: flushT + offset },
    ],
    events,
    hud: [
      { id: 'session.duration', label: 'Session', value: String(Math.round(flushT + offset)), unit: 's', kind: 'measured' },
      ...stoolHud(pellets, 'small'),
      { id: 'stool.evacuations', label: 'Pieces (drawn)', value: String(pieces), unit: '', kind: 'modeled', t0: pre },
    ],
  })
}

function seatedBristol7(): FlushScript {
  const liquid = makeStoolEvent({ t0: 2, bristol: 7, lengthCm: 25, volumeMl: 150, densities: [1.0] })
  const flushT = 9
  const durationS = flushT + 8
  const events: ScriptEvent[] = [
    { kind: 'caption', t0: 0, t1: 2, text: 'Brace yourself' },
    liquid,
    { kind: 'paper', t: 4 },
    { kind: 'paper', t: 5.2 },
    { kind: 'paper', t: 6.4 },
    { kind: 'flush', t: flushT },
  ]
  return build({
    sessionId: 'fixture-seated-bristol7',
    posture: 'seated',
    dropHeightCm: 18,
    durationS,
    timeline: [
      { simT: 0, realT: 0 },
      { simT: flushT, realT: flushT },
      { simT: durationS, realT: flushT },
    ],
    events,
    hud: [
      { id: 'stool.bristol', label: 'Bristol type', value: '7', unit: '', kind: 'measured', t0: 2 },
      { id: 'stool.extrusion_speed', label: 'Exit speed', value: liquid.extrusionSpeedCmS.toFixed(0), unit: 'cm/s', kind: 'modeled', t0: 2 },
      { id: 'hud.volume', label: 'Volume', value: '150', unit: 'mL', kind: 'modeled', t0: 2 },
      { id: 'stool.tp_wads', label: 'Paper wads', value: '3', unit: '', kind: 'measured', t0: 4 },
    ],
  })
}

/**
 * Four synthetic scripts: a standing 420 mL void, a seated void plus Bristol 4 log with a
 * second smaller piece, paper and flush, a Bristol 1 pellet session, and a Bristol 7
 * liquid session.
 */
export const FIXTURE_SCRIPTS: FlushScript[] = [standingVoid(), seatedBristol4(), seatedBristol1(), seatedBristol7()]
