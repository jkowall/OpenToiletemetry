/**
 * CONTRACT: normative helpers shared by every solver, the player and the compiler.
 * These are the single definition of seeding, randomness, the tick/time rule and how a
 * script's events turn into emission. Do not re-implement them.
 */
import type { CurvePoint, FlushScript, ScriptEvent, StoolEvent, UrineEvent } from './script.ts'

/** Fixed solver step, seconds. */
export const SIM_DT = 1 / 120
export const TICKS_PER_SECOND = 120

/** FNV-1a 32-bit over the UTF-8 bytes of a string. Returns a uint32. */
export function fnv1a32(text: string): number {
  const bytes = new TextEncoder().encode(text)
  let h = 0x811c9dc5
  for (const b of bytes) {
    h ^= b
    h = Math.imul(h, 0x01000193)
  }
  return h >>> 0
}

/**
 * mulberry32. THE PRNG for all solvers. State is one uint32, so it is trivially
 * saved, restored and hashed.
 */
export interface Rng {
  /** uniform in [0, 1) */
  next(): number
  /** current internal state (uint32) */
  state(): number
  setState(s: number): void
}

export function makeRng(seed: number): Rng {
  let a = seed >>> 0
  return {
    next() {
      a = (a + 0x6d2b79f5) >>> 0
      let t = a
      t = Math.imul(t ^ (t >>> 15), t | 1)
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296
    },
    state() {
      return a
    },
    setState(s: number) {
      a = s >>> 0
    },
  }
}

/**
 * THE sampling rule. The state "at sim time t" is the state after exactly
 * tickForTime(t) calls to Solver.step() from reset. Playback, seek and export all use
 * this, so the same time always shows the same state.
 */
export function tickForTime(t: number, durationS: number): number {
  const last = totalTicks(durationS)
  const tick = Math.round(t * TICKS_PER_SECOND)
  return tick < 0 ? 0 : tick > last ? last : tick
}

export function totalTicks(durationS: number): number {
  return Math.round(durationS * TICKS_PER_SECOND)
}

/**
 * Frame n at a given fps is the state at tick round(n * 120 / fps), clamped. Frame 0 is tick 0.
 * Computed as (n * 120) / fps, not (n / fps) * 120: the latter rounds the wrong way for
 * some n when 120 / fps ends in .5 (48, 80, 240 fps).
 */
export function tickForFrame(n: number, fps: number, durationS: number): number {
  const last = totalTicks(durationS)
  const tick = Math.round((n * TICKS_PER_SECOND) / fps)
  return tick < 0 ? 0 : tick > last ? last : tick
}

export function frameCount(fps: number, durationS: number): number {
  return Math.floor(durationS * fps) + 1
}

/**
 * Start tick of an event: the step that advances FROM this tick is the first one in
 * which the event is active. Simultaneous events are processed in array order.
 * The start is rounded to the NEAREST tick, so up to half a tick of a urine curve can lie
 * before it: a solver emits integrateCurveRange(curve, -Infinity, startTick * SIM_DT) at
 * the start tick in addition to that tick's own volume, so no volume is lost.
 */
export function startTick(ev: ScriptEvent): number {
  const t = ev.kind === 'paper' || ev.kind === 'flush' ? ev.t : ev.t0
  return Math.round(t * TICKS_PER_SECOND)
}

/** Linear interpolation of a piecewise-linear curve; 0 outside its range. */
export function sampleCurve(curve: readonly CurvePoint[], t: number): number {
  const n = curve.length
  if (n === 0) return 0
  const first = curve[0]!
  const last = curve[n - 1]!
  if (t <= first.t || t >= last.t) return 0
  let lo = 0
  let hi = n - 1
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1
    if (curve[mid]!.t <= t) lo = mid
    else hi = mid
  }
  const a = curve[lo]!
  const b = curve[hi]!
  const span = b.t - a.t
  if (span <= 0) return a.q
  return a.q + ((b.q - a.q) * (t - a.t)) / span
}

/** Urine emission rate in mL/s at sim time t. */
export function urineRateAt(ev: UrineEvent, t: number): number {
  return sampleCurve(ev.curve, t)
}

/**
 * Exit speed in CM/S for a flow in mL/s through an area in mm^2.
 * (mL/s) / mm^2 = 1000 mm/s = 100 cm/s.
 */
export function urineSpeedCmS(qMlS: number, areaMm2: number): number {
  return areaMm2 > 0 ? (100 * qMlS) / areaMm2 : 0
}

/**
 * Exact integral of a piecewise-linear curve over [a, b], in (curve unit) x seconds.
 * The curve is 0 outside its own range, so the bounds are clamped to it.
 */
export function integrateCurveRange(curve: readonly CurvePoint[], a: number, b: number): number {
  const n = curve.length
  if (n < 2 || !(b > a)) return 0
  const lo = Math.max(a, curve[0]!.t)
  const hi = Math.min(b, curve[n - 1]!.t)
  if (!(hi > lo)) return 0
  // first segment whose end is after lo
  let i = 0
  let j = n - 1
  while (j - i > 1) {
    const mid = (i + j) >> 1
    if (curve[mid]!.t <= lo) i = mid
    else j = mid
  }
  let sum = 0
  for (; i < n - 1; i++) {
    const p = curve[i]!
    const q = curve[i + 1]!
    if (p.t >= hi) break
    const span = q.t - p.t
    if (span <= 0) continue
    const x0 = Math.max(lo, p.t)
    const x1 = Math.min(hi, q.t)
    if (x1 <= x0) continue
    const y0 = p.q + ((q.q - p.q) * (x0 - p.t)) / span
    const y1 = p.q + ((q.q - p.q) * (x1 - p.t)) / span
    sum += 0.5 * (y0 + y1) * (x1 - x0)
  }
  return sum
}

/**
 * Volume in mL that a urine event emits during the tick starting at `tick`: the exact
 * integral of the curve over that tick. Summed over all ticks this equals the curve's
 * area, including for voids shorter than a few ticks.
 */
export function urineVolumeInTick(ev: UrineEvent, tick: number): number {
  const t = tick * SIM_DT
  return integrateCurveRange(ev.curve, t, t + SIM_DT)
}

/** Length in cm of a stool event extruded by sim time t (0 before t0, lengthCm after t1). */
export function stoolLengthAt(ev: StoolEvent, t: number): number {
  if (t <= ev.t0) return 0
  if (t >= ev.t1) return ev.lengthCm
  return Math.min(ev.lengthCm, (t - ev.t0) * ev.extrusionSpeedCmS)
}

/**
 * For multi-piece events (pellets): how many pieces have been released by sim time t.
 * Piece k (0-based) is released at t0 + (k / pieces) * (t1 - t0).
 */
export function stoolPiecesReleasedAt(ev: StoolEvent, t: number): number {
  if (t < ev.t0) return 0
  if (t >= ev.t1) return ev.pieces
  const span = ev.t1 - ev.t0
  if (span <= 0) return ev.pieces
  return Math.min(ev.pieces, Math.floor(((t - ev.t0) / span) * ev.pieces) + 1)
}

/** Real elapsed seconds for a sim time, via the script timeline. */
export function realTimeAt(script: FlushScript, simT: number): number {
  const tl = script.timeline
  if (tl.length === 0) return 0
  if (simT <= tl[0]!.simT) return tl[0]!.realT
  for (let i = 1; i < tl.length; i++) {
    const a = tl[i - 1]!
    const b = tl[i]!
    if (simT <= b.simT) {
      const span = b.simT - a.simT
      return span <= 0 ? b.realT : a.realT + ((b.realT - a.realT) * (simT - a.simT)) / span
    }
  }
  return tl[tl.length - 1]!.realT
}
