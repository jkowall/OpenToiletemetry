import { describe, expect, it } from 'vitest'
import { makeSampleDataset } from '../dev/make-sample.ts'
import {
  DataLoadError,
  DataMissingError,
  STALE_DATASET_MESSAGE,
  datasetExportRefusal,
  datasetNotices,
  loadDataset,
  resetLoadedDatasetForTests,
  validateDataset,
} from './data.ts'

const respond = (body: string, status = 200): typeof fetch =>
  (async () => new Response(body, { status })) as unknown as typeof fetch

describe('validateDataset', () => {
  it('accepts a full dataset', () => {
    const d = makeSampleDataset()
    expect(validateDataset(d).sessions).toHaveLength(d.sessions.length)
  })
  it('fills optional collections so views never read undefined', () => {
    const d = makeSampleDataset() as unknown as Record<string, unknown>
    delete d.baselines
    delete d.epochs
    delete d.lifetime
    const v = validateDataset(d)
    expect(v.baselines).toEqual({})
    expect(v.epochs).toEqual([])
    expect(v.lifetime).toEqual({})
  })
  it('rejects the wrong shape with a readable error', () => {
    expect(() => validateDataset(null)).toThrow(DataLoadError)
    expect(() => validateDataset({ schemaVersion: 2 })).toThrow(/schemaVersion/)
    expect(() => validateDataset({ schemaVersion: 1, registry: [], sessions: [] })).toThrow(/days/)
  })
})

describe('loadDataset', () => {
  it('parses a successful response', async () => {
    const d = await loadDataset('./x.json', respond(JSON.stringify(makeSampleDataset())))
    expect(d.demo).toBe(true)
  })
  it('reports HTTP failures and bad JSON', async () => {
    await expect(loadDataset('./x.json', respond('nope', 404))).rejects.toThrow(/404/)
    await expect(loadDataset('./x.json', respond('{bad'))).rejects.toThrow(/not valid JSON/)
  })
  it('tells a missing file (first run) apart from a broken one', async () => {
    await expect(loadDataset('./x.json', respond('nope', 404))).rejects.toBeInstanceOf(DataMissingError)
    const err = await loadDataset('./x.json', respond('nope', 500)).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(DataLoadError)
    expect(err).not.toBeInstanceOf(DataMissingError)
  })
  it('reports network failures', async () => {
    const boom = (async () => {
      throw new Error('offline')
    }) as unknown as typeof fetch
    await expect(loadDataset('./x.json', boom)).rejects.toThrow(/offline/)
  })
})

describe('release-S2: stale exclusions', () => {
  const STALE = 'The derived data was not built from the current list of excluded sessions. Run derive again.'
  it('shows the server text for HTTP 409 instead of the generic message', async () => {
    const err = await loadDataset('./x.json', respond(STALE, 409)).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(DataLoadError)
    expect((err as Error).message).toBe(STALE)
    const empty = await loadDataset('./x.json', respond('', 409)).catch((e: unknown) => e)
    expect((empty as Error).message).toBe(STALE_DATASET_MESSAGE)
  })
  it('re-requests the loaded dataset with HEAD before an export and refuses unless it is 200', async () => {
    resetLoadedDatasetForTests()
    const never = (async () => {
      throw new Error('must not be called')
    }) as unknown as typeof fetch
    // nothing loaded (the playground): nothing to check
    expect(await datasetExportRefusal(never)).toBeNull()
    await loadDataset('./x.json', respond(JSON.stringify(makeSampleDataset())))
    const seen: { url: string; method: string | undefined }[] = []
    const head = (status: number) =>
      (async (url: string, init?: RequestInit) => {
        seen.push({ url, method: init?.method })
        return new Response(null, { status })
      }) as unknown as typeof fetch
    expect(await datasetExportRefusal(head(200))).toBeNull()
    expect(seen).toEqual([{ url: './x.json', method: 'HEAD' }])
    expect(await datasetExportRefusal(head(409))).toBe(STALE_DATASET_MESSAGE)
    expect(await datasetExportRefusal(head(401))).toMatch(/key for this serve run/)
    expect(await datasetExportRefusal(head(500))).toMatch(/HTTP 500/)
    expect(await datasetExportRefusal(never)).toMatch(/Could not confirm/)
    resetLoadedDatasetForTests()
  })
})

describe('validateDataset normalisation', () => {
  const base = (): Record<string, unknown> => JSON.parse(JSON.stringify(makeSampleDataset())) as Record<string, unknown>

  it('fills coverage, settings and generatedAt when a partial derive stage omits them', () => {
    const d = base()
    delete d.coverage
    delete d.settings
    delete d.generatedAt
    const v = validateDataset(d)
    expect(v.coverage.daysTotal).toBe(v.days.length)
    expect(v.coverage.firstDay).toBe(v.days[0]?.day)
    expect(v.coverage.flowCoverage).toBeNull()
    expect(v.settings.timezone).toBe('UTC')
    expect(v.settings.sleepWindow.start).toBe('23:00')
    expect(v.generatedAt).toBe('')
  })

  it('fills missing per-session collections and nullable fields instead of leaving undefined', () => {
    const d = base()
    const sessions = d.sessions as Record<string, unknown>[]
    const s0 = sessions[0] as Record<string, unknown>
    delete s0.tags
    delete s0.insights
    delete s0.scores
    delete s0.rawSeries
    delete s0.metrics
    s0.voids = [{ index: 0 }]
    s0.stool = { bristol: 4 }
    const v = validateDataset(d)
    const s = v.sessions[0]
    expect(s?.tags).toEqual([])
    expect(s?.insights).toEqual({})
    expect(s?.scores).toEqual({})
    expect(s?.rawSeries).toEqual({})
    expect(s?.metrics).toEqual({})
    expect(s?.voids[0]).toMatchObject({ key: `${String(s0.id)}#v0`, volumeMl: null, qMaxMlS: null, colorHex: null, flowAvailable: false, metrics: {} })
    expect(s?.stool).toMatchObject({ bristol: 4, tpWads: null, timeToFirstS: null, userFeatures: [], userSymptoms: [] })
  })

  it('fills avgFlowAvailable on a void from a file written before the field existed, by derive\'s rule', () => {
    const d = base()
    const s0 = (d.sessions as Record<string, unknown>[])[0] as Record<string, unknown>
    s0.voids = [
      { index: 0, qAvgMlS: 15, qMaxMlS: null, flowAvailable: false },
      { index: 1, qAvgMlS: 15, qMaxMlS: 25, flowAvailable: true },
      { index: 2, qAvgMlS: 30, qMaxMlS: 25, flowAvailable: false },
      { index: 3, qAvgMlS: null, qMaxMlS: null, flowAvailable: false },
      { index: 4, qAvgMlS: 15, qMaxMlS: null, flowAvailable: false, avgFlowAvailable: false },
    ]
    const v = validateDataset(d)
    expect(v.sessions[0]!.voids.map((x) => x.avgFlowAvailable)).toEqual([true, true, false, false, false])
  })

  it('drops entries without an id and duplicates that would break keyed lists', () => {
    const d = base()
    const sessions = d.sessions as unknown[]
    const n = sessions.length
    sessions.push({ no: 'id' }, JSON.parse(JSON.stringify(sessions[0])))
    const registry = d.registry as unknown[]
    registry.push(JSON.parse(JSON.stringify(registry[0])), 42)
    const v = validateDataset(d)
    expect(v.sessions).toHaveLength(n)
    expect(new Set(v.registry.map((r) => r.id)).size).toBe(v.registry.length)
  })

  it('fills registry text fields so the glossary can render any entry', () => {
    const d = base()
    ;(d.registry as unknown[]).push({ id: 'future.metric' })
    const def = validateDataset(d).registry.find((r) => r.id === 'future.metric')
    expect(def).toMatchObject({ label: 'future.metric', formula: '', guard: '', description: '', inputs: [], trendable: false })
  })

  it('turns an unusable personal fit into null and gives a missing readout a reason', () => {
    const d = base()
    d.qmaxFit = { n: 30 }
    expect(validateDataset(d).qmaxFit).toBeNull()
    d.qmaxFit = { n: 30, b0: 1, b1: 0.2, residualSd: 0.3, volumeRange: [100, 500] }
    const fit = validateDataset(d).qmaxFit
    expect(fit?.qmaxAt300.v).toBeNull()
    expect(typeof fit?.qmaxAt300.reason).toBe('string')
  })
})

describe('fix2: nullable session duration and dropped sessions', () => {
  const base = (): Record<string, unknown> => JSON.parse(JSON.stringify(makeSampleDataset())) as Record<string, unknown>
  it('keeps a missing or unusable session duration as null, never 0', () => {
    const d = base()
    const sessions = d.sessions as Record<string, unknown>[]
    ;(sessions[0] as Record<string, unknown>).durationS = null
    delete (sessions[1] as Record<string, unknown>).durationS
    ;(sessions[2] as Record<string, unknown>).durationS = -5
    const v = validateDataset(d)
    expect(v.sessions[0]?.durationS).toBeNull()
    expect(v.sessions[1]?.durationS).toBeNull()
    expect(v.sessions[2]?.durationS).toBeNull()
    expect(v.sessions[3]?.durationS).toBeGreaterThan(0)
  })
  it('passes coverage.sessionsDropped through when present and omits it otherwise', () => {
    const d = base()
    ;(d.coverage as Record<string, unknown>).sessionsDropped = { implausibleStart: 2, unparseableStart: 'x' }
    expect(validateDataset(d).coverage.sessionsDropped).toEqual({ implausibleStart: 2, unparseableStart: 0 })
    expect(validateDataset(base()).coverage.sessionsDropped).toBeUndefined()
  })
})

describe('hostile and malformed entries (ui-01, APP-1)', () => {
  it('keeps colorHex only when it is a strict hex colour (ui-01)', () => {
    const one = (colorHex: unknown): string | null =>
      validateDataset({ schemaVersion: 1, registry: [], days: [], sessions: [{ id: 'SE-x', voids: [{ key: 'SE-x#v0', index: 0, colorHex }] }] })
        .sessions[0]!.voids[0]!.colorHex
    expect(one('red;background-image:url(http://203.0.113.9:9/beacon)')).toBeNull()
    expect(one('#abc;position:fixed')).toBeNull()
    expect(one('url(x)')).toBeNull()
    expect(one('#ABCDEF')).toBe('#abcdef')
    expect(one('#AbC')).toBe('#aabbcc')
    expect(one(42)).toBeNull()
  })

  it('keeps only strict hex colour samples with a finite offset, at most 64 (ui-01, O5)', () => {
    const samples = (colorSamples: unknown) =>
      validateDataset({ schemaVersion: 1, registry: [], days: [], sessions: [{ id: 'SE-x', voids: [{ key: 'SE-x#v0', index: 0, colorSamples }] }] })
        .sessions[0]!.voids[0]!.colorSamples
    expect(
      samples([
        { offsetS: 1, hex: '#ABCDEF' },
        { offsetS: 2, hex: 'red;background-image:url(http://203.0.113.9:9/beacon)' },
        { offsetS: Number.NaN, hex: '#abcdef' },
        { offsetS: '3', hex: '#abcdef' },
        null,
        { offsetS: 4, hex: '#AbC' },
      ]),
    ).toEqual([
      { offsetS: 1, hex: '#abcdef' },
      { offsetS: 4, hex: '#aabbcc' },
    ])
    expect(samples('#abcdef')).toEqual([])
    expect(samples(Array.from({ length: 500 }, (_, i) => ({ offsetS: i, hex: '#abcdef' })))).toHaveLength(64)
    // a file written before the field existed keeps none
    const old = validateDataset({ schemaVersion: 1, registry: [], days: [], sessions: [{ id: 'SE-x', voids: [{ key: 'SE-x#v0', index: 0 }] }] })
    expect(old.sessions[0]!.voids[0]!.colorSamples).toBeUndefined()
  })

  it('normalises epochs, baselines and metric maps so no view dereferences garbage (APP-1)', () => {
    const v = validateDataset({
      schemaVersion: 1,
      registry: [],
      days: [{ day: '2026-12-01', metrics: { 'urine.day.volume': null, x: 'bad', y: { v: 3, lo: 5, hi: 1 } } }],
      sessions: [{ id: 'a', metrics: { 'session.duration': null }, voids: [{ metrics: { 'urine.volume': null } }] }],
      epochs: [null, { day: '2026-12-01', sessionsAffected: 3 }, { sessionsAffected: 2 }],
      baselines: { 'urine.day.volume': 'x', 'urine.volume': [null, { day: '2026-12-01', value: 'nope', median: 4, mad: null, n: 'x' }] },
      lifetime: { 'stool.lifetime.session_count': null },
    })
    expect(v.epochs).toEqual([{ day: '2026-12-01', sessionsAffected: 3 }])
    expect(v.baselines['urine.day.volume']).toBeUndefined()
    expect(v.baselines['urine.volume']).toEqual([{ day: '2026-12-01', value: null, median: 4, mad: null, n: 0 }])
    expect(v.sessions[0]!.metrics['session.duration']).toMatchObject({ v: null })
    expect(typeof v.sessions[0]!.metrics['session.duration']!.reason).toBe('string')
    expect(v.sessions[0]!.voids[0]!.metrics['urine.volume']).toMatchObject({ v: null })
    expect(v.days[0]!.metrics.x).toMatchObject({ v: null })
    // an inverted band is dropped, the value stays
    expect(v.days[0]!.metrics.y).toEqual({ v: 3 })
    expect(v.lifetime['stool.lifetime.session_count']).toMatchObject({ v: null })
    const notices = datasetNotices(v)
    expect(notices.some((n) => /epoch/.test(n))).toBe(true)
    expect(notices.some((n) => /baseline/.test(n))).toBe(true)
    expect(notices.some((n) => /metric values/.test(n))).toBe(true)
  })

  it('has no notices for a clean dataset', () => {
    expect(datasetNotices(validateDataset(makeSampleDataset()))).toEqual([])
  })
})
