import { mkdtemp, mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import type { ContextFile } from '../../contracts/context.ts'
import { run } from './index.ts'
import { asleepMilli } from './map.ts'

const ACCESS = 'test-access-token-AAAA1111'
const REFRESH = 'test-refresh-token-BBBB2222'
const CID = 'test-client-id-CCCC3333'
const SECRET = 'test-client-secret-DDDD4444'
const NEW_ACCESS = 'test-new-access-EEEE5555'
const NEW_REFRESH = 'test-new-refresh-FFFF6666'
const ALL = [ACCESS, REFRESH, CID, SECRET, NEW_ACCESS, NEW_REFRESH]

interface Call { url: URL; init: RequestInit }

const json = (body: unknown, status = 200, headers: Record<string, string> = {}): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } })

const recovery = (id: number, day: string) => ({
  cycle_id: id, score_state: 'SCORED', created_at: `${day}T07:00:00.000Z`,
  score: { recovery_score: 70 + id, resting_heart_rate: 50 + id, hrv_rmssd_milli: 60.5 + id },
})
const sleepRec = (day: string, extra: object = {}) => ({
  start: `${day}T02:00:00.000Z`, end: `${day}T10:00:00.000Z`, nap: false, score_state: 'SCORED',
  score: {
    stage_summary: { total_in_bed_time_milli: 8 * 3_600_000, total_awake_time_milli: 1 * 3_600_000 },
    sleep_performance_percentage: 88,
  },
  ...extra,
})
const cycleRec = (day: string) => ({
  start: `${day}T10:00:00.000Z`, end: null, score_state: 'SCORED', score: { strain: 12.3 },
})
const workoutRec = (day: string) => ({
  start: `${day}T17:00:00.000Z`, end: `${day}T18:00:00.000Z`, score_state: 'SCORED', score: { strain: 8.1 },
})

type Handler = (url: URL, init: RequestInit, n: number) => Response | Promise<Response>

function fake(handler: Handler) {
  const calls: Call[] = []
  const f = (async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url)
    calls.push({ url, init })
    return handler(url, init, calls.length)
  }) as typeof fetch
  return { f, calls }
}

const standard: Handler = (url) => {
  const p = url.pathname
  if (p.endsWith('/recovery')) return json({ records: [recovery(1, '2026-01-02')], next_token: null })
  if (p.endsWith('/activity/sleep')) return json({ records: [sleepRec('2026-01-02'), sleepRec('2026-01-02', { nap: true, start: '2026-01-02T13:00:00.000Z' })] })
  if (p.endsWith('/cycle')) return json({ records: [cycleRec('2026-01-02')] })
  if (p.endsWith('/activity/workout')) return json({ records: [workoutRec('2026-01-02')] })
  return json({}, 404)
}

let dir: string
let logs: string[]
const NOW = () => new Date('2026-01-10T12:00:00.000Z')
const base = (extra: object = {}) => ({
  dataDir: dir, now: NOW, log: (l: string) => logs.push(l), sleep: async () => {},
  env: { WHOOP_ACCESS_TOKEN: ACCESS }, ...extra,
})
const readData = async (): Promise<ContextFile> =>
  JSON.parse(await readFile(join(dir, 'context', 'whoop', 'data.json'), 'utf8')) as ContextFile

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'whoop-test-'))
  logs = []
  await mkdir(join(dir, 'context', 'whoop'), { recursive: true })
  await writeFile(join(dir, 'context', 'whoop', 'config.json'), JSON.stringify({ startDate: '2026-01-01' }))
})

describe('mapping', () => {
  it('maps every collection with units, intervals and naps excluded', async () => {
    const { f, calls } = fake(standard)
    const res = await run(base({ fetch: f }))
    const data = await readData()
    const by = (m: string) => data.points.filter((p) => p.metric === m)
    expect(by('whoop.recovery.score')).toEqual([{ t: '2026-01-02T07:00:00.000Z', metric: 'whoop.recovery.score', v: 71, unit: '%' }])
    expect(by('whoop.hrv.rmssd')[0]).toMatchObject({ v: 61.5, unit: 'ms' })
    expect(by('whoop.resting_heart_rate')[0]).toMatchObject({ v: 51, unit: '{beats}/min' })
    expect(by('whoop.sleep.duration')).toEqual([
      { t: '2026-01-02T02:00:00.000Z', tEnd: '2026-01-02T10:00:00.000Z', metric: 'whoop.sleep.duration', v: 7, unit: 'h' },
    ])
    expect(by('whoop.sleep.performance')[0]).toMatchObject({ v: 88, unit: '%' })
    expect(by('whoop.strain.day')).toEqual([{ t: '2026-01-02T10:00:00.000Z', metric: 'whoop.strain.day', v: 12.3, unit: '1' }])
    expect(by('whoop.workout.strain')[0]).toMatchObject({ tEnd: '2026-01-02T18:00:00.000Z', v: 8.1 })
    expect(data).toMatchObject({ schemaVersion: 1, source: 'whoop', fetchedAt: '2026-01-10T12:00:00.000Z' })
    expect(res.points).toBe(7)
    expect(res.range).toEqual(['2026-01-02T02:00:00.000Z', '2026-01-02T18:00:00.000Z'])
    expect(calls).toHaveLength(4)
  })

  it('skips unscored and malformed records without throwing', async () => {
    const { f } = fake((url) => {
      if (url.pathname.endsWith('/recovery'))
        return json({ records: [{ score_state: 'PENDING_SCORE', created_at: '2026-01-02T00:00:00Z' }, null, 5, { score_state: 'SCORED', created_at: 'garbage', score: { recovery_score: 1 } }, { created_at: '2026-01-03T00:00:00Z', score: { recovery_score: 'x', mystery: 1 } }] })
      return json({ records: 'nope', extra: true })
    })
    const res = await run(base({ fetch: f }))
    expect(res.points).toBe(0)
    expect(res.range).toBeNull()
  })

  it('writes data.json with mode 0600 and leaves no temp file', async () => {
    const { f } = fake(standard)
    await run(base({ fetch: f }))
    const d = join(dir, 'context', 'whoop')
    expect((await stat(join(d, 'data.json'))).mode & 0o777).toBe(0o600)
    expect((await readdir(d)).sort()).toEqual(['config.json', 'data.json'])
  })
})

describe('requests', () => {
  it('paginates with nextToken and sends start/end/limit', async () => {
    const { f, calls } = fake((url) => {
      if (!url.pathname.endsWith('/recovery')) return json({ records: [] })
      const tok = url.searchParams.get('nextToken')
      if (tok === null) return json({ records: [recovery(1, '2026-01-02')], next_token: 'p2' })
      if (tok === 'p2') return json({ records: [recovery(2, '2026-01-03')], next_token: 'p3' })
      return json({ records: [recovery(3, '2026-01-04')], next_token: null })
    })
    const res = await run(base({ fetch: f }))
    expect(res.points).toBe(9)
    const rec = calls.filter((c) => c.url.pathname.endsWith('/recovery'))
    expect(rec).toHaveLength(3)
    expect(rec[0]!.url.searchParams.get('start')).toBe('2026-01-01T00:00:00.000Z')
    expect(rec[0]!.url.searchParams.get('end')).toBe('2026-01-10T12:00:00.000Z')
    expect(rec[0]!.url.searchParams.get('limit')).toBe('25')
    expect(rec[2]!.url.searchParams.get('nextToken')).toBe('p3')
    expect(rec[0]!.url.pathname).toBe('/developer/v2/recovery')
  })

  it('stops if the API repeats a token', async () => {
    const { f, calls } = fake((url) =>
      url.pathname.endsWith('/cycle') ? json({ records: [], next_token: 'same' }) : json({ records: [] }))
    await run(base({ fetch: f }))
    expect(calls.filter((c) => c.url.pathname.endsWith('/cycle'))).toHaveLength(2)
  })

  it('only calls the allowed host over https, sequentially, with redirect error', async () => {
    let inflight = 0
    let maxInflight = 0
    const { f, calls } = fake(async (url, init, n) => {
      inflight++
      maxInflight = Math.max(maxInflight, inflight)
      await new Promise((r) => setTimeout(r, 2))
      inflight--
      return standard(url, init, n)
    })
    await run(base({ fetch: f }))
    expect(maxInflight).toBe(1)
    for (const c of calls) {
      expect(c.url.hostname).toBe('api.prod.whoop.com')
      expect(c.url.protocol).toBe('https:')
      expect(c.init.redirect).toBe('error')
      expect(c.init.signal).toBeInstanceOf(AbortSignal)
      expect((c.init.headers as Record<string, string>).authorization).toBe(`Bearer ${ACCESS}`)
    }
  })
})

describe('401 refresh', () => {
  const env = { WHOOP_ACCESS_TOKEN: ACCESS, WHOOP_REFRESH_TOKEN: REFRESH, WHOOP_CLIENT_ID: CID, WHOOP_CLIENT_SECRET: SECRET }

  it('refreshes once, retries with the new token and warns on rotation', async () => {
    const { f, calls } = fake((url, init, n) => {
      if (url.pathname === '/oauth/oauth2/token') {
        const body = new URLSearchParams(String(init.body))
        expect(body.get('grant_type')).toBe('refresh_token')
        expect(body.get('refresh_token')).toBe(REFRESH)
        return json({ access_token: NEW_ACCESS, refresh_token: NEW_REFRESH })
      }
      const auth = (init.headers as Record<string, string>).authorization
      if (auth === `Bearer ${ACCESS}`) return json({ message: 'expired' }, 401)
      return standard(url, init, n)
    })
    const res = await run(base({ fetch: f, env }))
    expect(res.points).toBe(7)
    expect(calls.filter((c) => c.url.pathname.endsWith('/token'))).toHaveLength(1)
    expect(calls.filter((c) => c.url.hostname !== 'api.prod.whoop.com')).toHaveLength(0)
    expect(res.warnings.join(' ')).toMatch(/refresh token/i)
    expect((await readdir(join(dir, 'context', 'whoop'))).sort()).toEqual(['config.json', 'data.json'])
  })

  it('fails with guidance on 401 without refresh credentials', async () => {
    const { f } = fake(() => json({}, 401))
    await expect(run(base({ fetch: f }))).rejects.toThrow(/WHOOP_REFRESH_TOKEN/)
  })

  it('does not loop when refresh yields a token that is still rejected', async () => {
    const { f, calls } = fake((url) =>
      url.pathname.endsWith('/token') ? json({ access_token: NEW_ACCESS }) : json({}, 401))
    await expect(run(base({ fetch: f, env }))).rejects.toThrow(/401\) after a refresh/)
    expect(calls.filter((c) => c.url.pathname.endsWith('/token'))).toHaveLength(1)
  })

  it('reports refresh failure with the secrets redacted', async () => {
    const { f } = fake((url) =>
      url.pathname.endsWith('/token')
        ? json({ error: 'invalid_grant', echo: `${REFRESH} ${SECRET} refresh_token=${REFRESH}` }, 400)
        : json({}, 401))
    const err = await run(base({ fetch: f, env })).catch((e: unknown) => e as Error)
    expect(err).toBeInstanceOf(Error)
    expect((err as Error).message).toMatch(/refresh failed/)
    for (const s of ALL) expect((err as Error).message).not.toContain(s)
  })

  it('redacts the replaced and the new tokens in errors after a refresh', async () => {
    const { f } = fake((url, init) => {
      if (url.pathname.endsWith('/token')) return json({ access_token: NEW_ACCESS, refresh_token: NEW_REFRESH })
      const auth = (init.headers as Record<string, string>).authorization
      if (auth === `Bearer ${ACCESS}`) return json({}, 401)
      return json({ echo: `old ${ACCESS} new ${NEW_ACCESS} rt ${REFRESH} nrt ${NEW_REFRESH}` }, 500)
    })
    const err = await run(base({ fetch: f, env })).catch((e: unknown) => e as Error)
    expect((err as Error).message).toMatch(/HTTP 500/)
    for (const s of ALL) expect((err as Error).message).not.toContain(s)
    for (const s of ALL) expect(logs.join('\n')).not.toContain(s)
  })
})

describe('429 handling', () => {
  it('waits for Retry-After seconds and retries', async () => {
    const waits: number[] = []
    let first = true
    const { f } = fake((url, init, n) => {
      if (first) { first = false; return json({}, 429, { 'retry-after': '7' }) }
      return standard(url, init, n)
    })
    const res = await run(base({ fetch: f, sleep: async (ms: number) => { waits.push(ms) } }))
    expect(waits).toEqual([7000])
    expect(res.points).toBe(7)
  })

  it('honours an HTTP-date Retry-After and caps long waits', async () => {
    const waits: number[] = []
    let n = 0
    const { f } = fake((url, init, k) => {
      n++
      if (n === 1) return json({}, 429, { 'retry-after': 'Sat, 10 Jan 2026 12:00:03 GMT' })
      if (n === 2) return json({}, 429, { 'retry-after': '99999' })
      return standard(url, init, k)
    })
    await run(base({ fetch: f, sleep: async (ms: number) => { waits.push(ms) } }))
    expect(waits).toEqual([3000, 120000])
  })

  it('gives up after repeated 429s', async () => {
    const { f, calls } = fake(() => json({}, 429, { 'retry-after': '1' }))
    await expect(run(base({ fetch: f }))).rejects.toThrow(/rate limit/)
    expect(calls).toHaveLength(6)
  })
})

describe('credentials and errors', () => {
  it('names the variable when WHOOP_ACCESS_TOKEN is missing and makes no request', async () => {
    const { f, calls } = fake(standard)
    await expect(run(base({ fetch: f, env: {} }))).rejects.toThrow(/WHOOP_ACCESS_TOKEN is not set/)
    expect(calls).toHaveLength(0)
  })

  it('requires a valid config startDate', async () => {
    await writeFile(join(dir, 'context', 'whoop', 'config.json'), JSON.stringify({ startDate: 'yesterday' }))
    const { f } = fake(standard)
    await expect(run(base({ fetch: f }))).rejects.toThrow(/startDate/)
  })

  it('rejects a startDate that is not a real calendar date', async () => {
    await writeFile(join(dir, 'context', 'whoop', 'config.json'), JSON.stringify({ startDate: '2026-02-31' }))
    const { f, calls } = fake(standard)
    await expect(run(base({ fetch: f }))).rejects.toThrow(/startDate/)
    expect(calls).toHaveLength(0)
  })

  it('rejects a startDate that is not before now', async () => {
    await writeFile(join(dir, 'context', 'whoop', 'config.json'), JSON.stringify({ startDate: '2026-02-01' }))
    const { f, calls } = fake(standard)
    await expect(run(base({ fetch: f }))).rejects.toThrow(/not before the current time/)
    expect(calls).toHaveLength(0)
  })

  it('never leaks tokens through logs, errors or files', async () => {
    const env = { WHOOP_ACCESS_TOKEN: ACCESS, WHOOP_REFRESH_TOKEN: REFRESH, WHOOP_CLIENT_ID: CID, WHOOP_CLIENT_SECRET: SECRET }
    const ok = fake((url, init, n) => {
      if (url.pathname.endsWith('/token')) return json({ access_token: NEW_ACCESS, refresh_token: NEW_REFRESH })
      const auth = (init.headers as Record<string, string>).authorization
      return auth === `Bearer ${ACCESS}` ? json({}, 401) : standard(url, init, n)
    })
    await run(base({ fetch: ok.f, env }))
    const bad = fake(() => json({ detail: `Bearer ${ACCESS} was bad`, access_token: ACCESS }, 500))
    const err = await run(base({ fetch: bad.f, env })).catch((e: unknown) => e as Error)
    const net = fake(() => { throw new Error(`socket closed for ${ACCESS}`) })
    const err2 = await run(base({ fetch: net.f, env })).catch((e: unknown) => e as Error)
    const files = await Promise.all((await readdir(join(dir, 'context', 'whoop'))).map((n) => readFile(join(dir, 'context', 'whoop', n), 'utf8')))
    const haystack = [...logs, (err as Error).message, (err2 as Error).message, ...files].join('\n')
    for (const s of ALL) expect(haystack).not.toContain(s)
    expect((err as Error).message).toMatch(/HTTP 500/)
  })
})

describe('sleep duration', () => {
  const H = 3_600_000
  it('sums light, slow wave and REM stages when present', () => {
    expect(asleepMilli({
      total_in_bed_time_milli: 9 * H, total_awake_time_milli: H, total_no_data_time_milli: H,
      total_light_sleep_time_milli: 3 * H, total_slow_wave_sleep_time_milli: 1.5 * H, total_rem_sleep_time_milli: 2 * H,
    })).toBe(6.5 * H)
  })
  it('falls back to in-bed minus awake and no-data time', () => {
    expect(asleepMilli({ total_in_bed_time_milli: 8 * H, total_awake_time_milli: H, total_no_data_time_milli: 2 * H })).toBe(5 * H)
    expect(asleepMilli({ total_in_bed_time_milli: H, total_awake_time_milli: 3 * H })).toBe(0)
  })
  it('returns undefined when nothing usable is present', () => {
    expect(asleepMilli({ total_in_bed_time_milli: 'x', total_light_sleep_time_milli: 1 })).toBeUndefined()
  })
})

describe('a Throne token is never sent to WHOOP (release-S3)', () => {
  const THRONE = 'thr_pat_test_WHOOPMISPLACED0123456789'
  for (const name of ['WHOOP_ACCESS_TOKEN', 'WHOOP_REFRESH_TOKEN', 'WHOOP_CLIENT_ID', 'WHOOP_CLIENT_SECRET']) {
    it(`refuses ${name} holding a Throne token, before any request and without echoing it`, async () => {
      const { f, calls } = fake(standard)
      const env = { WHOOP_ACCESS_TOKEN: ACCESS, [name]: THRONE }
      const err = await run(base({ fetch: f, env })).catch((e: unknown) => e as Error)
      expect(err).toBeInstanceOf(Error)
      expect((err as Error).message).toContain(name)
      expect((err as Error).message).not.toContain('thr_pat_')
      expect(calls).toHaveLength(0)
      expect(logs.join('\n')).not.toContain('thr_pat_')
    })
  }
})
