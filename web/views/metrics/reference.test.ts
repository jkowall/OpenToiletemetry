import { describe, expect, it } from 'vitest'
import type { MetricDef } from '../../../src/contracts/derived.ts'
import { M } from '../../../src/contracts/metric-ids.ts'
import { validateDataset } from '#source/ui-core/lib/data.ts'
import { parseHash } from '#source/ui-core/lib/route.ts'
import { canTrend, locationFor, metricHref, unitLabel, visibleDefinitions } from './reference.ts'

const record: MetricDef = {
  id: M.urineVolume, label: 'Void volume', scope: 'void', kind: 'measured', unit: 'mL',
  valueType: 'number', trendable: true, inputs: [], formula: 'delivered volume',
  guard: 'reported volume', description: 'Volume of a void', citation: { text: 'an example citation' },
}
const derived: MetricDef = { ...record, id: M.dayUrineVolume, scope: 'day', kind: 'derived' }
const modeled: MetricDef = { ...record, id: M.stoolLength, scope: 'session', kind: 'modeled' }
const ds = validateDataset({
  schemaVersion: 1, days: [], registry: [record, derived, modeled],
  sessions: [
    { id: 'other', metrics: {} },
    { id: 'record # 1', metrics: { [modeled.id]: { v: null } }, voids: [{ metrics: { [record.id]: { v: 45 } } }] },
    { id: 'no such metric', voids: [] },
  ],
})

describe('metric definitions', () => {
  it('intersects text, scope and registry provenance filters, including citations and guards', () => {
    expect(visibleDefinitions(ds.registry, 'citation REPORTED', 'day', 'derived')).toEqual([derived])
    expect(visibleDefinitions(ds.registry, 'delivered', '', 'modeled')).toEqual([modeled])
    expect(visibleDefinitions(ds.registry, '', 'void', 'derived')).toEqual([])
    expect(visibleDefinitions(ds.registry, '', '', null)).toHaveLength(3)
  })

  it('round-trips metric ids through the shared hash parser', () => {
    for (const id of ['a/b # &+é?=', '__proto__', 'two words']) {
      expect(parseHash(metricHref(id))).toMatchObject({ name: 'glossary', query: { m: id } })
    }
  })

  it('references a record actually carrying the field and a scoped dataset path', () => {
    expect(locationFor(record, ds)).toMatchObject({
      path: 'sessions[].voids[].metrics["urine.volume"]',
      links: [{ href: '#/session/record%20%23%201' }],
    })
    expect(locationFor(modeled, ds).links).toHaveLength(1)
    expect(locationFor({ ...record, id: 'toString' }, ds).links).toEqual([])
    expect(locationFor(derived, ds).links).toEqual([{ label: 'Open in Context', href: '#/context?m=urine.day.volume' }])
    expect(locationFor({ ...derived, kind: 'modeled' }, ds).links).toEqual([])
    expect(locationFor({ ...derived, scope: 'lifetime', id: 'unlisted' }, ds).links).toEqual([])
    expect(locationFor({ ...derived, scope: 'lifetime', id: M.lifetimeSeatedTime }, ds).links).toHaveLength(1)
  })

  it('limits daily trends to eligible numeric observations even under a contradictory registry', () => {
    expect(canTrend(record)).toBe(true)
    expect(canTrend(derived)).toBe(true)
    expect(canTrend(modeled)).toBe(false)
    expect(canTrend({ ...record, kind: 'novel' } as unknown as MetricDef)).toBe(false)
    expect(canTrend({ ...record, scope: 'lifetime' })).toBe(false)
    expect(canTrend({ ...record, valueType: 'class' })).toBe(false)
    expect(canTrend({ ...record, trendable: false })).toBe(false)
    expect(unitLabel('mosm/kg')).toMatch(/unverified/)
  })

  it('links to the selected trend and a reconstructable source void in the analysis views', () => {
    const data = validateDataset({
      schemaVersion: 1, registry: [record, derived, modeled], days: [{ day: '2026-01-01' }],
      sessions: [{ id: 'first # void', localDay: '2026-01-01', voids: [{
        index: 1, flowAvailable: true, volumeMl: 180, qAvgMlS: 10, qMaxMlS: 12,
        metrics: {
          [record.id]: { v: 180 }, [M.urineFlowAvg]: { v: 10, kind: 'measured' },
          [M.urineFlowMax]: { v: 12, kind: 'measured' },
        },
      }] }],
    })
    const destinations = locationFor(record, data).links.map(link => parseHash(link.href))
    expect(destinations).toContainEqual({ name: 'trends', query: { m: record.id } })
    expect(destinations).toContainEqual({ name: 'flow', query: { void: 'first # void:1' } })
    expect(locationFor(derived, data).links).toContainEqual({ label: 'Hydration observations', href: '#/hydration' })
    expect(locationFor(modeled, data).links.some(link => link.href.includes('/trends'))).toBe(false)
  })
})
