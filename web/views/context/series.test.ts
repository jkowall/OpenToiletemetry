import { describe, expect, it } from 'vitest'
import type { ContextBundle, ContextPoint } from '../../../src/contracts/context.ts'
import { validateDataset } from '#source/ui-core/lib/data.ts'
import { sourceInventory } from './sources.ts'
import { compareDays, contextSeries, contextZone, metricLabel, signalText } from './series.ts'

function point(day: string, value: number, unit: string): ContextPoint {
  return { metric: 'activity.steps', t: day + 'T13:00:00Z', unit, v: value }
}

function bundle(...files: [string, ContextPoint[]][]): ContextBundle {
  return { schemaVersion: 1, files: files.map(([source, points]) => ({ schemaVersion: 1, source, points, fetchedAt: '' })) }
}

describe('context view', () => {
  it('lists the actual files and their fields, preserving unknown connector names as text', () => {
    const p = point('2026-06-12', 15, '{step}')
    const sources = sourceInventory(bundle(['demo-wearable', [p, p]], ['demo-wearable', [p]], ['custom', [p]]))
    expect(sources.map(s => [s.id, s.name, s.metrics])).toEqual([
      ['demo-wearable', 'Wearable fixture', ['Steps']], ['custom', 'custom', ['Steps']],
    ])
    expect(sources[0]?.detail).toContain('Synthetic')
    expect(sources[1]?.detail).toContain('does not describe')
    expect(sourceInventory(null)).toEqual([])
  })

  it('rejects missing and malformed timezones before the view formats data or attempts a join', () => {
    for (const invalid of [null, undefined, {}, [], { toString: {} }, '', 'invalid/zone']) {
      expect(contextZone(invalid)).toBeNull()
    }
    expect(contextZone('America/New_York')).toBe('America/New_York')
    expect(contextZone('UTC')).toBe('UTC')
  })

  it('keeps duplicate metrics from independent sources and incompatible units separate', () => {
    const start = '2026-06-12'
    const series = contextSeries(bundle(
      ['watch', [point(start, 75, '{step}'), point(start, 12, '{step}'), point(start, 20, 'm')]],
      ['phone', [point(start, 100, '{step}')]],
    ), 'UTC')
    expect(series.map(s => [s.source, s.unit, s.days.get(start)])).toEqual([
      ['watch', '{step}', 87], ['watch', 'm', 20], ['phone', '{step}', 100],
    ])
    expect(new Set(series.map(s => s.key)).size).toBe(3)
    expect(metricLabel('__proto__')).toBe('__proto__')
  })

  it('keeps gap reasons and value provenance, and pairs only observed values on covered days', () => {
    const values = [{ v: null, reason: 'Missing contribution' }, { v: 0, kind: 'measured' }, { v: 999, kind: 'modeled' }, { v: 2 }]
    const ds = validateDataset({
      schemaVersion: 1, sessions: [], registry: [{ id: 'total', scope: 'day', kind: 'derived', unit: 'mL' }],
      days: values.map((value, i) => ({ day: '2026-06-' + (12 + i), metrics: { total: value }, coverageOk: i !== 3 })),
    })
    const ctx = contextSeries(bundle(['watch', ds.days.map(day => point(day.day, 1, '{step}'))]), 'UTC')[0]!
    const def = ds.registry[0]!
    const { rows, pairs, excludedCoverage } = compareDays(ds, def, ctx)
    expect(pairs).toEqual([{ day: '2026-06-13', context: 1, toilet: 0 }])
    expect(excludedCoverage).toBe(1)
    expect(rows[2]?.toilet).toBeNull()
    expect(rows[2]?.toiletKind).toBeNull()
    expect(signalText(rows[0]!, 'toilet', def, ctx)).toBe('Missing contribution')
    expect(signalText(rows[1]!, 'toilet', def, ctx)).toBe('0 mL (measured)')
    expect(signalText(rows[3]!, 'toilet', def, ctx)).toBe('2 mL (derived)')
    expect(signalText(rows[3]!, 'context', def, ctx)).toBe('1 (derived)')
  })

  it('excludes invalid days and unrepresentable external totals from both charts and ranks', () => {
    const ds = validateDataset({
      schemaVersion: 1, sessions: [], registry: [{ id: 'total', scope: 'day', kind: 'derived' }],
      days: ['2026-02-31', '2026-06-12', '2026-06-13'].map(day => ({ day, metrics: { total: { v: 1 } }, coverageOk: true })),
    })
    const huge = point('2026-06-12', Number.MAX_VALUE, '{step}')
    const ctx = contextSeries(bundle(['watch', [huge, huge]]), 'UTC')[0]!
    const result = compareDays(ds, ds.registry[0]!, ctx)
    expect(result.rows).toHaveLength(2)
    expect(result.rows.map(row => row.contextReason)).toEqual(['Daily aggregate exceeds the numeric range.', 'No source reading that day.'])
    expect(result.pairs).toEqual([])
  })
})
