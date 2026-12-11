import { mkdtemp, mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import type { ContextFile } from '../../contracts/context.ts'
import { dailySummary, fetchJson, localDay, localMidnightMs, parseConfig, parseHourly, planRequests, roundCoordinate, run } from './index.ts'

const NOW = new Date('2025-03-20T12:30:00Z')

function hourlyBody(day: string, hours: number, base: number) {
  const time = Array.from({ length: hours }, (_, h) => `${day}T${String(h).padStart(2, '0')}:00`)
  const series = (off: number) => time.map((_, i) => base + off + i)
  return {
    hourly: {
      time,
      temperature_2m: series(0),
      apparent_temperature: series(2),
      relative_humidity_2m: series(50),
      dew_point_2m: series(-5),
    },
  }
}

let dir: string
let urls: string[]
let inits: (RequestInit | undefined)[]

function fakeFetch(bodies: { archive?: unknown; forecast?: unknown }): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input)
    urls.push(url)
    inits.push(init)
    const host = new URL(url).hostname
    const body = host === 'archive-api.open-meteo.com' ? bodies.archive : bodies.forecast
    return new Response(JSON.stringify(body ?? {}), { status: 200 })
  }) as typeof fetch
}

async function writeConfig(cfg: unknown) {
  const d = join(dir, 'context', 'openmeteo')
  await mkdir(d, { recursive: true })
  await writeFile(join(d, 'config.json'), JSON.stringify(cfg))
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'openmeteo-test-'))
  urls = []
  inits = []
})

describe('planRequests', () => {
  it('uses archive only for old ranges', () => {
    const { plan } = planRequests('2025-01-01', '2025-01-10', '2025-03-20')
    expect(plan.archive).toEqual({ start: '2025-01-01', end: '2025-01-10' })
    expect(plan.forecast).toBeUndefined()
  })
  it('splits between archive and forecast', () => {
    const { plan } = planRequests('2025-03-01', '2025-03-20', '2025-03-20')
    expect(plan.archive).toEqual({ start: '2025-03-01', end: '2025-03-14' })
    expect(plan.forecast).toEqual({ pastDays: 5, start: '2025-03-15', end: '2025-03-20' })
  })
  it('uses forecast only for recent ranges', () => {
    const { plan } = planRequests('2025-03-18', '2025-03-20', '2025-03-20')
    expect(plan.archive).toBeUndefined()
    expect(plan.forecast).toEqual({ pastDays: 2, start: '2025-03-18', end: '2025-03-20' })
  })
  it('clamps future end dates to today', () => {
    expect(planRequests('2025-03-19', '2026-01-01', '2025-03-20').plan.forecast?.end).toBe('2025-03-20')
  })
})

describe('parsing', () => {
  it('maps hourly series to metrics with t and tEnd', () => {
    const pts = parseHourly(hourlyBody('2025-01-01', 2, 10))
    expect(pts).toHaveLength(8)
    expect(pts).toContainEqual({
      t: '2025-01-01T01:00:00.000Z',
      tEnd: '2025-01-01T02:00:00.000Z',
      metric: 'weather.apparent_temperature',
      v: 13,
      unit: 'Cel',
    })
    expect(pts.find((p) => p.metric === 'weather.humidity')?.unit).toBe('%')
  })
  it('skips nulls and tolerates junk', () => {
    const body = { hourly: { time: ['2025-01-01T00:00', '2025-01-01T01:00'], temperature_2m: [null, 4], extra: [1, 2] } }
    expect(parseHourly(body)).toHaveLength(1)
    expect(parseHourly(null)).toEqual([])
    expect(parseHourly({ hourly: { time: 'x' } })).toEqual([])
    expect(parseHourly({ hourly: 'x' })).toEqual([])
    expect(parseHourly({ hourly: { time: [null, 'nope'], temperature_2m: [1, 2] } })).toEqual([])
    expect(parseHourly({ hourly: { time: [Number.NaN, 1e300], temperature_2m: [1, 2] } })).toEqual([])
  })
  it('reads unix seconds (timeformat=unixtime) as UTC', () => {
    const body = { hourly: { time: [Date.parse('2025-01-01T05:00:00Z') / 1000], temperature_2m: [4] } }
    expect(parseHourly(body)).toEqual([
      { t: '2025-01-01T05:00:00.000Z', tEnd: '2025-01-01T06:00:00.000Z', metric: 'weather.temperature', v: 4, unit: 'Cel' },
    ])
  })
  it('accepts times with explicit offsets', () => {
    const body = { hourly: { time: ['2025-01-01T00:00Z', '2025-01-01T01:00+00:00'], temperature_2m: [1, 2] } }
    expect(parseHourly(body).map((p) => p.t)).toEqual(['2025-01-01T00:00:00.000Z', '2025-01-01T01:00:00.000Z'])
  })
})

describe('run', () => {
  it('fails clearly without config', async () => {
    await expect(run({ dataDir: dir, fetch: fakeFetch({}), now: () => NOW })).rejects.toThrow(/config\.json/)
    expect(urls).toHaveLength(0)
  })

  it('rejects an invalid config', async () => {
    await writeConfig({ latitude: 'x', longitude: 1, startDate: '2025-01-01' })
    await expect(run({ dataDir: dir, fetch: fakeFetch({}), now: () => NOW })).rejects.toThrow(/latitude/)
  })

  it('calls only allowed hosts with rounded coordinates', async () => {
    await writeConfig({ latitude: 51.476852, longitude: -0.005123, startDate: '2025-03-01' })
    const result = await run({
      dataDir: dir,
      now: () => NOW,
      fetch: fakeFetch({ archive: hourlyBody('2025-03-01', 3, 10), forecast: hourlyBody('2025-03-20', 24, 20) }),
    })
    expect(urls).toHaveLength(2)
    for (const u of urls) {
      const url = new URL(u)
      expect(['archive-api.open-meteo.com', 'api.open-meteo.com']).toContain(url.hostname)
      expect(url.protocol).toBe('https:')
      expect(url.searchParams.get('latitude')).toBe('51.48')
      expect(url.searchParams.get('longitude')).toBe('-0.01')
      expect(url.searchParams.get('timezone')).toBe('GMT')
      expect(url.searchParams.get('hourly')).toBe('temperature_2m,apparent_temperature,relative_humidity_2m,dew_point_2m')
      expect(u).not.toContain('51.4768')
    }
    const forecast = new URL(urls.find((u) => u.includes('//api.open-meteo.com'))!)
    expect(forecast.searchParams.get('past_days')).toBe('5')
    expect(result.warnings.join(' ')).toMatch(/rounded to 2 decimals/)
    expect(result.source).toBe('openmeteo')
    for (const init of inits) expect(init?.redirect).toBe('error')
    const archive = new URL(urls.find((u) => u.includes('//archive-api.open-meteo.com'))!)
    expect(archive.pathname).toBe('/v1/archive')
    expect(archive.searchParams.get('start_date')).toBe('2025-03-01')
    expect(archive.searchParams.get('end_date')).toBe('2025-03-14')
    expect(forecast.pathname).toBe('/v1/forecast')
  })

  it('keeps archive and forecast hours in the written file, sorted and deduplicated', async () => {
    await writeConfig({ latitude: 51.48, longitude: -0.01, startDate: '2025-03-14' })
    const forecast = {
      hourly: {
        time: ['2025-03-14T23:00', '2025-03-15T00:00', '2025-03-20T13:00'],
        temperature_2m: [1, 2, 3],
      },
    }
    await run({
      dataDir: dir,
      now: () => NOW,
      fetch: fakeFetch({ archive: hourlyBody('2025-03-14', 24, 0), forecast }),
    })
    const file = JSON.parse(await readFile(join(dir, 'context', 'openmeteo', 'data.json'), 'utf8')) as ContextFile
    const temps = file.points.filter((p) => p.metric === 'weather.temperature')
    // 24 archive hours on 03-14, forecast keeps only 03-15 00:00 (03-14 is archive range, 13:00 on 03-20 is future)
    expect(temps).toHaveLength(25)
    expect(temps.at(-1)).toMatchObject({ t: '2025-03-15T00:00:00.000Z', v: 2 })
    expect(temps.find((p) => p.t === '2025-03-14T23:00:00.000Z')?.v).toBe(23)
    const ts = file.points.map((p) => p.t)
    expect([...ts].sort()).toEqual(ts)
  })

  it('writes atomically with mode 0600 and drops future hours', async () => {
    await writeConfig({ latitude: 51.48, longitude: -0.01, startDate: '2025-03-19' })
    const result = await run({
      dataDir: dir,
      now: () => NOW,
      fetch: fakeFetch({ forecast: hourlyBody('2025-03-20', 24, 20) }),
    })
    expect(urls).toHaveLength(1)
    const dataFile = join(dir, 'context', 'openmeteo', 'data.json')
    expect((await stat(dataFile)).mode & 0o777).toBe(0o600)
    expect((await readdir(join(dir, 'context', 'openmeteo'))).sort()).toEqual(['config.json', 'data.json'])
    const file = JSON.parse(await readFile(dataFile, 'utf8')) as ContextFile
    expect(file.schemaVersion).toBe(1)
    expect(file.source).toBe('openmeteo')
    expect(file.fetchedAt).toBe(NOW.toISOString())
    // hours 00..12 are elapsed at 12:30Z, 4 metrics each
    expect(file.points).toHaveLength(13 * 4)
    expect(result.points).toBe(52)
    expect(result.range).toEqual(['2025-03-20T00:00:00.000Z', '2025-03-20T12:00:00.000Z'])
  })

  it('leaves the previous data.json intact when the fetch fails', async () => {
    await writeConfig({ latitude: 51.48, longitude: -0.01, startDate: '2025-01-01', endDate: '2025-01-02' })
    await run({ dataDir: dir, now: () => NOW, fetch: fakeFetch({ archive: hourlyBody('2025-01-01', 1, 1) }) })
    const dataFile = join(dir, 'context', 'openmeteo', 'data.json')
    const before = await readFile(dataFile, 'utf8')
    const failing = (async () => new Response('no', { status: 500 })) as unknown as typeof fetch
    await expect(run({ dataDir: dir, now: () => NOW, fetch: failing })).rejects.toThrow(/HTTP 500/)
    expect(await readFile(dataFile, 'utf8')).toBe(before)
    expect((await readdir(join(dir, 'context', 'openmeteo'))).sort()).toEqual(['config.json', 'data.json'])
  })

  it('reports the Open-Meteo error reason', async () => {
    await writeConfig({ latitude: 51.48, longitude: -0.01, startDate: '2025-01-01', endDate: '2025-01-02' })
    const failing = (async () =>
      new Response(JSON.stringify({ error: true, reason: 'Parameter x is invalid' }), { status: 400 })) as unknown as typeof fetch
    await expect(run({ dataDir: dir, now: () => NOW, fetch: failing })).rejects.toThrow(/HTTP 400: Parameter x is invalid/)
  })

  it('reports a non-JSON success body clearly', async () => {
    await writeConfig({ latitude: 51.48, longitude: -0.01, startDate: '2025-01-01', endDate: '2025-01-02' })
    const html = (async () => new Response('<html>', { status: 200 })) as unknown as typeof fetch
    await expect(run({ dataDir: dir, now: () => NOW, fetch: html })).rejects.toThrow(/not valid JSON/)
  })
})

describe('fetchJson host guard', () => {
  it.each([
    'https://example.com/v1/archive',
    'http://api.open-meteo.com/v1/forecast',
    'https://api.open-meteo.com.evil.test/v1/forecast',
    'https://customer-api.open-meteo.com/v1/forecast',
  ])('refuses %s without calling fetch', async (url) => {
    await expect(fetchJson(fakeFetch({}), url)).rejects.toThrow(/refusing/)
    expect(urls).toHaveLength(0)
  })
})

describe('parseConfig', () => {
  const base = { latitude: 51.48, longitude: -0.01, startDate: '2025-01-01' }
  it('accepts a valid config', () => {
    expect(parseConfig({ ...base, endDate: '2025-02-01', extra: true })).toEqual({ ...base, endDate: '2025-02-01' })
  })
  it('rejects impossible calendar dates', () => {
    expect(() => parseConfig({ ...base, startDate: '2025-02-30' })).toThrow(/startDate/)
    expect(() => parseConfig({ ...base, startDate: '2025-13-01' })).toThrow(/startDate/)
  })
  it('rejects an end date before the start date', () => {
    expect(() => parseConfig({ ...base, endDate: '2024-12-31' })).toThrow(/endDate/)
  })
  it('rejects out of range coordinates and non-objects', () => {
    expect(() => parseConfig({ ...base, latitude: 91 })).toThrow(/latitude/)
    expect(() => parseConfig({ ...base, longitude: Number.NaN })).toThrow(/longitude/)
    expect(() => parseConfig(null)).toThrow(/object/)
    expect(() => parseConfig([])).toThrow()
  })
})

describe('dailySummary', () => {
  it('computes per UTC day maximum apparent temperature', () => {
    const pts = [...parseHourly(hourlyBody('2025-01-01', 3, 10)), ...parseHourly(hourlyBody('2025-01-02', 2, 0))]
    const max = dailySummary(pts).filter((p) => p.metric === 'weather.day.apparent_temperature.max')
    expect(max).toEqual([
      { t: '2025-01-01T00:00:00.000Z', tEnd: '2025-01-02T00:00:00.000Z', metric: 'weather.day.apparent_temperature.max', v: 14, unit: 'Cel' },
      { t: '2025-01-02T00:00:00.000Z', tEnd: '2025-01-03T00:00:00.000Z', metric: 'weather.day.apparent_temperature.max', v: 3, unit: 'Cel' },
    ])
  })
  it('skips points with malformed timestamps instead of throwing', () => {
    const bad = [
      { t: 'garbage', metric: 'weather.apparent_temperature', v: 1, unit: 'Cel' },
      { t: '2025-01-01T05:00:00.000Z', metric: 'weather.apparent_temperature', v: 7, unit: 'Cel' },
    ]
    expect(dailySummary(bad).map((p) => p.v)).toEqual([7])
    expect(dailySummary([])).toEqual([])
  })
})

describe('roundCoordinate', () => {
  it('rounds to 2 decimals', () => {
    expect(roundCoordinate(51.476)).toBe(51.48)
    expect(roundCoordinate(-0.014)).toBe(-0.01)
  })
})

/** Hourly body with unix-second times from `fromIso` for `hours` hours (timeformat=unixtime). */
function unixBody(fromIso: string, hours: number, base: number) {
  const start = Date.parse(fromIso) / 1000
  const time = Array.from({ length: hours }, (_, h) => start + h * 3600)
  const series = (off: number) => time.map((_, i) => base + off + i)
  return {
    hourly: {
      time,
      temperature_2m: series(0),
      apparent_temperature: series(2),
      relative_humidity_2m: series(50),
      dew_point_2m: series(-5),
    },
  }
}

describe('time zones', () => {
  it('converts local days and midnights, across DST', () => {
    expect(localMidnightMs('2025-01-15', 'America/New_York')).toBe(Date.parse('2025-01-15T05:00:00Z'))
    expect(localMidnightMs('2025-07-15', 'America/New_York')).toBe(Date.parse('2025-07-15T04:00:00Z'))
    // 2025-03-09 is the spring-forward day in New York: 23 hours long.
    expect(localMidnightMs('2025-03-10', 'America/New_York') - localMidnightMs('2025-03-09', 'America/New_York')).toBe(23 * 3_600_000)
    expect(localDay(Date.parse('2025-01-15T04:59:00Z'), 'America/New_York')).toBe('2025-01-14')
    expect(localDay(Date.parse('2025-01-15T05:00:00Z'), 'America/New_York')).toBe('2025-01-15')
  })

  it('labels daily summaries with the local day and only for complete local days', () => {
    const tz = 'America/New_York'
    // From 2025-01-01 00:00 UTC (19:00 local on Dec 31) for 48 hours: Jan 1 local is the only complete day.
    const pts = parseHourly(unixBody('2025-01-01T00:00:00Z', 48, 0))
    const max = dailySummary(pts, tz).filter((p) => p.metric === 'weather.day.temperature.max')
    expect(max).toEqual([
      { t: '2025-01-01T05:00:00.000Z', tEnd: '2025-01-02T05:00:00.000Z', metric: 'weather.day.temperature.max', v: 28, unit: 'Cel' },
    ])
  })

  it('accepts a timezone in the config and rejects an invalid one', () => {
    const base = { latitude: 1, longitude: 2, startDate: '2025-01-01' }
    expect(parseConfig({ ...base, timezone: 'Europe/Berlin' }).timezone).toBe('Europe/Berlin')
    expect(() => parseConfig({ ...base, timezone: 'Mars/Olympus' })).toThrow(/timezone/)
    expect(() => parseConfig({ ...base, timezone: 5 })).toThrow(/timezone/)
  })

  it('requests the zone with unix times, keeps hourly points in UTC and writes local daily summaries', async () => {
    await writeConfig({ latitude: 51.48, longitude: -0.01, startDate: '2025-01-01', endDate: '2025-01-02', timezone: 'America/New_York' })
    await run({
      dataDir: dir,
      now: () => NOW,
      // Open-Meteo returns the requested local days: Jan 1 05:00Z to Jan 3 05:00Z.
      fetch: fakeFetch({ archive: unixBody('2025-01-01T05:00:00Z', 48, 0) }),
    })
    const url = new URL(urls[0]!)
    expect(url.searchParams.get('timezone')).toBe('America/New_York')
    expect(url.searchParams.get('timeformat')).toBe('unixtime')
    expect(url.searchParams.get('start_date')).toBe('2025-01-01')
    const file = JSON.parse(await readFile(join(dir, 'context', 'openmeteo', 'data.json'), 'utf8')) as ContextFile
    const hourly = file.points.filter((p) => p.metric === 'weather.temperature')
    expect(hourly).toHaveLength(48)
    expect(hourly[0]!.t).toBe('2025-01-01T05:00:00.000Z')
    const daily = file.points.filter((p) => p.metric === 'weather.day.temperature.min')
    expect(daily.map((p) => [p.t, p.tEnd, p.v])).toEqual([
      ['2025-01-01T05:00:00.000Z', '2025-01-02T05:00:00.000Z', 0],
      ['2025-01-02T05:00:00.000Z', '2025-01-03T05:00:00.000Z', 24],
    ])
  })

  it('lets the run option override the config zone, and writes no daily summary without a zone', async () => {
    await writeConfig({ latitude: 51.48, longitude: -0.01, startDate: '2025-01-01', endDate: '2025-01-01', timezone: 'America/New_York' })
    await run({ dataDir: dir, now: () => NOW, timezone: 'Europe/Berlin', fetch: fakeFetch({ archive: unixBody('2024-12-31T23:00:00Z', 24, 0) }) })
    expect(new URL(urls[0]!).searchParams.get('timezone')).toBe('Europe/Berlin')
    const file = JSON.parse(await readFile(join(dir, 'context', 'openmeteo', 'data.json'), 'utf8')) as ContextFile
    expect(file.points.find((p) => p.metric === 'weather.day.temperature.max')).toMatchObject({ t: '2024-12-31T23:00:00.000Z' })
    await expect(run({ dataDir: dir, now: () => NOW, timezone: 'Nowhere/Else', fetch: fakeFetch({}) })).rejects.toThrow(/IANA/)

    await writeConfig({ latitude: 51.48, longitude: -0.01, startDate: '2025-01-01', endDate: '2025-01-01' })
    await run({ dataDir: dir, now: () => NOW, fetch: fakeFetch({ archive: hourlyBody('2025-01-01', 24, 0) }) })
    const utc = JSON.parse(await readFile(join(dir, 'context', 'openmeteo', 'data.json'), 'utf8')) as ContextFile
    expect(utc.points.some((p) => p.metric.startsWith('weather.day.'))).toBe(false)
  })
})
