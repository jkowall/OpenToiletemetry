/**
 * Hand-written, synthetic fixtures for testing the clay skin without a solver.
 * Geometry, script and snapshots are plausible but invented; no real data.
 *
 * Event indices in CLAY_SCRIPT:
 *   0 caption 0..3   1 urine 3..13   2 stool (Bristol 4 log) 14..20
 *   3 stool (Bristol 1 pellets, 4 pieces) 21..24   4 paper 28   5 flush 33
 */
import type { FlushScript, StoolEvent } from '../../contracts/script.ts'
import { FluidKind, type FluidParticles, type SceneGeometry, type SimSnapshot, type StoolBody } from '../../contracts/sim.ts'

export const CLAY_GEOMETRY: SceneGeometry = {
  bowlOutline: [
    { x: -19, y: 14 },
    { x: -18.5, y: 9 },
    { x: -17, y: 4 },
    { x: -14.5, y: 0 },
    { x: -12, y: -3.5 },
    { x: -9, y: -6.5 },
    { x: -6, y: -9 },
    { x: -3, y: -10.5 },
    { x: 0, y: -11 },
    { x: 3, y: -10.5 },
    { x: 6, y: -9 },
    { x: 8.5, y: -6.5 },
    { x: 10.5, y: -3 },
    { x: 12.5, y: 0 },
    { x: 15, y: 4 },
    { x: 17.5, y: 9 },
    { x: 19, y: 14 },
  ],
  rimY: 14,
  waterHalfWidth: 13.5,
  urineOrigin: { x: -3, y: 18 },
  stoolOrigin: { x: 3, y: 18 },
  bounds: { minX: -30, minY: -26, maxX: 30, maxY: 42 },
}

const logEvent: StoolEvent = {
  kind: 'stool',
  t0: 14,
  t1: 20,
  evacuationIndex: 0,
  bristol: 4,
  bristolAssumed: false,
  sizeAssumed: false,
  preset: 'log',
  diameterCm: 2.8,
  lengthCm: 14,
  volumeMl: 90,
  pieces: 1,
  pieceDensity: [1.05],
  extrusionSpeedCmS: 14 / 6,
}

const pelletEvent: StoolEvent = {
  kind: 'stool',
  t0: 21,
  t1: 24,
  evacuationIndex: 1,
  bristol: 1,
  bristolAssumed: false,
  sizeAssumed: true,
  preset: 'pellets',
  diameterCm: 1.6,
  lengthCm: 6,
  volumeMl: 20,
  pieces: 4,
  pieceDensity: [1.1, 1.1, 1.1, 1.1],
  extrusionSpeedCmS: 2,
}

export const CLAY_DISCLAIMER =
  'Unofficial replay for wellness curiosity. Motion and shapes are modeled, not measured.'

export const CLAY_SCRIPT: FlushScript = {
  version: 1,
  sessionId: 'session-test-clay-0001',
  seed: 123456789,
  posture: 'seated',
  dropHeightCm: 14,
  durationS: 40,
  realDurationS: 400,
  timeline: [
    { simT: 0, realT: 0 },
    { simT: 3, realT: 180 },
    { simT: 26, realT: 203 },
    { simT: 32, realT: 400 },
    { simT: 40, realT: 400 },
  ],
  events: [
    { kind: 'caption', t0: 0, t1: 3, text: 'Waiting quietly, time compressed' },
    {
      kind: 'urine',
      t0: 3,
      t1: 13,
      voidIndex: 0,
      volumeMl: 150,
      curve: [
        { t: 3, q: 0 },
        { t: 5, q: 20 },
        { t: 11, q: 15 },
        { t: 13, q: 0 },
      ],
      envelope: null,
      exitAreaMm2: 25,
      colorHex: '#e9c64a',
      colorMeasured: true,
      flowMeasured: true,
    },
    logEvent,
    pelletEvent,
    { kind: 'paper', t: 28 },
    { kind: 'flush', t: 33 },
  ],
  hud: [
    { id: 'hud.session', label: 'Session length', value: '6:40', unit: '', kind: 'measured' },
    { id: 'urine.volume_ml', label: 'Void volume', value: '150', unit: 'mL', kind: 'measured', t0: 3, t1: 13 },
    { id: 'hud.peak_flow', label: 'Flow curve', value: 'reconstructed', unit: '', kind: 'modeled', t0: 3, t1: 13 },
    { id: 'stool.bristol', label: 'Bristol type', value: '4', unit: '', kind: 'measured', t0: 14, t1: 20 },
    { id: 'stool.length_cm', label: 'Log length', value: '12 to 16', unit: 'cm', kind: 'modeled', t0: 14, t1: 24 },
    { id: 'hud.voids_today', label: 'Voids today', value: '5', unit: '', kind: 'derived', t0: 26 },
  ],
  disclaimer: CLAY_DISCLAIMER,
  demo: false,
}

export const CLAY_DEMO_SCRIPT: FlushScript = { ...CLAY_SCRIPT, demo: true }

// ---------------------------------------------------------------- builders

interface P {
  x: number
  y: number
  vx?: number
  vy?: number
  r?: number
  kind: number
  src: number
}

/**
 * Typed arrays deliberately have spare capacity filled with NaN, so a skin that reads
 * past `count` produces non-finite coordinates and fails the tests.
 */
export function fluid(ps: readonly P[], spare = 8): FluidParticles {
  const cap = ps.length + spare
  const f: FluidParticles = {
    count: ps.length,
    x: new Float32Array(cap).fill(NaN),
    y: new Float32Array(cap).fill(NaN),
    vx: new Float32Array(cap).fill(NaN),
    vy: new Float32Array(cap).fill(NaN),
    r: new Float32Array(cap).fill(NaN),
    kind: new Uint8Array(cap).fill(FluidKind.urine),
    src: new Int16Array(cap).fill(1),
  }
  ps.forEach((p, i) => {
    f.x[i] = p.x
    f.y[i] = p.y
    f.vx[i] = p.vx ?? 0
    f.vy[i] = p.vy ?? 0
    f.r[i] = p.r ?? 0.35
    f.kind[i] = p.kind
    f.src[i] = p.src
  })
  return f
}

export function body(
  id: number,
  eventIndex: number,
  bristol: number,
  segs: readonly { x: number; y: number; r: number }[],
  attached: boolean,
  submerged: number,
): StoolBody {
  const cap = segs.length + 4
  const b: StoolBody = {
    id,
    eventIndex,
    bristol,
    x: new Float32Array(cap).fill(NaN),
    y: new Float32Array(cap).fill(NaN),
    r: new Float32Array(cap).fill(NaN),
    segments: segs.length,
    attached,
    submerged,
  }
  segs.forEach((s, i) => {
    b.x[i] = s.x
    b.y[i] = s.y
    b.r[i] = s.r
  })
  return b
}

function snap(partial: Partial<SimSnapshot> & { t: number }): SimSnapshot {
  return {
    tick: Math.round(partial.t * 120),
    fluid: fluid([]),
    bodies: [],
    paper: [],
    bowl: { waterLevel: 0, tintHex: '#cfeaf2', turbidity: 0, flush: 0 },
    urineRate: 0,
    fx: [],
    ...partial,
  }
}

/** Points along the free-fall arc of a stream leaving (x0, y0) at vx cm/s. */
function streamArc(x0: number, y0: number, vx: number, n: number, src: number): P[] {
  const out: P[] = []
  for (let i = 0; i < n; i++) {
    const s = (i / (n - 1)) * Math.sqrt((2 * y0) / 981)
    out.push({ x: x0 + vx * s, y: y0 - 0.5 * 981 * s * s, vx, vy: -981 * s, r: 0.32 + 0.04 * (i % 3), kind: FluidKind.urine, src })
  }
  return out
}

function logSegments(x0: number, y0: number, dx: number, dy: number, n: number, r: number) {
  return Array.from({ length: n }, (_, i) => ({ x: x0 + dx * i, y: y0 + dy * i, r }))
}

// ---------------------------------------------------------------- moments

/** t = 1: waiting pre-roll; caption active, nothing in the bowl yet. */
export const SNAP_PREROLL = snap({ t: 1 })

/** t = 8: mid-stream with splash at the water. */
export const SNAP_MID_STREAM = snap({
  t: 8,
  fluid: fluid([
    ...streamArc(-3, 18, 22, 36, 1),
    { x: 1.5, y: 0.8, vx: -15, vy: 40, r: 0.25, kind: FluidKind.splash, src: -1 },
    { x: 2.6, y: 1.4, vx: 20, vy: 55, r: 0.22, kind: FluidKind.splash, src: -1 },
    { x: 0.2, y: -0.6, r: 0.3, kind: FluidKind.water, src: -1 },
  ]),
  bowl: { waterLevel: 0.15, tintHex: '#dde9b9', turbidity: 0.05, flush: 0 },
  urineRate: 18.4,
  fx: [{ type: 'stream-hit', x: 1.2, y: 0.1, strength: 0.6 }],
})

/** t = 17: the log is mid-extrusion, still attached at the stool origin. */
export const SNAP_LOG_EXTRUSION = snap({
  t: 17,
  bodies: [body(1, 2, 4, logSegments(3, 10, 0.1, 1.15, 8, 1.4), true, 0)],
  bowl: { waterLevel: 0.3, tintHex: '#dbe7b6', turbidity: 0.08, flush: 0 },
})

/** t = 25: after the plop; log lying in the water, pellets sinking, splash flying. */
export const SNAP_AFTER_PLOP = snap({
  t: 25,
  bodies: [
    body(1, 2, 4, logSegments(-5, -2.5, 1.2, -0.05, 10, 1.4), false, 0.7),
    body(2, 3, 1, [{ x: -8, y: -6.5, r: 0.8 }], false, 1),
    body(3, 3, 1, [{ x: -5.5, y: -8, r: 0.8 }], false, 1),
    body(4, 3, 1, [{ x: -3, y: -9.6, r: 0.8 }], false, 1),
    body(5, 3, 1, [{ x: 4, y: 6, r: 0.8 }], false, 0),
  ],
  fluid: fluid([
    { x: 3.5, y: 2, vx: 30, vy: 80, r: 0.3, kind: FluidKind.splash, src: -1 },
    { x: 5, y: 3.1, vx: 45, vy: 60, r: 0.28, kind: FluidKind.splash, src: -1 },
    { x: 2.2, y: 1.2, vx: -20, vy: 70, r: 0.26, kind: FluidKind.splash, src: -1 },
  ]),
  bowl: { waterLevel: 0.45, tintHex: '#d4e2b0', turbidity: 0.22, flush: 0 },
  fx: [
    { type: 'plop', x: 4, y: 0.4, strength: 0.85 },
    { type: 'splash', x: 4, y: 0.4, strength: 0.5 },
  ],
})

/** t = 36: mid-flush; paper soaked, bodies swirling, water drawn down. */
export const SNAP_FLUSH = snap({
  t: 36,
  bodies: [
    body(1, 2, 4, [
      { x: -2, y: -6, r: 1.4 },
      { x: -0.5, y: -6.8, r: 1.4 },
      { x: 1, y: -7, r: 1.4 },
      { x: 2.5, y: -6.6, r: 1.4 },
      { x: 3.6, y: -5.7, r: 1.4 },
    ], false, 1),
    body(3, 3, 1, [{ x: -1, y: -9.4, r: 0.8 }], false, 1),
  ],
  paper: [{ id: 1, x: 2, y: -1.5, angle: 0.6, soaked: 0.8 }],
  fluid: fluid([
    { x: -6, y: -3, vx: 40, vy: -10, r: 0.4, kind: FluidKind.water, src: -1 },
    { x: 6, y: -4, vx: -40, vy: -20, r: 0.4, kind: FluidKind.water, src: -1 },
  ]),
  bowl: { waterLevel: -2.5, tintHex: '#d8e6c4', turbidity: 0.3, flush: 0.7 },
  fx: [{ type: 'flush-start', x: 0, y: 0, strength: 1 }],
})

/** Every Bristol preset at once, plus out-of-range Bristol values, to exercise each texture path. */
export const SNAP_ALL_PRESETS = snap({
  t: 22.5,
  bodies: [
    body(10, 3, 1, [{ x: -12, y: -2, r: 0.8 }], false, 0.5),
    body(11, 2, 2, logSegments(-10, 4, 1.1, 0.2, 6, 1.3), false, 0),
    body(12, 2, 3, logSegments(-4, 6, 1.1, -0.1, 7, 1.4), false, 0),
    body(13, 2, 4, logSegments(-6, -5, 1.2, 0, 1, 1.4), false, 1),
    body(14, 2, 5, [{ x: 6, y: -4, r: 1.2 }, { x: 8, y: -3.5, r: 1.1 }], false, 1),
    body(15, 2, 6, logSegments(2, 3, 1, 0.4, 3, 1.1), false, 0.2),
    body(16, 2, 7, logSegments(-2, -8, 1.5, 0, 4, 1.2), false, 1),
    body(17, 2, 99, logSegments(-8, -8, 1, 0, 2, 1), false, 1),
    body(18, 2, Number.NaN, logSegments(8, -7, 1, 0, 2, 1), false, 1),
  ],
  paper: [{ id: 2, x: -6, y: 3, angle: -0.3, soaked: 0 }],
  fluid: fluid([
    { x: 0, y: -1, r: 0.4, kind: FluidKind.liquidStool, src: 2 },
    { x: 1, y: -1.2, r: 0.4, kind: FluidKind.liquidStool, src: -1 },
    // bad indices and unknown kinds must not throw or draw garbage
    { x: 2, y: 5, r: 0.3, kind: FluidKind.urine, src: 999 },
    { x: 3, y: 5, r: 0.3, kind: 42, src: 0 },
  ]),
  bowl: { waterLevel: 0.4, tintHex: 'not-a-colour', turbidity: 2, flush: 0 },
})

export const CLAY_MOMENTS: readonly { name: string; snapshot: SimSnapshot }[] = [
  { name: 'pre-roll', snapshot: SNAP_PREROLL },
  { name: 'mid-stream', snapshot: SNAP_MID_STREAM },
  { name: 'log mid-extrusion', snapshot: SNAP_LOG_EXTRUSION },
  { name: 'after plop', snapshot: SNAP_AFTER_PLOP },
  { name: 'during flush', snapshot: SNAP_FLUSH },
  { name: 'all presets', snapshot: SNAP_ALL_PRESETS },
]
