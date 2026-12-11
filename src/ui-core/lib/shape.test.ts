import { beforeAll, describe, expect, it } from 'vitest'
import type { DerivedDataset, DerivedSession, MetricDef } from '../../contracts/derived.ts'
import { M } from '../../contracts/metric-ids.ts'
import { makeSampleDataset } from '../dev/make-sample.ts'
import { validateDataset } from './data.ts'
import { fmtHour } from './format.ts'
import {
  bristolCalendar,
  countsText,
  lifetimeNotes,
  ordinalWindows,
  colorRibbon,
  droppedSessionsText,
  filterRegistry,
  flatVoids,
  groupSwatchesByDay,
  flowPoints,
  groupSessionMetrics,
  metricPrefix,
  rawRowsForMetric,
  registryIndex,
  sessionKind,
  stoolHourCounts,
  stoolTimingSegments,
  trendableGroups,
  trendSeries,
  trendSummary,
  trendView,
  voidHour,
  wadsVsBristol,
} from './shape.ts'

let ds: DerivedDataset
beforeAll(() => {
  ds = makeSampleDataset()
})

describe('sessionKind', () => {
  const none = { stool: null, voids: [] }
  it('classifies by stool and urination flags', () => {
    expect(sessionKind({ hasStool: true, hasUrination: true, ...none })).toBe('both')
    expect(sessionKind({ hasStool: true, hasUrination: false, ...none })).toBe('stool')
    expect(sessionKind({ hasStool: false, hasUrination: true, ...none })).toBe('urine')
    expect(sessionKind({ hasStool: false, hasUrination: false, ...none })).toBe('other')
  })

  // the same rule as the session header (records.ts sessionType), so the timeline and the
  // header never disagree
  const sample = makeSampleDataset()
  const voidRecord = sample.sessions.flatMap((s) => s.voids)[0]!
  const stoolRecord = sample.sessions.find((s) => s.stool !== null)!.stool!

  it('a Bristol type or a stool class without the hasStool flag is a stool (isStoolSession)', () => {
    expect(sessionKind({ hasStool: false, hasUrination: false, stool: { ...stoolRecord, bristol: 4 }, voids: [] })).toBe('stool')
    expect(
      sessionKind({ hasStool: false, hasUrination: false, stool: { ...stoolRecord, bristol: null, volume: 'small' }, voids: [] }),
    ).toBe('stool')
  })

  it('a timing-only stool record is not a stool', () => {
    const timingOnly = { ...stoolRecord, bristol: null, volume: null, diameter: null, buoyancy: null, activeS: 30 }
    expect(sessionKind({ hasStool: false, hasUrination: false, stool: timingOnly, voids: [] })).toBe('other')
    expect(sessionKind({ hasStool: false, hasUrination: false, stool: timingOnly, voids: [voidRecord] })).toBe('urine')
  })

  it('a void without the hasUrination flag is a urine session, so the label "1 void" matches the kind', () => {
    expect(sessionKind({ hasStool: false, hasUrination: false, stool: null, voids: [voidRecord] })).toBe('urine')
    expect(sessionKind({ hasStool: true, hasUrination: false, stool: null, voids: [voidRecord] })).toBe('both')
  })
})

describe('trendableGroups', () => {
  it('never offers modeled, non-trendable or class metrics', () => {
    const groups = trendableGroups(ds.registry)
    const all = groups.flatMap((g) => g.metrics)
    expect(all.length).toBeGreaterThan(10)
    for (const d of all) {
      expect(d.kind).not.toBe('modeled')
      expect(d.trendable).toBe(true)
      expect(d.valueType).toBe('number')
    }
    expect(all.map((d) => d.id)).not.toContain(M.stoolLength)
    expect(all.map((d) => d.id)).not.toContain(M.urineFlowMax)
  })
  it('does not offer a trendable entry whose kind is unknown', () => {
    const odd = { ...(ds.registry.find((d) => d.trendable) as MetricDef), id: 'x.future', kind: 'estimated' as never }
    expect(trendableGroups([odd])).toEqual([])
  })
  it('groups by id prefix in a stable order', () => {
    const groups = trendableGroups(ds.registry)
    expect(groups.map((g) => g.prefix)).toEqual([...groups.map((g) => g.prefix)].sort())
    for (const g of groups) for (const m of g.metrics) expect(metricPrefix(m.id)).toBe(g.prefix)
  })
})

describe('trendSeries', () => {
  it('returns one point per day with a band only when the baseline exists', () => {
    // the median void volume: the day total is absent on most sample days, because the device
    // reports no volume for a urination in a visit with stool (F1)
    const pts = trendSeries(ds, M.dayMedianVoid)
    expect(pts).toHaveLength(ds.days.length)
    const early = pts[0]
    expect(early?.lo).toBeNull()
    const withBand = pts.filter((p) => p.lo !== null && p.hi !== null)
    expect(withBand.length).toBeGreaterThan(0)
    for (const p of withBand) expect((p.hi as number) - (p.lo as number)).toBeGreaterThanOrEqual(0)
  })
  it('scales the band by 1.4826 times the MAD', () => {
    const small: DerivedDataset = {
      ...ds,
      baselines: { x: [{ day: '2026-01-01', value: 5, median: 10, mad: 2, n: 20 }] },
    }
    const [p] = trendSeries(small, 'x', 2)
    expect(p?.lo).toBeCloseTo(10 - 2 * 1.4826 * 2, 10)
    expect(p?.hi).toBeCloseTo(10 + 2 * 1.4826 * 2, 10)
  })
  it('falls back to day values when a metric has no baseline entry', () => {
    const pts = trendSeries({ ...ds, baselines: {} }, M.daySessionCount)
    expect(pts).toHaveLength(ds.days.length)
    expect(pts.every((p) => p.median === null)).toBe(true)
  })
  it('summarises without throwing on an empty series', () => {
    expect(trendSummary([], 'X', 'mL')).toContain('no daily values')
    expect(trendSummary(trendSeries(ds, M.daySessionCount), 'Sessions', '')).toContain('days with values')
  })
})

describe('voids', () => {
  it('flattens every void with a local hour inside 0..24', () => {
    const rows = flatVoids(ds)
    expect(rows.length).toBe(ds.sessions.reduce((a, s) => a + s.voids.length, 0))
    for (const r of rows) {
      expect(r.hour).toBeGreaterThanOrEqual(0)
      expect(r.hour).toBeLessThan(24)
    }
  })
  it('offsets the hour by the void row time and wraps past midnight', () => {
    const s = { start: '2026-01-01T23:50:00Z', localHour: 23.83 }
    expect(voidHour(s, { t: null })).toBe(23.83)
    expect(voidHour(s, { t: '2026-01-02T00:10:00Z' })).toBeCloseTo(0.1633, 3)
    expect(voidHour(s, { t: 'garbage' })).toBe(23.83)
  })
  it('keeps only voids with usable flow and marks eligibility at 150 mL', () => {
    const pts = flowPoints(ds)
    expect(pts.length).toBeGreaterThan(20)
    for (const p of pts) expect(p.eligible).toBe(p.v >= 150)
    expect(pts.length).toBeLessThanOrEqual(flatVoids(ds).length)
  })
  it('orders the colour ribbon by time and drops voids without a colour', () => {
    const r = colorRibbon(ds)
    for (let i = 1; i < r.length; i++) expect(Date.parse((r[i] as { when: string }).when)).toBeGreaterThanOrEqual(Date.parse((r[i - 1] as { when: string }).when))
    for (const s of r) expect(s.hex).toMatch(/^#[0-9a-f]{6}$/)
  })
})

describe('colour ribbon grouping', () => {
  it('groups consecutive swatches by day with unique keys even when a day recurs', () => {
    const sw = (key: string, day: string) => ({ key, sessionId: key, hex: '#e8d87a', when: '', day, hour: 0, volumeMl: null, osmolality: null })
    const g = groupSwatchesByDay([sw('1', 'A'), sw('2', 'A'), sw('3', 'B'), sw('4', 'A')])
    expect(g.map((x) => x.day)).toEqual(['A', 'B', 'A'])
    expect(g.map((x) => x.swatches.length)).toEqual([2, 1, 1])
    expect(new Set(g.map((x) => x.key)).size).toBe(3)
  })
  it('only paints colours in the normalised #rrggbb form', () => {
    const s = ds.sessions.find((x) => x.voids.length > 0) as DerivedSession
    const v0 = s.voids[0] as DerivedSession['voids'][number]
    const odd: DerivedDataset = {
      ...ds,
      sessions: [{ ...s, voids: [{ ...v0, key: 'k1', colorHex: 'red;background:url(x)' }, { ...v0, key: 'k2', colorHex: '#aabbcc' }] }],
    }
    expect(colorRibbon(odd).map((r) => r.key)).toEqual(['k2'])
  })
})

describe('stool shaping', () => {
  it('builds a calendar cell for every day with consistent weekday positions', () => {
    const cells = bristolCalendar(ds)
    expect(cells).toHaveLength(ds.days.length)
    for (const c of cells) {
      expect(c.weekday).toBeGreaterThanOrEqual(0)
      expect(c.weekday).toBeLessThan(7)
    }
    // 2026-11-01 is a Sunday: weekday index 6, week 0
    expect(cells[0]).toMatchObject({ day: '2026-11-01', weekday: 6, week: 0 })
    expect(cells[1]).toMatchObject({ day: '2026-11-02', weekday: 0, week: 1 })
  })
  it('counts stool sessions into 24 hour bins', () => {
    const bins = stoolHourCounts(ds)
    expect(bins).toHaveLength(24)
    expect(bins.reduce((a, b) => a + b.count, 0)).toBe(ds.sessions.filter((s) => s.stool).length)
  })
  it('emits timing segments in phase order per session and respects the limit', () => {
    const segs = stoolTimingSegments(ds, 5)
    const labels = new Set(segs.map((s) => s.label))
    expect(labels.size).toBeLessThanOrEqual(5)
    expect(segs.slice(0, 3).map((s) => s.phase)).toEqual(['Time to first', 'Active evacuation', 'Wrap-up'])
  })
  it('gives two stool sessions in the same hour separate bars', () => {
    const template = ds.sessions.find((s) => s.stool && s.stool.timeToFirstS !== null) as DerivedSession
    const mk = (id: string, localHour: number): DerivedSession => ({ ...template, id, localDay: '2026-11-05', localHour })
    const two: DerivedDataset = { ...ds, sessions: [mk('a', 7.25), mk('b', 7.25), mk('c', 7.5)] }
    const segs = stoolTimingSegments(two, 30)
    const labelsBySession = new Map<string, Set<string>>()
    for (const s of segs) labelsBySession.set(s.sessionId, (labelsBySession.get(s.sessionId) ?? new Set()).add(s.label))
    const labels = [...labelsBySession.values()].map((set) => [...set])
    for (const l of labels) expect(l).toHaveLength(1)
    expect(new Set(labels.flat()).size).toBe(3)
    expect(labelsBySession.get('a')).toEqual(new Set(['2026-11-05 07:15']))
    expect(labelsBySession.get('b')).toEqual(new Set(['2026-11-05 07:15 (2)']))
  })
  it('pairs Bristol type with paper use only when both exist', () => {
    const pairs = wadsVsBristol(ds)
    expect(pairs.length).toBeGreaterThan(0)
    const sessionsWithBoth = ds.sessions.filter((s) => s.stool && s.stool.bristol !== null && s.stool.tpWads !== null)
    expect(pairs).toHaveLength(sessionsWithBoth.length)
  })
})

describe('session detail shaping', () => {
  it('groups every metric value by effective kind, including per void values', () => {
    const s = ds.sessions.find((x) => x.stool && x.voids.length > 0 && x.voids.some((v) => v.flowAvailable)) ?? (ds.sessions[0] as DerivedSession)
    const g = groupSessionMetrics(s, registryIndex(ds.registry))
    const total = Object.keys(s.metrics).length + s.voids.reduce((a, v) => a + Object.keys(v.metrics).length, 0)
    expect(g.measured.length + g.derived.length + g.modeled.length).toBe(total)
    expect(g.modeled.every((r) => r.def?.kind === 'modeled' || r.mv.kind === 'modeled')).toBe(true)
    expect(g.modeled.map((r) => r.id)).toContain(M.stoolLength)
  })
  it('honours a per-value kind override', () => {
    const defs = new Map<string, MetricDef>([['m', { ...(ds.registry[0] as MetricDef), id: 'm', kind: 'measured' }]])
    const s = { ...(ds.sessions[0] as DerivedSession), voids: [], metrics: { m: { v: 1, kind: 'derived' as const } } }
    const g = groupSessionMetrics(s, defs)
    expect(g.derived.map((r) => r.id)).toEqual(['m'])
    expect(g.measured).toHaveLength(0)
  })
  it('files a value with an unknown kind as modeled instead of throwing', () => {
    const s = { ...(ds.sessions[0] as DerivedSession), voids: [], metrics: { m: { v: 1, kind: 'guess' as never } } }
    const g = groupSessionMetrics(s, new Map())
    expect(g.modeled.map((r) => r.id)).toEqual(['m'])
  })
  it('tolerates metric ids missing from the registry', () => {
    const s = { ...(ds.sessions[0] as DerivedSession), voids: [], metrics: { 'future.metric': { v: 2 } } }
    const g = groupSessionMetrics(s, new Map())
    expect(g.derived[0]?.def).toBeUndefined()
  })
  it('finds raw rows for registry inputs and for the value source', () => {
    const s = ds.sessions.find((x) => x.rawSeries['urine.volume']) as DerivedSession
    const def = ds.registry.find((d) => d.id === M.urineVolume)
    expect(rawRowsForMetric(s, def, { v: 1 })[0]?.series).toBe('urine.volume')
    expect(rawRowsForMetric(s, undefined, { v: 1, src: 'urine.volume' })[0]?.series).toBe('urine.volume')
    expect(rawRowsForMetric(s, undefined, undefined)).toEqual([])
  })
  it('follows inputs that are metrics down to raw series (intermittency has no direct raw input)', () => {
    const s = ds.sessions.find((x) =>
      x.voids.some((v) => typeof v.metrics[M.urineIntermittency]?.v === 'number') &&
      ['urine.volume', 'urine.flow.avg', 'active-time.pee'].every((k) => (x.rawSeries[k]?.length ?? 0) > 0),
    ) as DerivedSession
    expect(s).toBeDefined()
    const def = ds.registry.find((d) => d.id === M.urineIntermittency)
    const v = s.voids.find((x) => typeof x.metrics[M.urineIntermittency]?.v === 'number')!
    const mv = v.metrics[M.urineIntermittency]
    // without the registry nothing in its inputs is a raw series
    expect(rawRowsForMetric(s, def, mv)).toEqual([])
    const series = rawRowsForMetric(s, def, mv, ds.registry).map((g) => g.series)
    expect(series).toEqual(expect.arrayContaining(['urine.volume', 'urine.flow.avg', 'active-time.pee']))
    expect(rawRowsForMetric(s, def, mv, registryIndex(ds.registry)).map((g) => g.series)).toEqual(series)
  })
  it('splits a joined source field and survives a registry cycle', () => {
    const s = { ...(ds.sessions[0] as DerivedSession), rawSeries: { a: [{ series: 'a', timestamp: 't', value: '1' }], b: [{ series: 'b', timestamp: 't', value: '2' }] } }
    const cyc = [
      { ...(ds.registry[0] as MetricDef), id: 'x', inputs: ['y'] },
      { ...(ds.registry[0] as MetricDef), id: 'y', inputs: ['x', 'b'] },
    ]
    expect(rawRowsForMetric(s, undefined, { v: 1, src: 'a+b' }).map((g) => g.series)).toEqual(['a', 'b'])
    expect(rawRowsForMetric(s, cyc[0], { v: 1 }, cyc).map((g) => g.series)).toEqual(['b'])
  })
})

describe('filterRegistry', () => {
  it('returns everything sorted for an empty query', () => {
    const all = filterRegistry(ds.registry, '  ')
    expect(all).toHaveLength(ds.registry.length)
    expect(all.map((d) => d.id)).toEqual([...all.map((d) => d.id)].sort((a, b) => a.localeCompare(b)))
  })
  it('requires every term to match somewhere, case-insensitively', () => {
    const hits = filterRegistry(ds.registry, 'OSMOLALITY median')
    expect(hits.map((d) => d.id)).toContain(M.dayOsmolalityMedian)
    expect(hits.map((d) => d.id)).not.toContain(M.urineVolume)
  })
  it('matches citations', () => {
    expect(filterRegistry(ds.registry, 'bray').length).toBeGreaterThan(0)
    expect(filterRegistry(ds.registry, 'zzzz-no-such-thing')).toEqual([])
  })
})

describe('fix2 math-19: void local time across a DST change', () => {
  it('formats the void hour from its own timestamp in the dataset zone (America/New_York, 2026-11-01)', () => {
    // 05:59Z is 01:59 EDT; the clock then falls back, so 06:01Z is 01:01 EST, not 02:01.
    const s = { start: '2026-11-01T05:59:00Z', localHour: 1 + 59 / 60 }
    const h = voidHour(s, { t: '2026-11-01T06:01:00Z' }, 'America/New_York')
    expect(fmtHour(h)).toBe('01:01')
    expect(fmtHour(voidHour(s, { t: null }, 'America/New_York'))).toBe('01:59')
  })
  it('flatVoids uses the dataset time zone', () => {
    const base = ds.sessions[0] as DerivedSession
    const session: DerivedSession = {
      ...base,
      id: 'dst',
      start: '2026-11-01T05:59:00Z',
      localDay: '2026-11-01',
      localHour: 1 + 59 / 60,
      voids: [{ ...(base.voids[0] ?? ({} as never)), key: 'dst#v0', index: 0, t: '2026-11-01T06:01:00Z' }],
    }
    const tz: DerivedDataset = { ...ds, settings: { ...ds.settings, timezone: 'America/New_York' }, sessions: [session] }
    expect(fmtHour((flatVoids(tz)[0] as { hour: number }).hour)).toBe('01:01')
  })
})

describe('fix2 math-02 and math-16: trend presentation', () => {
  const def = (id: string): MetricDef => ds.registry.find((d) => d.id === id) as MetricDef
  it('titles a void- or session-scope trend as a derived daily median', () => {
    const v = trendView(def(M.stoolBristol))
    expect(v.dailyMedian).toBe(true)
    expect(v.title).toBe('Daily median of Bristol type')
    expect(v.kind).toBe('derived')
    expect(v.caption).toMatch(/individual observations keep their own provenance \(measured\)/)
    const d = trendView(def(M.sessionDuration))
    expect(d.title).toBe('Daily median of session duration')
    expect(d.kind).toBe('derived')
    expect(trendView(def(M.urineVolume)).kind).toBe('derived')
  })
  it('keeps the registry kind for a day-scope metric', () => {
    const v = trendView(def(M.dayUrineVolume))
    expect(v.dailyMedian).toBe(false)
    expect(v.kind).toBe(def(M.dayUrineVolume).kind)
    expect(v.title).toBe(def(M.dayUrineVolume).label)
  })
  it('never draws a median +/- MAD band for the Bristol type (audit case: median 3, MAD 2, n 7)', () => {
    const base = ds.sessions.find((s) => s.stool) as DerivedSession
    const types = [1, 2, 3, 3, 3, 5, 6]
    const sessions = types.map((t, i) => ({
      ...base,
      id: `b${i}`,
      localDay: `2026-06-${String(12 + i).padStart(2, '0')}`,
      metrics: { ...base.metrics, [M.stoolBristol]: { v: t } },
    }))
    const small: DerivedDataset = {
      ...ds,
      sessions,
      baselines: { [M.stoolBristol]: [{ day: '2026-06-19', value: 4, median: 3, mad: 2, n: 7 }] },
    }
    const [p] = trendSeries(small, M.stoolBristol)
    expect(p?.lo).toBe(1)
    expect(p?.hi).toBe(6)
    expect(p?.lo).not.toBeCloseTo(3 - 2 * 1.4826 * 2, 3)
  })
  it('keeps every Bristol band inside 1..7 on the demo fixture', async () => {
    const { readFileSync } = await import('node:fs')
    const demo = validateDataset(JSON.parse(readFileSync(new URL('../../../fixtures/demo/derived.json', import.meta.url), 'utf8')))
    const pts = trendSeries(demo, M.stoolBristol)
    expect(pts.some((p) => p.lo !== null)).toBe(true)
    for (const p of pts) {
      if (p.lo === null || p.hi === null) continue
      expect(p.lo).toBeGreaterThanOrEqual(1)
      expect(p.hi).toBeLessThanOrEqual(7)
      expect(Number.isInteger(p.lo) && Number.isInteger(p.hi)).toBe(true)
    }
  })
  it('gives every missing day value a reason, the day total reason when derive gave one', () => {
    const day = ds.days[3] as (typeof ds.days)[number]
    const days = ds.days.map((d) =>
      d.day === day.day ? { ...d, metrics: { ...d.metrics, [M.daySeatedTime]: { v: null, reason: 'a session has no duration' } } } : d,
    )
    const pts = trendSeries({ ...ds, days, baselines: {} }, M.daySeatedTime)
    const p = pts.find((x) => x.day === day.day)
    expect(p?.value).toBeNull()
    expect(p?.reason).toBe('a session has no duration')
    for (const x of trendSeries(ds, M.stoolBristol)) if (x.value === null) expect(typeof x.reason).toBe('string')
  })
})

describe('fix2: coverage.sessionsDropped text', () => {
  it('says how many sessions were left out and why', () => {
    expect(droppedSessionsText({})).toBeNull()
    expect(droppedSessionsText({ sessionsDropped: { implausibleStart: 0, unparseableStart: 0 } })).toBeNull()
    const t = droppedSessionsText({ sessionsDropped: { implausibleStart: 2, unparseableStart: 1 } })
    expect(t).toMatch(/^3 sessions were left out: 1 with a start time that could not be read; 2 with a start time outside/)
    expect(droppedSessionsText({ sessionsDropped: { implausibleStart: 1, unparseableStart: 0 } })).toMatch(/^1 session was left out/)
  })
})

describe('polish U-02: lifetime card notes', () => {
  it('shows the subtotal src and reads the voided volume as captured volume', () => {
    const notes = lifetimeNotes(M.lifetimeUrineVolume, { v: 343.3, src: '1250 of 1253 voids have a volume' })
    expect(notes).toEqual(['Device-captured volume, not an estimate of everything voided.', '1250 of 1253 voids have a volume.'])
  })
  it('renders the src of any lifetime card that has one, and nothing for a card without', () => {
    expect(lifetimeNotes(M.lifetimeSeatedTime, { v: 40, src: '3 of 4 sessions have a duration' })).toEqual(['3 of 4 sessions have a duration.'])
    expect(lifetimeNotes(M.lifetimeVoidCount, { v: 1253 })).toEqual([])
    expect(lifetimeNotes(M.lifetimeStoolCount, { v: 1, src: '  ' })).toEqual([])
    expect(lifetimeNotes(M.lifetimeStoolCount, { v: 1, src: 'ends with a stop.' })).toEqual(['ends with a stop.'])
  })
})

describe('polish U-05: ordinal category distribution per trailing window', () => {
  it('counts each type in the 28 days before a day, excluding the day itself, with no mean', () => {
    const base = ds.sessions.find((s) => s.stool) as DerivedSession
    const obs: [string, number][] = [['2026-06-01', 1], ['2026-06-02', 7], ['2026-06-02', 7], ['2026-06-10', 4], ['2026-06-29', 2], ['2026-05-01', 3]]
    const sessions = obs.map(([day, t], i) => ({ ...base, id: `w${i}`, localDay: day, metrics: { ...base.metrics, [M.stoolBristol]: { v: t } } }))
    const def = ds.registry.find((d) => d.id === M.stoolBristol) as MetricDef
    const w = ordinalWindows({ ...ds, sessions }, def, ['2026-06-29', '2026-07-30', '2026-06-01'])
    // window for 06-29 is 06-01..06-28: 1, 7, 7, 4 (06-29 itself and 05-01 are out)
    expect(w.get('2026-06-29')).toEqual({ lo: 1, hi: 7, counts: [1, 0, 0, 1, 0, 0, 2] })
    // window for 07-30 is 07-02..07-29: empty, so no entry
    expect(w.has('2026-07-30')).toBe(false)
    // window for 06-01 is 05-04..05-31: empty
    expect(w.has('2026-06-01')).toBe(false)
    expect(countsText([1, 0, 0, 1, 0, 0, 2])).toBe('1: 1, 2: 0, 3: 0, 4: 1, 5: 0, 6: 0, 7: 2')
  })
  it('puts the distribution on the Bristol trend points of the demo, and its range matches the counts', async () => {
    const { readFileSync } = await import('node:fs')
    const demo = validateDataset(JSON.parse(readFileSync(new URL('../../../fixtures/demo/derived.json', import.meta.url), 'utf8')))
    const pts = trendSeries(demo, M.stoolBristol)
    const withCounts = pts.filter((p) => p.counts)
    expect(withCounts.length).toBeGreaterThan(100)
    for (const p of withCounts) {
      expect(p.counts).toHaveLength(7)
      if (p.lo === null || p.hi === null) continue
      const present = p.counts!.flatMap((n, i) => (n > 0 ? [i + 1] : []))
      expect(Math.min(...present)).toBe(p.lo)
      expect(Math.max(...present)).toBe(p.hi)
    }
    // a non-ordinal metric carries no distribution
    expect(trendSeries(demo, M.sessionDuration).every((p) => p.counts === undefined)).toBe(true)
  })
})
