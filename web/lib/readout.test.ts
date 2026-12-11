import { describe, expect, it } from 'vitest'
import { metricReadout } from './readout.ts'
import type { MetricDef, MetricValue } from '../../src/contracts/derived.ts'
import { M } from '../../src/contracts/metric-ids.ts'
import { formatMetricValue } from '#source/ui-core/lib/format.ts'
import { nextTab } from '../design/controls.ts'

describe('metric readouts', () => {
  it('preserves the effective kind, full interval, unit and coverage source', () => {
    expect(metricReadout({ v: 2, kind: 'modeled', lo: 1.75, hi: 3, src: '2 of 3 records' }, undefined, 'measured', 'mL'))
      .toMatchObject({ kind: 'modeled', band: '1.75 to 3 mL', source: '2 of 3 records' })
  })
  it('uses the same precision for the lifetime estimate and both bounds', () => {
    const def = { id: M.lifetimeStoolLength, unit: 'm', kind: 'modeled' } as MetricDef
    expect(metricReadout({ v: 47.4525, lo: 31.718, hi: 73.987 }, def))
      .toMatchObject({ text: '47', unit: 'm', band: '32 to 74 m', kind: 'modeled' })
    expect(metricReadout({ v: .245, lo: .12, hi: .37 }, def))
      .toMatchObject({ text: '0.2', band: '0.1 to 0.4 m' })
  })
  it('translates missing source fields and retains the meaning of guard failures', () => {
    const reason = (why: string) => metricReadout({ v: null, reason: why }).reason
    expect(reason('scores.bathroomHabitsScore not present')).toBe('Bathroom habits score was not reported.')
    expect(reason('urine.flow.avg not present')).toBe('Average flow was not reported.')
    expect(reason('scores.bristolStoolScale not present; user-input.bss not present')).toBe('Bristol type was not reported.')
    expect(reason('1 active-time.pee rows for 2 voids: ambiguous, not matched')).toContain('ambiguous, not matched')
  })
  it('gives missing and malformed values reasons and treats unknown kinds conservatively', () => {
    expect(metricReadout({ v: null, reason: 'No measured volume' })).toMatchObject({ unavailable: true, reason: 'No measured volume' })
    for (const v of [NaN, {}, false, 'unavailable', 'Not measured']) {
      expect(metricReadout({ v } as MetricValue).unavailable).toBe(true)
    }
    expect(metricReadout({ v: 4, kind: 'future', lo: 8, hi: 2 } as unknown as MetricValue))
      .toMatchObject({ kind: 'modeled', band: null, bandNote: expect.stringContaining('no band available') })
    const value = { v: 4 }
    expect(metricReadout(value, undefined, 'modeled', 'cm').bandNote)
      .toBe(formatMetricValue({ kind: 'modeled', unit: 'cm' }, value).bandNote)
  })
  it('withholds negative unsigned quantities and keeps signed differences', () => {
    for (const unit of ['mL', 'mL/s', 's', 'h', 'L', 'm', 'cm', 'g', 'count', '{count}']) {
      expect(metricReadout({ v: -1 }, undefined, 'measured', unit))
        .toMatchObject({ unavailable: true, reason: 'negative value is not a measurement' })
      expect(metricReadout({ v: 0 }, undefined, 'measured', unit).unavailable).toBe(false)
    }
    expect(metricReadout({ v: -1 }, undefined, 'derived', '1').text).toBe('-1')
    expect(metricReadout({ v: -2 }, { id: M.stoolWipeIndex, unit: '{count}', kind: 'derived' } as MetricDef).text).toBe('-2')
  })
  it('keeps units on the numeric bounds of a class', () => {
    const def = { valueType: 'class', unit: 'g', kind: 'modeled' } as MetricDef
    for (const v of ['medium', 2]) {
      expect(metricReadout({ v, lo: 50, hi: 100 }, def)).toMatchObject({ unit: '', band: '50 to 100 g' })
    }
    expect(metricReadout({ v: 'medium', lo: 50, hi: 100 }, undefined, 'modeled', 'g'))
      .toMatchObject({ text: 'medium', unit: '', band: '50 to 100 g' })
  })
})

it('tab navigation wraps, handles endpoints and leaves native keys alone', () => {
  expect(nextTab('ArrowLeft', 0, 3)).toBe(2)
  expect(nextTab('ArrowRight', 2, 3)).toBe(0)
  expect(nextTab('Home', 1, 3)).toBe(0)
  expect(nextTab('End', 1, 3)).toBe(2)
  expect(nextTab('Tab', 1, 3)).toBeNull()
})
