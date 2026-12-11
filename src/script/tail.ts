/**
 * The flush tail of a script, as a solver must read it.
 *
 * The compiler reserves FLUSH_S + OUTRO_S after the FlushEvent (layout.ts). A solver
 * derives its flush length from the script through this one function, never from a
 * constant of its own, so a flush always completes inside the script it belongs to and
 * the last frames show the clean resting bowl.
 */
import { TICKS_PER_SECOND, startTick, totalTicks } from '../contracts/emission.ts'
import type { FlushScript } from '../contracts/script.ts'
import { FLUSH_S, MAX_FLUSH_S, MIN_FLUSH_S, OUTRO_S } from './constants.ts'

export interface FlushWindow {
  /** start tick of the FlushEvent, or -1 when the script has none */
  startTick: number
  /** ticks from the start of the flush to its end (flush-end is raised on the last one); >= 1 */
  lengthTicks: number
  /** ticks of resting bowl between the end of the flush and the end of the script */
  outroTicks: number
}

/**
 * Flush window of a script: from the (first) FlushEvent to durationS minus OUTRO_S.
 *
 * Compiled scripts get exactly FLUSH_S of flush and OUTRO_S of outro. Hand-written
 * scripts with another tail are handled the same way and clamped: a tail too short for
 * MIN_FLUSH_S plus the outro gives the outro up first, and a tail shorter than
 * MIN_FLUSH_S is all flush (it ends on the last tick); a long tail never flushes for
 * more than MAX_FLUSH_S. A script whose flush lies at or beyond its end (malformed)
 * gets FLUSH_S so the solver still has a positive length.
 */
export function flushWindowTicks(script: Pick<FlushScript, 'durationS' | 'events'>): FlushWindow {
  const nominal = Math.round(FLUSH_S * TICKS_PER_SECOND)
  const events = Array.isArray(script.events) ? script.events : []
  const flush = events.find((ev) => ev?.kind === 'flush' && Number.isFinite(ev.t))
  if (flush === undefined) return { startTick: -1, lengthTicks: nominal, outroTicks: 0 }
  const start = startTick(flush)
  const available = totalTicks(script.durationS) - start
  if (!Number.isFinite(available) || available < 1) {
    return { startTick: start, lengthTicks: nominal, outroTicks: 0 }
  }
  const outro = Math.round(OUTRO_S * TICKS_PER_SECOND)
  const lo = Math.min(available, Math.round(MIN_FLUSH_S * TICKS_PER_SECOND))
  const hi = Math.round(MAX_FLUSH_S * TICKS_PER_SECOND)
  const lengthTicks = Math.max(1, Math.min(hi, Math.max(lo, available - outro)))
  return { startTick: start, lengthTicks, outroTicks: available - lengthTicks }
}
