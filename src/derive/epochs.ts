/**
 * Late-update epochs: local days on which 3 or more records were updated more than an
 * hour after they were created. This is a heuristic ("records updated late, possible
 * score recompute"), never a confirmed recompute.
 */
import type { UpdateEpoch } from '../contracts/derived.ts'
import { localDayOf } from './time.ts'

export const MIN_SESSIONS_PER_EPOCH = 3

export function buildEpochs(
  sessions: ReadonlyArray<{ lateUpdate: boolean; updatedMs: number | null }>,
  timeZone: string,
): UpdateEpoch[] {
  const counts = new Map<string, number>()
  for (const s of sessions) {
    if (!s.lateUpdate || s.updatedMs === null) continue
    const day = localDayOf(s.updatedMs, timeZone)
    counts.set(day, (counts.get(day) ?? 0) + 1)
  }
  return [...counts.entries()]
    .filter(([, n]) => n >= MIN_SESSIONS_PER_EPOCH)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([day, sessionsAffected]) => ({ day, sessionsAffected }))
}
