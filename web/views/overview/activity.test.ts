import { describe, expect, it } from 'vitest'
import { validateDataset } from '#source/ui-core/lib/data.ts'
import { M } from '../../../src/contracts/metric-ids.ts'
import { activityDays } from './activity.ts'

function days(rows: unknown[]) {
  return activityDays(validateDataset({ schemaVersion: 1, sessions: [], days: rows, registry: [] }), undefined)
}

describe('overview activity', () => {
  it('keeps observed gaps, missing metrics, withheld totals and genuine zeros distinct', () => {
    const result = days([
      { day: '2026-02-01', inGap: true, sessionCount: 0, metrics: { [M.daySessionCount]: { v: 0 } } },
      { day: '2026-02-02', sessionCount: 0 },
      { day: '2026-02-03', sessionCount: 3, metrics: { [M.daySessionCount]: { v: null, reason: 'Missing observation' } } },
      { day: '2026-02-04', sessionCount: 0, metrics: { [M.daySessionCount]: { v: 0 } } },
    ])
    expect(result.map(d => d.count)).toEqual([null, null, null, 0])
    expect(result[0]?.reason).toMatch(/observed gap/)
    expect(result[1]?.reason).toMatch(/unavailable/)
    expect(result[2]?.reason).toBe('Missing observation')
  })

  it('omits modeled or unknown-kind numbers from a daily comparison', () => {
    const result = days(['modeled', 'future'].map((kind, i) => ({
      day: `2026-05-0${i + 1}`, metrics: { [M.daySessionCount]: { v: 3, kind } },
    })))
    expect(result.every(d => d.count === null)).toBe(true)
  })
})
