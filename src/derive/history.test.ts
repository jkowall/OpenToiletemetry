import { describe, expect, it } from 'vitest'
import { M } from '../contracts/metric-ids.ts'
import type { ThroneSession } from '../contracts/throne.ts'
import { derive } from './index.ts'
import { UTC_SETTINGS, metric, rawSession } from './testing.ts'

const OPTS = { generatedAt: '2026-12-09T00:00:00Z', demo: false }

function stoolDay(k: number, ttf: number, wads: number, bss: string): ThroneSession {
  const day = new Date(Date.UTC(2026, 9, 1 + k, 12)).toISOString()
  return rawSession({
    id: `stool-${String(k).padStart(3, '0')}`,
    startTime: day,
    hasStool: true,
    bathroomHabits: { timeToFirstEvacuationS: ttf, totalTpWads: String(wads) },
    metrics: [metric('bss', bss, day)],
  })
}

describe('session history metrics', () => {
  it('time-to-first robust z needs 8 prior values in 28 days and MAD > 0', () => {
    // prior ttf values 10..17 then the session under test with 40
    const sessions = Array.from({ length: 8 }, (_, k) => stoolDay(k, 10 + k, 2, '4'))
    sessions.push(stoolDay(8, 40, 2, '4'))
    const ds = derive(sessions, UTC_SETTINGS, OPTS)
    const z = ds.sessions.map((s) => s.metrics[M.stoolTimeToFirstZ]!)
    expect(z[7]!.v).toBeNull()
    expect(z[7]!.reason).toMatch(/fewer than 8 prior values .*n=7/)
    // median of 10..17 = 13.5; MAD = median |x - 13.5| = 2; z = (40 - 13.5) / (1.4826 * 2)
    expect(z[8]!.v as number).toBeCloseTo(26.5 / (1.4826 * 2), 10)
  })

  it('time-to-first z is null when the prior values are all equal', () => {
    const sessions = Array.from({ length: 9 }, (_, k) => stoolDay(k, 30, 2, '4'))
    const last = derive(sessions, UTC_SETTINGS, OPTS).sessions[8]!
    expect(last.metrics[M.stoolTimeToFirstZ]).toEqual({ v: null, reason: 'MAD of prior values is zero' })
  })

  it('time-to-first z ignores values older than 28 days', () => {
    const sessions = Array.from({ length: 8 }, (_, k) => stoolDay(k, 10 + k, 2, '4'))
    sessions.push(stoolDay(40, 40, 2, '4'))
    const last = derive(sessions, UTC_SETTINGS, OPTS).sessions[8]!
    expect(last.metrics[M.stoolTimeToFirstZ]!.reason).toMatch(/n=0/)
  })

  it('wipe index compares with the 90-day median of the same Bristol group', () => {
    const sessions: ThroneSession[] = []
    // five type-3/4 sessions with wads 1..5 (median 3), and five type-6 sessions with wads 9
    for (let k = 0; k < 5; k++) sessions.push(stoolDay(k, 20, k + 1, k % 2 === 0 ? '3' : '4'))
    for (let k = 5; k < 10; k++) sessions.push(stoolDay(k, 20, 9, '6'))
    sessions.push(stoolDay(10, 20, 7, '4'))
    sessions.push(stoolDay(11, 20, 7, '5'))
    const ds = derive(sessions, UTC_SETTINGS, OPTS)
    expect(ds.sessions[4]!.metrics[M.stoolWipeIndex]!.reason).toMatch(/fewer than 5 prior .*n=4/)
    expect(ds.sessions[10]!.metrics[M.stoolWipeIndex]).toEqual({ v: 4 })
    expect(ds.sessions[11]!.metrics[M.stoolWipeIndex]!.reason).toMatch(/n=0/)
  })
})
