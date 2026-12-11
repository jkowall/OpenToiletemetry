/**
 * Hand-written, synthetic fixtures for the blueprint skin. The solver is built
 * separately, so these stand in for its output: one script, one scene geometry, and
 * snapshots at the moments that matter visually.
 *
 * Particle and segment arrays are deliberately allocated larger than `count` /
 * `segments` and padded with NaN, so a skin that reads past the valid prefix is caught.
 */
import type { FlushScript, HudItem, ScriptEvent } from '../../contracts/script.ts'
import { FluidKind, type PaperBody, type SceneGeometry, type SimSnapshot, type StoolBody } from '../../contracts/sim.ts'

export const GEOMETRY: SceneGeometry = {
  bowlOutline: [
    { x: -19, y: 18 },
    { x: -18.5, y: 12 },
    { x: -17, y: 7 },
    { x: -14.5, y: 3 },
    { x: -12, y: 0 },
    { x: -10, y: -3 },
    { x: -8, y: -6 },
    { x: -6, y: -9.5 },
    { x: -3.5, y: -12 },
    { x: 0, y: -13 },
    { x: 3.5, y: -12.5 },
    { x: 7, y: -10 },
    { x: 10, y: -6 },
    { x: 12, y: -2 },
    { x: 13.5, y: 1 },
    { x: 15.5, y: 5 },
    { x: 17.5, y: 10 },
    { x: 19, y: 18 },
  ],
  rimY: 18,
  waterHalfWidth: 12.5,
  urineOrigin: { x: 2.5, y: 20 },
  stoolOrigin: { x: -4, y: 21 },
  bounds: { minX: -28, minY: -18, maxX: 28, maxY: 34 },
}

/** Event indices in SCRIPT.events, named for readability in tests. */
export const EV = { caption: 0, urine1: 1, urine2: 2, stool: 3, paper: 4, flush: 5 } as const

const events: ScriptEvent[] = [
  { kind: 'caption', t0: 0, t1: 3, text: 'Waiting, time compressed' },
  {
    kind: 'urine',
    t0: 3,
    t1: 9,
    voidIndex: 0,
    volumeMl: 70,
    curve: [
      { t: 3, q: 0 },
      { t: 4, q: 14 },
      { t: 8, q: 14 },
      { t: 9, q: 0 },
    ],
    envelope: null,
    exitAreaMm2: 12,
    colorHex: '#e8d87a',
    colorMeasured: true,
    flowMeasured: true,
  },
  {
    kind: 'urine',
    t0: 9.5,
    t1: 12.5,
    voidIndex: 1,
    volumeMl: 25,
    curve: [
      { t: 9.5, q: 0 },
      { t: 10, q: 10 },
      { t: 12, q: 10 },
      { t: 12.5, q: 0 },
    ],
    envelope: null,
    exitAreaMm2: 12,
    colorHex: '#c98a2e',
    colorMeasured: false,
    flowMeasured: false,
  },
  {
    kind: 'stool',
    t0: 14,
    t1: 22,
    evacuationIndex: 0,
    bristol: 4,
    bristolAssumed: false,
    sizeAssumed: false,
    preset: 'log',
    diameterCm: 3,
    lengthCm: 16,
    volumeMl: 110,
    pieces: 1,
    pieceDensity: [1.05],
    extrusionSpeedCmS: 2,
  },
  { kind: 'paper', t: 25 },
  { kind: 'flush', t: 28 },
]

/** HUD labels are unique so tests can look them up in the drawn text. */
const hud: HudItem[] = [
  { id: 'hud.void1.volume', label: 'Void volume', value: '70', unit: 'mL', kind: 'measured', t0: 3, t1: 9 },
  { id: 'hud.void1.qavg', label: 'Average flow', value: '11.7', unit: 'mL/s', kind: 'derived', t0: 3, t1: 9 },
  { id: 'hud.void2.volume', label: 'Second void', value: '25', unit: 'mL', kind: 'measured', t0: 9.5, t1: 12.5 },
  { id: 'hud.void2.curve', label: 'Flow curve', value: 'default shape', unit: '', kind: 'modeled', t0: 9.5, t1: 12.5 },
  { id: 'hud.stool.bristol', label: 'Bristol type', value: '4', unit: '{type}', kind: 'measured', t0: 14, t1: 28 },
  { id: 'hud.stool.length', label: 'Stool length', value: '14 to 18', unit: 'cm', kind: 'modeled', t0: 14, t1: 28 },
  { id: 'hud.session.length', label: 'Session length', value: '200', unit: 's', kind: 'measured' },
]

export const SCRIPT: FlushScript = {
  version: 1,
  sessionId: 'synthetic-session-0001',
  seed: 12345,
  posture: 'seated',
  dropHeightCm: 18,
  durationS: 36,
  realDurationS: 200,
  timeline: [
    { simT: 0, realT: 0 },
    { simT: 3, realT: 57 },
    { simT: 12.5, realT: 66.5 },
    { simT: 14, realT: 90 },
    { simT: 22, realT: 98 },
    { simT: 28, realT: 200 },
    { simT: 36, realT: 200 },
  ],
  events,
  hud,
  disclaimer:
    'Wellness visualization of synthetic data. Motion is a modeled reconstruction, not a measurement. Not medical advice.',
  demo: true,
}

/** The same session as personal (non-demo) data. */
export const SCRIPT_PERSONAL: FlushScript = { ...SCRIPT, demo: false }

/** [x, y, vx, vy, r, kind, src] */
type P = [number, number, number, number, number, number, number]

function fluid(particles: readonly P[], spare = 8): SimSnapshot['fluid'] {
  const cap = particles.length + spare
  const f = {
    count: particles.length,
    x: new Float32Array(cap).fill(NaN),
    y: new Float32Array(cap).fill(NaN),
    vx: new Float32Array(cap).fill(NaN),
    vy: new Float32Array(cap).fill(NaN),
    r: new Float32Array(cap).fill(NaN),
    kind: new Uint8Array(cap).fill(255),
    src: new Int16Array(cap).fill(99),
  }
  particles.forEach(([x, y, vx, vy, r, kind, src], i) => {
    f.x[i] = x
    f.y[i] = y
    f.vx[i] = vx
    f.vy[i] = vy
    f.r[i] = r
    f.kind[i] = kind
    f.src[i] = src
  })
  return f
}

/** A row of resting bowl-water particles just under the surface. */
function bowlWater(level: number, phase: number): P[] {
  const out: P[] = []
  for (let i = 0; i < 12; i++) {
    const x = -10 + i * 1.8
    out.push([x, level - 0.4 - 0.3 * Math.sin(i + phase), 0, 0, 0.25, FluidKind.water, -1])
  }
  return out
}

/** Urine particles along a ballistic arc from the origin, as a kinematic solver would place them. */
function streamArc(src: number, vx: number, vy: number, level: number): P[] {
  const { x: ox, y: oy } = GEOMETRY.urineOrigin
  const out: P[] = []
  for (let k = 0; k < 40; k++) {
    const s = k * 0.004
    const y = oy + vy * s - 490.5 * s * s
    if (y < level) break
    out.push([ox + vx * s, y, vx, vy - 981 * s, 0.18, FluidKind.urine, src])
  }
  return out
}

function body(
  id: number,
  eventIndex: number,
  centres: readonly [number, number][],
  r: number,
  attached: boolean,
  submerged: number,
): StoolBody {
  const cap = centres.length + 6
  const b: StoolBody = {
    id,
    eventIndex,
    bristol: 4,
    x: new Float32Array(cap).fill(NaN),
    y: new Float32Array(cap).fill(NaN),
    r: new Float32Array(cap).fill(NaN),
    segments: centres.length,
    attached,
    submerged,
  }
  centres.forEach(([x, y], i) => {
    b.x[i] = x
    b.y[i] = y
    // Slight taper at the ends, like a real extrusion.
    b.r[i] = i === 0 || i === centres.length - 1 ? r * 0.85 : r
  })
  return b
}

function snapshot(partial: Partial<SimSnapshot> & Pick<SimSnapshot, 't'>): SimSnapshot {
  return {
    tick: Math.round(partial.t * 120),
    fluid: fluid([]),
    bodies: [],
    paper: [],
    bowl: { waterLevel: 0, tintHex: '#a8d8ff', turbidity: 0, flush: 0 },
    urineRate: 0,
    fx: [],
    ...partial,
  }
}

/** Pre-roll: caption active, bowl at rest. */
export const IDLE = snapshot({ t: 1.5, fluid: fluid(bowlWater(0, 0)) })

/** Second void mid-stream; first void's urine already mixed in the water. */
export const MID_STREAM = snapshot({
  t: 10.5,
  fluid: fluid([
    ...bowlWater(0.6, 1),
    [-3, 0.2, 0, 0, 0.22, FluidKind.urine, EV.urine1],
    [1, -0.4, 0, 0, 0.22, FluidKind.urine, EV.urine1],
    [4, 0.1, 0, 0, 0.22, FluidKind.urine, EV.urine1],
    ...streamArc(EV.urine2, 18, -75, 0.6),
  ]),
  bowl: { waterLevel: 0.6, tintHex: '#d8e4a0', turbidity: 0.1, flush: 0 },
  urineRate: 10,
  fx: [{ type: 'stream-hit', x: 4.8, y: 0.6, strength: 0.4 }],
})

/** Log 8 cm out of 16, still attached at the origin and hanging toward the water. */
export const LOG_EXTRUDING = snapshot({
  t: 18,
  fluid: fluid(bowlWater(0.9, 2)),
  bodies: [
    body(
      0,
      EV.stool,
      // Head (first out) lowest, tail at the origin; a gentle curve as it sags.
      Array.from({ length: 8 }, (_, i): [number, number] => [-4 + 0.04 * (7 - i) ** 2, 21 - 1.1 * (8 - i)]),
      1.5,
      true,
      0,
    ),
  ],
  bowl: { waterLevel: 0.9, tintHex: '#dfe6b0', turbidity: 0.15, flush: 0 },
})

/** Just after the plop: detached log lying in the water, splash in the air. */
export const AFTER_PLOP = snapshot({
  t: 22.5,
  fluid: fluid([
    ...bowlWater(1.1, 3),
    [-6, 3, -40, 60, 0.3, FluidKind.splash, -1],
    [-3, 3.6, 30, 70, 0.3, FluidKind.splash, -1],
    [-4.5, 4.2, 5, 80, 0.25, FluidKind.splash, -1],
  ]),
  bodies: [
    body(
      0,
      EV.stool,
      Array.from({ length: 14 }, (_, i): [number, number] => [-9 + i * 1.1, -1.5 - 0.6 * Math.sin(i / 4)]),
      1.5,
      false,
      0.8,
    ),
  ],
  bowl: { waterLevel: 1.1, tintHex: '#d9dca4', turbidity: 0.25, flush: 0 },
  fx: [{ type: 'plop', x: -4, y: 1.1, strength: 0.9 }],
})

const PAPER_SOAKED: PaperBody[] = [{ id: 0, x: 4, y: -3.6, angle: 0.4, soaked: 0.9 }]

/** Mid-flush: water dropping, contents swirling, paper soaked. */
export const DURING_FLUSH = snapshot({
  t: 31,
  fluid: fluid(
    Array.from({ length: 30 }, (_, i): P => {
      const a = i * 0.7
      return [Math.cos(a) * (3 + i * 0.25), -6 + Math.sin(a) * 2, -Math.sin(a) * 40, Math.cos(a) * 15, 0.25, FluidKind.water, -1]
    }),
  ),
  bodies: [
    body(
      0,
      EV.stool,
      Array.from({ length: 14 }, (_, i): [number, number] => [-2 + 6 * Math.cos(i / 4), -7 + 3 * Math.sin(i / 4)]),
      1.5,
      false,
      1,
    ),
  ],
  paper: PAPER_SOAKED,
  bowl: { waterLevel: -3, tintHex: '#c9c48a', turbidity: 0.45, flush: 0.6 },
  fx: [{ type: 'flush-start', x: 0, y: 18, strength: 1 }],
})

export const MOMENTS = {
  idle: IDLE,
  midStream: MID_STREAM,
  logExtruding: LOG_EXTRUDING,
  afterPlop: AFTER_PLOP,
  duringFlush: DURING_FLUSH,
} as const
