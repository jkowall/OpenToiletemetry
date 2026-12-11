import { expect, it } from 'vitest'
import { validateDataset } from '#source/ui-core/lib/data.ts'
import { presentationDataset } from '../../lib/dataset.ts'
import { M } from '../../../src/contracts/metric-ids.ts'
import { coverageNote, dayTotal, hourWindow, traceDays, undated, windowSpans } from './trace.ts'

const day = '2026-06-03'
const s = { id: 'crossing', start: day + 'T23:55:00Z', localDay: day, localHour: 23 + 55 / 60,
  durationS: 600, hasStool: true, hasUrination: true, lateUpdate: true }
const ds = presentationDataset(validateDataset({ schemaVersion: 1, registry: [], sessions: [s,
  { id: 'no-duration', start: day + 'T10:00:00Z', localDay: day, localHour: 10, hasUrination: true },
  { id: 'undated' }], epochs: [{ day, sessionsAffected: 3 }], days: [
    { day: '2026-06-02', inGap: true, metrics: { [M.dayUrineVolume]: { v: null, reason: 'No sessions recorded (observed gap)' } } }] }))

it.each([
  { totalSessionS: 120, seconds: 120, kind: 'measured' },
  { totalSessionS: null, seconds: 600, kind: 'derived' },
])('uses the resolved duration and $kind provenance for index, span and tooltip', sample => {
  const dataset = presentationDataset(validateDataset({ schemaVersion: 1, registry: [], days: [],
    sessions: [{ ...s, start: day + 'T12:00:00Z', totalSessionS: sample.totalSessionS }] }))
  const [span] = windowSpans(traceDays(dataset), 'all', 'UTC')
  expect(span?.end).toBe(12 + sample.seconds / 3600)
  expect(span?.durationKind).toBe(dataset.sessions[0]!.metrics[M.sessionDuration]!.kind)
  expect(span?.label).toContain(`elapsed (${sample.kind})`)
})

it('indexes sessions even without a daily summary, retains empty days and sorts unknown dates last', () => {
  const rows = traceDays(ds)
  expect(rows.map(r => r.day)).toEqual([day,'2026-06-02',undated])
  expect(rows[0]!.coverage).toBe('No day summary')
  expect(rows[0]!.epoch).toBe(true)
  expect(coverageNote(rows[1]!)).toBe('No sessions recorded (observed gap)')
  expect(windowSpans(rows, 'all', 'UTC').map(s => s.id)).toEqual(['crossing','no-duration','undated'])
})

it('clamps drawn spans at midnight and leaves missing duration and time unknown', () => {
  const rows = traceDays(ds)
  expect(windowSpans(rows, 'both', 'UTC')[0]).toMatchObject({ end: 24, late: true, durationText: '10 min' })
  expect(windowSpans(rows, 'urine', 'UTC')[0]).toMatchObject({ end: null, durationText: 'duration not measured' })
  expect(windowSpans(rows, 'other', 'UTC')[0]).toMatchObject({ hour: null, startText: 'Time unavailable' })
})

it('keeps incomplete void totals and stale observed gap totals out of the daily table', () => {
  const day = validateDataset({ schemaVersion: 1, registry: [], sessions: [], days: [{
    day: '2026-01-01', coverageOk: false, metrics: { [M.dayVoidCount]: { v: 5 }, [M.daySessionCount]: { v: 3 } },
  }] })
  const row = traceDays(day)[0]!
  expect(dayTotal(row, M.dayVoidCount, undefined)).toBe('Timing coverage not met')
  expect(dayTotal(row, M.daySessionCount, undefined)).toBe(3)
  row.summary!.inGap = true
  row.coverage = 'Observed gap'
  expect(dayTotal(row, M.daySessionCount, undefined)).toBe('Observed gap')
})

it('preserves a session crossing into an hour without manufacturing a start at its boundary', () => {
  const [s] = windowSpans(traceDays(ds), 'both', 'UTC')
  const crossing = { ...s!, hour: 10.99, end: 11.25 }
  const earlier = { ...s!, hour: 10.5, end: 11 }
  expect(hourWindow([crossing, earlier], 11)).toEqual([crossing])
  expect(hourWindow([earlier], -1)).toEqual([earlier])
})
