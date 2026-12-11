/**
 * Short, neutral wellness sentences keyed like the real `insights` object.
 *
 * Every sentence states a fact about THIS visit, taken from the values the generator
 * produced for it. Nothing here compares the visit with a personal baseline, a usual
 * level or other visits: the generator does not compute such a comparison, so the text
 * must not claim one. No interpretation either (no "which can reflect ..."), and no
 * diagnosis or treatment language.
 *
 * The number and order of random draws is part of the generator's determinism: every
 * other generated value comes from the same stream, so a draw is never added or removed
 * here without regenerating the fixtures and their golden numbers.
 */
import type { Rng } from '../contracts/emission.ts'
import { pick } from './rand.ts'

export interface InsightInput {
  durationS: number
  bss: number | null
  meanOsm: number | null
  meanQavg: number | null
  timeToFirstS: number | null
  hasGutScore: boolean
  hasHydrationScore: boolean
}

/** Titles that describe nothing about the visit (they are picked at random). */
export const INSIGHT_TITLES: readonly string[] = ['Visit summary', 'Session summary', 'Visit recap', 'Session recap']

function plural(n: number, one: string, many: string): string {
  return n === 1 ? one : many
}

export function buildInsights(r: Rng, i: InsightInput): Record<string, string> {
  const out: Record<string, string> = {}
  const minutes = Math.max(1, Math.round(i.durationS / 60))
  if (r.next() < 0.92) {
    out.title = pick(r, INSIGHT_TITLES)
    out.subtitle = `This visit lasted about ${minutes} ${plural(minutes, 'minute', 'minutes')}.`
  }
  if (i.bss !== null && i.hasGutScore && r.next() < 0.6) {
    out.gut_health = `Stool form for this visit: Bristol type ${i.bss}.`
  }
  if (i.timeToFirstS !== null && r.next() < 0.5) {
    const seconds = Math.max(0, Math.round(i.timeToFirstS))
    out.bathroom_habits = `Time to first evacuation was about ${seconds} ${plural(seconds, 'second', 'seconds')}.`
  }
  if (i.meanOsm !== null && i.hasHydrationScore && r.next() < 0.6) {
    // The API contract marks the unit unverified (src/contracts/derived.ts), so the prose names none.
    out.hydration = `The urine concentration estimate for this visit averaged about ${Math.round(i.meanOsm)} (unit unverified).`
  }
  if (i.meanQavg !== null && r.next() < 0.5) {
    out.flow_rate = `Average flow was about ${Math.round(i.meanQavg)} mL/s.`
  }
  return out
}
