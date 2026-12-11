/**
 * Shape sanity for the real-shape builders: they must produce what the real-account probe
 * reported (aggregates only, F1 to F13), or every test built on them certifies a shape the
 * API never sends. No derive behaviour is asserted here.
 */
import { describe, expect, it } from 'vitest'
import type { ThroneMetric, ThroneSession } from '../contracts/throne.ts'
import { DOCUMENTED_SERIES } from '../contracts/throne.ts'
import { compareInstants, parseInstant, type Instant } from './parse.ts'
import {
  REAL_FLOW_TO_ACTIVE,
  REAL_MAX_COLOUR_ROWS,
  colourSeries,
  realAppImage,
  realCombined,
  realNeither,
  realPeeOnly,
  realShapeSet,
  realStoolNullHabits,
  realStoolOnly,
  realUnknownType,
  wireTime,
} from './real-shape.ts'

const WIRE_RE = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d{3}|\.\d{6})?Z$/

const rows = (s: ThroneSession, series: string): ThroneMetric[] => (s.metrics ?? []).filter((m) => m.series === series)
const has = (s: ThroneSession, series: string): boolean => rows(s, series).length > 0
const inst = (t: string): Instant => {
  const i = parseInstant(t)
  expect(i, t).not.toBeNull()
  return i!
}

describe('wire timestamps', () => {
  it('always end in Z with 0, 3 or 6 fractional digits', () => {
    const ms = Date.parse('2026-12-01T10:00:00.123Z')
    expect(wireTime(ms, 0)).toBe('2026-12-01T10:00:00Z')
    expect(wireTime(ms, 3)).toBe('2026-12-01T10:00:00.123Z')
    expect(wireTime(ms, 6, 456)).toBe('2026-12-01T10:00:00.123456Z')
    const digits = new Set<number>()
    for (const s of realShapeSet()) {
      for (const t of [s.startTime, s.endTime, s.created, s.updated, ...(s.metrics ?? []).map((m) => m.timestamp)]) {
        expect(t, s.id).toMatch(WIRE_RE)
        digits.add((/\.(\d+)Z$/.exec(t)?.[1] ?? '').length)
      }
      // created and updated carry 6 fractional digits
      expect(s.created).toMatch(/\.\d{6}Z$/)
      expect(s.updated).toMatch(/\.\d{6}Z$/)
    }
    expect([...digits].sort()).toEqual([0, 3, 6])
  })

  it('every value is a string and every series is documented', () => {
    for (const s of realShapeSet()) {
      for (const m of s.metrics ?? []) {
        expect(typeof m.value, `${s.id} ${m.series}`).toBe('string')
        expect(DOCUMENTED_SERIES, m.series).toContain(m.series)
      }
    }
  })

  it('the set has distinct ids and starts in order', () => {
    const set = realShapeSet()
    expect(new Set(set.map((s) => s.id)).size).toBe(set.length)
    for (let k = 1; k < set.length; k++) {
      expect(compareInstants(inst(set[k - 1]!.startTime), inst(set[k]!.startTime))).toBeLessThan(0)
    }
  })
})

describe('row placement (F3, F4)', () => {
  it('every series but colour sits at startTime; bss and gut-health may repeat inside the visit', () => {
    for (const s of realShapeSet()) {
      const start = inst(s.startTime)
      const end = inst(s.endTime)
      for (const m of s.metrics ?? []) {
        if (m.series === 'urine.color.avg') continue
        const at = inst(m.timestamp)
        if (compareInstants(at, start) === 0) continue
        expect(['bss', 'gut-health.score'], `${s.id} ${m.series}`).toContain(m.series)
        expect(compareInstants(at, start)).toBeGreaterThan(0)
        expect(compareInstants(at, end)).toBeLessThan(0)
      }
      for (const series of DOCUMENTED_SERIES) {
        if (series === 'urine.color.avg' || series === 'bss' || series === 'gut-health.score') continue
        expect(rows(s, series).length, `${s.id} ${series}`).toBeLessThanOrEqual(1)
      }
    }
    // the combined builder carries the repeat
    expect(rows(realCombined(), 'bss')).toHaveLength(2)
    expect(rows(realCombined(), 'gut-health.score')).toHaveLength(2)
  })

  it('colour is a lowercase #rrggbb series strictly inside (start, end]', () => {
    for (const s of realShapeSet()) {
      const colour = rows(s, 'urine.color.avg')
      if (!s.hasUrination) {
        expect(colour, s.id).toHaveLength(0)
        continue
      }
      expect(colour.length, s.id).toBeGreaterThan(20)
      const start = inst(s.startTime)
      const end = inst(s.endTime)
      for (const m of colour) {
        expect(m.value).toMatch(/^#[0-9a-f]{6}$/)
        expect(compareInstants(inst(m.timestamp), start), `${s.id} ${m.timestamp}`).toBeGreaterThan(0)
        expect(compareInstants(inst(m.timestamp), end), `${s.id} ${m.timestamp}`).toBeLessThanOrEqual(0)
      }
    }
  })

  it('the dense builder reaches the real maximum of colour rows', () => {
    const dense = realPeeOnly({ colourRows: REAL_MAX_COLOUR_ROWS, durationS: 60 })
    expect(rows(dense, 'urine.color.avg')).toHaveLength(REAL_MAX_COLOUR_ROWS)
    expect(new Set(rows(dense, 'urine.color.avg').map((m) => m.value)).size).toBeGreaterThan(1)
    // a whole-second start never lets a truncated colour row fall on or before it
    const start = Date.parse('2026-12-01T10:00:00Z')
    for (const m of colourSeries(start, start + 2_000, 50)) {
      expect(compareInstants(inst(m.timestamp), inst(wireTime(start, 0)))).toBeGreaterThan(0)
    }
  })
})

describe('session shapes', () => {
  it('pee-only (F1, F4, F5, F7): volume and flow, active pee about flow / 0.91, poo 0, null habits', () => {
    const s = realPeeOnly({ volumeMl: 300, qAvgMlS: 15, qMaxMlS: 25 })
    expect(s).toMatchObject({ type: 'THRONE_DEVICE', hasUrination: true, hasStool: false })
    for (const series of ['urine.volume', 'urine.flow.avg', 'urine.flow.max', 'urine.osmolality.max-estimate', 'hydration']) {
      expect(has(s, series), series).toBe(true)
    }
    expect(rows(s, 'active-time.poo')[0]!.value).toBe('0')
    const activeS = Number(rows(s, 'active-time.pee')[0]!.value) / 1e6
    expect((300 / 15) / activeS).toBeCloseTo(REAL_FLOW_TO_ACTIVE, 6)
    expect(rows(s, 'active-time.total')[0]!.value).toBe(rows(s, 'active-time.pee')[0]!.value)
    expect(Object.values(s.bathroomHabits ?? {}).every((v) => v === null)).toBe(true)
    expect(Object.keys(s.bathroomHabits ?? {})).toHaveLength(7)
  })

  it('pee-only avg-only variant (F2): flow.avg without flow.max', () => {
    const s = realPeeOnly({ avgOnly: true })
    expect(has(s, 'urine.flow.avg')).toBe(true)
    expect(has(s, 'urine.flow.max')).toBe(false)
  })

  it('combined (F1, F6, F8): no volume or flow, colour and osmolality, string counts above the class rows', () => {
    const s = realCombined()
    expect(s).toMatchObject({ hasStool: true, hasUrination: true })
    for (const series of ['urine.volume', 'urine.flow.avg', 'urine.flow.max']) expect(has(s, series), series).toBe(false)
    for (const series of ['urine.color.avg', 'urine.osmolality.max-estimate', 'hydration']) expect(has(s, series), series).toBe(true)
    expect(Number(rows(s, 'active-time.pee')[0]!.value)).toBeGreaterThan(0)
    expect(Number(rows(s, 'active-time.poo')[0]!.value)).toBeGreaterThan(0)
    const evac = s.bathroomHabits?.numberOfEvacuations
    expect(typeof evac).toBe('string')
    expect(Number(evac)).toBeGreaterThan(rows(s, 'poo.volume').length)
    expect(typeof s.bathroomHabits?.totalTpWads).toBe('string')
    expect(Number(rows(s, 'poo.time-to-first-evacuation')[0]!.value)).not.toBe(s.bathroomHabits?.timeToFirstEvacuationS)
    expect(s.scores?.bristolStoolScale).toBe(Number(rows(s, 'bss').at(-1)!.value))
  })

  it('stool-only and null-habits stool (F5, F7)', () => {
    const s = realStoolOnly()
    expect(s).toMatchObject({ hasStool: true, hasUrination: false })
    expect(rows(s, 'active-time.pee')[0]!.value).toBe('0')
    expect(rows(s, 'urine.color.avg')).toHaveLength(0)
    const n = realStoolNullHabits()
    expect(Object.values(n.bathroomHabits ?? {}).every((v) => v === null)).toBe(true)
    expect(has(n, 'poo.time-to-first-evacuation')).toBe(false)
    expect(n.hasStool).toBe(true)
  })

  it('neither (F5, F11): only the three zero active-time rows', () => {
    const s = realNeither()
    expect(s).toMatchObject({ hasStool: false, hasUrination: false, type: 'THRONE_DEVICE' })
    expect((s.metrics ?? []).map((m) => [m.series, m.value]).sort()).toEqual([
      ['active-time.pee', '0'],
      ['active-time.poo', '0'],
      ['active-time.total', '0'],
    ])
  })

  it('photo entry (F9): Bristol and gut score only, no device timing', () => {
    const s = realAppImage()
    expect(s.type).toBe('APP_IMAGE')
    expect(s.endTime).toBe(s.startTime)
    // at every precision, 6 digits included: no sub-millisecond duration sneaks in
    for (const digits of [0, 3, 6] as const) {
      const p = realAppImage({ digits })
      expect(p.endTime, `digits ${digits}`).toBe(p.startTime)
    }
    // a timed builder at 6 digits differs by exactly its duration
    const pee = realPeeOnly({ digits: 6, durationS: 25 })
    expect(pee.endTime.slice(-8)).toBe(pee.startTime.slice(-8))
    expect((s.metrics ?? []).map((m) => m.series).sort()).toEqual(['bss', 'gut-health.score'])
    expect(s.scores?.gutHealthScore).not.toBeUndefined()
  })

  it('unknown type (F9) and empty-array user inputs (F12)', () => {
    expect(realUnknownType().type).not.toMatch(/^(THRONE_DEVICE|APP_IMAGE|MANUAL)$/)
    const s = realStoolOnly()
    expect(rows(s, 'user-input.stool-features').map((m) => m.value)).toEqual(['[]'])
    expect(rows(s, 'user-input.symptoms').map((m) => m.value)).toEqual(['[]'])
    expect(rows(realStoolOnly({ userInputs: ['bloating'] }), 'user-input.stool-features')[0]!.value).toBe('["bloating"]')
    expect(has(realStoolOnly({ userInputs: 'none' }), 'user-input.stool-features')).toBe(false)
  })
})
