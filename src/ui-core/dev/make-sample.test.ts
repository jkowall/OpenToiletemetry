import { existsSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { DerivedDataset } from '../../contracts/derived.ts'
import { ALL_METRIC_IDS, M } from '../../contracts/metric-ids.ts'
import { REGISTRY } from '../../derive/metrics/registry.ts'
import { makeSampleDataset } from './make-sample.ts'

describe('sample dataset', () => {
  const ds = makeSampleDataset()

  it('is deterministic', () => {
    expect(JSON.stringify(makeSampleDataset())).toBe(JSON.stringify(ds))
  })

  it('is demo data covering about 30 days', () => {
    expect(ds.demo).toBe(true)
    expect(ds.days).toHaveLength(30)
    expect(ds.coverage.daysTotal).toBe(30)
  })

  it('has a registry with exactly the contract ids', () => {
    expect(ds.registry.map((d) => d.id).sort()).toEqual([...ALL_METRIC_IDS].sort())
  })

  it('ships the current metric definitions in the development sample', () => {
    const committed = JSON.parse(readFileSync(new URL('./derived.sample.json', import.meta.url), 'utf8')) as DerivedDataset
    expect(committed.registry).toEqual(JSON.parse(JSON.stringify(REGISTRY)))
  })

  it('never trends a modeled metric and keeps modeled bands ordered', () => {
    for (const d of ds.registry) if (d.kind === 'modeled') expect(d.trendable).toBe(false)
    for (const s of ds.sessions)
      for (const mv of Object.values(s.metrics))
        if (mv.lo !== undefined || mv.hi !== undefined) expect((mv.lo as number) <= (mv.hi as number)).toBe(true)
  })

  it('gives every null metric a reason and contains no non-finite numbers', () => {
    const walk = (x: unknown, path: string): void => {
      if (typeof x === 'number') expect(Number.isFinite(x), path).toBe(true)
      else if (Array.isArray(x)) x.forEach((v, i) => walk(v, `${path}[${i}]`))
      else if (x && typeof x === 'object') {
        const o = x as Record<string, unknown>
        if ('v' in o && o.v === null) expect(typeof o.reason, `${path} needs a reason`).toBe('string')
        for (const [k, v] of Object.entries(o)) walk(v, `${path}.${k}`)
      }
    }
    walk(ds, 'ds')
  })

  it('exercises gaps, incomplete coverage, an update epoch and a personal fit', () => {
    expect(ds.days.some((d) => d.inGap)).toBe(true)
    expect(ds.days.some((d) => !d.coverageOk && !d.inGap)).toBe(true)
    expect(ds.epochs.length).toBeGreaterThan(0)
    expect(ds.qmaxFit?.n).toBeGreaterThanOrEqual(21)
  })

  it('links sessions to days consistently', () => {
    const days = new Set(ds.days.map((d) => d.day))
    for (const s of ds.sessions) expect(days.has(s.localDay)).toBe(true)
    for (const d of ds.days) expect(d.sessionCount).toBe(ds.sessions.filter((s) => s.localDay === d.day).length)
  })
})

/**
 * The loose-stool rule (docs/METRIC_SPEC.md): Bristol 6 to 7 has no modeled length and no
 * extrusion speed, and adds nothing to the lifetime length. Asserted on every dataset the
 * repository ships, not by comparing a generator with itself.
 */
describe('every shipped dataset follows the loose-stool rule', () => {
  const shipped: [string, URL][] = [
    ['derived.sample.json', new URL('./derived.sample.json', import.meta.url)],
    ['fixtures/demo/derived.json', new URL('../../../fixtures/demo/derived.json', import.meta.url)],
  ]
  const datasets: [string, DerivedDataset][] = [['makeSampleDataset()', makeSampleDataset()]]
  for (const [name, url] of shipped) {
    if (existsSync(url)) datasets.push([name, JSON.parse(readFileSync(url, 'utf8')) as DerivedDataset])
  }

  it.each(datasets)('%s: Bristol 6 to 7 has a null length and speed with a reason', (_name, ds) => {
    const loose = ds.sessions.filter((s) => {
      const b = s.metrics[M.stoolBristol]?.v ?? s.stool?.bristol
      return b === 6 || b === 7
    })
    expect(loose.length).toBeGreaterThan(0)
    for (const s of loose) {
      for (const id of [M.stoolLength, M.stoolExtrusionSpeed]) {
        const mv = s.metrics[id]
        if (mv === undefined) continue
        expect(mv.v, `${s.id} ${id}`).toBeNull()
        expect(mv.lo, `${s.id} ${id} lo`).toBeUndefined()
        expect(mv.hi, `${s.id} ${id} hi`).toBeUndefined()
        expect(typeof mv.reason === 'string' && mv.reason.trim() !== '', `${s.id} ${id} reason`).toBe(true)
      }
    }
  })
})
