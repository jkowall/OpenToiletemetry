import { describe, expect, it } from 'vitest'
import type { DerivedSession } from '../contracts/derived.ts'
import { REGISTRY } from '../derive/index.ts'
import { KNOWN_SESSION_TYPES, knownSessionType } from '../contracts/throne.ts'
import { sessionTypeOf } from '../mcp/tools.ts'
import { sessionSource } from '../script/hud.ts'
import { BRISTOL_DAY_COUNT_NAME, buildOtlpRequests, otlpMetricName, sessionTypeAttr, toUnixNano } from './index.ts'
import type { OtlpExportMetricsServiceRequest, OtlpMetric } from './types.ts'
import { SESSION_IDS, makeDataset } from './test-fixture.ts'

const build = (o = {}) => buildOtlpRequests(makeDataset(), o) as OtlpExportMetricsServiceRequest[]
const metrics = (reqs: OtlpExportMetricsServiceRequest[]): OtlpMetric[] =>
  reqs.flatMap((r) => r.resourceMetrics.flatMap((rm) => rm.scopeMetrics.flatMap((sm) => sm.metrics)))
const find = (reqs: OtlpExportMetricsServiceRequest[], name: string) => metrics(reqs).filter((m) => m.name === name)

describe('payload shape', () => {
  it('uses the OTLP JSON structure, resource and scope', () => {
    const [req] = build({ version: '1.2.3' })
    const rm = req!.resourceMetrics[0]!
    expect(rm.resource.attributes).toEqual([
      { key: 'service.name', value: { stringValue: 'opentoiletemetry' } },
      { key: 'service.version', value: { stringValue: '1.2.3' } },
      { key: 'otm.demo', value: { boolValue: true } },
    ])
    expect(rm.scopeMetrics).toHaveLength(1)
    expect(rm.scopeMetrics[0]!.scope.name).toBe('opentoiletemetry')
    const m = rm.scopeMetrics[0]!.metrics[0]!
    expect(m.gauge.dataPoints.length).toBeGreaterThan(0)
  })

  it('encodes 64-bit values as strings and picks asInt or asDouble per metric', () => {
    const reqs = build()
    const vol = find(reqs, 'otm.urine.volume')[0]!
    // 250 and 120.5 in one metric: all points use asDouble
    expect(vol.gauge.dataPoints.map((p) => p.asDouble)).toEqual([250, 120.5])
    expect(vol.gauge.dataPoints.every((p) => p.asInt === undefined)).toBe(true)
    const dur = find(reqs, 'otm.session.duration')[0]!
    expect(dur.gauge.dataPoints[0]).toMatchObject({ asInt: '120', timeUnixNano: '1767254400000000000' })
    for (const m of metrics(reqs)) for (const p of m.gauge.dataPoints) expect(p.timeUnixNano).toMatch(/^\d{19}$/)
  })

  it('converts times exactly', () => {
    expect(toUnixNano(Date.parse('2026-01-01T00:00:00Z'))).toBe('1767225600000000000')
    expect(toUnixNano(1)).toBe('1000000')
  })
})

describe('naming, units, descriptions', () => {
  it('puts every metric under the otm. project namespace', () => {
    expect(otlpMetricName('urine.volume')).toBe('otm.urine.volume')
    expect(otlpMetricName('toilet.dwell.ratio')).toBe('otm.toilet.dwell.ratio')
    const names = metrics(build({ includeModeled: true })).map((m) => m.name)
    expect(names).toContain('otm.toilet.dwell.ratio')
    expect(names.every((n) => /^otm\.[a-z0-9_]+(\.[a-z0-9_]+)+$/.test(n))).toBe(true)
  })

  it('uses the registry unit and description', () => {
    const m = find(build(), 'otm.urine.flow.max')[0]!
    expect(m.unit).toBe('mL/s')
    expect(m.description).toBe('desc urine.flow.max')
  })

  it('emits one metric entry per name and only gauges', () => {
    const reqs = build()
    const names = metrics(reqs).map((m) => m.name)
    expect(new Set(names).size).toBe(names.length)
    expect(metrics(reqs).every((m) => 'gauge' in m)).toBe(true)
  })
})

describe('filtering', () => {
  it('excludes modeled metrics by default and includes them on request', () => {
    expect(find(build(), 'otm.urine.exit_velocity.peak')).toHaveLength(0)
    const m = find(build({ includeModeled: true }), 'otm.urine.exit_velocity.peak')[0]!
    expect(m.gauge.dataPoints).toHaveLength(3)
    expect(m.gauge.dataPoints[0]!.attributes).toContainEqual({ key: 'otm.provenance', value: { stringValue: 'modeled' } })
  })

  it('skips null values, class metrics, unknown ids and lifetime scope', () => {
    const names = metrics(build({ includeModeled: true })).map((m) => m.name)
    expect(names).not.toContain('otm.stool.buoyancy')
    expect(names).not.toContain('otm.unknown.metric')
    expect(names).not.toContain('otm.urine.lifetime.volume')
    // one non-null volume pair in session a, null void in session b
    expect(find(build(), 'otm.urine.volume')[0]!.gauge.dataPoints).toHaveLength(2)
    // the ordinal Bristol type is never a gauge (honesty-F7)
    expect(names).not.toContain('otm.stool.bristol')
  })

  it('drops NaN and Infinity values', () => {
    const ds = makeDataset()
    ds.sessions[0]!.metrics['toilet.dwell.ratio'] = { v: Number.NaN }
    ds.sessions[1]!.metrics['toilet.dwell.ratio'] = { v: Number.POSITIVE_INFINITY }
    expect(metrics(buildOtlpRequests(ds) as OtlpExportMetricsServiceRequest[]).map((m) => m.name)).not.toContain('otm.toilet.dwell.ratio')
  })

  it('returns no requests for an empty dataset', () => {
    expect(buildOtlpRequests(makeDataset({ sessions: [], days: [] }))).toEqual([])
  })
})

describe('timestamps and attributes', () => {
  it('stamps void, session and day scopes as documented', () => {
    const reqs = build({ includeModeled: true })
    const vol = find(reqs, 'otm.urine.volume')[0]!.gauge.dataPoints
    expect(vol.map((p) => p.timeUnixNano)).toEqual([
      toUnixNano(Date.parse('2026-01-01T08:00:00Z')),
      toUnixNano(Date.parse('2026-01-01T08:01:00Z')),
    ])
    const d = find(reqs, 'otm.toilet.day.session_count')[0]!.gauge.dataPoints
    expect(d.map((p) => p.timeUnixNano)).toEqual([
      toUnixNano(Date.parse('2026-01-01T12:00:00Z')),
      toUnixNano(Date.parse('2026-01-02T12:00:00Z')),
    ])
    expect(d[0]!.attributes).toEqual([{ key: 'otm.provenance', value: { stringValue: 'derived' } }])
  })

  it('uses the value-level kind override', () => {
    const p = find(build(), 'otm.session.duration')[0]!.gauge.dataPoints[0]!
    expect(p.attributes[0]).toEqual({ key: 'otm.provenance', value: { stringValue: 'measured' } })
  })

  it('adds otm.session.type, void index and the Bristol class on stool metrics', () => {
    const reqs = build()
    const v = find(reqs, 'otm.urine.volume')[0]!.gauge.dataPoints[1]!
    expect(v.attributes).toContainEqual({ key: 'otm.session.type', value: { stringValue: 'THRONE_DEVICE' } })
    expect(v.attributes).toContainEqual({ key: 'otm.void.index', value: { intValue: '1' } })
    const t = find(reqs, 'otm.stool.time_to_first')[0]!.gauge.dataPoints[0]!
    expect(t.attributes).toContainEqual({ key: 'otm.stool.bristol', value: { intValue: '4' } })
    const dwell = find(reqs, 'otm.toilet.dwell.ratio')[0]!.gauge.dataPoints[0]!
    expect(dwell.attributes.map((a) => a.key)).not.toContain('otm.stool.bristol')
  })

  it('never leaks session ids, tags or the free text into the payload', () => {
    const json = JSON.stringify(build({ includeModeled: true }))
    for (const id of SESSION_IDS) expect(json).not.toContain(id)
    expect(json).not.toContain('free text tag')
    expect(json).not.toContain('settings')
    // attribute keys are a small closed set
    const keys = new Set<string>()
    for (const m of metrics(build({ includeModeled: true }))) for (const p of m.gauge.dataPoints) for (const a of p.attributes) keys.add(a.key)
    expect([...keys].sort()).toEqual([
      'otm.provenance', 'otm.session.type', 'otm.stool.bristol', 'otm.void.index',
    ])
  })

  it('classifies a session type exactly as the replay and MCP do (one shared normaliser)', () => {
    const cases: unknown[] = [...KNOWN_SESSION_TYPES, 'throne_device', ' THRONE_DEVICE ', 'app_image', 'Manual', 'SOMETHING_NEW', '', 'other', undefined, 42]
    for (const t of cases) {
      const known = knownSessionType(t)
      const otlp = sessionTypeAttr(t)
      expect(otlp, String(t)).toBe(known ?? 'other')
      expect(sessionTypeOf(t), String(t)).toBe(otlp)
      // the replay draws a device visit exactly when the export says THRONE_DEVICE
      expect(sessionSource(t) === 'device', String(t)).toBe(otlp === 'THRONE_DEVICE')
      expect(sessionSource(t) === 'unrecognised', String(t)).toBe(otlp === 'other')
    }
    // a padded or lower-case device type is exported in its wire spelling, never as other
    expect(sessionTypeAttr(' throne_device ')).toBe('THRONE_DEVICE')
  })

  it('reports an unknown or free-text session type as other', () => {
    const ds = makeDataset()
    ds.sessions[0]!.type = 'Free text typed by someone'
    const json = JSON.stringify(buildOtlpRequests(ds))
    expect(json).not.toContain('Free text typed by someone')
    const p = find(buildOtlpRequests(ds) as OtlpExportMetricsServiceRequest[], 'otm.session.duration')[0]!.gauge.dataPoints[0]!
    expect(p.attributes).toContainEqual({ key: 'otm.session.type', value: { stringValue: 'other' } })
  })

  it('adds otm.stool.bristol only for an integer class 1..7', () => {
    for (const bad of [0, 8, 4.5, Number.NaN, 1e21]) {
      const ds = makeDataset()
      ds.sessions[1]!.stool!.bristol = bad
      const t = find(buildOtlpRequests(ds) as OtlpExportMetricsServiceRequest[], 'otm.stool.time_to_first')[0]!.gauge.dataPoints[0]!
      expect(t.attributes.map((a) => a.key)).not.toContain('otm.stool.bristol')
    }
  })

  it('tolerates missing collections and malformed day labels without throwing', () => {
    const ds = makeDataset()
    const s0 = ds.sessions[0] as unknown as Record<string, unknown>
    delete s0.voids
    delete s0.metrics
    ds.days[0]!.day = 'not-a-day'
    const reqs = buildOtlpRequests(ds) as OtlpExportMetricsServiceRequest[]
    expect(find(reqs, 'otm.toilet.day.session_count')[0]!.gauge.dataPoints).toHaveLength(1)
    expect(find(reqs, 'otm.urine.volume')).toHaveLength(0)
  })

  it('drops a duplicate point at the same instant and attributes', () => {
    const ds = makeDataset()
    ds.sessions[0]!.voids[1]!.index = 0
    ds.sessions[0]!.voids[1]!.t = null
    const m = find(buildOtlpRequests(ds) as OtlpExportMetricsServiceRequest[], 'otm.urine.volume')[0]!
    expect(m.gauge.dataPoints).toHaveLength(1)
  })
})

describe('batching', () => {
  const total = (reqs: OtlpExportMetricsServiceRequest[]) => metrics(reqs).reduce((n, m) => n + m.gauge.dataPoints.length, 0)

  it('splits into requests of at most maxPointsPerRequest and loses nothing', () => {
    const all = total(build({ includeModeled: true }))
    const reqs = build({ includeModeled: true, maxPointsPerRequest: 4 })
    expect(reqs.length).toBe(Math.ceil(all / 4))
    for (const r of reqs.slice(0, -1)) expect(total([r])).toBe(4)
    expect(total([reqs.at(-1)!])).toBeLessThanOrEqual(4)
    expect(total(reqs)).toBe(all)
  })

  it('is deterministic', () => {
    expect(JSON.stringify(build({ maxPointsPerRequest: 3 }))).toBe(JSON.stringify(build({ maxPointsPerRequest: 3 })))
  })

  it('falls back to the default for NaN and handles Infinity without looping', () => {
    const all = total(build({ includeModeled: true }))
    expect(total(build({ includeModeled: true, maxPointsPerRequest: Number.NaN }))).toBe(all)
    expect(build({ includeModeled: true, maxPointsPerRequest: Number.NaN })).toHaveLength(1)
    expect(build({ includeModeled: true, maxPointsPerRequest: Number.POSITIVE_INFINITY })).toHaveLength(1)
    expect(build({ includeModeled: true, maxPointsPerRequest: 0 }).length).toBe(all)
  })

  it('defaults to 2000 points per request', () => {
    const ds = makeDataset()
    const days = Array.from({ length: 2500 }, (_, i) => ({
      day: new Date(Date.UTC(2020, 0, 1 + i)).toISOString().slice(0, 10), sessionCount: 1, voidCount: 0, stoolCount: 0, coverageOk: true, inGap: false,
      metrics: { 'toilet.day.session_count': { v: 1 } },
    }))
    const reqs = buildOtlpRequests({ ...ds, sessions: [], days }) as OtlpExportMetricsServiceRequest[]
    expect(reqs.map((r) => total([r]))).toEqual([2000, 500])
  })
})

describe('review round: provenance, bands and naming (otlp-01, otlp-03)', () => {
  const points = (reqs: OtlpExportMetricsServiceRequest[], name: string) => find(reqs, name).flatMap((m) => m.gauge.dataPoints)

  it('treats an unknown per-value kind as modeled: excluded by default, labelled modeled when included', () => {
    const ds = makeDataset()
    ds.sessions[0]!.metrics['toilet.dwell.ratio'] = { v: 0.5, kind: 'assumed' as never, lo: 0.4, hi: 0.6 }
    const without = points(buildOtlpRequests(ds) as OtlpExportMetricsServiceRequest[], 'otm.toilet.dwell.ratio')
    expect(without).toHaveLength(1)
    expect(JSON.stringify(without)).not.toContain('assumed')
    const withModeled = points(buildOtlpRequests(ds, { includeModeled: true }) as OtlpExportMetricsServiceRequest[], 'otm.toilet.dwell.ratio')
    expect(withModeled).toHaveLength(2)
    expect(withModeled[0]!.attributes).toContainEqual({ key: 'otm.provenance', value: { stringValue: 'modeled' } })
    expect(JSON.stringify(withModeled)).not.toContain('assumed')
  })

  it('carries the band of every included modeled point as companion gauges <name>.lo and <name>.hi', () => {
    const reqs = build({ includeModeled: true })
    const ps = points(reqs, 'otm.urine.exit_velocity.peak')
    const lo = points(reqs, 'otm.urine.exit_velocity.peak.lo')
    const hi = points(reqs, 'otm.urine.exit_velocity.peak.hi')
    expect(ps.length).toBeGreaterThan(0)
    expect(lo).toHaveLength(ps.length)
    expect(hi).toHaveLength(ps.length)
    ps.forEach((p, i) => {
      // same attributes and timestamp as the value, so the three series line up
      expect(lo[i]!.attributes).toEqual(p.attributes)
      expect(hi[i]!.attributes).toEqual(p.attributes)
      expect(lo[i]!.timeUnixNano).toBe(p.timeUnixNano)
      expect(lo[i]!.asDouble ?? Number(lo[i]!.asInt)).toBe(2)
      expect(hi[i]!.asDouble ?? Number(hi[i]!.asInt)).toBe(4)
      expect(p.attributes).toContainEqual({ key: 'otm.provenance', value: { stringValue: 'modeled' } })
    })
    const loMetric = find(reqs, 'otm.urine.exit_velocity.peak.lo')[0]!
    expect(loMetric.unit).toBe('m/s')
    expect(loMetric.description).toMatch(/^Lower end of the band of otm\.urine\.exit_velocity\.peak/)
  })

  it('never puts a band value in an attribute: distinct bands do not create new time series (cardinality)', () => {
    const ds = makeDataset()
    ds.sessions[0]!.voids[0]!.metrics['urine.exit_velocity.peak'] = { v: 3.2, lo: 2.123, hi: 4.987 }
    ds.sessions[0]!.voids[1]!.metrics['urine.exit_velocity.peak'] = { v: 3.3, lo: 2.456, hi: 4.321 }
    const reqs = buildOtlpRequests(ds, { includeModeled: true }) as OtlpExportMetricsServiceRequest[]
    const attrSets = new Set(points(reqs, 'otm.urine.exit_velocity.peak').map((p) => JSON.stringify(p.attributes.filter((a) => a.key !== 'otm.void.index'))))
    expect(attrSets.size).toBe(1)
    for (const m of metrics(reqs)) for (const p of m.gauge.dataPoints) for (const a of p.attributes) expect(a.key).not.toMatch(/value\.(lo|hi)/)
  })

  it('carries the band of a derived value too, and drops a modeled value that has no band', () => {
    const ds = makeDataset()
    ds.sessions[0]!.metrics['toilet.dwell.ratio'] = { v: 0.75, lo: 0.7, hi: 0.8 }
    const reqs = buildOtlpRequests(ds) as OtlpExportMetricsServiceRequest[]
    expect(points(reqs, 'otm.toilet.dwell.ratio.lo').map((p) => p.asDouble)).toEqual([0.7])
    expect(points(reqs, 'otm.toilet.dwell.ratio.hi').map((p) => p.asDouble)).toEqual([0.8])
    expect(points(reqs, 'otm.toilet.dwell.ratio.lo')[0]!.attributes).toContainEqual({ key: 'otm.provenance', value: { stringValue: 'derived' } })
    // the unbanded second session has no companion point
    expect(points(reqs, 'otm.toilet.dwell.ratio')).toHaveLength(2)
    ds.sessions[0]!.voids[0]!.metrics['urine.exit_velocity.peak'] = { v: 3.2 }
    const with2 = buildOtlpRequests(ds, { includeModeled: true }) as OtlpExportMetricsServiceRequest[]
    expect(points(with2, 'otm.urine.exit_velocity.peak')).toHaveLength(2)
    expect(points(with2, 'otm.urine.exit_velocity.peak.lo')).toHaveLength(2)
  })

  it('exports no point for a null value: an unknown duration or an incomplete day total is never a 0', () => {
    const ds = makeDataset()
    ds.sessions[0]!.durationS = null
    ds.sessions[0]!.metrics['session.duration'] = { v: null, reason: 'end time missing' }
    ds.days[0]!.metrics['toilet.day.session_count'] = { v: null, reason: 'incomplete' }
    const reqs = buildOtlpRequests(ds) as OtlpExportMetricsServiceRequest[]
    const dur = points(reqs, 'otm.session.duration')
    expect(dur).toHaveLength(1)
    expect(dur[0]!.timeUnixNano).toBe(toUnixNano(Date.parse('2026-01-02T09:30:00Z')))
    const day = points(reqs, 'otm.toilet.day.session_count')
    expect(day).toHaveLength(1)
    expect(day[0]!.timeUnixNano).toBe(toUnixNano(Date.parse('2026-01-02T12:00:00Z')))
    for (const p of [...dur, ...day]) expect(p.asInt ?? p.asDouble).not.toBe('0')
  })

  it('puts otm.provenance on every point and keeps every custom key under otm.', () => {
    for (const m of metrics(build({ includeModeled: true }))) {
      for (const p of m.gauge.dataPoints) {
        expect(p.attributes.filter((a) => a.key === 'otm.provenance')).toHaveLength(1)
        for (const a of p.attributes) expect(a.key).toMatch(/^otm\.[a-z0-9_]+(\.[a-z0-9_]+)*$/)
      }
    }
  })

  it('has a resource with service.name and service.version and no host, process or user identifiers', () => {
    const [req] = build({ version: '1.2.3' })
    const keys = req!.resourceMetrics[0]!.resource.attributes.map((a) => a.key)
    expect(keys).toEqual(['service.name', 'service.version', 'otm.demo'])
    for (const k of keys) expect(k).not.toMatch(/^(host|process|user|enduser|session|os|device)\./)
  })

  it('uses UCUM units in the unit field and none in the names', () => {
    for (const m of metrics(build({ includeModeled: true }))) {
      expect(m.name).not.toMatch(/(_|\.)(ml|ms|s|seconds|percent)$/i)
      expect(m.unit).not.toBe('')
    }
  })
})

describe('release gates (honesty-F7, release-M5)', () => {
  it('exports the Bristol type as per-day, per-type stool session counts, never as an averageable gauge', () => {
    const ds = makeDataset()
    // stool sessions of two types on one local day
    const [a] = ds.sessions as [DerivedSession]
    ds.sessions.push(
      { ...a, id: 'sess-charlie-0003', start: '2026-01-01T20:00:00Z', voids: [], metrics: { 'stool.bristol': { v: 6 } }, stool: { ...a.stool!, bristol: 6 } },
      { ...a, id: 'sess-delta-0004', start: '2026-01-01T21:00:00Z', voids: [], metrics: { 'stool.bristol': { v: 4 } }, stool: { ...a.stool!, bristol: 4 } },
      // 3.5 is not a type: not counted
      { ...a, id: 'sess-echo-0005', start: '2026-01-01T22:00:00Z', voids: [], metrics: { 'stool.bristol': { v: 3.5 } }, stool: { ...a.stool!, bristol: 3.5 } },
    )
    const all = metrics(buildOtlpRequests(ds) as OtlpExportMetricsServiceRequest[])
    expect(all.map((m) => m.name)).not.toContain('otm.stool.bristol')
    const counts = all.filter((m) => m.name === BRISTOL_DAY_COUNT_NAME)
    expect(counts).toHaveLength(1)
    expect(counts[0]!.unit).toBe('{session}')
    const pts = counts[0]!.gauge.dataPoints
    const byType = pts.map((p) => [(p.attributes.find((x) => x.key === 'otm.stool.bristol')!.value as { intValue: string }).intValue, p.asInt, p.timeUnixNano])
    const noon1 = toUnixNano(Date.parse('2026-01-01T12:00:00Z'))
    const noon2 = toUnixNano(Date.parse('2026-01-02T12:00:00Z'))
    // day 1: the added type 4 and type 6 (3.5 is skipped); day 2: the fixture's type 4 stool
    expect(byType).toEqual([['4', '1', noon1], ['6', '1', noon1], ['4', '1', noon2]])
    expect(pts[0]!.attributes).toContainEqual({ key: 'otm.provenance', value: { stringValue: 'derived' } })
  })

  it('the daily osmolality median says its unit is unverified, as the per-void series does', () => {
    const ds = makeDataset({ registry: [...REGISTRY] })
    ds.sessions[0]!.voids[0]!.metrics['urine.osmolality'] = { v: 500 }
    ds.days[0]!.metrics['urine.day.osmolality.median'] = { v: 500 }
    const all = metrics(buildOtlpRequests(ds) as OtlpExportMetricsServiceRequest[])
    for (const name of ['otm.urine.osmolality', 'otm.urine.day.osmolality.median']) {
      const m = all.find((x) => x.name === name)
      expect(m, name).toBeDefined()
      expect(m!.description, name).toMatch(/believed mOsm\/kg, unverified/)
    }
  })

  it('count metrics name what they count instead of a generic {count}', () => {
    expect(REGISTRY.filter((d) => d.unit === '{count}').map((d) => d.id)).toEqual([])
  })
})
