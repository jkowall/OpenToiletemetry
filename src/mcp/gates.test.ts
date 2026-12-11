/**
 * Regression tests for the release-gate findings in the MCP lane: S5 (no local exception
 * detail reaches the client), M3 (the peak-flow fit is labelled as what it is), M5 (the
 * osmolality unit is marked unverified on the observation and its daily median alike) and
 * F8 (ordinal daily output keeps every day, gap days null with a reason).
 */
import { describe, expect, it } from 'vitest'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { createServer, type McpOptions } from './index.ts'
import { makeDataset } from './fixture.ts'
import { OSMOLALITY_UNIT_NOTE, comparePeriods, getDaily, getOverview, getSession, listMetrics } from './tools.ts'
import type { DerivedDataset } from '../contracts/derived.ts'

type Obj = Record<string, any>
const text = (r: any): string => r.content[0].text

async function connect(opts: McpOptions) {
  const server = createServer(opts)
  const [a, b] = InMemoryTransport.createLinkedPair()
  const client = new Client({ name: 'test', version: '0.0.0' })
  await Promise.all([server.connect(a), client.connect(b)])
  return client
}

describe('release-S5: dataset errors over MCP are value-free', () => {
  // Built at run time so no committed file holds a literal home path (check:fixtures).
  const PATH = ['', 'Users', 'someone-private', '.opentoiletemetry', 'derived', 'derived.json'].join('/')

  it('never forwards the local path of a missing dataset', async () => {
    const logged: string[] = []
    const client = await connect({
      loadDataset: () => {
        throw new Error(`No derived data at ${PATH}. Run "opentoiletemetry sync" (or "derive") first.`)
      },
      logError: (line) => logged.push(line),
    })
    const res = await client.callTool({ name: 'get_overview', arguments: {} })
    expect(res.isError).toBe(true)
    expect(text(res)).not.toContain('someone-private')
    expect(text(res)).not.toContain('/')
    expect(text(res)).toContain('Could not load or read the derived dataset')
    expect(text(res)).toContain('not medical advice')
    // The detail goes to the operator's log (stderr in production), never to the client.
    expect(logged.join('\n')).toContain('someone-private')
    await client.close()
  })

  it('never forwards a JSON parse error excerpt of the file', async () => {
    const client = await connect({
      loadDataset: () => JSON.parse('\u0000{"insight":"private symptom note"}') as DerivedDataset,
    })
    const res = await client.callTool({ name: 'get_overview', arguments: {} })
    expect(res.isError).toBe(true)
    expect(text(res)).not.toContain('insight')
    expect(text(res)).not.toContain('not valid JSON')
    await client.close()
  })

  it('a dataset that parses but has the wrong shape gives the same fixed message', async () => {
    const client = await connect({ loadDataset: () => ({}) as DerivedDataset })
    const res = await client.callTool({ name: 'get_overview', arguments: {} })
    expect(res.isError).toBe(true)
    expect(text(res)).not.toMatch(/TypeError|undefined|Cannot read/)
    await client.close()
  })

  it('scrubs known secret literals from results and errors, not only the thr_pat_ shape', async () => {
    const literal = 'test-literal-secret-QQQQ7777'
    const ds = makeDataset()
    ds.registry[0] = { ...ds.registry[0]!, label: `label ${literal}` }
    const client = await connect({ loadDataset: () => ds, secrets: [literal] })
    const res = await client.callTool({ name: 'list_metrics', arguments: {} })
    expect(text(res)).not.toContain(literal)
    const bad = await client.callTool({ name: 'get_daily', arguments: { metricId: literal } })
    expect(text(bad)).not.toContain(literal)
    await client.close()
  })
})

describe('release-M3: the peak-flow fit is not called a mean in mL/s', () => {
  it('labels the overview value as a square-root-scale fit converted back to mL/s', () => {
    const q = (getOverview(makeDataset(), {}) as Obj).qmaxFit
    expect(q.label).toMatch(/square-root scale/)
    expect(q.label).toMatch(/not the mean of the peak flows in mL\/s/)
    expect(q.label).not.toMatch(/fitted mean with 95% band/)
    expect(q.qmaxAt300.bandMeaning).toMatch(/square-root scale/)
  })

  it('the get_overview tool description says the same', async () => {
    const client = await connect({ loadDataset: () => makeDataset() })
    const { tools } = await client.listTools()
    const d = tools.find((t) => t.name === 'get_overview')!.description!
    expect(d).toMatch(/square-root scale/)
    expect(d).not.toMatch(/fitted mean with 95% band/)
    await client.close()
  })
})

describe('release-M5: the osmolality unit is marked unverified the same way everywhere', () => {
  function withOsmolality(): DerivedDataset {
    const s = makeDataset()
    s.registry.push(
      {
        id: 'urine.osmolality', label: 'Osmolality estimate', unit: 'mosm/kg', kind: 'measured', scope: 'void',
        valueType: 'number', trendable: true, description: 'x', formula: 'x', inputs: [], guard: 'x',
      },
      {
        id: 'urine.day.osmolality.median', label: 'Median osmolality estimate', unit: 'mosm/kg', kind: 'derived', scope: 'day',
        valueType: 'number', trendable: true, description: 'x', formula: 'x', inputs: [], guard: 'x',
      },
    )
    for (const sess of s.sessions) {
      for (const v of sess.voids) {
        v.osmolality = 600
        v.metrics['urine.osmolality'] = { v: 600, kind: 'measured' }
      }
    }
    for (const d of s.days) d.metrics['urine.day.osmolality.median'] = { v: 600 }
    s.baselines['urine.osmolality'] = s.days.map((d) => ({ day: d.day, value: 600, median: null, mad: null, n: 0 }))
    s.baselines['urine.day.osmolality.median'] = s.days.map((d) => ({ day: d.day, value: 600, median: null, mad: null, n: 0 }))
    return s
  }
  const expected = { unit: 'mosm/kg', unitVerified: false, unitNote: OSMOLALITY_UNIT_NOTE }

  it('the note says the unit is as reported by the device and not verified', () => {
    expect(OSMOLALITY_UNIT_NOTE).toMatch(/as reported by the device/)
    expect(OSMOLALITY_UNIT_NOTE).toMatch(/not verified/)
  })

  it('get_daily: the daily median and the per-void series carry the same annotation', () => {
    const s = withOsmolality()
    expect(getDaily(s, { metricId: 'urine.day.osmolality.median' })).toMatchObject(expected)
    expect(getDaily(s, { metricId: 'urine.osmolality' })).toMatchObject(expected)
  })

  it('compare_periods and list_metrics carry it too', () => {
    const s = withOsmolality()
    const args = { aFrom: '2025-03-01', aTo: '2025-03-05', bFrom: '2025-03-06', bTo: '2025-03-10' }
    expect(comparePeriods(s, { metricId: 'urine.day.osmolality.median', ...args })).toMatchObject(expected)
    const listed = (listMetrics(s, {}) as Obj).metrics.filter((m: Obj) => m.unit === 'mosm/kg')
    expect(listed).toHaveLength(2)
    for (const m of listed) expect(m).toMatchObject(expected)
  })

  it('get_session: the void field and the void metric value carry it', () => {
    const s = withOsmolality()
    const v = (getSession(s, { id: s.sessions[0]!.id }) as Obj).session.voids[0]
    expect(v.osmolality).toMatchObject({ v: 600, ...expected })
    expect(v.metrics['urine.osmolality']).toMatchObject({ v: 600, ...expected })
  })

  it('other units carry no annotation', () => {
    const r = getDaily(makeDataset(), { metricId: 'urine.day.volume' }) as Obj
    expect(r.unitVerified).toBeUndefined()
    expect(r.unitNote).toBeUndefined()
  })
})

describe('honesty-F8: ordinal daily output keeps every day in range', () => {
  function withBristolAndGap(): DerivedDataset {
    const s = makeDataset()
    s.registry.push({
      id: 'stool.bristol', label: 'Bristol type', unit: '{type}', kind: 'measured', scope: 'session',
      valueType: 'number', trendable: true, description: 'x', formula: 'x', inputs: [], guard: 'x',
    })
    // Days 03-04 and 03-05 are an observed gap: no sessions at all.
    s.sessions = s.sessions.filter((x) => x.localDay !== '2025-03-04' && x.localDay !== '2025-03-05')
    for (const d of s.days) {
      if (d.day === '2025-03-04' || d.day === '2025-03-05') {
        d.inGap = true
        d.sessionCount = 0
        d.voidCount = 0
        d.stoolCount = 0
      }
    }
    for (const sess of s.sessions) if (sess.hasStool) sess.metrics['stool.bristol'] = { v: 4 }
    s.baselines['stool.bristol'] = s.days.map((d) => ({ day: d.day, value: 4, median: null, mad: null, n: 0 }))
    return s
  }

  it('returns stool-free days with n 0 and gap days null with inGap and a reason', () => {
    const r = getDaily(withBristolAndGap(), { metricId: 'stool.bristol', from: '2025-03-01', to: '2025-03-08' }) as Obj
    expect(r.days.map((d: Obj) => d.day)).toEqual([
      '2025-03-01', '2025-03-02', '2025-03-03', '2025-03-04', '2025-03-05', '2025-03-06', '2025-03-07', '2025-03-08',
    ])
    const byDay = new Map<string, Obj>(r.days.map((d: Obj) => [d.day, d]))
    expect(byDay.get('2025-03-01')).toMatchObject({ n: 1 })
    expect(byDay.get('2025-03-02')).toEqual({ day: '2025-03-02', n: 0, counts: { '1': 0, '2': 0, '3': 0, '4': 0, '5': 0, '6': 0, '7': 0 } })
    const gap = byDay.get('2025-03-04')!
    expect(gap).toMatchObject({ n: null, counts: null, inGap: true })
    expect(gap.reason).toMatch(/gap/)
    expect(r.period).toMatchObject({ gapDays: 2 })
    expect(r.count).toBe(8)
  })

  it('returns a single session-free day outside a gap as no data, not as n 0 (honesty-F8 leftover)', () => {
    const s = withBristolAndGap()
    s.sessions = s.sessions.filter((x) => x.localDay !== '2025-03-07')
    for (const d of s.days) {
      if (d.day === '2025-03-07') {
        d.sessionCount = 0
        d.voidCount = 0
        d.stoolCount = 0
      }
    }
    const r = getDaily(s, { metricId: 'stool.bristol', from: '2025-03-01', to: '2025-03-08' }) as Obj
    const day = r.days.find((d: Obj) => d.day === '2025-03-07')
    expect(day).toMatchObject({ n: null, counts: null, noSessions: true })
    expect(day.inGap).toBeUndefined()
    expect(day.reason).toMatch(/no sessions/)
    expect(r.period).toMatchObject({ gapDays: 2, noSessionDays: 1 })
    // A day with sessions but no typed stool keeps n 0, and the note no longer claims n 0 for a session-free day.
    expect(r.days.find((d: Obj) => d.day === '2025-03-02')).toMatchObject({ n: 0 })
    expect(r.note).toMatch(/noSessions true/)
    const c = comparePeriods(s, {
      metricId: 'stool.bristol', aFrom: '2025-03-01', aTo: '2025-03-05', bFrom: '2025-03-06', bTo: '2025-03-10',
    }) as Obj
    expect(c.b.noSessionDays).toBe(1)
  })

  it('compare_periods reports the gap days of each period', () => {
    const r = comparePeriods(withBristolAndGap(), {
      metricId: 'stool.bristol', aFrom: '2025-03-01', aTo: '2025-03-05', bFrom: '2025-03-06', bTo: '2025-03-10',
    }) as Obj
    expect(r.a.gapDays).toBe(2)
    expect(r.b.gapDays).toBe(0)
  })
})
