import { expect, it } from 'vitest'
import { validateDataset } from '#source/ui-core/lib/data.ts'
import { M } from '../../../src/contracts/metric-ids.ts'
import { ledgerData } from './ledger.ts'

const first = '2026-06-01'
const second = '2026-06-02'
const gap = '2026-06-03'
const record = { hasStool: true, localDay: first, stool: { bristol: 4, tpWads: 2, buoyancy: 'mixed', volume: 'small', timeToFirstS: 30 } }
const data = validateDataset({ schemaVersion: 1, registry: [], days: [
  { day: first }, { day: second }, { day: gap, inGap: true, metrics: { [M.dayStoolCount]: { v: null, reason: 'Observed gap' } } }
], sessions: [
  { ...record, id: 'a' },
  { ...record, id: 'b', stool: { ...record.stool, bristol: 3 }, metrics: { [M.stoolBristol]: { v: 5, kind: 'derived' } } },
  { ...record, id: 'c', localDay: second, metrics: {
    [M.stoolBristol]: { v: 4, kind: 'modeled' }, [M.stoolTpWads]: { v: 99, kind: 'future' },
    [M.stoolTimeToFirst]: { v: null, reason: 'Time missing' },
    [M.stoolDiameterClass]: { v: null, reason: 'poo.diameter not present' },
  } },
] })

it('counts individual categories and uses the last classified observation on the calendar', () => {
  const { calendar, distribution } = ledgerData(data)
  expect(calendar[0]).toMatchObject({ count: 2, bristol: 5, kind: 'derived' })
  expect(calendar[1]).toMatchObject({ count: 1, bristol: null, reason: 'No observed value for this field.' })
  expect(calendar[2]).toMatchObject({ count: null, bristol: null, reason: 'Observed gap' })
  expect(distribution.map(d => d.count)).toEqual([0,0,0,1,1,0,0])
})

it('filters guarded and modeled inputs before grouping papers, timing, and classes', () => {
  const { windows, records, papers, classes } = ledgerData(data)
  expect(windows.sessions[2]!.stool?.timeToFirstS).toBeNull()
  expect(records[2]!.timings[0]!.mv.reason).toBe('Time missing')
  expect(papers).toEqual([{ bristol: 4, wads: 2, count: 1, typeKind: 'measured', paperKind: 'measured' }, { bristol: 5, wads: 2, count: 1, typeKind: 'derived', paperKind: 'measured' }])
  expect(classes).toContainEqual(['Buoyancy', 'mixed', 3])
  expect(classes).toContainEqual(['Diameter', 'Stool diameter class was not reported.', 1])
})

it('preserves an explicit missing day total and handles session metrics without a stool summary', () => {
  const ds = validateDataset({ schemaVersion: 1, registry: [], days: [{ day: first, metrics: {
    [M.dayStoolCount]: { v: null, reason: 'Incomplete day counter.' },
  } }], sessions: [{ id: 'partial', localDay: first, hasStool: true, stool: null, metrics: {
    [M.stoolBristol]: { v: 3 }, [M.stoolTpWads]: { v: 2 }, [M.stoolTimeToFirst]: { v: 40 },
  } }] })
  const ledger = ledgerData(ds)
  expect(ledger.calendar[0]).toMatchObject({ count: null, countReason: 'Incomplete day counter.', bristol: 3 })
  expect(ledger.papers[0]).toMatchObject({ bristol: 3, wads: 2, count: 1 })
  expect(ledger.windows.sessions[0]!.stool!.timeToFirstS).toBe(40)
  expect(ledger.distribution[2]?.count).toBe(1)
})
