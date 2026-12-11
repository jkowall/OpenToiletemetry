/**
 * Pure, deterministic audio synthesis for the replay (no Web Audio, no clock, no I/O).
 *
 * Everything is synthesised from the sim's effects and the urine emission rate:
 *  - a soft trickle whose loudness and brightness follow the emission rate (mL/s),
 *  - rounded "plop" bubbles scaled by strength,
 *  - light splashes and stream hits,
 *  - a paper rustle,
 *  - a flush whoosh (flush-start .. flush-end) with a gurgle after flush-end.
 *
 * Noise comes only from makeRng(seed), so the same input gives the same samples.
 */
import { TICKS_PER_SECOND, makeRng } from '../contracts/emission.ts'
import type { Rng } from '../contracts/emission.ts'
import type { FlushScript } from '../contracts/script.ts'
import type { TickFx } from '../contracts/sim.ts'
import { FLUSH_S, flushWindowTicks } from '../script/index.ts'

/**
 * TIME. Every tick in the input is a POST-step tick (TickFx.tick, contract sim.ts): the
 * tick of the first state in which the effect is visible. Tick k sounds at exactly
 * k / 120 s, the moment the frame showing that state is on screen, so picture and sound
 * agree to the sample. The same rule applies to the urine rate points.
 */
export interface AudioTrackInput {
  fx: TickFx[]
  urineRate: { tick: number; rate: number }[]
  durationS: number
  /** default 44100 */
  sampleRate?: number
  seed: number
  /**
   * Length of the script's flush in seconds (scriptFlushS(script)). Used only when a
   * flush-start has no matching flush-end (an export window that cuts the flush off).
   * Omitted: DEFAULT_FLUSH_S, the compiled tail.
   */
  flushS?: number
}

export const DEFAULT_SAMPLE_RATE = 44100
/** Output never exceeds this absolute value. */
export const PEAK_CEILING = 0.9
/** Flow (mL/s) at which the trickle reaches full level and full brightness. */
export const TRICKLE_FULL_RATE = 25
/**
 * Whoosh length when a flush-start has no matching flush-end and the input does not
 * give the script's own flush length: the compiled flush tail (FLUSH_S, src/script).
 */
export const DEFAULT_FLUSH_S = FLUSH_S

/**
 * The flush length of a script in seconds, read the way every solver reads it
 * (flushWindowTicks), so the audio fallback never disagrees with the picture.
 */
export function scriptFlushS(script: Pick<FlushScript, 'durationS' | 'events'>): number {
  return flushWindowTicks(script).lengthTicks / TICKS_PER_SECOND
}
const FADE_S = 0.01
const TWO_PI = Math.PI * 2

function finiteOr(v: number, fallback: number): number {
  return Number.isFinite(v) ? v : fallback
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : finiteOr(v, 0)
}

/** Gaussian-ish noise in [-1, 1] (sum of two uniforms keeps it cheap and soft). */
function noise(rng: Rng): number {
  return rng.next() + rng.next() - 1
}

/** Add `value` at sample i if it is inside the buffer. */
function add(out: Float32Array, i: number, value: number): void {
  if (i >= 0 && i < out.length) out[i] = (out[i] ?? 0) + value
}

/** Time constant of the trickle level smoother; turns rate steps and stream start/stop into short ramps. */
const TRICKLE_SMOOTH_S = 0.006
/** How long the smoothed trickle is allowed to ring out after the last rate point. */
const TRICKLE_TAIL_S = 0.06

/** Trickle: band-limited noise, level and cutoff steered by the emission rate, plus drip bubbles. */
function renderTrickle(
  out: Float32Array,
  rate: readonly { tick: number; rate: number }[],
  sr: number,
  rng: Rng,
): void {
  const pts = rate
    .filter((p) => p != null && Number.isFinite(p.tick) && Number.isFinite(p.rate))
    .map((p) => ({ t: p.tick / TICKS_PER_SECOND, q: Math.max(0, p.rate) }))
    .sort((a, b) => a.t - b.t)
  if (pts.length === 0) return

  let lo = 0 // low-pass state (cutoff follows rate)
  let dc = 0 // slow low-pass used to remove the low rumble
  let norm = 0 // smoothed, normalised flow: steps in the rate never become steps in the output
  let seg = 0
  let dropletLeft = 0
  let dropletFreq = 0
  let dropletAmp = 0
  let dropletPhase = 0
  const smooth = 1 - Math.exp(-1 / (TRICKLE_SMOOTH_S * sr))
  const first = pts[0]!.t
  const last = pts[pts.length - 1]!.t
  const start = Math.max(0, Math.floor(first * sr))
  const end = Math.min(out.length, Math.ceil((last + TRICKLE_TAIL_S) * sr))

  for (let i = start; i < end; i++) {
    const t = i / sr
    while (seg < pts.length - 2 && pts[seg + 1]!.t <= t) seg++
    const a = pts[seg]!
    const b = pts[Math.min(seg + 1, pts.length - 1)]!
    const span = b.t - a.t
    // zero outside the rate curve, linear inside it
    const q =
      t < a.t || t > last ? 0 : span > 0 ? a.q + (b.q - a.q) * Math.min(1, Math.max(0, (t - a.t) / span)) : a.q
    norm += smooth * (clamp01(q / TRICKLE_FULL_RATE) - norm)
    if (q <= 0 && norm < 1e-5) {
      norm = 0
      lo *= 0.99
      dropletLeft = 0
      continue
    }
    const level = 0.22 * Math.pow(norm, 0.6)
    const alpha = 0.06 + 0.5 * norm // brighter with flow
    lo += alpha * (noise(rng) - lo)
    dc += 0.004 * (lo - dc)
    let s = (lo - dc) * level * 3

    // sparse high drip "blips" that thin out as the stream becomes continuous
    if (dropletLeft <= 0) {
      if (rng.next() < (0.0006 + 0.0012 * (1 - norm)) * (44100 / sr)) {
        dropletLeft = Math.floor(0.012 * sr)
        dropletFreq = 900 + rng.next() * 1400
        dropletAmp = 0.5
        dropletPhase = 0
      }
    } else {
      const env = dropletLeft / (0.012 * sr)
      // amplitude follows the live level so a blip fades with the stream instead of being cut
      s += Math.sin(dropletPhase) * dropletAmp * level * env * env
      dropletPhase += (TWO_PI * dropletFreq) / sr
      dropletLeft--
    }
    add(out, i, s)
  }
}

/** Linear release over the last few ms of a one-shot so it never ends on a step. */
function taper(k: number, len: number, sr: number): number {
  return Math.min(1, (len - k) / (0.005 * sr))
}

/** Rounded bubble: a sine that glides upward while decaying, like a bloop. Heavier = lower and longer. */
function renderBloop(
  out: Float32Array,
  at: number,
  sr: number,
  strength: number,
  amp: number,
  pitchHz: number,
  rng: Rng,
): void {
  const s = clamp01(strength)
  const f0 = pitchHz * (1.15 - 0.45 * s)
  const len = Math.floor((0.09 + 0.16 * s) * sr)
  const decay = len / 4.5
  const gain = amp * (0.25 + 0.75 * s)
  let phase = 0
  for (let k = 0; k < len; k++) {
    const x = k / len
    const f = f0 * (1 + 0.9 * x * (1 - x) + 0.5 * x)
    const attack = Math.min(1, k / (0.004 * sr))
    phase += (TWO_PI * f) / sr
    add(out, at + k, Math.sin(phase) * Math.exp(-k / decay) * attack * taper(k, len, sr) * gain)
  }
  // soft thump of water closing over
  const thump = Math.floor(0.03 * sr)
  let lp = 0
  for (let k = 0; k < thump; k++) {
    lp += 0.08 * (noise(rng) - lp)
    add(out, at + k, lp * (1 - k / thump) * gain * 0.9)
  }
}

/** Light splash: a short band-limited noise burst with a quick decay. */
function renderSplash(
  out: Float32Array,
  at: number,
  sr: number,
  strength: number,
  amp: number,
  lenS: number,
  rng: Rng,
): void {
  const s = clamp01(strength)
  const len = Math.floor(lenS * (0.6 + 0.8 * s) * sr)
  const gain = amp * (0.2 + 0.8 * s)
  let a = 0
  let b = 0
  for (let k = 0; k < len; k++) {
    const n = noise(rng)
    a += 0.35 * (n - a)
    b += 0.04 * (a - b)
    const band = a - b
    const env = Math.exp((-5 * k) / len) * Math.min(1, k / (0.002 * sr)) * taper(k, len, sr)
    add(out, at + k, band * env * gain)
  }
}

/** Paper rustle: crackly high-passed noise with random amplitude flutter. */
function renderPaper(out: Float32Array, at: number, sr: number, strength: number, rng: Rng): void {
  const len = Math.floor(0.35 * sr)
  const gain = 0.16 * (0.5 + 0.5 * clamp01(strength))
  let prev = 0
  let flutter = 0
  let target = 0
  const step = Math.floor(0.012 * sr)
  for (let k = 0; k < len; k++) {
    if (k % step === 0) target = rng.next() < 0.6 ? rng.next() : 0.05
    flutter += 0.02 * (target - flutter)
    const n = noise(rng)
    const hp = n - prev
    prev = n
    const env = Math.sin((Math.PI * k) / len)
    add(out, at + k, hp * 0.5 * flutter * env * gain)
  }
}

/** Whoosh: swept band-pass noise (state variable filter) over [startI, endI), then a short tail. */
function renderWhoosh(
  out: Float32Array,
  startI: number,
  endI: number,
  sr: number,
  strength: number,
  rng: Rng,
): void {
  const dur = Math.max(1, endI - startI)
  const tail = Math.floor(0.7 * sr)
  const attack = Math.max(1, Math.min(dur * 0.35, 0.9 * sr))
  const gain = 0.38 * (0.6 + 0.4 * clamp01(strength))
  // only the part that lands inside the buffer is synthesised, so junk ticks cannot stall the render
  const kFrom = Math.max(0, -startI)
  const kTo = Math.min(dur + tail, out.length - startI)
  let low = 0
  let band = 0
  let envAtEnd = 0
  for (let k = kFrom; k < kTo; k++) {
    const x = Math.min(1, k / dur)
    // centre frequency sweeps up as the water accelerates, then falls as the bowl drains
    const centre = 350 + 1100 * Math.sin(Math.PI * Math.min(1, x * 0.9)) + 150 * x
    const f = 2 * Math.sin((Math.PI * Math.min(centre, sr / 6)) / sr)
    const n = noise(rng)
    low += f * band
    const high = n - low - 0.55 * band
    band += f * high
    let env: number
    if (k < dur) {
      env = Math.min(1, k / attack) * (0.75 + 0.25 * Math.sin(Math.PI * x))
      envAtEnd = env
    } else {
      // continue from wherever the body ended (a very short flush may not have reached full level)
      env = envAtEnd * Math.exp((-3 * (k - dur)) / tail) * taper(k - dur, tail, sr)
    }
    // the filter output is narrow-band, so lift it back up
    add(out, startI + k, band * env * gain * 1.6)
  }
}

/** Gurgle: a few descending, wobbling bloops as the last water leaves, then a slurp. */
function renderGurgle(out: Float32Array, at: number, sr: number, rng: Rng): void {
  let t = 0
  for (let n = 0; n < 7; n++) {
    const strength = 0.55 - n * 0.06
    renderBloop(out, at + Math.floor(t * sr), sr, strength, 0.4 * (1 - n * 0.1), 150 + rng.next() * 110 - n * 8, rng)
    t += 0.07 + n * 0.035 + rng.next() * 0.03
  }
  // final slurp: a quick falling noise burst
  renderSplash(out, at + Math.floor((t + 0.05) * sr), sr, 0.3, 0.22, 0.25, rng)
}

function applyFades(out: Float32Array, sr: number): void {
  const n = Math.min(Math.floor(FADE_S * sr), Math.floor(out.length / 2))
  for (let i = 0; i < n; i++) {
    const g = i / n
    out[i] = (out[i] ?? 0) * g
    const j = out.length - 1 - i
    out[j] = (out[j] ?? 0) * g
  }
}

/** Scale down (never up) so the largest sample is at most PEAK_CEILING, then clamp for safety. */
function limit(out: Float32Array): void {
  let peak = 0
  for (let i = 0; i < out.length; i++) {
    const v = out[i] ?? 0
    if (!Number.isFinite(v)) out[i] = 0
    else if (Math.abs(v) > peak) peak = Math.abs(v)
  }
  const scale = peak > PEAK_CEILING ? PEAK_CEILING / peak : 1
  for (let i = 0; i < out.length; i++) {
    const v = (out[i] ?? 0) * scale
    out[i] = v > PEAK_CEILING ? PEAK_CEILING : v < -PEAK_CEILING ? -PEAK_CEILING : v
  }
}

/**
 * Render the whole replay soundtrack as mono Float32 samples in [-0.9, 0.9].
 * Length is exactly round(durationS * sampleRate). Deterministic for a given input.
 * A missing or non-finite sampleRate means 44100 Hz; rates below 8000 Hz are raised to
 * 8000 Hz, since the filters are tuned for audio rates, and the length follows that rate.
 * Levels are only ever scaled down to the ceiling, never up, so relative loudness
 * between renders is meaningful.
 */
export function renderAudioTrack(input: AudioTrackInput): Float32Array {
  const sr = Math.max(8000, Math.round(finiteOr(input.sampleRate ?? DEFAULT_SAMPLE_RATE, DEFAULT_SAMPLE_RATE)))
  const length = Math.max(0, Math.round(finiteOr(input.durationS, 0) * sr))
  const out = new Float32Array(length)
  if (length === 0) return out
  const rng = makeRng(input.seed)

  renderTrickle(out, Array.isArray(input.urineRate) ? input.urineRate : [], sr, rng)

  const fx = (Array.isArray(input.fx) ? input.fx : [])
    .filter((f) => f != null && Number.isFinite(f.tick))
    .map((f, order) => ({ f, order }))
    .sort((a, b) => a.f.tick - b.f.tick || a.order - b.order)
    .map((e) => e.f)

  const sampleOf = (tick: number): number => Math.round((tick / TICKS_PER_SECOND) * sr)
  let lastHit = -Infinity
  let openFlush: { at: number; strength: number } | null = null

  for (const e of fx) {
    const at = sampleOf(e.tick)
    switch (e.type) {
      case 'plop':
        renderBloop(out, at, sr, e.strength, 0.5, 210, rng)
        break
      case 'splash':
        renderSplash(out, at, sr, e.strength, 0.28, 0.12, rng)
        break
      case 'stream-hit':
        // can fire on many consecutive ticks; keep it a faint patter, at most one per 45 ms
        if (at - lastHit >= 0.045 * sr) {
          lastHit = at
          renderSplash(out, at, sr, e.strength * 0.5, 0.08, 0.04, rng)
        }
        break
      case 'paper-drop':
        renderPaper(out, at, sr, e.strength, rng)
        break
      case 'flush-start':
        if (openFlush) renderWhoosh(out, openFlush.at, at, sr, openFlush.strength, rng)
        openFlush = { at, strength: e.strength }
        break
      case 'flush-end':
        if (openFlush) {
          renderWhoosh(out, openFlush.at, at, sr, openFlush.strength, rng)
          openFlush = null
        }
        renderGurgle(out, at, sr, rng)
        break
      default:
        break // unknown effect types are ignored
    }
  }
  if (openFlush) {
    const flushS =
      typeof input.flushS === 'number' && Number.isFinite(input.flushS) && input.flushS > 0
        ? input.flushS
        : DEFAULT_FLUSH_S
    renderWhoosh(out, openFlush.at, openFlush.at + Math.floor(flushS * sr), sr, openFlush.strength, rng)
  }

  limit(out)
  applyFades(out, sr)
  return out
}
