/**
 * Audio track for video exports: turns the script's urine emission and the solver's fx
 * list into an AudioTrackInput for src/audio, for exactly the exported time window.
 */
import { SIM_DT, TICKS_PER_SECOND, tickForFrame, urineRateAt } from '../contracts/emission.ts'
import type { FlushScript, UrineEvent } from '../contracts/script.ts'
import type { TickFx } from '../contracts/sim.ts'
import { renderAudioTrack, scriptFlushS } from '../audio/index.ts'
import type { AudioTrackInput } from '../audio/index.ts'

/** Both AAC and Opus encoders accept 48 kHz. */
export const EXPORT_SAMPLE_RATE = 48000

/**
 * Urine rate (mL/s, summed over events) at every tick where any urine event is active,
 * plus one zero tick either side so the trickle ramps down. Ticks are relative to
 * `startTick` and limited to [0, spanTicks].
 */
export function urineRatePoints(
  script: Pick<FlushScript, 'events'>,
  startTick: number,
  spanTicks: number,
): { tick: number; rate: number }[] {
  const urine = script.events.filter((e): e is UrineEvent => e.kind === 'urine')
  const byTick = new Map<number, number>()
  for (const ev of urine) {
    const from = Math.max(startTick, Math.floor(ev.t0 * TICKS_PER_SECOND) - 1)
    const to = Math.min(startTick + spanTicks, Math.ceil(ev.t1 * TICKS_PER_SECOND) + 1)
    for (let tick = from; tick <= to; tick++) byTick.set(tick, 0)
  }
  for (const [tick] of byTick) {
    let q = 0
    for (const ev of urine) q += urineRateAt(ev, tick * SIM_DT)
    byTick.set(tick, q)
  }
  return [...byTick.entries()].sort((a, b) => a[0] - b[0]).map(([tick, rate]) => ({ tick: tick - startTick, rate }))
}

/**
 * Sim ticks covered by an export window. The start is the tick that frame `first` shows,
 * computed with the contract's tickForFrame (n * 120 / fps, the exact rule the Player
 * uses), so the audio starts on the same tick as the first video frame at every fps,
 * including 48, 80 and 240 fps where (n / fps) * 120 rounds the other way. `durationS`
 * (the script length) clamps the start like the Player does; omitted, nothing is clamped.
 */
export function audioWindowTicks(
  window: { first: number; frames: number; fps: number },
  durationS: number = Number.POSITIVE_INFINITY,
): { startTick: number; spanTicks: number } {
  const startTick = tickForFrame(window.first, window.fps, durationS)
  // Ticks spanned by frames/fps seconds of audio, again in the n * 120 / fps form.
  const spanTicks = Math.ceil((window.frames * TICKS_PER_SECOND) / window.fps)
  return { startTick, spanTicks }
}

/**
 * AudioTrackInput for the window starting at frame `first` and lasting `frames` frames at
 * `fps`. Audio time 0 is the moment frame `first` is shown, and a tick k of the input
 * sits at (k / 120) s, so video frame i (shown at i / fps) and the audio for the tick it
 * draws are never more than one tick (8.3 ms) apart. When the script carries its length,
 * `flushS` is the script's own flush length (scriptFlushS, read like the solvers read it),
 * so a window that cuts the flush off still whooshes for as long as the picture flushes.
 */
export function buildAudioInput(
  script: Pick<FlushScript, 'events' | 'seed'> & Partial<Pick<FlushScript, 'durationS'>>,
  fx: readonly TickFx[],
  window: { first: number; frames: number; fps: number },
  sampleRate: number = EXPORT_SAMPLE_RATE,
): AudioTrackInput {
  const durationS = window.frames / window.fps
  const { startTick, spanTicks } = audioWindowTicks(window, script.durationS)
  const shifted: TickFx[] = []
  for (const f of fx) {
    if (f.tick >= startTick && f.tick <= startTick + spanTicks) shifted.push({ ...f, tick: f.tick - startTick })
  }
  const input: AudioTrackInput = {
    fx: shifted,
    urineRate: urineRatePoints(script, startTick, spanTicks),
    durationS,
    sampleRate,
    seed: script.seed,
  }
  if (typeof script.durationS === 'number' && Number.isFinite(script.durationS)) {
    input.flushS = scriptFlushS({ durationS: script.durationS, events: script.events })
  }
  return input
}

/** Mono Float32 samples for the window. May throw; the caller falls back to a silent export. */
export function renderExportAudio(
  script: Pick<FlushScript, 'events' | 'seed'> & Partial<Pick<FlushScript, 'durationS'>>,
  fx: readonly TickFx[],
  window: { first: number; frames: number; fps: number },
  sampleRate: number = EXPORT_SAMPLE_RATE,
): Float32Array {
  return renderAudioTrack(buildAudioInput(script, fx, window, sampleRate))
}
