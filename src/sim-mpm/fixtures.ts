/**
 * Hand-written synthetic flush scripts for the MPM solver's tests and benchmark. They
 * follow the invariants in contracts/script.ts (checked in fixtures.test.ts). Every
 * value is synthetic; nothing here comes from a device.
 */
import { fnv1a32, urineSpeedCmS } from '../contracts/emission.ts'
import {
  BRISTOL_PRESET,
  DEFAULT_URINE_HEX,
  STOOL_DENSITY,
  STOOL_DIAMETER_CM,
  exitAreaMm2,
} from '../contracts/models.ts'
import type {
  CurvePoint,
  FlushScript,
  HudItem,
  Posture,
  ScriptEvent,
  StoolEvent,
  UrineEvent,
} from '../contracts/script.ts'

export const FIXTURE_DISCLAIMER =
  'Unofficial replay of synthetic demo data. Modeled values are estimates, not measurements. General wellness curiosity only.'

const FIXTURE_BODY_MASS_KG = 80
/** Synthetic tail after the flush, seconds. */
const OUTRO_S = 7

/**
 * Relative flow against relative time: a quick rise to a peak at 30% of the flow time
 * and a slower tail. Hand-placed knots, scaled per event so the trapezoid integral
 * equals the volume exactly.
 */
const FLOW_SHAPE: readonly (readonly [number, number])[] = [
  [0, 0],
  [0.08, 0.45],
  [0.18, 0.86],
  [0.3, 1],
  [0.45, 0.93],
  [0.62, 0.74],
  [0.8, 0.45],
  [0.93, 0.18],
  [1, 0],
]

export function fixtureUrineEvent(opts: {
  t0: number
  volumeMl: number
  qAvg: number
  voidIndex?: number
  colorHex?: string
}): UrineEvent {
  // flow time T = V / Qavg, as the script contract prescribes
  const flowTime = opts.volumeMl / opts.qAvg
  const t1 = opts.t0 + flowTime
  let integral = 0
  for (let k = 1; k < FLOW_SHAPE.length; k++) {
    const a = FLOW_SHAPE[k - 1]!
    const b = FLOW_SHAPE[k]!
    integral += 0.5 * (a[1] + b[1]) * (b[0] - a[0]) * flowTime
  }
  const scale = opts.volumeMl / integral
  const curve: CurvePoint[] = FLOW_SHAPE.map(([u, q], k) => ({
    t: k === FLOW_SHAPE.length - 1 ? t1 : opts.t0 + u * flowTime,
    q: q * scale,
  }))
  return {
    kind: 'urine',
    t0: opts.t0,
    t1,
    voidIndex: opts.voidIndex ?? 0,
    volumeMl: opts.volumeMl,
    curve,
    envelope: null,
    exitAreaMm2: exitAreaMm2(FIXTURE_BODY_MASS_KG),
    colorHex: opts.colorHex ?? DEFAULT_URINE_HEX,
    colorMeasured: opts.colorHex !== undefined,
    flowMeasured: true,
  }
}

export function fixtureStoolEvent(opts: {
  t0: number
  bristol: number
  lengthCm: number
  speedCmS: number
  diameterClass?: 'small' | 'medium' | 'large'
  evacuationIndex?: number
  pieces?: number
  densities?: number[]
}): StoolEvent {
  const diameterCm = STOOL_DIAMETER_CM[opts.diameterClass ?? 'medium'].mid
  const pieces = opts.pieces ?? 1
  return {
    kind: 'stool',
    t0: opts.t0,
    t1: opts.t0 + opts.lengthCm / opts.speedCmS,
    evacuationIndex: opts.evacuationIndex ?? 0,
    bristol: opts.bristol,
    bristolAssumed: false,
    sizeAssumed: false,
    preset: BRISTOL_PRESET[opts.bristol] ?? 'log',
    diameterCm,
    lengthCm: opts.lengthCm,
    volumeMl: Math.round(Math.PI * (diameterCm / 2) ** 2 * opts.lengthCm),
    pieces,
    pieceDensity: opts.densities ?? Array.from({ length: pieces }, () => STOOL_DENSITY.sinking),
    extrusionSpeedCmS: opts.speedCmS,
  }
}

function urineHud(ev: UrineEvent): HudItem[] {
  const flowTime = ev.t1 - ev.t0
  const peak = ev.curve.reduce((m, p) => Math.max(m, p.q), 0)
  return [
    { id: 'urine.volume', label: 'Void volume', value: String(ev.volumeMl), unit: 'mL', kind: 'measured', t0: ev.t0 },
    { id: 'urine.flow.avg', label: 'Average flow', value: (ev.volumeMl / flowTime).toFixed(1), unit: 'mL/s', kind: 'measured', t0: ev.t0 },
    { id: 'urine.flow.max', label: 'Peak flow', value: peak.toFixed(1), unit: 'mL/s', kind: 'measured', t0: ev.t0 },
    {
      id: 'urine.exit_velocity.peak',
      label: 'Exit speed (peak)',
      value: (urineSpeedCmS(peak, ev.exitAreaMm2) / 100).toFixed(2),
      unit: 'm/s',
      kind: 'modeled',
      t0: ev.t0,
    },
    { id: 'hud.flow_curve', label: 'Flow curve', value: 'reconstructed', unit: '', kind: 'modeled', t0: ev.t0, t1: ev.t1 },
  ]
}

function stoolHud(ev: StoolEvent): HudItem[] {
  return [
    { id: 'stool.bristol', label: 'Bristol type', value: String(ev.bristol), unit: '', kind: 'measured', t0: ev.t0 },
    { id: 'stool.length', label: 'Length', value: ev.lengthCm.toFixed(0), unit: 'cm', kind: 'modeled', t0: ev.t0 },
    { id: 'stool.extrusion_speed', label: 'Extrusion speed', value: ev.extrusionSpeedCmS.toFixed(1), unit: 'cm/s', kind: 'modeled', t0: ev.t0, t1: ev.t1 },
  ]
}

/**
 * Assemble a script from physical events. Everything up to the flush plays at real
 * speed (timeline slope 1); the flush and the outro are the synthetic tail, during
 * which real time is held.
 */
export function fixtureScript(opts: {
  sessionId: string
  posture: Posture
  dropHeightCm?: number
  events: ScriptEvent[]
  flushT: number
  hud?: HudItem[]
}): FlushScript {
  const durationS = opts.flushT + OUTRO_S
  const hud: HudItem[] = [
    { id: 'session.duration', label: 'Session', value: String(opts.flushT), unit: 's', kind: 'measured' },
  ]
  for (const ev of opts.events) {
    if (ev.kind === 'urine') hud.push(...urineHud(ev))
    else if (ev.kind === 'stool') hud.push(...stoolHud(ev))
  }
  return {
    version: 1,
    sessionId: opts.sessionId,
    seed: fnv1a32(opts.sessionId),
    posture: opts.posture,
    dropHeightCm: opts.dropHeightCm ?? 15,
    durationS,
    realDurationS: opts.flushT,
    timeline: [
      { simT: 0, realT: 0 },
      { simT: opts.flushT, realT: opts.flushT },
      { simT: durationS, realT: opts.flushT },
    ],
    events: [...opts.events, { kind: 'flush', t: opts.flushT }],
    hud: [...hud, ...(opts.hud ?? [])],
    disclaimer: FIXTURE_DISCLAIMER,
    demo: true,
  }
}

/** Standing void: a stream falling from above the rim into the pool, then a flush. */
function standingVoid(): FlushScript {
  return fixtureScript({
    sessionId: 'mpm-fixture-standing-void',
    posture: 'standing',
    events: [fixtureUrineEvent({ t0: 1, volumeMl: 160, qAvg: 16 })],
    flushT: 12.5,
  })
}

/** Seated: a short void, then one Bristol 4 log that sinks, two wads of paper, a flush. */
function seatedLog(): FlushScript {
  const urine = fixtureUrineEvent({ t0: 1, volumeMl: 100, qAvg: 12.5, colorHex: '#efd56a' })
  const log = fixtureStoolEvent({ t0: 10, bristol: 4, lengthCm: 14, speedCmS: 2 })
  return fixtureScript({
    sessionId: 'mpm-fixture-seated-log',
    posture: 'seated',
    events: [urine, log, { kind: 'paper', t: 20 }, { kind: 'paper', t: 21.2 }],
    flushT: 23,
    hud: [{ id: 'stool.tp_wads', label: 'Paper wads', value: '2', unit: '', kind: 'measured', t0: 20 }],
  })
}

/** Seated: four Bristol 1 pellets, alternating sinking and floating, then a flush. */
function seatedPellets(): FlushScript {
  const pellets = fixtureStoolEvent({
    t0: 1,
    bristol: 1,
    lengthCm: 8,
    speedCmS: 1,
    diameterClass: 'small',
    pieces: 4,
    densities: [STOOL_DENSITY.sinking, STOOL_DENSITY.floating, STOOL_DENSITY.sinking, STOOL_DENSITY.floating],
  })
  return fixtureScript({
    sessionId: 'mpm-fixture-seated-pellets',
    posture: 'seated',
    events: [pellets],
    flushT: 13,
  })
}

/**
 * The fixture set: a urine stream into the pool, an elastoplastic log that sinks, and
 * stiff pellets of mixed buoyancy.
 */
export const FIXTURE_SCRIPTS: readonly FlushScript[] = [standingVoid(), seatedLog(), seatedPellets()]
