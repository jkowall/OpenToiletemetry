import { describe, expect, it } from 'vitest'
import { Aggregator, MAX_SOURCES_PER_BUCKET, unionIntervals } from './aggregate.ts'
import { parseAppleDate } from './dates.ts'

const SLEEP = 'HKCategoryTypeIdentifierSleepAnalysis'
const d = (s: string) => parseAppleDate(s)!

describe('unionIntervals', () => {
  it('merges overlapping and touching intervals and keeps gaps', () => {
    expect(unionIntervals([[5, 8], [0, 2], [2, 3], [7, 10], [12, 13]])).toEqual([[0, 3], [5, 10], [12, 13]])
    expect(unionIntervals([])).toEqual([])
  })
})

describe('Aggregator', () => {
  it('keeps per-night sleep state bounded while totals stay exact', () => {
    const agg = new Aggregator()
    // 1000 duplicate stage records for one 1 h block, as a chatty source might emit.
    for (let i = 0; i < 1000; i++) {
      agg.add({
        type: SLEEP,
        unit: undefined,
        value: 'HKCategoryValueSleepAnalysisAsleepCore',
        sourceName: `Synthetic Source ${i % 3}`,
        start: d('2024-03-10 01:00:00 +0000'),
        end: d('2024-03-10 02:00:00 +0000'),
      })
    }
    const state = (agg as unknown as { sleep: Map<string, unknown[]> }).sleep
    expect(state.get('2024-03-10')!.length).toBeLessThan(64)
    expect(agg.points()).toEqual([
      { t: '2024-03-10T01:00:00Z', tEnd: '2024-03-10T02:00:00Z', metric: 'body.sleep.duration', v: 1, unit: 'h' },
    ])
  })

  it('ignores types not in the spec table, including Object.prototype names', () => {
    const agg = new Aggregator()
    const base = { unit: 'count', value: '1', sourceName: 's', start: d('2024-03-10 01:00:00 +0000'), end: d('2024-03-10 01:00:00 +0000') }
    for (const type of ['constructor', 'toString', 'HKQuantityTypeIdentifierHeartRate']) {
      expect(agg.add({ ...base, type })).toEqual({ ok: false, reason: 'ignored' })
    }
    expect(agg.points()).toEqual([])
  })

  it('bounds per-day state however many distinct sourceName values the file holds (ctx-02)', () => {
    const agg = new Aggregator()
    const records = 20_000
    for (let i = 0; i < records; i++) {
      agg.add({
        type: 'HKQuantityTypeIdentifierStepCount',
        unit: 'count',
        value: '1',
        sourceName: `Synthetic crafted source ${i} ${'x'.repeat(200)}`,
        start: d('2024-03-10 09:00:00 +0000'),
        end: d('2024-03-10 09:01:00 +0000'),
      })
    }
    expect(agg.maxSourcesPerBucket()).toBeLessThanOrEqual(MAX_SOURCES_PER_BUCKET)
    const warnings = agg.warnings()
    expect(warnings).toHaveLength(1)
    expect(warnings[0]).toContain(`${records - (MAX_SOURCES_PER_BUCKET - 1)} records`)
    // Steps are summed per source and the largest source wins: the folded entry.
    expect(agg.points()[0]).toMatchObject({ metric: 'activity.steps', v: records - (MAX_SOURCES_PER_BUCKET - 1) })
  })

  it('reports no warning for a normal export with a few sources', () => {
    const agg = new Aggregator()
    for (const source of ['Synthetic Phone', 'Synthetic Watch']) {
      agg.add({ type: 'HKQuantityTypeIdentifierStepCount', unit: 'count', value: '10', sourceName: source, start: d('2024-03-10 09:00:00 +0000'), end: d('2024-03-10 09:00:00 +0000') })
    }
    expect(agg.warnings()).toEqual([])
    expect(agg.maxSourcesPerBucket()).toBe(2)
  })
})
