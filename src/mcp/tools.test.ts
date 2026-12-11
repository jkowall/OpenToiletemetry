import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import {
  ToolInputError,
  closeMatches,
  comparePeriods,
  getDaily,
  getOverview,
  getSession,
  getSessions,
  listMetrics,
  runTool,
  WELLNESS_NOTE,
} from './tools.ts'
import { makeDataset } from './fixture.ts'
import { derive } from '../derive/index.ts'
import { realPeeOnly, realStoolOnly } from '../derive/real-shape.ts'
import { M } from '../contracts/metric-ids.ts'
import { UTC_SETTINGS, rawSession } from '../derive/testing.ts'
import { NON_AFFILIATION, WELLNESS_NOTE as LEGAL_WELLNESS_NOTE } from '../contracts/legal.ts'

const ds = makeDataset()
type Obj = Record<string, any>

describe('envelope', () => {
  it('composes the note from the shared legal contract, naming all four parties', () => {
    expect(WELLNESS_NOTE).toBe(`${LEGAL_WELLNESS_NOTE} ${NON_AFFILIATION}`)
    for (const party of ['Throne Science', 'OpenTelemetry', 'CNCF', 'Linux Foundation']) expect(WELLNESS_NOTE).toContain(party)
  })
  it('always carries the wellness note, and demo data when demo', () => {
    expect((getOverview(ds, {}) as Obj).note).toBe(WELLNESS_NOTE)
    const demo = getOverview(makeDataset({ demo: true }), {}) as Obj
    expect(demo.note).toContain(WELLNESS_NOTE)
    expect(demo.note).toContain('demo data')
    expect(demo.demo).toBe(true)
  })
})

describe('list_metrics', () => {
  it('lists all and filters by kind and scope', () => {
    expect((listMetrics(ds, {}) as Obj).count).toBe(ds.registry.length)
    const modeled = listMetrics(ds, { kind: 'modeled' }) as Obj
    expect(modeled.metrics.map((m: Obj) => m.id).sort()).toEqual(['urine.exit_velocity.peak'])
    const day = listMetrics(ds, { kind: 'derived', scope: 'day' }) as Obj
    expect(day.metrics.map((m: Obj) => m.id)).toEqual(['urine.day.volume', 'urine.day.qmax_at_300'])
  })
  it('rejects bad filters', () => {
    expect(() => listMetrics(ds, { kind: 'guessed' })).toThrow(ToolInputError)
    expect(() => listMetrics(ds, { scope: 5 })).toThrow(ToolInputError)
  })
})

describe('get_overview', () => {
  it('summarises coverage, lifetime and the fit with band', () => {
    const o = getOverview(ds, {}) as Obj
    expect(o.dateRange).toEqual({ from: '2025-03-01', to: '2025-03-10' })
    expect(o.sessionCount).toBe(ds.sessions.length)
    expect(o.lifetime['urine.lifetime.volume']).toMatchObject({ v: 10450, kind: 'derived' })
    expect(o.qmaxFit.qmaxAt300).toMatchObject({ v: 21.5, lo: 19, hi: 24, kind: 'derived' })
    expect(o.qmaxFit.label).toMatch(/^derived: /)
    expect(o.settings).toBeUndefined()
    expect(JSON.stringify(o)).not.toContain('bodyMass')
  })
  it('always states the demo flag', () => {
    expect((getOverview(ds, {}) as Obj).demo).toBe(false)
    expect((getOverview(makeDataset({ demo: true }), {}) as Obj).demo).toBe(true)
  })
  it('labels the fitted peak flow with the registry kind, whatever kind the value claims (mcp-03)', () => {
    const fit = { ...ds.qmaxFit!, qmaxAt300: { v: 21.5, kind: 'measured' as const } }
    const q = (getOverview(makeDataset({ qmaxFit: fit }), {}) as Obj).qmaxFit.qmaxAt300
    expect(q).toMatchObject({ v: 21.5, kind: 'derived' })
    // get_daily serves the same quantity with the same kind.
    const s = structuredClone(ds)
    s.days[0]!.metrics['urine.day.qmax_at_300'] = { v: 20, lo: 18, hi: 22 }
    s.baselines['urine.day.qmax_at_300'] = s.days.map((d) => ({ day: d.day, value: 20, median: null, mad: null, n: 0 }))
    expect((getDaily(s, { metricId: 'urine.day.qmax_at_300' }) as Obj).kind).toBe((getOverview(s, {}) as Obj).qmaxFit.qmaxAt300.kind)
  })
  it('falls back to modeled for the fit when the registry lacks its metric', () => {
    const s = makeDataset()
    s.registry = s.registry.filter((d) => d.id !== 'urine.day.qmax_at_300')
    const q = (getOverview(s, {}) as Obj).qmaxFit
    expect(q.qmaxAt300).toMatchObject({ v: 21.5, kind: 'modeled', lo: 19, hi: 24 })
    expect(q.label).toMatch(/^modeled: /)
  })
  it('handles a missing fit', () => {
    expect((getOverview(makeDataset({ qmaxFit: null }), {}) as Obj).qmaxFit).toBeNull()
  })
  it('labels the overview fit as the whole-dataset fit, not the trailing-window daily metric (honesty-F5)', () => {
    const q = (getOverview(makeDataset(), {}) as Obj).qmaxFit
    expect(q.qmaxAt300.scope).toBe('all eligible voids')
    expect(q.label).toContain('all eligible voids')
    expect(q.label).toContain('not the trailing-window daily series')
  })
})

describe('get_daily', () => {
  it('returns values with baseline median and mad', () => {
    const r = getDaily(ds, { metricId: 'urine.day.volume' }) as Obj
    expect(r.count).toBe(10)
    expect(r.days[0]).toMatchObject({ day: '2025-03-01', v: 1000, median: null, n: 0 })
    expect(r.days[9]).toMatchObject({ day: '2025-03-10', v: 1090, median: 1030, mad: 20 })
  })
  it('filters by date range', () => {
    const r = getDaily(ds, { metricId: 'urine.day.volume', from: '2025-03-04', to: '2025-03-05' }) as Obj
    expect(r.days.map((d: Obj) => d.day)).toEqual(['2025-03-04', '2025-03-05'])
  })
  it('unknown metric lists close matches', () => {
    expect(() => getDaily(ds, { metricId: 'urine.day.volum' })).toThrow(/urine\.day\.volume/)
    expect(() => getDaily(ds, { metricId: 'nonsense' })).toThrow(/Unknown metric id/)
  })
  it('refuses modeled, class and lifetime metrics', () => {
    expect(() => getDaily(ds, { metricId: 'urine.exit_velocity.peak' })).toThrow(/modeled/)
    expect(() => getDaily(ds, { metricId: 'stool.buoyancy' })).toThrow(/class/)
    expect(() => getDaily(ds, { metricId: 'urine.lifetime.volume' })).toThrow(/lifetime/)
  })
  it('a day value individually marked modeled is not trended and keeps kind and band', () => {
    const s = structuredClone(ds)
    s.days[9]!.metrics['urine.day.volume'] = { v: 5000, kind: 'modeled', lo: 4000, hi: 6000 }
    const row = (getDaily(s, { metricId: 'urine.day.volume' }) as Obj).days[9]
    expect(row).toMatchObject({ day: '2025-03-10', v: null, kind: 'modeled', lo: 4000, hi: 6000 })
    expect(row.reason).toMatch(/modeled/)
    const c = comparePeriods(s, { metricId: 'urine.day.volume', aFrom: '2025-03-01', aTo: '2025-03-05', bFrom: '2025-03-06', bTo: '2025-03-10' }) as Obj
    expect(c.b).toMatchObject({ n: 4, median: 1065 })
  })
  it('refuses absurdly long ids before fuzzy matching', () => {
    expect(() => getDaily(ds, { metricId: 'x'.repeat(10_000) })).toThrow(/too long/)
    expect(() => getSession(ds, { id: 'x'.repeat(10_000) })).toThrow(/too long/)
  })
  it('validates dates and argument shape', () => {
    expect(() => getDaily(ds, {})).toThrow(/metricId is required/)
    expect(() => getDaily(ds, { metricId: 'urine.day.volume', from: '2025-02-30' })).toThrow(/YYYY-MM-DD/)
    expect(() => getDaily(ds, { metricId: 'urine.day.volume', from: 'yesterday' })).toThrow(/YYYY-MM-DD/)
    expect(() => getDaily(ds, { metricId: 'urine.day.volume', from: '2025-03-05', to: '2025-03-01' })).toThrow(/after/)
    expect(() => getDaily(ds, 'x')).toThrow(/object/)
  })
})

describe('get_sessions', () => {
  it('returns compact summaries newest first', () => {
    const r = getSessions(ds, {}) as Obj
    expect(r.matched).toBe(ds.sessions.length)
    expect(r.sessions[0].localDay >= r.sessions.at(-1).localDay).toBe(true)
    const s = r.sessions.find((x: Obj) => x.id === 'sess-2025-03-01-a')
    expect(s).toMatchObject({
      localDay: '2025-03-01',
      localHour: 7,
      voidCount: 1,
      kinds: { hasStool: true, hasUrination: true },
    })
    expect(s.bristol).toMatchObject({ v: 4, kind: 'measured' })
    expect(s.voidVolumesMl).toEqual([{ v: 250, kind: 'measured', unit: 'mL', src: 'urine.volume' }])
    expect(s.timings.durationS).toEqual({ v: 300, kind: 'derived', unit: 's', src: 'endTime - startTime' })
    expect(s.timings.stoolTimeToFirstS).toMatchObject({ v: 40, kind: 'measured', unit: 's' })
    expect(s.rawSeries).toBeUndefined()
  })
  it('filters', () => {
    const stool = getSessions(ds, { hasStool: true }) as Obj
    expect(stool.sessions.every((s: Obj) => s.kinds.hasStool)).toBe(true)
    expect(stool.matched).toBe(5)
    const range = getSessions(ds, { from: '2025-03-02', to: '2025-03-03' }) as Obj
    expect(range.sessions.map((s: Obj) => s.localDay).sort()).toEqual(['2025-03-02', '2025-03-03'])
    expect((getSessions(ds, { hasUrination: false }) as Obj).matched).toBe(0)
  })
  it('applies and caps the limit', () => {
    const r = getSessions(ds, { limit: 2 }) as Obj
    expect(r.returned).toBe(2)
    expect(r.truncated).toBe(true)
    expect(r.sessions[0].id).toBe(ds.sessions.at(-1)!.id)
    expect((getSessions(ds, {}) as Obj).limit).toBe(50)
    expect((getSessions(ds, { limit: 99999 }) as Obj).limit).toBe(500)
  })
  it('caps a large result at 500 sessions', () => {
    const many = Array.from({ length: 700 }, (_, i) => ({ ...ds.sessions[0]!, id: `s${i}` }))
    const r = getSessions({ ...ds, sessions: many }, { limit: 10000 }) as Obj
    expect(r.matched).toBe(700)
    expect(r.returned).toBe(500)
  })
  it('validates input', () => {
    expect(() => getSessions(ds, { limit: 0 })).toThrow(/limit/)
    expect(() => getSessions(ds, { limit: 1.5 })).toThrow(/limit/)
    expect(() => getSessions(ds, { limit: '5' })).toThrow(/limit/)
    expect(() => getSessions(ds, { hasStool: 'yes' })).toThrow(/hasStool/)
    expect(() => getSessions(ds, { to: '2025-13-01' })).toThrow(/YYYY-MM-DD/)
  })
})

describe('get_session', () => {
  it('returns full detail; modeled values keep kind and band', () => {
    const r = getSession(ds, { id: 'sess-2025-03-01-a' }) as Obj
    const v = r.session.voids[0]
    expect(v.metrics['urine.exit_velocity.peak']).toEqual({ v: 3.2, kind: 'modeled', lo: 2.5, hi: 4.1, unit: 'm/s' })
    expect(v.metrics['urine.volume']).toMatchObject({ kind: 'measured', src: 'urine.volume' })
    expect(r.session.stool.bristol).toMatchObject({ v: 4, kind: 'measured' })
    expect(r.session.rawSeriesNames).toEqual(['urine.volume'])
    expect(r.session.rawSeries).toBeUndefined()
  })
  it('exposes avgFlowAvailable beside flowAvailable (F2: an average without a peak is still usable)', () => {
    const s = structuredClone(ds)
    Object.assign(s.sessions[0]!.voids[0]!, { qMaxMlS: null, flowAvailable: false, avgFlowAvailable: true })
    const v = (getSession(s, { id: s.sessions[0]!.id }) as Obj).session.voids[0]
    expect([v.flowAvailable, v.avgFlowAvailable]).toEqual([false, true])
    const both = (getSession(ds, { id: ds.sessions[0]!.id }) as Obj).session.voids[0]
    expect([both.flowAvailable, both.avgFlowAvailable]).toEqual([true, true])
  })
  it('derives avgFlowAvailable for a file written before the field existed, never contradicting flowAvailable', () => {
    const s = structuredClone(ds)
    const pair = s.sessions[0]!.voids[0]! as Partial<typeof ds.sessions[0]['voids'][0]>
    delete pair.avgFlowAvailable
    const v = (getSession(s, { id: s.sessions[0]!.id }) as Obj).session.voids[0]
    expect([v.flowAvailable, v.avgFlowAvailable]).toEqual([true, true])
    Object.assign(pair, { qMaxMlS: null, flowAvailable: false })
    const avgOnly = (getSession(s, { id: s.sessions[0]!.id }) as Obj).session.voids[0]
    expect([avgOnly.flowAvailable, avgOnly.avgFlowAvailable]).toEqual([false, true])
    Object.assign(pair, { qAvgMlS: null })
    const none = (getSession(s, { id: s.sessions[0]!.id }) as Obj).session.voids[0]
    expect(none.avgFlowAvailable).toBe(false)
    // an explicit flag is kept as supplied
    Object.assign(pair, { qAvgMlS: 9, avgFlowAvailable: false })
    expect((getSession(s, { id: s.sessions[0]!.id }) as Obj).session.voids[0].avgFlowAvailable).toBe(false)
  })
  it('a modeled value with no band still states kind and null band; null values keep reason', () => {
    const s = structuredClone(ds)
    s.sessions[0]!.voids[0]!.metrics['urine.exit_velocity.peak'] = { v: null, reason: 'no flow' }
    const v = (getSession(s, { id: s.sessions[0]!.id }) as Obj).session.voids[0].metrics['urine.exit_velocity.peak']
    expect(v).toMatchObject({ v: null, kind: 'modeled', lo: null, hi: null, reason: 'no flow' })
  })
  it('a value with no registry entry and no kind is marked unknown, never measured', () => {
    const s = structuredClone(ds)
    s.sessions[0]!.metrics['future.metric'] = { v: 7 }
    const v = (getSession(s, { id: s.sessions[0]!.id }) as Obj).session.metrics['future.metric']
    // Unknown kind is read cautiously; without a band the number is withheld (NUM-04).
    expect(v).toMatchObject({ v: null, kind: null, lo: null, hi: null, band: null })
    expect(v.reason).toMatch(/band/)
  })
  it('honours a per-value kind override', () => {
    const r = getSession(ds, { id: 'sess-2025-03-01-a' }) as Obj
    expect(r.session.metrics['session.duration'].kind).toBe('derived')
  })
  it('unknown id suggests close ids; id is required', () => {
    expect(() => getSession(ds, { id: 'sess-2025-03-01' })).toThrow(/sess-2025-03-01-a/)
    expect(() => getSession(ds, {})).toThrow(/id is required/)
  })
})

describe('compare_periods', () => {
  const base = { metricId: 'urine.day.volume' }
  it('computes medians, n and difference', () => {
    const r = comparePeriods(ds, { ...base, aFrom: '2025-03-01', aTo: '2025-03-07', bFrom: '2025-03-04', bTo: '2025-03-10' }) as Obj
    expect(r.a).toMatchObject({ n: 7, median: 1030 })
    expect(r.b).toMatchObject({ n: 7, median: 1060 })
    expect(r.difference).toBe(30)
    expect(r.caution).toBeUndefined()
  })
  it('cautions when either period has fewer than 7 days', () => {
    const r = comparePeriods(ds, { ...base, aFrom: '2025-03-01', aTo: '2025-03-03', bFrom: '2025-03-04', bTo: '2025-03-10' }) as Obj
    expect(r.caution).toMatch(/period A has only 3/)
    expect(r.caution).not.toMatch(/period B/)
  })
  it('empty period gives null median and difference', () => {
    const r = comparePeriods(ds, { ...base, aFrom: '2030-01-01', aTo: '2030-01-09', bFrom: '2025-03-01', bTo: '2025-03-10' }) as Obj
    expect(r.a).toMatchObject({ n: 0, median: null })
    expect(r.difference).toBeNull()
    expect(r.caution).toMatch(/period A has only 0/)
  })
  it('validates input and refuses modeled metrics', () => {
    expect(() => comparePeriods(ds, { ...base, aFrom: '2025-03-01', aTo: '2025-03-02' })).toThrow(/bFrom is required/)
    expect(() => comparePeriods(ds, { ...base, aFrom: '2025-03-05', aTo: '2025-03-02', bFrom: '2025-03-01', bTo: '2025-03-02' })).toThrow(/after/)
    expect(() =>
      comparePeriods(ds, { metricId: 'urine.exit_velocity.peak', aFrom: '2025-03-01', aTo: '2025-03-02', bFrom: '2025-03-01', bTo: '2025-03-02' }),
    ).toThrow(/modeled/)
    expect(() =>
      comparePeriods(ds, { metricId: 'urine.day.volme', aFrom: '2025-03-01', aTo: '2025-03-02', bFrom: '2025-03-01', bTo: '2025-03-02' }),
    ).toThrow(/urine\.day\.volume/)
  })
})

describe('helpers', () => {
  it('closeMatches ranks substring and near hits first', () => {
    const ids = ['urine.volume', 'urine.flow.max', 'stool.bristol', 'session.duration']
    expect(closeMatches('urine.volum', ids)[0]).toBe('urine.volume')
    expect(closeMatches('bristal', ids)[0]).toBe('stool.bristol')
  })
  it('runTool rejects unknown tools', () => {
    expect(() => runTool('drop_tables', ds, {})).toThrow(/Unknown tool/)
  })
})

describe('review round: modeled values are never trended (mcp-01, mcp-02)', () => {
  it('withholds the baseline of every day whose 28-day window holds a modeled value', () => {
    const s = structuredClone(ds)
    s.days[3]!.metrics['urine.day.volume'] = { v: 5000, kind: 'modeled', lo: 4000, hi: 6000 }
    const rows = (getDaily(s, { metricId: 'urine.day.volume' }) as Obj).days as Obj[]
    // Day 3 itself: no value; days 4..9 have day 3 in their window: no median, mad or n.
    expect(rows[3]).toMatchObject({ v: null, kind: 'modeled' })
    for (const row of rows.slice(4)) {
      expect(row).toMatchObject({ median: null, mad: null, n: null })
      expect(row.baselineReason).toMatch(/modeled/)
    }
    // Days before it keep their (clean) baseline.
    expect(rows[2]).toMatchObject({ v: 1020, n: 2 })
    expect(rows[2]?.baselineReason).toBeUndefined()
  })

  it('treats every day as modeled when all values are modeled: no number at all', () => {
    const s = structuredClone(ds)
    for (const d of s.days) d.metrics['urine.day.volume'] = { v: 1, kind: 'modeled' }
    const rows = (getDaily(s, { metricId: 'urine.day.volume' }) as Obj).days as Obj[]
    for (const row of rows) {
      expect(row.v).toBeNull()
      expect(typeof row.median === 'number' || typeof row.mad === 'number').toBe(false)
    }
  })

  it('applies the same check to session and void-scope values', () => {
    const s = structuredClone(ds)
    // In the fixture registry urine.volume is already a trendable, measured void metric.
    s.baselines['urine.volume'] = s.days.map((d, i) => ({ day: d.day, value: 250, median: i >= 1 ? 250 : null, mad: 0, n: i }))
    const firstOfDay5 = s.sessions.find((x) => x.localDay === s.days[5]!.day)!
    firstOfDay5.voids[0]!.metrics['urine.volume'] = { v: 250, kind: 'modeled' }
    const rows = (getDaily(s, { metricId: 'urine.volume' }) as Obj).days as Obj[]
    expect(rows[5]!.v).toBeNull()
    expect(rows[6]).toMatchObject({ median: null, mad: null })
    expect(rows[4]).toMatchObject({ v: 250, median: 250 })
  })

  it('treats an unknown per-value kind as modeled', () => {
    const s = structuredClone(ds)
    s.days[9]!.metrics['urine.day.volume'] = { v: 1090, kind: 'assumed' as never }
    const row = ((getDaily(s, { metricId: 'urine.day.volume' }) as Obj).days as Obj[])[9]
    expect(row).toMatchObject({ v: null, kind: 'modeled' })
  })

  it('refuses a metric whose registry entry is trendable false, or whose kind is unknown', () => {
    const s = structuredClone(ds)
    s.registry = s.registry.map((d) => (d.id === 'urine.day.volume' ? { ...d, trendable: false } : d))
    expect(() => getDaily(s, { metricId: 'urine.day.volume' })).toThrow(/not a trendable metric/)
    const u = structuredClone(ds)
    u.registry = u.registry.map((d) => (d.id === 'urine.day.volume' ? { ...d, kind: 'assumed' as never } : d))
    expect(() => getDaily(u, { metricId: 'urine.day.volume' })).toThrow(/modeled/)
    expect(() =>
      comparePeriods(u, { metricId: 'urine.day.volume', aFrom: '2025-03-01', aTo: '2025-03-02', bFrom: '2025-03-03', bTo: '2025-03-04' }),
    ).toThrow(/modeled/)
  })
})

describe('review round: record fields carry their kind (mcp-04)', () => {
  it('get_session wraps void, stool, timing and score fields', () => {
    const r = (getSession(ds, { id: 'sess-2025-03-01-a' }) as Obj).session
    const v = r.voids[0]
    expect(v.volumeMl).toMatchObject({ v: 250, kind: 'measured', src: 'urine.volume' })
    expect(v.qAvgMlS).toMatchObject({ v: 10, kind: 'measured', unit: 'mL/s' })
    expect(v.activeS).toMatchObject({ v: 20, kind: 'measured', unit: 's' })
    expect(v.osmolality).toMatchObject({ v: null, kind: 'measured', unitVerified: false })
    expect(r.durationS).toEqual({ v: 300, kind: 'derived', unit: 's', src: 'endTime - startTime' })
    expect(r.totalSessionS).toMatchObject({ v: 280, kind: 'measured', unit: 's' })
    expect(r.stool.buoyancy).toMatchObject({ v: 'sinking', kind: 'measured' })
    expect(r.stool.tpWads).toMatchObject({ v: 3, kind: 'measured' })
    expect(r.scores.bristolStoolScale).toEqual({ v: 4, kind: 'measured', src: 'scores.bristolStoolScale' })
  })

  it('uses the metric value, with its band, when derive produced one for the field', () => {
    const s = structuredClone(ds)
    s.sessions[0]!.voids[0]!.metrics['urine.volume'] = { v: 250, kind: 'modeled', lo: 200, hi: 300 }
    const v = (getSession(s, { id: s.sessions[0]!.id }) as Obj).session.voids[0]
    expect(v.volumeMl).toMatchObject({ v: 250, kind: 'modeled', lo: 200, hi: 300 })
    const summary = (getSessions(s, {}) as Obj).sessions.find((x: Obj) => x.id === s.sessions[0]!.id)
    expect(summary.voidVolumesMl[0]).toMatchObject({ kind: 'modeled', lo: 200, hi: 300 })
  })

  it('no bare number is left in a session summary', () => {
    const summary = (getSessions(ds, { limit: 1 }) as Obj).sessions[0] as Obj
    for (const value of [...summary.voidVolumesMl, ...Object.values(summary.timings as Obj)]) {
      expect(typeof value).toBe('object')
      expect(value).toHaveProperty('kind')
    }
  })
})

describe('round 2: aggregates, ordinal metrics, null durations and scores', () => {
  /** A session-scope baseline series (one daily median per day), as derive produces it. */
  function withSessionBaseline() {
    const s = makeDataset()
    s.baselines['session.duration'] = s.days.map((d, i) => ({ day: d.day, value: 300 + i, median: i >= 7 ? 303 : null, mad: i >= 7 ? 2 : null, n: i }))
    return s
  }

  it('serves a session-scope metric per day as a derived daily median, never as measured (math-02)', () => {
    const r = getDaily(withSessionBaseline(), { metricId: 'session.duration' }) as Obj
    expect(r).toMatchObject({ kind: 'derived', aggregate: 'daily_median', observationKind: 'measured' })
    expect(r.label).toBe('Daily median of Session duration')
    expect(r.days[9]).toMatchObject({ v: 309, median: 303 })
    expect(r.days.some((d: Obj) => d.kind === 'measured')).toBe(false)
  })

  it('keeps the registry kind for a day-scope metric', () => {
    const r = getDaily(ds, { metricId: 'urine.day.volume' }) as Obj
    expect(r).toMatchObject({ kind: 'derived', aggregate: 'day_value', label: 'Daily urine volume' })
    expect(r.observationKind).toBeUndefined()
  })

  it('compare_periods labels a session-scope comparison as derived daily medians', () => {
    const r = comparePeriods(withSessionBaseline(), { metricId: 'session.duration', aFrom: '2025-03-01', aTo: '2025-03-05', bFrom: '2025-03-06', bTo: '2025-03-10' }) as Obj
    expect(r).toMatchObject({ kind: 'derived', aggregate: 'daily_median', observationKind: 'measured' })
    expect(r.basis).toMatch(/daily medians/)
  })

  it('reproduces math-02 on the demo: the June 30 Bristol median is not served as a measured 3.5', () => {
    const demo = JSON.parse(readFileSync(new URL('../../fixtures/demo/derived.json', import.meta.url), 'utf8'))
    const bristol = getDaily(demo, { metricId: 'stool.bristol' }) as Obj
    expect(JSON.stringify(bristol)).not.toMatch(/"median"|"mad"/)
    expect(bristol.days.every((d: Obj) => d.v === undefined)).toBe(true)
    const duration = getDaily(demo, { metricId: 'session.duration' }) as Obj
    expect(duration).toMatchObject({ kind: 'derived', aggregate: 'daily_median' })
  })

  it('reproduces math-18 on the demo: the overview fit uses the registry kind', () => {
    const demo = JSON.parse(readFileSync(new URL('../../fixtures/demo/derived.json', import.meta.url), 'utf8'))
    const regKind = demo.registry.find((d: Obj) => d.id === 'urine.day.qmax_at_300').kind
    const q = (getOverview(demo, {}) as Obj).qmaxFit
    expect(q.qmaxAt300.kind).toBe(regKind)
    expect(q.label.startsWith(`${regKind}:`)).toBe(true)
  })

  function withBristol() {
    const s = makeDataset()
    s.registry.push({
      id: 'stool.bristol', label: 'Bristol type', unit: '{type}', kind: 'measured', scope: 'session',
      valueType: 'number', trendable: true, description: 'x', formula: 'x', inputs: [], guard: 'x',
    })
    const types = [4, 3, 4, 6, 2]
    let k = 0
    for (const sess of s.sessions) if (sess.hasStool) sess.metrics['stool.bristol'] = { v: types[k++ % types.length]! }
    s.baselines['stool.bristol'] = s.days.map((d) => ({ day: d.day, value: 3.5, median: 3, mad: 2, n: 7 }))
    return s
  }

  it('returns Bristol category counts for the period instead of a median and MAD band', () => {
    const r = getDaily(withBristol(), { metricId: 'stool.bristol' }) as Obj
    // Counts are arithmetic on observations: derived, unit {count} (g3r-014).
    expect(r).toMatchObject({ aggregate: 'category_counts', ordinal: true, kind: 'derived', unit: '{count}', observationKind: 'measured' })
    expect(r.period.counts).toEqual({ '1': 0, '2': 1, '3': 1, '4': 2, '5': 0, '6': 1, '7': 0 })
    expect(r.period.n).toBe(5)
    expect(r.days[0]).toEqual({ day: '2025-03-01', n: 1, counts: { '1': 0, '2': 0, '3': 0, '4': 1, '5': 0, '6': 0, '7': 0 } })
    expect(JSON.stringify(r)).not.toMatch(/"median"|"mad"|3\.5/)
    const narrow = getDaily(withBristol(), { metricId: 'stool.bristol', from: '2025-03-05', to: '2025-03-10' }) as Obj
    expect(narrow.period).toMatchObject({ from: '2025-03-05', to: '2025-03-10', n: 3 })
  })

  it('compare_periods returns Bristol counts per period, no median difference', () => {
    const r = comparePeriods(withBristol(), { metricId: 'stool.bristol', aFrom: '2025-03-01', aTo: '2025-03-04', bFrom: '2025-03-05', bTo: '2025-03-10' }) as Obj
    expect(r.a.counts['4']).toBe(1)
    expect(r.b.n).toBe(3)
    expect(r.difference).toBeUndefined()
    expect(JSON.stringify(r)).not.toMatch(/"median"/)
  })

  it('returns an unknown duration as null with its reason, never 0', () => {
    const s = makeDataset()
    s.sessions[0]!.durationS = null
    const r = (getSession(s, { id: s.sessions[0]!.id }) as Obj).session
    expect(r.durationS).toMatchObject({ v: null, kind: 'derived', reason: expect.stringMatching(/unknown/) })
    const summary = (getSessions(s, {}) as Obj).sessions.find((x: Obj) => x.id === s.sessions[0]!.id)
    expect(summary.timings.durationS).toMatchObject({ v: null, reason: expect.stringMatching(/unknown/) })
  })

  it('a photo or manual entry has no duration because the device did not time it, never 0', () => {
    for (const type of ['APP_IMAGE', 'manual']) {
      const s = makeDataset()
      s.sessions[0]!.type = type
      s.sessions[0]!.durationS = null
      const r = (getSession(s, { id: s.sessions[0]!.id }) as Obj).session
      expect(r.durationS, type).toEqual({
        v: null,
        kind: 'derived',
        unit: 's',
        src: 'endTime - startTime',
        reason: 'not timed by the device (photo or manual entry)',
      })
    }
  })

  it('returns a partial day total as null with its reason', () => {
    const s = makeDataset()
    s.days[4]!.metrics['urine.day.volume'] = { v: null, reason: 'incomplete: 1 of 3 voids has no volume' }
    s.baselines['urine.day.volume']![4]!.value = null
    const row = (getDaily(s, { metricId: 'urine.day.volume' }) as Obj).days[4]
    expect(row).toMatchObject({ day: '2025-03-05', v: null, reason: 'incomplete: 1 of 3 voids has no volume' })
    expect(JSON.stringify(row)).not.toMatch(/"v":0/)
  })

  it('validates vendor scores against their documented ranges', () => {
    const s = makeDataset()
    s.sessions[0]!.scores = { bristolStoolScale: 8, gutHealthScore: 125, bathroomHabitsScore: 3, hydrationScore: 250 }
    const scores = (getSession(s, { id: s.sessions[0]!.id }) as Obj).session.scores
    expect(scores.bristolStoolScale).toMatchObject({ v: null, reason: expect.stringMatching(/range 1 to 7/) })
    expect(scores.gutHealthScore).toMatchObject({ v: null, reason: expect.stringMatching(/range 0 to 100/) })
    expect(scores.bathroomHabitsScore).toMatchObject({ v: 3, kind: 'measured' })
    expect(scores.hydrationScore).toMatchObject({ v: 250 })
    expect(JSON.stringify(scores)).not.toContain('125')
  })
})

describe('real-shaped sessions (F5, F12)', () => {
  const real = derive(
    [
      realPeeOnly({ id: 'real-pee-1', startMs: Date.parse('2026-12-01T08:00:00Z'), userInputs: 'empty' }),
      realStoolOnly({ id: 'real-stool-1', startMs: Date.parse('2026-12-01T09:00:00Z'), userInputs: 'empty' }),
      realStoolOnly({ id: 'real-stool-2', startMs: Date.parse('2026-12-01T10:00:00Z'), userInputs: ['bloating'] }),
    ],
    UTC_SETTINGS,
    { generatedAt: '2026-12-09T00:00:00Z', demo: true },
  )

  it('an empty JSON array user input is not counted as withheld text', () => {
    const s = (getSession(real, { id: 'real-stool-1' }) as Obj).session
    expect(s.untrustedTextWithheld).toMatchObject({ userFeatures: 0, userSymptoms: 0 })
    const entered = (getSession(real, { id: 'real-stool-2' }) as Obj).session
    expect(entered.untrustedTextWithheld).toMatchObject({ userFeatures: 1, userSymptoms: 0 })
  })

  it('a pee-only visit with a zero active-time.poo row has no stool record', () => {
    const s = (getSession(real, { id: 'real-pee-1' }) as Obj).session
    expect(s.stool).toBeNull()
    expect(s.stoolSession).toBe(false)
    expect(s.voids).toHaveLength(1)
    expect(s.untrustedTextWithheld).toMatchObject({ userFeatures: 0, userSymptoms: 0 })
  })

  it('a timing-only stool record (hasStool false, active-time.poo > 0) never reports a measured stool active time', () => {
    const pee = realPeeOnly({ id: 'real-pee-timing', startMs: Date.parse('2026-12-01T11:00:00Z'), userInputs: 'empty' })
    pee.metrics = (pee.metrics ?? []).map((m) => (m.series === 'active-time.poo' ? { ...m, value: '30000000' } : m))
    expect(pee.hasStool).toBe(false)
    const ds2 = derive([pee], UTC_SETTINGS, { generatedAt: '2026-12-09T00:00:00Z', demo: true })
    const derived = ds2.sessions[0]!
    // derive keeps the record (positive timing) and withholds the metric (W1)
    expect(derived.stool!.activeS).toBe(30)
    expect(derived.metrics[M.stoolActiveTime]).toMatchObject({ v: null, reason: 'no stool in this session' })
    const s = (getSession(ds2, { id: 'real-pee-timing' }) as Obj).session
    expect(s.stoolSession).toBe(false)
    expect(s.stool.note).toMatch(/not a stool session/)
    // the registry's null and reason, not the raw 30 s from active-time.poo
    expect(s.stool.activeS).toMatchObject({ v: null, reason: 'no stool in this session' })
    expect(JSON.stringify(s.stool)).not.toMatch(/"v":30\b/)
    const summary = (getSessions(ds2, {}) as Obj).sessions[0]
    expect(summary.kinds).toMatchObject({ hasStool: false, stoolSession: false })
  })

  it('a real stool visit is a stool session and keeps its measured stool active time', () => {
    const s = (getSession(real, { id: 'real-stool-1' }) as Obj).session
    expect(s.stoolSession).toBe(true)
    expect(s.stool.note).toBeUndefined()
    expect(s.stool.activeS).toMatchObject({ v: 130, kind: 'measured' })
  })
})

describe('get_daily carries the day value note (review of PR #3)', () => {
  // by hand: 95 s + 125 s = 220 s; the photo entry at 12:00 is left out of the total
  const at = (hm: string) => `2026-12-01T${hm}:00Z`
  const visit = (id: string, hm: string, s: number) =>
    rawSession({ id, startTime: at(hm), endTime: new Date(Date.parse(at(hm)) + s * 1000).toISOString() })
  const photo = rawSession({ id: 'p1', type: 'APP_IMAGE', startTime: at('12:00'), endTime: at('12:00'), hasStool: true })
  const note = '2 of 3 records are visits with a duration; 1 photo or manual entry is left out'

  it('a total that left a photo entry out says so', () => {
    const d = derive([visit('v1', '08:00', 95), photo, visit('v2', '10:00', 125)], UTC_SETTINGS, { generatedAt: '2026-12-09T00:00:00Z', demo: true })
    const r = getDaily(d, { metricId: M.daySeatedTime }) as Obj
    expect(r.days.find((x: Obj) => x.day === '2026-12-01')).toMatchObject({ day: '2026-12-01', v: 220, src: note })
  })

  it('a total that left nothing out carries no note', () => {
    const d = derive([visit('v1', '08:00', 95), visit('v2', '10:00', 125)], UTC_SETTINGS, { generatedAt: '2026-12-09T00:00:00Z', demo: true })
    const row = (getDaily(d, { metricId: M.daySeatedTime }) as Obj).days.find((x: Obj) => x.day === '2026-12-01')
    expect(row).toMatchObject({ v: 220 })
    expect(row).not.toHaveProperty('src')
  })
})
