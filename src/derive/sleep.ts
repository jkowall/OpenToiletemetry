/**
 * THE sleep-membership rule. One definition decides whether an instant is inside the
 * configured sleep window, and both users take it from here:
 *  - the `night` flag of a session (normalise.ts) asks isInSleepWindow;
 *  - the coverage predicate (days.ts) works on awakeInterval, which is built from the
 *    same two boundary functions and is exactly the time between two sleep intervals.
 * So no instant is ever "night" for one and "awake" for the other. See
 * docs/METRIC_SPEC.md, "Session fields" and "Coverage and away".
 *
 * The rule is instant-based. A sleep interval is [sleep start, sleep end), a half-open
 * range of instants, and a boundary written as a wall-clock time resolves to one instant:
 *  - a wall time that occurs once is that instant;
 *  - a wall time inside a spring-forward gap resolves to the clock change itself (at that
 *    instant the wall clock jumps past the boundary);
 *  - a wall time that occurs twice (fall-back): a sleep START is its EARLIER occurrence
 *    and a sleep END is its LATER occurrence, so the repeated hour counts as sleep.
 * On every ordinary day this is the same as "the local minute of the day lies in
 * [start, end)". It differs only inside a repeated hour, where a wall-clock reading alone
 * cannot say which side of the boundary an instant is on.
 */
import type { EffectiveSettings } from './settings.ts'
import { addDays, localDayOf, resolveWallTime } from './time.ts'

export type SleepSettings = Pick<EffectiveSettings, 'timezone' | 'sleepStartMin' | 'sleepEndMin'>

/** The instant at which the sleep window STARTS on a local day (ms since epoch). */
export function sleepStartInstant(day: string, settings: SleepSettings): number {
  const w = resolveWallTime(day, settings.sleepStartMin, settings.timezone)
  return w.kind === 'unique' ? w.t : w.kind === 'repeated' ? w.first : w.transition
}

/** The instant at which the sleep window ENDS on a local day (ms since epoch). */
export function sleepEndInstant(day: string, settings: SleepSettings): number {
  const w = resolveWallTime(day, settings.sleepEndMin, settings.timezone)
  return w.kind === 'unique' ? w.t : w.kind === 'repeated' ? w.second : w.transition
}

/** true when the window wraps past midnight (23:00 to 07:00): it ends on the next day. */
function wraps(settings: SleepSettings): boolean {
  return settings.sleepStartMin > settings.sleepEndMin
}

export interface MsInterval {
  /** inclusive */
  start: number
  /** exclusive */
  end: number
}

// Boundary resolution costs several time-zone lookups; a dataset asks for the same days
// again and again (once per session, once per day). Results depend only on the key.
const CACHE_LIMIT = 50_000
const intervalCache = new Map<string, MsInterval>()

/**
 * The sleep interval that STARTS on local day `day`: [start, end), ending the same day
 * for a daytime window and the next day for a window that wraps past midnight. Empty
 * (start >= end) when the window has no length or DST removes it.
 */
export function sleepInterval(day: string, settings: SleepSettings): MsInterval {
  const key = `${settings.timezone}|${settings.sleepStartMin}|${settings.sleepEndMin}|${day}`
  const hit = intervalCache.get(key)
  if (hit !== undefined) return hit
  const out: MsInterval = {
    start: sleepStartInstant(day, settings),
    end: sleepEndInstant(wraps(settings) ? addDays(day, 1) : day, settings),
  }
  if (intervalCache.size >= CACHE_LIMIT) intervalCache.clear()
  intervalCache.set(key, out)
  return out
}

/**
 * Whether an instant (ms since epoch; digits below the millisecond cannot change the
 * answer, because every boundary is a whole millisecond) lies inside a sleep interval.
 * A window with equal start and end has no length: nothing is inside it.
 */
export function isInSleepWindow(ms: number, settings: SleepSettings): boolean {
  if (!Number.isFinite(ms) || settings.sleepStartMin === settings.sleepEndMin) return false
  const day = localDayOf(ms, settings.timezone)
  // the interval that started the day before (a window that wraps), the one that starts
  // today, and (only reachable through a DST shift at midnight) the one of tomorrow
  for (const d of [addDays(day, -1), day, addDays(day, 1)]) {
    const iv = sleepInterval(d, settings)
    if (ms >= iv.start && ms < iv.end) return true
  }
  return false
}

/**
 * The awake interval of a local day: from the end of the sleep that ends on that day to
 * the start of the next sleep (the same day when the window wraps midnight, otherwise the
 * next day, so a daytime sleeper's interval runs through the night into the next morning).
 * [start, end): it is the complement of the sleep intervals, so it never contains an
 * instant that isInSleepWindow calls sleep.
 */
export function awakeInterval(day: string, settings: SleepSettings): MsInterval {
  return {
    start: sleepEndInstant(day, settings),
    end: sleepStartInstant(wraps(settings) ? day : addDays(day, 1), settings),
  }
}
