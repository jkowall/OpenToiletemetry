import { expect, it } from 'vitest'
import { validateDataset } from '#source/ui-core/lib/data.ts'
import { loadWebDataset, presentationDataset } from './dataset.ts'
import { M } from '../../src/contracts/metric-ids.ts'

it('normalizes malformed metric leaves before they reach script compilation and event descriptions', () => {
  const data = validateDataset({
    schemaVersion: 1, registry: [{ id: 'metric', kind: 'unknown' }], days: [],
    sessions: [{ id: 'demo', metrics: { broken: null }, voids: [{ metrics: { metric: { v: 4, lo: 6, hi: 1, src: {}, kind: 'future' } } }] }],
  })
  const before = structuredClone(data.sessions[0]?.metrics)
  const result = presentationDataset(data)
  expect(result.sessions[0]?.metrics.broken).toMatchObject({ v: null, reason: expect.any(String) })
  expect(result.sessions[0]?.voids[0]?.metrics.metric).toEqual({ v: 4, kind: 'modeled' })
  expect(result.registry[0]).toMatchObject({ kind: 'modeled', trendable: false })
  expect(data.sessions[0]?.metrics).toEqual(before)
})

it('fills missing duration inputs without overwriting the published metric or its source', () => {
  const cases = [
    { id: 'vendor', totalSessionS: 320, durationS: 336 },
    { id: 'timestamps', durationS: 336 },
    { id: 'retained-timestamps', metrics: { [M.sessionDuration]: { v: 33, kind: 'derived', src: 'endTime-startTime' } } },
    { id: 'retained-total', metrics: { [M.sessionDuration]: { v: 20, src: 'bathroomHabits.totalSessionTimeS' } } },
    { id: 'retained-other', totalSessionS: 320, metrics: { [M.sessionDuration]: { v: 318, src: 'source in derived.json' } } },
    { id: 'retained-null', totalSessionS: 320, metrics: { [M.sessionDuration]: { v: null, reason: 'source unavailable' } } },
  ]
  const data = presentationDataset(validateDataset({ schemaVersion: 1, registry: [], days: [], sessions: cases }))
  const records = new Map(data.sessions.map(s => [s.id, s]))
  expect(records.get('vendor')?.metrics[M.sessionDuration]).toMatchObject({ v: 320, kind: 'measured' })
  expect(records.get('timestamps')?.metrics[M.sessionDuration]).toMatchObject({ v: 336, kind: 'derived' })
  expect(records.get('retained-timestamps')?.durationS).toBe(33)
  expect(records.get('retained-total')?.totalSessionS).toBe(20)
  for (const entry of cases.filter(c => c.metrics)) {
    expect(records.get(entry.id)?.metrics).toEqual(entry.metrics)
  }
})

it('preserves the derived lengths, speeds, lifetime subtotal and source across Bristol types', () => {
  const sessions = [4, 6, 7].map(bristol => ({ id: String(bristol), hasStool: true, stool: { bristol },
    metrics: {
      [M.stoolLength]: { v: 20, lo: 10, hi: 30, kind: 'modeled', src: 'length estimate' },
      [M.stoolExtrusionSpeed]: { v: 2, kind: 'modeled', src: 'length and active time' },
    } }))
  const lifetime = { [M.lifetimeStoolLength]: { v: .6, lo: .3, hi: .9, kind: 'modeled', src: '3 of 3 stool sessions' } }
  const data = presentationDataset(validateDataset({ schemaVersion: 1, registry: [], sessions, days: [], lifetime }))
  expect(data.lifetime).toEqual(lifetime)
  expect(data.sessions.map(s => s.metrics)).toEqual(sessions.map(s => s.metrics))
})

it('keeps the recorded Bristol field and unavailable dimension metrics as published', () => {
  const metrics = {
    [M.stoolBristol]: { v: 7, kind: 'measured' },
    [M.stoolLength]: { v: null, reason: 'No length supplied for this release' },
    [M.stoolExtrusionSpeed]: { v: null, reason: 'No speed supplied for this release' },
  }
  const sessions = [{ id: 'partial', hasStool: true, stool: { bristol: null }, metrics }]
  const data = presentationDataset(validateDataset({ schemaVersion: 1, registry: [], days: [], sessions }))
  expect(data.sessions[0]?.stool?.bristol).toBeNull()
  expect(data.sessions[0]?.metrics).toEqual(metrics)
})

it('reads the validation notices before the presentation copy', async () => {
  const result = await loadWebDataset(new AbortController().signal, async () => Response.json({
    schemaVersion: 1, registry: [], sessions: [{ id: 'usable' }, {}], days: [],
  }))
  expect(result).toMatchObject({ status: 'ready', notices: [expect.stringMatching(/1 session entries.*left out/)] })
})

it.each([[401, 'locked'], [404, 'missing'], [500, 'failed']])('distinguishes HTTP %d from the other dataset states', async (status, state) => {
  const result = await loadWebDataset(new AbortController().signal, async () => new Response(null, { status: Number(status) }))
  expect(result.status).toBe(state)
})
