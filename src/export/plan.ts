/**
 * Pure planning helpers for replay export: which frames, which tick each lands on,
 * file names and MIME types. No DOM, no clock.
 */
import { TICKS_PER_SECOND, frameCount, tickForFrame, totalTicks } from '../contracts/emission.ts'
import type { ExportFormat } from '../contracts/export.ts'
import type { FlushScript } from '../contracts/script.ts'

export interface FramePlan {
  /** number of frames to render (always at least 1) */
  frames: number
  /** index of the first frame, as passed to Player.renderFrame(n, fps) */
  first: number
  /** index of the last frame, inclusive */
  last: number
}

/** Tolerance for "this time is exactly on a frame boundary" (floating point noise only). */
const EPS = 1e-9

/**
 * Frames to render for `script` at `fps`, optionally limited to a sim-time range.
 *
 * - Whole script: frames 0..frameCount-1 (emission.ts). When durationS * fps is not an
 *   integer the last frame of that rule falls short of the final tick, so one more frame
 *   is appended; tickForFrame clamps it to the final tick and the export ends on the
 *   settled final state.
 * - Range: frame n is included when n / fps lies inside [t0, t1], so a range that does not
 *   align to frame boundaries starts at the first frame at or after t0 and ends at the
 *   last frame at or before t1. A range that holds no frame (zero length, reversed, or
 *   between two frames) yields the single frame nearest its middle.
 * - A range that reaches the end of the script also takes the appended final frame.
 * - The range is clamped to [0, durationS]. fps is clamped to at least 1.
 */
export function planFrames(
  script: Pick<FlushScript, 'durationS'>,
  fps: number,
  range?: { t0: number; t1: number },
): FramePlan {
  const rate = Number.isFinite(fps) && fps >= 1 ? fps : 1
  const dur = Math.max(0, Number.isFinite(script.durationS) ? script.durationS : 0)
  const endTick = totalTicks(dur)
  const natural = frameCount(rate, dur) - 1
  // Highest frame index: one past the natural last frame when that frame stops short of the final tick.
  const maxFrame = natural + (tickForFrame(natural, rate, dur) < endTick ? 1 : 0)

  const t0 = clamp(range ? finiteOr(range.t0, 0) : 0, 0, dur)
  const t1 = clamp(range ? finiteOr(range.t1, dur) : dur, 0, dur)

  let first = Math.max(0, Math.ceil(t0 * rate - EPS)) // max() also normalises -0
  let last = t1 >= dur - EPS ? maxFrame : Math.min(maxFrame, Math.floor(t1 * rate + EPS))

  if (t1 <= t0 || last < first) {
    const mid = t1 > t0 ? (t0 + t1) / 2 : t0
    first = last = clamp(Math.round(mid * rate), 0, maxFrame)
  }
  return { frames: last - first + 1, first, last }
}

/** The sim tick that frame n lands on (same rule the player uses). */
export function tickOfFrame(script: Pick<FlushScript, 'durationS'>, fps: number, n: number): number {
  return tickForFrame(n, fps, script.durationS)
}

/**
 * Frame index and fps that make Player.renderFrame draw the state at sim time `t`
 * exactly: at 120 fps frame n is tick n, so the single-frame PNG is tick-accurate.
 */
export function stillFrame(script: Pick<FlushScript, 'durationS'>, t: number): { n: number; fps: number } {
  const dur = Math.max(0, script.durationS)
  const tt = clamp(finiteOr(t, dur), 0, dur)
  return { n: Math.round(tt * TICKS_PER_SECOND), fps: TICKS_PER_SECOND }
}

const EXT: Record<ExportFormat, string> = { mp4: 'mp4', webm: 'webm', gif: 'gif', png: 'png' }
const MIME: Record<ExportFormat, string> = {
  mp4: 'video/mp4',
  webm: 'video/webm',
  gif: 'image/gif',
  png: 'image/png',
}

export function mimeTypeFor(format: ExportFormat): string {
  return MIME[format]
}

/** Suggested file name. Never contains a session id or a date. */
export function exportFileName(script: Pick<FlushScript, 'demo'>, format: ExportFormat): string {
  return `opentoiletemetry-${script.demo ? 'demo-' : ''}replay.${EXT[format]}`
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v
}

function finiteOr(v: number, fallback: number): number {
  return Number.isFinite(v) ? v : fallback
}
