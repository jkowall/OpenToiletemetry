/**
 * The UI's stool-presence and observation rules against derive (g3r-004, g3r-013). The UI
 * mirrors derive's isStoolSession because derive's public entry point does not export it;
 * these tests fail the moment the two drift apart, over the demo dataset and a fuzzed set.
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { DerivedDataset, DerivedSession, MetricDef, StoolRecord } from '../../contracts/derived.ts'
import { M } from '../../contracts/metric-ids.ts'
import { derive } from '../../derive/index.ts'
import { isStoolSession as deriveIsStoolSession } from '../../derive/metrics/types.ts'
import { generateHostileSessions, generateSessions, metric, rawSession, rng, UTC_SETTINGS } from '../../derive/testing.ts'
import { validateDataset } from './data.ts'
import { bristolCalendar, isStoolSession, observedNumber, ordinalWindows, stoolHourCounts, stoolSessions } from './shape.ts'

const OPTS = { generatedAt: '2026-12-09T00:00:00Z', demo: true }

function demo(): DerivedDataset {
  return validateDataset(JSON.parse(readFileSync(new URL('../../../fixtures/demo/derived.json', import.meta.url), 'utf8')))
}

describe('stool-presence rule (g3r-004)', () => {
  it('does not count a timing-only stool record, matching derive', () => {
    const ds = derive(
      [
        rawSession({ id: 'a', hasStool: false, metrics: [metric('poo.time-to-first-evacuation', '10')] }),
        rawSession({ id: 'b', startTime: '2026-12-02T10:00:00Z' }),
      ],
      UTC_SETTINGS,
      OPTS,
    )
    const s = ds.sessions[0] as DerivedSession
    expect(s.stool).not.toBeNull() // the record exists to hold the timing
    expect(ds.days[0]?.stoolCount).toBe(0)
    expect(stoolSessions(ds)).toHaveLength(0)
    expect(bristolCalendar(ds)[0]?.count).toBe(0)
    expect(stoolHourCounts(ds).reduce((a, b) => a + b.count, 0)).toBe(0)
  })

  it('agrees with derive on every demo session and with the demo day counts', () => {
    const ds = demo()
    for (const s of ds.sessions) expect(isStoolSession(s)).toBe(deriveIsStoolSession(s))
    const byDay = new Map<string, number>()
    for (const c of bristolCalendar(ds)) byDay.set(c.day, c.count)
    for (const d of ds.days) expect(byDay.get(d.day) ?? 0).toBe(d.stoolCount)
  })

  it('agrees with derive on a fuzzed set of stool records', () => {
    const r = rng(42)
    const pick = <T>(xs: readonly T[]): T => xs[Math.floor(r() * xs.length)] as T
    for (let i = 0; i < 2000; i++) {
      const stool: StoolRecord | null =
        r() < 0.2
          ? null
          : {
              bristol: pick([null, 1, 4, 7]),
              bristolSource: null,
              buoyancy: pick([null, 'sinking', 'floating', 'mixed'] as const),
              diameter: pick([null, 'small', 'large'] as const),
              volume: pick([null, 'medium'] as const),
              activeS: pick([null, 30]),
              evacuations: pick([null, 2]),
              timeToFirstS: pick([null, 10]),
              activeEvacuationS: pick([null, 5]),
              wrapUpS: pick([null, 8]),
              tpWads: pick([null, 3]),
              userFeatures: [],
              userSymptoms: pick([[], ['x']]),
            }
      const s = { hasStool: r() < 0.3, stool }
      expect(isStoolSession(s)).toBe(deriveIsStoolSession(s))
    }
  })

  it('agrees with derive on generated raw sessions', () => {
    for (const raw of [generateSessions(300, 7), generateHostileSessions(300, 7)]) {
      const ds = derive(raw, UTC_SETTINGS, OPTS)
      for (const s of ds.sessions) expect(isStoolSession(s)).toBe(deriveIsStoolSession(s))
    }
  })
})

describe('observation rule (g3r-013)', () => {
  const measured: MetricDef = {
    id: M.stoolBristol,
    label: 'Bristol type',
    unit: '{type}',
    kind: 'measured',
    scope: 'session',
    valueType: 'number',
    trendable: true,
    description: '',
    formula: '',
    inputs: [],
    guard: '',
  }

  it('never counts an explicitly modeled or unknown-kind value', () => {
    expect(observedNumber(measured, { v: 7 })).toBe(7)
    expect(observedNumber(measured, { v: 7, kind: 'derived' })).toBe(7)
    expect(observedNumber(measured, { v: 7, kind: 'modeled', lo: 6, hi: 7 })).toBeNull()
    expect(observedNumber(measured, { v: 7, kind: 'bogus' as never })).toBeNull()
    expect(observedNumber({ ...measured, kind: 'modeled' }, { v: 7 })).toBeNull()
    expect(observedNumber(undefined, { v: 7 })).toBeNull()
  })

  it('leaves a modeled Bristol value out of the ordinal window, like the MCP server', () => {
    const ds = derive([rawSession({ id: 'a' }), rawSession({ id: 'b', startTime: '2026-12-02T10:00:00Z' })], UTC_SETTINGS, OPTS)
    const s = ds.sessions[0] as DerivedSession
    s.metrics[M.stoolBristol] = { v: 7, kind: 'modeled', lo: 6, hi: 7 }
    const w = ordinalWindows(ds, measured, ['2026-12-02'])
    expect(w.get('2026-12-02')).toBeUndefined()
    s.metrics[M.stoolBristol] = { v: 7 }
    expect(ordinalWindows(ds, measured, ['2026-12-02']).get('2026-12-02')).toEqual({ lo: 7, hi: 7, counts: [0, 0, 0, 0, 0, 0, 1] })
  })

  it('counts every demo observation derive counts (no drift on real-shaped data)', () => {
    const ds = demo()
    const def = ds.registry.find((d) => d.id === M.stoolBristol) as MetricDef
    let ui = 0
    let raw = 0
    for (const s of ds.sessions) {
      const mv = s.metrics[M.stoolBristol]
      if (mv && typeof mv.v === 'number') raw += 1
      if (observedNumber(def, mv) !== null) ui += 1
    }
    // derive never emits a modeled Bristol value, so the two counts are equal
    expect(ui).toBe(raw)
  })
})
