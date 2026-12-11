/**
 * Trailing per-person history for session metrics that compare a visit with your own
 * previous stool visits (time-to-first robust z, wipe index).
 */
import { TTF_Z_WINDOW_DAYS, WIPE_WINDOW_DAYS, bristolGroup } from './metrics/session.ts'
import { isStoolSession, type SessionHistory } from './metrics/types.ts'
import type { NormalisedSession } from './normalise.ts'

const DAY_MS = 86_400_000

interface Point {
  ms: number
  v: number
}

/** Values of `points` (oldest first) with ms >= from. */
function since(points: readonly Point[], from: number): number[] {
  let lo = 0
  let hi = points.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if ((points[mid] as Point).ms < from) lo = mid + 1
    else hi = mid
  }
  const out: number[] = []
  for (let k = lo; k < points.length; k++) out.push((points[k] as Point).v)
  return out
}

/**
 * History for each session, aligned with `sorted` (which must be ordered by start, id).
 * "Prior" means earlier in that order and within the trailing window by start instant.
 */
export function buildHistories(sorted: readonly NormalisedSession[]): SessionHistory[] {
  const ttf: Point[] = []
  const wadsByGroup = new Map<string, Point[]>()
  const out: SessionHistory[] = []
  for (const n of sorted) {
    const t = n.startMs
    const bristol = n.facts.bristol.value
    const group = bristol === null ? null : bristolGroup(bristol)
    out.push({
      priorTimeToFirst: since(ttf, t - TTF_Z_WINDOW_DAYS * DAY_MS),
      priorWadsSameGroup:
        group === null ? [] : since(wadsByGroup.get(group) ?? [], t - WIPE_WINDOW_DAYS * DAY_MS),
    })
    if (!isStoolSession(n.session)) continue
    const x = n.facts.timeToFirstS.value
    if (x !== null) ttf.push({ ms: t, v: x })
    const wads = n.facts.tpWads.value
    if (group !== null && wads !== null) {
      const list = wadsByGroup.get(group)
      if (list === undefined) wadsByGroup.set(group, [{ ms: t, v: wads }])
      else list.push({ ms: t, v: wads })
    }
  }
  return out
}
