import { describe, expect, it } from 'vitest'
import { generateDemoContext } from './context.ts'
import { localDate, localHour } from './time.ts'

const OPTS = { seed: 20261209, days: 180, endDate: '2026-12-08', timezone: 'America/New_York' }

describe('generateDemoContext', () => {
  const bundle = generateDemoContext(OPTS)
  const all = bundle.files.flatMap((f) => f.points)
  const of = (metric: string) => all.filter((p) => p.metric === metric)

  it('is deterministic and seed-dependent', () => {
    expect(generateDemoContext(OPTS)).toEqual(bundle)
    expect(generateDemoContext({ ...OPTS, seed: 1 })).not.toEqual(bundle)
  })

  it('has the bundle schema and the two demo sources', () => {
    expect(bundle.schemaVersion).toBe(1)
    expect(bundle.files.map((f) => f.source)).toEqual(['demo-weather', 'demo-wearable'])
    for (const f of bundle.files) {
      expect(f.schemaVersion).toBe(1)
      expect(Number.isNaN(Date.parse(f.fetchedAt))).toBe(false)
      for (const p of f.points) {
        expect(Number.isFinite(p.v)).toBe(true)
        expect(Number.isNaN(Date.parse(p.t))).toBe(false)
        if (p.tEnd) expect(Date.parse(p.tEnd)).toBeGreaterThan(Date.parse(p.t))
      }
    }
  })

  it('emits the metric ids and units the real connectors use', () => {
    expect(new Set(all.map((p) => `${p.metric}|${p.unit}`))).toEqual(
      new Set(['weather.temperature|Cel', 'body.sleep.duration|h', 'activity.steps|{step}']),
    )
  })

  it('covers every local day: 24 or so hourly points per day, one sleep and one step count', () => {
    const temps = of('weather.temperature')
    // 180 local days, including DST changes in between (23 or 25 hours)
    expect(temps.length).toBeGreaterThanOrEqual(180 * 24 - 1)
    expect(temps.length).toBeLessThanOrEqual(180 * 24 + 1)
    expect(of('body.sleep.duration')).toHaveLength(180)
    expect(of('activity.steps')).toHaveLength(180)
    const days = new Set(temps.map((p) => localDate(Date.parse(p.t), OPTS.timezone)))
    expect(days.size).toBe(180)
    expect([...days].sort()[0]).toBe('2026-06-12')
    expect([...days].sort()[179]).toBe('2026-12-08')
  })

  it('stays inside plausible ranges and has seasonal shape', () => {
    for (const p of of('weather.temperature')) {
      expect(p.v).toBeGreaterThanOrEqual(5)
      expect(p.v).toBeLessThanOrEqual(38)
    }
    for (const p of of('body.sleep.duration')) {
      expect(p.v).toBeGreaterThanOrEqual(4)
      expect(p.v).toBeLessThanOrEqual(10.5)
    }
    for (const p of of('activity.steps')) {
      expect(Number.isInteger(p.v)).toBe(true)
      expect(p.v).toBeGreaterThanOrEqual(1200)
      expect(p.v).toBeLessThanOrEqual(24000)
    }
    const temps = of('weather.temperature')
    const mean = (xs: number[]): number => xs.reduce((a, b) => a + b, 0) / xs.length
    const june = mean(temps.slice(0, 24 * 20).map((p) => p.v))
    const december = mean(temps.slice(-24 * 20).map((p) => p.v))
    expect(june).toBeGreaterThan(december + 3)
  })

  it('has a diurnal cycle: afternoons are warmer than pre-dawn hours', () => {
    const temps = of('weather.temperature')
    const byHour = (h: number): number[] =>
      temps.filter((p) => Math.floor(localHour(Date.parse(p.t), OPTS.timezone)) === h).map((p) => p.v)
    expect(byHour(0).length).toBeGreaterThan(0)
    const avg = (xs: number[]): number => xs.reduce((a, b) => a + b, 0) / xs.length
    expect(avg(byHour(15))).toBeGreaterThan(avg(byHour(4)) + 2)
  })

  it('handles zero days and honours the day count', () => {
    expect(generateDemoContext({ ...OPTS, days: 0 }).files.every((f) => f.points.length === 0)).toBe(true)
    expect(of('activity.steps')).toHaveLength(180)
    const short = generateDemoContext({ ...OPTS, days: 7 }).files.flatMap((f) => f.points)
    expect(short.filter((p) => p.metric === 'activity.steps')).toHaveLength(7)
  })
})
