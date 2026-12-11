import { describe, expect, it } from 'vitest'
import type { ContextBundle, ContextPoint } from '../../contracts/context.ts'
import type { MetricDef } from '../../contracts/derived.ts'
import {
  aggregationMode,
  alignDays,
  correlationReadout,
  dailyContext,
  dayMetricChoices,
  contextUnitText,
  dayOfPoint,
  defaultDayMetric,
  guardDemoContext,
  loadContext,
  localDay,
  MIN_PAIRED_DAYS,
  pairDays,
  parseContextBundle,
  ranks,
  spearman,
} from './context.ts'

const NY = 'America/New_York'
const pt = (t: string, metric: string, v: number, unit: string, tEnd?: string): ContextPoint => ({ t, metric, v, unit, ...(tEnd ? { tEnd } : {}) })
const bundle = (...points: ContextPoint[]): ContextBundle => ({
  schemaVersion: 1,
  files: [{ schemaVersion: 1, source: 'test', fetchedAt: '2026-01-01T00:00:00Z', points }],
})

describe('localDay', () => {
  it('buckets on local midnight across the spring-forward change (23 hour day)', () => {
    // 2026-03-08 in New York: EST until 02:00, EDT after. Local midnight is 05:00Z.
    expect(localDay(Date.parse('2026-03-08T04:59:59Z'), NY)).toBe('2026-03-07')
    expect(localDay(Date.parse('2026-03-08T05:00:00Z'), NY)).toBe('2026-03-08')
    // the next local midnight is 04:00Z because of EDT, 23 hours later
    expect(localDay(Date.parse('2026-03-09T03:59:59Z'), NY)).toBe('2026-03-08')
    expect(localDay(Date.parse('2026-03-09T04:00:00Z'), NY)).toBe('2026-03-09')
  })

  it('buckets across the fall-back change (25 hour day)', () => {
    // 2026-11-01: EDT until 02:00, local midnight 04:00Z; next midnight 05:00Z (25 hours)
    expect(localDay(Date.parse('2026-11-01T03:59:59Z'), NY)).toBe('2026-10-31')
    expect(localDay(Date.parse('2026-11-01T04:00:00Z'), NY)).toBe('2026-11-01')
    expect(localDay(Date.parse('2026-11-02T04:59:59Z'), NY)).toBe('2026-11-01')
    expect(localDay(Date.parse('2026-11-02T05:00:00Z'), NY)).toBe('2026-11-02')
  })

  it('returns null for a bad instant or zone instead of throwing', () => {
    expect(localDay(Number.NaN, NY)).toBeNull()
    expect(localDay(0, 'Not/AZone')).toBeNull()
  })
})

describe('aggregation', () => {
  it('sums durations, counts and amounts; averages levels and rates', () => {
    expect(aggregationMode('h')).toBe('sum')
    expect(aggregationMode('min')).toBe('sum')
    expect(aggregationMode('{step}')).toBe('sum')
    expect(aggregationMode('{drink}')).toBe('sum')
    expect(aggregationMode('mL')).toBe('sum')
    expect(aggregationMode('Cel')).toBe('mean')
    expect(aggregationMode('%')).toBe('mean')
    expect(aggregationMode('ms')).toBe('mean')
    expect(aggregationMode('{beat}/min')).toBe('mean')
    expect(aggregationMode('{beats}/min')).toBe('mean')
    expect(aggregationMode('kg')).toBe('mean')
  })

  it('averages hourly temperature per local day, across a DST change', () => {
    // 2026-03-08 has 23 local hours; give each hour a distinct value
    const pts: ContextPoint[] = []
    const start = Date.parse('2026-03-08T05:00:00Z')
    for (let h = 0; h < 23; h++) pts.push(pt(new Date(start + h * 3_600_000).toISOString(), 'weather.temperature', 10 + h, 'Cel'))
    pts.push(pt('2026-03-08T04:00:00Z', 'weather.temperature', 100, 'Cel')) // previous local day
    pts.push(pt('2026-03-09T04:00:00Z', 'weather.temperature', 200, 'Cel')) // next local day
    const [m] = dailyContext(bundle(...pts), NY)
    expect(m!.mode).toBe('mean')
    expect(m!.days.get('2026-03-08')).toBeCloseTo(21, 9) // mean of 10..32
    expect(m!.days.get('2026-03-07')).toBe(100)
    expect(m!.days.get('2026-03-09')).toBe(200)
  })

  it('sums step counts per day and assigns sleep to the day it ends', () => {
    const b = bundle(
      pt('2026-06-01T04:00:00Z', 'activity.steps', 4000, '{step}', '2026-06-02T04:00:00Z'),
      pt('2026-06-01T20:00:00Z', 'activity.steps', 1500, '{step}'),
      pt('2026-06-02T02:30:00Z', 'body.sleep.duration', 7.5, 'h', '2026-06-02T10:00:00Z'), // 22:30 EDT Jun 1 to 06:00 EDT Jun 2
    )
    const byId = new Map(dailyContext(b, NY).map((m) => [m.id, m]))
    expect(byId.get('activity.steps')!.days.get('2026-06-01')).toBe(5500)
    expect(byId.get('body.sleep.duration')!.days.get('2026-06-02')).toBe(7.5)
    expect(byId.get('body.sleep.duration')!.days.has('2026-06-01')).toBe(false)
    expect(dayOfPoint(pt('2026-06-02T02:30:00Z', 'x', 1, 'h'), NY)).toBe('2026-06-01') // no tEnd: start day
  })
})

describe('dayOfPoint for intervals', () => {
  it('puts a per-UTC-day weather summary on its own date, not the local evening before', () => {
    // 2026-06-01 00:00Z is 20:00 EDT on 31 May; the summary describes 1 June
    const p = pt('2026-06-01T00:00:00Z', 'weather.day.temperature.max', 31, 'Cel', '2026-06-02T00:00:00Z')
    expect(dayOfPoint(p, NY)).toBe('2026-06-01')
    expect(dayOfPoint(p, 'Asia/Tokyo')).toBe('2026-06-01')
    expect(dayOfPoint(p, 'UTC')).toBe('2026-06-01')
  })

  it('keeps a connector daily total that spans one local day on that day, across DST', () => {
    // fall-back day in New York: 25 hours from 04:00Z to 05:00Z next day
    expect(dayOfPoint(pt('2026-11-01T04:00:00Z', 'activity.steps', 9000, '{step}', '2026-11-02T05:00:00Z'), NY)).toBe('2026-11-01')
  })

  it('puts every sleep metric on the wake day, whatever its unit', () => {
    const night = ['2026-06-02T02:30:00Z', '2026-06-02T10:00:00Z'] as const
    expect(dayOfPoint(pt(night[0], 'whoop.sleep.performance', 90, '%', night[1]), NY)).toBe('2026-06-02')
    expect(dayOfPoint(pt(night[0], 'body.sleep.duration', 7.5, 'h', night[1]), NY)).toBe('2026-06-02')
    // a non-sleep interval over the same span sits on the day holding its middle (01:15 EDT, 2 June)
    expect(dayOfPoint(pt(night[0], 'whoop.workout.strain', 9, '1', night[1]), NY)).toBe('2026-06-02')
    expect(dayOfPoint(pt('2026-06-01T22:00:00Z', 'whoop.workout.strain', 9, '1', '2026-06-01T23:00:00Z'), NY)).toBe('2026-06-01')
  })

  it('treats an end time that is invalid or not after the start as an instant', () => {
    expect(dayOfPoint(pt('2026-06-02T02:30:00Z', 'body.sleep.duration', 1, 'h', '2026-06-01T00:00:00Z'), NY)).toBe('2026-06-01')
  })
})

describe('contextUnitText', () => {
  it('makes connector units readable', () => {
    expect(contextUnitText('Cel')).toBe('\u00b0C')
    expect(contextUnitText('{beats}/min')).toBe('bpm')
    expect(contextUnitText('{step}')).toBe('')
    expect(contextUnitText('1')).toBe('')
    expect(contextUnitText('h')).toBe('h')
    expect(contextUnitText('%')).toBe('%')
  })
})

describe('guardDemoContext', () => {
  const two: ContextBundle = {
    schemaVersion: 1,
    files: [
      { schemaVersion: 1, source: 'demo-weather', fetchedAt: '', points: [pt('2026-06-01T00:00:00Z', 'a', 1, '1')] },
      { schemaVersion: 1, source: 'openmeteo', fetchedAt: '', points: [pt('2026-06-01T00:00:00Z', 'b', 1, '1')] },
    ],
  }
  it('keeps everything for a demo dataset', () => {
    expect(guardDemoContext(two, true)).toEqual({ bundle: two, droppedSources: [] })
  })
  it('drops synthetic sources next to real data, and returns null when nothing real is left', () => {
    const r = guardDemoContext(two, false)
    expect(r.bundle?.files.map((f) => f.source)).toEqual(['openmeteo'])
    expect(r.droppedSources).toEqual(['demo-weather'])
    const onlyDemo = guardDemoContext({ schemaVersion: 1, files: [two.files[0]!] }, false)
    expect(onlyDemo.bundle).toBeNull()
    expect(onlyDemo.droppedSources).toEqual(['demo-weather'])
  })
})

describe('parseContextBundle and loadContext', () => {
  const good = bundle(pt('2026-06-01T00:00:00Z', 'a', 1, '1'))

  it('accepts a bundle and drops malformed points and unnamed files', () => {
    const parsed = parseContextBundle({
      schemaVersion: 1,
      files: [
        { source: 'x', points: [{ t: '2026-06-01T00:00:00Z', metric: 'a', v: 1, unit: 'h' }, { t: 'bad', metric: 'a', v: 1 }, { t: '2026-06-01T00:00:00Z', metric: 'a', v: 'x' }, null] },
        { points: [] },
        { source: 'empty', points: [] },
      ],
    })
    expect(parsed?.files).toHaveLength(1)
    expect(parsed?.files[0]?.points).toHaveLength(1)
  })

  it('returns null for the no-connectors states', () => {
    expect(parseContextBundle(null)).toBeNull()
    expect(parseContextBundle({ schemaVersion: 2, files: [] })).toBeNull()
    expect(parseContextBundle({ schemaVersion: 1, files: [] })).toBeNull()
    expect(parseContextBundle([])).toBeNull()
  })

  const resp = (body: string, status = 200): typeof fetch => (async () => new Response(body, { status })) as unknown as typeof fetch

  it('loads ok, and maps 404, bad JSON, empty and network failure to none', async () => {
    expect((await loadContext('u', resp(JSON.stringify(good)))).status).toBe('ok')
    expect((await loadContext('u', resp('nope', 404))).status).toBe('none')
    expect((await loadContext('u', resp('{not json'))).status).toBe('none')
    expect((await loadContext('u', resp(JSON.stringify({ schemaVersion: 1, files: [] })))).status).toBe('none')
    const boom = (async () => {
      throw new Error('offline')
    }) as unknown as typeof fetch
    expect((await loadContext('u', boom)).status).toBe('none')
  })
})

describe('toilet metric choices', () => {
  const def = (id: string, over: Partial<MetricDef> = {}): MetricDef =>
    ({ id, label: id, unit: 'mL', kind: 'measured', scope: 'day', valueType: 'number', trendable: true, ...over }) as MetricDef
  const reg = [
    def('stool.day.session_count'),
    def('urine.day.volume'),
    def('urine.volume', { scope: 'void' }),
    def('x.modeled', { kind: 'modeled' }),
    def('x.class', { valueType: 'class' }),
    def('x.nottrend', { trendable: false }),
  ]
  it('offers only trendable numeric day metrics and defaults to urine.day.volume', () => {
    const choices = dayMetricChoices(reg)
    expect(choices.map((c) => c.id)).toEqual(['stool.day.session_count', 'urine.day.volume'])
    expect(defaultDayMetric(choices)).toBe('urine.day.volume')
    expect(defaultDayMetric(choices.slice(0, 1))).toBe('stool.day.session_count')
    expect(defaultDayMetric([])).toBe('')
  })
})

describe('pairing', () => {
  const ds = {
    days: [
      { day: '2026-06-01', coverageOk: true, metrics: { m: { v: 100 } } },
      { day: '2026-06-02', coverageOk: false, metrics: { m: { v: 200 } } },
      { day: '2026-06-03', coverageOk: true, metrics: { m: { v: null, reason: 'none' } } },
      { day: '2026-06-04', coverageOk: true, metrics: { m: { v: 400 } } },
      { day: '2026-06-05', coverageOk: true, metrics: { m: { v: 500 } } },
    ],
  } as unknown as Parameters<typeof alignDays>[0]
  const ctx = new Map([
    ['2026-06-01', 1],
    ['2026-06-02', 2],
    ['2026-06-03', 3],
    ['2026-06-04', 4],
  ])

  it('aligns every dataset day and pairs only days with both values and coverage', () => {
    const rows = alignDays(ds, 'm', ctx)
    expect(rows).toHaveLength(5)
    expect(rows[2]).toMatchObject({ toilet: null, toiletReason: 'none', context: 3 })
    expect(rows[0]?.toiletReason).toBeNull()
    expect(rows[4]).toMatchObject({ toilet: 500, context: null })
    const { pairs, excludedCoverage } = pairDays(rows)
    expect(pairs.map((p) => p.day)).toEqual(['2026-06-01', '2026-06-04'])
    expect(excludedCoverage).toBe(1)
  })

  it('works with no context series at all', () => {
    expect(pairDays(alignDays(ds, 'm', null)).pairs).toEqual([])
  })
})

describe('spearman', () => {
  it('ranks ties with the average rank', () => {
    expect(ranks([10, 20, 20, 30])).toEqual([1, 2.5, 2.5, 4])
    expect(ranks([5, 5, 5])).toEqual([2, 2, 2])
    expect(ranks([])).toEqual([])
  })

  it('is +1 for a monotone increase (even non-linear) and -1 for a decrease', () => {
    expect(spearman([1, 2, 3, 4, 5], [1, 8, 27, 64, 1000])).toBeCloseTo(1, 12)
    expect(spearman([1, 2, 3, 4, 5], [9, 7, 5, 3, 1])).toBeCloseTo(-1, 12)
  })

  it('matches a hand-computed value with ties', () => {
    // x ranks: 1, 2.5, 2.5, 4 ; y ranks: 1, 2, 3, 4 ; rho = cov / sd
    // dx = -1.5, 0, 0, 1.5 ; dy = -1.5, -0.5, 0.5, 1.5 ; sxy = 4.5, sxx = 4.5, syy = 5
    expect(spearman([10, 20, 20, 30], [1, 2, 3, 4])).toBeCloseTo(4.5 / Math.sqrt(4.5 * 5), 12)
  })

  it('is undefined (null) for a constant series or fewer than two points', () => {
    expect(spearman([1, 1, 1], [1, 2, 3])).toBeNull()
    expect(spearman([1], [1])).toBeNull()
    expect(spearman([], [])).toBeNull()
  })
})

describe('the n >= 30 gate', () => {
  const mk = (n: number) => Array.from({ length: n }, (_, i) => ({ context: i, toilet: i * 2 + (i % 3) }))

  it('shows no coefficient below 30 paired days and says why', () => {
    const r = correlationReadout(mk(MIN_PAIRED_DAYS - 1))
    expect(r.rho).toBeNull()
    expect(r.n).toBe(29)
    expect(r.text).toContain('29 paired days')
    expect(r.text).not.toMatch(/Spearman rank correlation -?\d/)
  })

  it('shows the coefficient with the required sentence at exactly 30 days', () => {
    const r = correlationReadout(mk(MIN_PAIRED_DAYS))
    expect(r.rho).not.toBeNull()
    expect(r.text).toContain('A rank correlation over 30 days. It describes this dataset only and does not show cause.')
  })

  it('does not report a coefficient for a constant series even with enough days', () => {
    const r = correlationReadout(Array.from({ length: 40 }, (_, i) => ({ context: i, toilet: 5 })))
    expect(r.rho).toBeNull()
    expect(r.n).toBe(40)
  })

  it('uses no causal wording', () => {
    const r = correlationReadout(mk(40))
    expect(r.text).not.toMatch(/caus(es|ed|ing)\b|because|due to|leads? to|effect/i)
  })
})
