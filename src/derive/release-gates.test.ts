/**
 * Regression tests for the release-gate findings owned by derive: release-M1 (Bristol
 * eligibility of the modeled stool length), release-M3 (what the personal peak-flow fit
 * value is), release-M5 (the osmolality unit hedge), release-C3 (the winning Bristol
 * source) and honesty-F7 (count units and names).
 */
import { describe, expect, it } from 'vitest'
import type { ThroneSession } from '../contracts/throne.ts'
import { M } from '../contracts/metric-ids.ts'
import { fitQmax, FIT_BACK_TRANSFORM_TEXT } from './fit.ts'
import { REGISTRY, derive } from './index.ts'
import { BRISTOL_UNKNOWN_LENGTH_REASON, LOOSE_STOOL_LENGTH_REASON } from './metrics/session.ts'
import { UTC_SETTINGS, metric, rawSession } from './testing.ts'

const OPTS = { generatedAt: '2026-12-08T23:59:59Z', demo: true }

function def(id: string) {
  const d = REGISTRY.find((x) => x.id === id)
  if (d === undefined) throw new Error(`no registry entry ${id}`)
  return d
}

describe('release-M1: only a known Bristol type 1 to 5 enters the modeled stool length', () => {
  const stool = (id: string, hour: number, bss: string | null, size = true): ThroneSession => {
    const t = `2026-12-01T${String(hour).padStart(2, '0')}:00:00Z`
    return rawSession({
      id,
      startTime: t,
      hasStool: true,
      metrics: [
        ...(bss === null ? [] : [metric('bss', bss, t)]),
        ...(size ? [metric('poo.volume', 'medium', t), metric('poo.diameter', 'medium', t)] : []),
        metric('poo.buoyancy', 'sinking', t),
      ],
    })
  }

  it('[unknown, 4, 6, 7] of the same size give one session, "1 of 4"', () => {
    const ds = derive([stool('a', 8, null), stool('b', 9, '4'), stool('c', 10, '6'), stool('d', 11, '7')], UTC_SETTINGS, OPTS)
    const len = (id: string) => ds.sessions.find((s) => s.id === id)!.metrics[M.stoolLength]!
    expect(len('a')).toEqual({ v: null, reason: BRISTOL_UNKNOWN_LENGTH_REASON })
    expect(typeof len('b').v).toBe('number')
    expect(len('c')).toEqual({ v: null, reason: LOOSE_STOOL_LENGTH_REASON })
    expect(len('d')).toEqual({ v: null, reason: LOOSE_STOOL_LENGTH_REASON })
    const total = ds.lifetime[M.lifetimeStoolLength]!
    expect(total.v as number).toBeCloseTo((len('b').v as number) / 100, 12)
    expect(total.src).toBe('1 of 4 stool sessions have a modeled stool length')
  })

  it('loose stool without size classes gets the loose-stool reason, not the volume reason', () => {
    const ds = derive([stool('e', 8, '7', false)], UTC_SETTINGS, OPTS)
    expect(ds.sessions[0]!.metrics[M.stoolLength]).toEqual({ v: null, reason: LOOSE_STOOL_LENGTH_REASON })
  })

  it('stool.length declares the Bristol type as an input', () => {
    expect(def(M.stoolLength).inputs).toContain(M.stoolBristol)
    expect(def(M.stoolLength).guard).toMatch(/1 to 5/)
  })
})

describe('release-M3: the peak flow at 300 mL is labelled as a back-transformed fit, not a mean', () => {
  it('peaks of 9 and 81 mL/s at every volume: the value is 36 (squared mean of sqrt), and says it is not the mean', () => {
    const points = Array.from({ length: 121 }, (_, k) => 180 + 2 * k).flatMap((volumeMl) => [
      { volumeMl, qMaxMlS: 9 },
      { volumeMl, qMaxMlS: 81 },
    ])
    const fit = fitQmax(points).fit!
    const q = fit.qmaxAt300
    // the arithmetic mean is 45 at every volume; the value is not it, and the label says so
    expect(q.v as number).toBeCloseTo(36, 9)
    expect(q.hi!).toBeLessThan(45)
    expect(q.src).toBe(FIT_BACK_TRANSFORM_TEXT)
    expect(q.src).toMatch(/not the mean/)
  })

  it('the registry description no longer calls it a band for the fitted mean', () => {
    const d = def(M.dayQmaxAt300).description
    expect(d).not.toMatch(/band for the fitted mean/)
    expect(d).toMatch(/square-root scale/)
    expect(d).toMatch(/not the mean/)
  })
})

describe('release-M5: every osmolality series says its unit is unverified', () => {
  it.each([M.urineOsmolality, M.dayOsmolalityMedian])('%s', (id) => {
    expect(def(id).description).toMatch(/believed mOsm\/kg, unverified/)
  })
})

describe('release-C3: the Bristol source is the winning field', () => {
  it.each([
    [[metric('user-input.bss', '2'), metric('bss', '3')], { bristolStoolScale: 4 }, 'score', 'scores.bristolStoolScale'],
    [[metric('user-input.bss', '4'), metric('bss', '4')], {}, 'user', 'user-input.bss'],
    [[metric('bss', '5'), metric('user-input.bss', '5', '2026-12-01T09:00:00Z'), metric('user-input.bss', 'x')], {}, 'device', 'bss'],
  ] as const)('%#', (metrics, scores, source, src) => {
    const ds = derive([rawSession({ hasStool: true, metrics: [...metrics], scores: { ...scores } })], UTC_SETTINGS, OPTS)
    const s = ds.sessions[0]!
    expect(s.stool!.bristolSource).toBe(source)
    expect(s.metrics[M.stoolBristol]!.src).toBe(src)
  })
})

describe('honesty-F7: counts name what they count, with one id pattern', () => {
  it('no registry unit is the generic {count}', () => {
    expect(REGISTRY.filter((d) => d.unit === '{count}').map((d) => d.id)).toEqual([])
  })

  it('every count id ends in <noun>_count', () => {
    const counts = REGISTRY.filter((d) => /\{(session|void)\}/.test(d.unit) && d.valueType === 'number')
    expect(counts.length).toBeGreaterThan(0)
    for (const d of counts) expect(d.id, d.id).toMatch(/\.(session|void|night_void)_count$/)
  })
})
