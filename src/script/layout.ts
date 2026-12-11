/**
 * Real time to sim time.
 *
 * The compiler first places every physical thing on the REAL session clock (seconds
 * from the session start). This module then builds the sim clock around those spans:
 *
 *   intro (real held at 0) | idle, compressed | physical, real speed | ... | wrap-up,
 *   compressed, carries the paper events | FlushEvent | flush | outro (real held at end)
 *
 * The intro is the same in every replay: exactly INTRO_S of sim time with the real clock
 * held at 0. A session whose first event starts at real time 0 (for example a void
 * without a timestamp of its own, which the compiler places at the session start) shows
 * that event right after the intro; a later first event is preceded by its real wait,
 * compressed to MAX_IDLE_SIM_S and captioned when longer. The tail is FLUSH_S of flush
 * and OUTRO_S of resting bowl (constants.ts); solvers read it back with tail.ts.
 *
 * Physical spans always run at real speed (timeline slope exactly 1) and are never cut.
 * Only idle time is compressed, and every compression is announced with a caption.
 */
import type { CaptionEvent, FlushScript } from '../contracts/script.ts'
import {
  CAPTION_IDLE_TAIL,
  FLUSH_S,
  INTRO_S,
  MAX_IDLE_SIM_S,
  OUTRO_S,
  PAPER_SPACING_S,
  WRAP_MAX_S,
  WRAP_MIN_S,
} from './constants.ts'
import { formatDuration } from './format.ts'

/** A stretch of the real session clock, seconds from the session start. */
export interface RealSpan {
  startS: number
  durationS: number
}

/** Overrun of the session end below this is rounding, not a held clock. */
const HELD_EPS_S = 1e-9

function clamp(x: number, lo: number, hi: number): number {
  return x < lo ? lo : x > hi ? hi : x
}

/**
 * Resolve one lane (things that cannot overlap each other, e.g. successive voids) into
 * start times: keep the requested starts where possible, push later spans back so
 * nothing overlaps, then pull spans forward so the lane ends by `limitS`.
 *
 * Durations are never changed. A lane that is longer than `limitS` altogether cannot be
 * made to fit, so it is only de-overlapped and overruns the limit; the timeline then
 * holds the real clock at the session end (see buildTimeMap).
 */
export function fitLane(spans: readonly RealSpan[], limitS: number): number[] {
  const starts = spans.map((s) => (Number.isFinite(s.startS) && s.startS > 0 ? s.startS : 0))
  for (let i = 1; i < starts.length; i++) {
    const prevEnd = starts[i - 1]! + spans[i - 1]!.durationS
    if (starts[i]! < prevEnd) starts[i] = prevEnd
  }
  const totalS = spans.reduce((sum, s) => sum + s.durationS, 0)
  if (totalS > limitS) return starts
  let bound = limitS
  for (let i = starts.length - 1; i >= 0; i--) {
    const d = spans[i]!.durationS
    if (starts[i]! + d > bound) starts[i] = Math.max(0, bound - d)
    bound = starts[i]!
  }
  return starts
}

interface Interval {
  startS: number
  endS: number
  /**
   * Sim length of the interval. Built from each span's offset inside the interval plus
   * its duration, the same arithmetic an event's own end time uses, so the timeline knot
   * and the event end agree even when real offsets are large (endS - startS would lose
   * precision there).
   */
  lengthS: number
}

/** Sorted union of spans; spans that touch or overlap become one interval. */
function mergeSpans(spans: readonly RealSpan[]): Interval[] {
  const sorted = spans.filter((s) => s.durationS > 0).sort((a, b) => a.startS - b.startS)
  const merged: Interval[] = []
  for (const span of sorted) {
    const endS = span.startS + span.durationS
    const last = merged[merged.length - 1]
    if (last !== undefined && span.startS <= last.endS) {
      last.endS = Math.max(last.endS, endS)
      last.lengthS = Math.max(last.lengthS, span.startS - last.startS + span.durationS)
    } else {
      merged.push({ startS: span.startS, endS, lengthS: span.durationS })
    }
  }
  return merged
}

export interface TimeMap {
  timeline: FlushScript['timeline']
  /** one per compressed idle stretch, in time order */
  captions: CaptionEvent[]
  /** Sim time of a real time that lies inside (or at the edge of) a physical span. */
  toSim(realS: number): number
  /** sim window of the wrap-up; flushS is also the FlushEvent time */
  wrapStartS: number
  flushS: number
  /** total sim length including flush and outro */
  durationS: number
  /**
   * true when physical spans run past the end of the session (a session recorded as
   * shorter than what it contains, e.g. a manual entry of length 0). The real clock is
   * then held at realDurationS from the moment it gets there, also inside an event.
   */
  clockHeld: boolean
}

function wrapUpSimLength(realWrapS: number, paperCount: number): number {
  if (paperCount > 0) return clamp(PAPER_SPACING_S * paperCount, MAX_IDLE_SIM_S, WRAP_MAX_S)
  return clamp(realWrapS, WRAP_MIN_S, MAX_IDLE_SIM_S)
}

/**
 * Build the sim clock for a set of physical spans.
 *
 * A timeline must end at (durationS, realDurationS) with real time never decreasing, so
 * real time cannot advance past the session end. When the physical spans fit inside the
 * session (every consistent session) each one maps with slope exactly 1. When they do
 * not, slope stays 1 until the real clock reaches the session end and is 0 from there.
 *
 * @param physical     everything that must play at real speed (already fitted per lane)
 * @param realDurationS real session length; the timeline ends at exactly this value
 * @param paperCount   paper events the wrap-up has to carry
 * @param wrapCaption  caption text for a compressed wrap-up. The compiler passes the
 *                     measured wrap-up of a stool session here (hud.ts stoolWrapUpCaption):
 *                     the drawn remainder below ends at the modeled extrusion, not at the
 *                     measured end of the active evacuation, so it is no wrap-up figure
 *                     for a stool session. Without it (a visit with no stool) the caption
 *                     states the remainder under CAPTION_IDLE_TAIL, never "Wrap-up": wrap-up
 *                     is a stool quantity (stool.wrap_up_time), and a pee-only visit has none.
 */
export function buildTimeMap(
  physical: readonly RealSpan[],
  realDurationS: number,
  paperCount: number,
  wrapCaption?: string,
): TimeMap {
  const timeline: FlushScript['timeline'] = [{ simT: 0, realT: 0 }]
  const captions: CaptionEvent[] = []
  const segments: { realStartS: number; simStartS: number }[] = []

  let simT = 0
  const mark = (realS: number): void => {
    // Real time never runs past the session end, even if corrupt input overran it.
    const realT = clamp(realS, 0, realDurationS)
    const last = timeline[timeline.length - 1]!
    if (simT > last.simT) timeline.push({ simT, realT })
    else if (realT > last.realT) last.realT = realT
  }

  simT += INTRO_S
  mark(0)

  let realCursorS = 0
  let clockHeld = false
  for (const span of mergeSpans(physical)) {
    const idleS = span.startS - realCursorS
    if (idleS > 0) {
      const compressed = idleS > MAX_IDLE_SIM_S
      const simIdleS = compressed ? MAX_IDLE_SIM_S : idleS
      if (compressed) {
        captions.push({
          kind: 'caption',
          t0: simT,
          t1: simT + simIdleS,
          text: `Waiting ${formatDuration(idleS)} (time compressed)`,
        })
      }
      simT += simIdleS
      mark(span.startS)
    }
    const simStartS = simT
    segments.push({ realStartS: span.startS, simStartS })
    if (span.endS > realDurationS + HELD_EPS_S) {
      clockHeld = true
      if (span.startS < realDurationS) {
        // The session ends inside this span: a knot marks where the real clock stops.
        simT = simStartS + (realDurationS - span.startS)
        mark(realDurationS)
      }
    }
    simT = simStartS + span.lengthS
    mark(span.endS)
    realCursorS = span.endS
  }

  const realWrapS = Math.max(0, realDurationS - realCursorS)
  const wrapSimS = wrapUpSimLength(realWrapS, paperCount)
  const wrapStartS = simT
  if (realWrapS > wrapSimS) {
    captions.push({
      kind: 'caption',
      t0: simT,
      t1: simT + wrapSimS,
      text: wrapCaption ?? `${CAPTION_IDLE_TAIL} ${formatDuration(realWrapS)} (time compressed)`,
    })
  }
  simT += wrapSimS
  mark(realDurationS)
  const flushS = simT

  simT += FLUSH_S + OUTRO_S
  mark(realDurationS)

  const toSim = (realS: number): number => {
    let segment = segments[0]
    for (const candidate of segments) {
      if (candidate.realStartS <= realS) segment = candidate
      else break
    }
    return segment === undefined ? INTRO_S : segment.simStartS + (realS - segment.realStartS)
  }

  return { timeline, captions, toSim, wrapStartS, flushS, durationS: simT, clockHeld }
}
