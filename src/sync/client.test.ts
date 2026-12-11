import { describe, expect, it } from 'vitest'
import { THRONE_API_ORIGIN } from '../contracts/throne.ts'
import { MAX_BODY_BYTES, backoffMs, createThroneClient, parseRetryAfter, parseRetryAfterSeconds } from './client.ts'
import type { ThroneClientOptions } from './client.ts'
import {
  InvalidApiBaseError,
  SyncError,
  ThroneApiError,
  ThroneAuthError,
  ThroneNotFoundError,
  ThroneRetryLaterError,
} from './errors.ts'
import { REDACTED_TOKEN, containsToken, createScrubber, redactTokens } from './redact.ts'
import { REDACTED_THRONE_TOKEN, redactThroneTokens } from '../contracts/throne.ts'
import {
  TEST_BASE,
  TEST_TOKEN,
  createFakeThrone,
  fakeTime,
  jsonResponse,
  makeSession,
} from './test-support.ts'
import type { FakeThrone } from './test-support.ts'

function sessions(n: number) {
  return Array.from({ length: n }, (_, i) => makeSession(i + 1))
}

function setup(api: FakeThrone, extra: Partial<ThroneClientOptions> = {}) {
  const time = fakeTime()
  const logs: string[] = []
  const client = createThroneClient({
    token: TEST_TOKEN,
    base: TEST_BASE,
    fetch: api.fetch,
    sleep: time.sleep,
    clock: time.clock,
    random: () => 0.5,
    log: (l) => logs.push(l),
    ...extra,
  })
  return { client, time, logs }
}

const isList = (url: URL) => url.pathname === '/personal/v1/me/sessions'

describe('request basics', () => {
  it('sends the bearer token, accepts JSON and refuses redirects', async () => {
    const api = createFakeThrone()
    const { client } = setup(api)
    const me = await client.me()
    expect(me.id).toBe('user-synthetic-0001')
    const req = api.requests[0]!
    expect(req.url.toString()).toBe(TEST_BASE + '/personal/v1/me')
    const headers = new Headers(req.init?.headers)
    expect(headers.get('authorization')).toBe('Bearer ' + TEST_TOKEN)
    expect(headers.get('accept')).toBe('application/json')
    expect(req.init?.redirect).toBe('error')
    expect(req.init?.method).toBe('GET')
  })

  it('refuses to build a client for a non-loopback, non-Throne base', () => {
    expect(() =>
      createThroneClient({ token: TEST_TOKEN, base: 'https://evil.example.com', fetch: createFakeThrone().fetch }),
    ).toThrow(InvalidApiBaseError)
  })

  it('treats a 3xx response as an error and does not retry', async () => {
    const api = createFakeThrone()
    api.script.push(() => new Response(null, { status: 302, headers: { location: 'https://elsewhere.example' } }))
    const { client } = setup(api)
    await expect(client.me()).rejects.toThrow(/redirect/)
    expect(api.requests).toHaveLength(1)
  })

  it('does not retry a fetch-level redirect refusal', async () => {
    const api = createFakeThrone()
    api.script.push(() => new TypeError('fetch failed', { cause: new Error('unexpected redirect') }))
    const { client } = setup(api)
    await expect(client.me()).rejects.toThrow(/redirect/i)
    expect(api.requests).toHaveLength(1)
  })

  it('encodes the session id in the path and returns the verbatim text', async () => {
    const s = makeSession(1, { id: 'a/b c' })
    const api = createFakeThrone([s])
    api.detailText.set('a/b c', '{ "id": "a/b c", "updated": "x" }')
    const { client } = setup(api)
    const { body, text } = await client.getSession('a/b c')
    expect(api.requests[0]!.url.pathname).toBe('/personal/v1/me/sessions/a%2Fb%20c')
    expect(text).toBe('{ "id": "a/b c", "updated": "x" }')
    expect(body.id).toBe('a/b c')
  })

  it('rejects a detail body for a different session', async () => {
    const api = createFakeThrone([makeSession(1)])
    api.detailText.set('sess-0001', JSON.stringify(makeSession(2)))
    const { client } = setup(api)
    await expect(client.getSession('sess-0001')).rejects.toMatchObject({ code: 'invalid_response' })
  })

  it('rejects a body that is not JSON', async () => {
    const api = createFakeThrone()
    api.script.push(() => new Response('<html>oops</html>', { status: 200 }))
    const { client } = setup(api)
    await expect(client.me()).rejects.toMatchObject({ code: 'invalid_response' })
  })
})

describe('paging', () => {
  it('follows nextPageToken over 3 pages with pageSize 200', async () => {
    const api = createFakeThrone(sessions(450))
    const { client } = setup(api)
    const all = await client.listAllSessions()
    expect(all).toHaveLength(450)
    expect(new Set(all.map((s) => s.id)).size).toBe(450)
    const listReqs = api.requests.filter((r) => isList(r.url))
    expect(listReqs).toHaveLength(3)
    expect(listReqs.map((r) => r.url.searchParams.get('pageSize'))).toEqual(['200', '200', '200'])
    expect(listReqs.map((r) => r.url.searchParams.get('pageToken'))).toEqual([null, 'p200', 'p400'])
    // Summaries only; the list never carries detail fields.
    expect(all[0]).not.toHaveProperty('metrics')
  })

  it('stops on an empty or absent nextPageToken', async () => {
    const api = createFakeThrone()
    api.script.push(() => jsonResponse({ sessions: [makeSession(1)] }))
    const { client } = setup(api)
    expect(await client.listAllSessions()).toHaveLength(1)
    expect(api.requests).toHaveLength(1)
  })

  // Changed with sync-08 / sync-sec-06: entries without an id used to be skipped with a
  // log line, which made an incomplete list look complete. They now fail the page.
  it('tolerates a missing sessions array and unknown keys, but not entries without an id', async () => {
    const api = createFakeThrone()
    api.script.push(() => jsonResponse({ sessions: [makeSession(3)], extra: true }))
    const { client } = setup(api)
    const page = await client.listSessions()
    expect(page.sessions).toHaveLength(1)
    expect(page.nextPageToken).toBeUndefined()
    api.script.push(() => jsonResponse({}))
    expect((await client.listSessions()).sessions).toEqual([])
    api.script.push(() => jsonResponse({ sessions: [{ foo: 1 }, makeSession(3), null], extra: true }))
    await expect(client.listSessions()).rejects.toMatchObject({ code: 'invalid_response' })
  })

  it('passes optional filters through', async () => {
    const api = createFakeThrone()
    const { client } = setup(api)
    await client.listSessions({ pageSize: 5, startAfter: '2026-11-01T00:00:00Z', startBefore: '2026-12-01T00:00:00Z' })
    const q = api.requests[0]!.url.searchParams
    expect(q.get('pageSize')).toBe('5')
    expect(q.get('startAfter')).toBe('2026-11-01T00:00:00Z')
    expect(q.get('startBefore')).toBe('2026-12-01T00:00:00Z')
  })

  it('restarts from the first page once when a page token is rejected with 400', async () => {
    const api = createFakeThrone(sessions(450))
    let rejected = 0
    api.script.push((req) => {
      if (isList(req.url) && req.url.searchParams.get('pageToken') === 'p400' && rejected === 0) {
        rejected++
        return jsonResponse({ error: { code: 'INVALID_ARGUMENT', message: 'page token expired' } }, 400)
      }
      return undefined
    })
    const { client, logs } = setup(api)
    const all = await client.listAllSessions()
    expect(all).toHaveLength(450)
    const tokens = api.requests.filter((r) => isList(r.url)).map((r) => r.url.searchParams.get('pageToken'))
    expect(tokens).toEqual([null, 'p200', 'p400', null, 'p200', 'p400'])
    expect(logs.some((l) => l.includes('restarting'))).toBe(true)
  })

  it('gives up if the page token is rejected again after the restart', async () => {
    const api = createFakeThrone(sessions(300))
    const reject = (req: { url: URL }) =>
      isList(req.url) && req.url.searchParams.get('pageToken') !== null
        ? jsonResponse({ error: { code: 'INVALID_ARGUMENT' } }, 400)
        : undefined
    api.script.push(reject, reject)
    const { client } = setup(api)
    await expect(client.listAllSessions()).rejects.toMatchObject({ status: 400 })
  })

  it('does not restart on a 400 for the first page', async () => {
    const api = createFakeThrone(sessions(3))
    api.script.push(() => jsonResponse({ error: { code: 'INVALID_ARGUMENT' } }, 400))
    const { client } = setup(api)
    await expect(client.listAllSessions()).rejects.toMatchObject({ status: 400, code: 'http_error' })
    expect(api.requests).toHaveLength(1)
  })

  it('fails instead of looping when the server repeats a page token', async () => {
    const api = createFakeThrone()
    for (let i = 0; i < 3; i++) {
      api.script.push(() => jsonResponse({ sessions: [makeSession(i)], nextPageToken: 'same' }))
    }
    const { client } = setup(api)
    await expect(client.listAllSessions()).rejects.toMatchObject({ code: 'invalid_response' })
  })
})

describe('retries', () => {
  it('waits Retry-After seconds on 429 and then succeeds', async () => {
    const api = createFakeThrone()
    api.script.push(() => jsonResponse({}, 429, { 'retry-after': '7' }))
    const { client, time, logs } = setup(api, { minIntervalMs: 0 })
    expect((await client.me()).id).toBe('user-synthetic-0001')
    expect(api.requests).toHaveLength(2)
    expect(time.sleeps).toEqual([7000])
    expect(logs.some((l) => l.includes('429'))).toBe(true)
  })

  it('defaults Retry-After to 30 s and never shortens a longer one (release-S10)', async () => {
    expect(parseRetryAfterSeconds(null)).toBe(30)
    // Changed with sync-13 / sync-sec-18: an HTTP date is now honoured (see below), so
    // only a value that is neither form falls back to the default.
    expect(parseRetryAfterSeconds('soon')).toBe(30)
    // Changed with release-S10: the parser returns the full wait (it used to clamp to 300).
    expect(parseRetryAfterSeconds('900', 0)).toBe(900)
    expect(parseRetryAfterSeconds('9999')).toBe(9999)
    expect(parseRetryAfterSeconds(' 12 ')).toBe(12)
    // Up to MAX_RETRY_AFTER_S (300 s) the client waits the whole interval.
    const api = createFakeThrone()
    api.script.push(() => jsonResponse({}, 429), () => jsonResponse({}, 429, { 'retry-after': '300' }))
    const { client, time } = setup(api, { minIntervalMs: 0 })
    await client.me()
    expect(time.sleeps).toEqual([30_000, 300_000])
  })

  it('release-S10: a 429 asking for more than 300 s stops without retrying and reports the earliest retry time', async () => {
    const NOW = Date.UTC(2026, 11, 9, 22, 0, 0)
    const api = createFakeThrone()
    api.script.push(() => jsonResponse({}, 429, { 'retry-after': '900' }))
    const { client, time } = setup(api, { minIntervalMs: 0, now: () => new Date(NOW) })
    const err = await client.me().then(
      () => null,
      (e: unknown) => e,
    )
    expect(err).toBeInstanceOf(ThroneRetryLaterError)
    expect(err).toMatchObject({ code: 'rate_limited', status: 429, retryAt: '2026-12-09T22:15:00.000Z', waitSeconds: 900 })
    expect((err as Error).message).toContain('2026-12-09T22:15:00.000Z')
    // No request inside the window, and no truncated sleep.
    expect(api.requests).toHaveLength(1)
    expect(time.sleeps).toEqual([])
  })

  it('release-S10: a 5xx Retry-After above 300 s stops the same way; an absurd one has no date', async () => {
    const NOW = Date.UTC(2026, 11, 9, 22, 0, 0)
    const api = createFakeThrone()
    api.script.push(() => jsonResponse({}, 503, { 'retry-after': '3600' }))
    const { client, time } = setup(api, { minIntervalMs: 0, now: () => new Date(NOW) })
    await expect(client.me()).rejects.toMatchObject({
      name: 'ThroneRetryLaterError',
      code: 'server_error',
      status: 503,
      retryAt: '2026-12-09T23:00:00.000Z',
    })
    expect(api.requests).toHaveLength(1)
    expect(time.sleeps).toEqual([])
    const huge = createFakeThrone()
    huge.script.push(() => jsonResponse({}, 429, { 'retry-after': '9'.repeat(400) }))
    const h = setup(huge, { minIntervalMs: 0, now: () => new Date(NOW) })
    await expect(h.client.me()).rejects.toMatchObject({ name: 'ThroneRetryLaterError', retryAt: null })
  })

  it('gives up after 8 rate-limited attempts', async () => {
    const api = createFakeThrone()
    for (let i = 0; i < 10; i++) api.script.push(() => jsonResponse({}, 429, { 'retry-after': '1' }))
    const { client } = setup(api, { minIntervalMs: 0 })
    await expect(client.me()).rejects.toMatchObject({ code: 'rate_limited', status: 429 })
    expect(api.requests).toHaveLength(8)
  })

  it('retries 5xx with exponential backoff and jitter, then succeeds', async () => {
    const api = createFakeThrone()
    api.script.push(() => jsonResponse({}, 503), () => jsonResponse({}, 500))
    const { client, time } = setup(api, { minIntervalMs: 0, random: () => 1 })
    expect((await client.me()).id).toBe('user-synthetic-0001')
    expect(api.requests).toHaveLength(3)
    // random() = 1 gives the full ceiling: 1000, then 2000.
    expect(time.sleeps).toEqual([1000, 2000])
  })

  it('uses the injected random for jitter', () => {
    expect(backoffMs(1, () => 0)).toBe(500)
    expect(backoffMs(3, () => 0)).toBe(2000)
    expect(backoffMs(3, () => 0.5)).toBe(3000)
    expect(backoffMs(20, () => 1)).toBe(30_000)
  })

  it('gives up after 5 attempts on persistent 5xx', async () => {
    const api = createFakeThrone()
    for (let i = 0; i < 6; i++) api.script.push(() => jsonResponse({}, 502))
    const { client } = setup(api, { minIntervalMs: 0 })
    await expect(client.me()).rejects.toMatchObject({ code: 'server_error', status: 502 })
    expect(api.requests).toHaveLength(5)
  })

  it('retries network errors', async () => {
    const api = createFakeThrone()
    api.script.push(() => new TypeError('fetch failed'), () => new TypeError('fetch failed'))
    const { client } = setup(api, { minIntervalMs: 0 })
    expect((await client.me()).id).toBe('user-synthetic-0001')
    expect(api.requests).toHaveLength(3)
    for (let i = 0; i < 5; i++) api.script.push(() => new TypeError('fetch failed'))
    await expect(client.me()).rejects.toMatchObject({ code: 'network' })
  })

  it('maps 401 to ThroneAuthError with a helpful message and does not retry', async () => {
    const api = createFakeThrone()
    api.script.push(() => jsonResponse({ error: { code: 'UNAUTHENTICATED' } }, 401))
    const { client } = setup(api)
    const err = await client.me().catch((e: unknown) => e)
    expect(err).toBeInstanceOf(ThroneAuthError)
    expect((err as Error).message).toContain('Settings > API access')
    expect(api.requests).toHaveLength(1)
  })

  it('maps 404 to ThroneNotFoundError without the session id in the message', async () => {
    const api = createFakeThrone()
    const { client } = setup(api)
    const err = await client.getSession('sess-9999').catch((e: unknown) => e)
    expect(err).toBeInstanceOf(ThroneNotFoundError)
    expect((err as Error).message).not.toContain('sess-9999')
  })

  it('maps other 4xx to a non-retried ThroneApiError', async () => {
    const api = createFakeThrone()
    api.script.push(() => jsonResponse({ error: { code: 'FAILED_PRECONDITION', message: 'nope' } }, 422))
    const { client } = setup(api)
    const err = await client.me().catch((e: unknown) => e)
    expect(err).toBeInstanceOf(ThroneApiError)
    // Changed with sync-04: the server's code is kept, its free-form message is not.
    expect((err as Error).message).toBe('GET /me failed with HTTP 422 (FAILED_PRECONDITION).')
    expect((err as Error).message).not.toContain('nope')
    expect(api.requests).toHaveLength(1)
  })
})

describe('pacing', () => {
  it('spaces request starts by minIntervalMs using the injected sleep', async () => {
    const api = createFakeThrone(sessions(2))
    const { client, time } = setup(api, { minIntervalMs: 1000 })
    await client.me()
    await client.listSessions()
    await client.getSession('sess-0001')
    expect(api.requests).toHaveLength(3)
    expect(time.sleeps).toEqual([1000, 1000])
  })

  it('only sleeps for the remainder of the interval', async () => {
    const api = createFakeThrone()
    let t = 0
    const sleeps: number[] = []
    const client = createThroneClient({
      token: TEST_TOKEN,
      base: TEST_BASE,
      fetch: async (i, init) => {
        t += 400 // each request takes 400 ms
        return api.fetch(i, init)
      },
      clock: () => t,
      sleep: async (ms) => {
        sleeps.push(ms)
        t += ms
      },
    })
    await client.me()
    await client.me()
    expect(sleeps).toEqual([600])
  })

  it('serialises concurrent callers', async () => {
    const api = createFakeThrone()
    let inFlight = 0
    let maxInFlight = 0
    const time = fakeTime()
    const client = createThroneClient({
      token: TEST_TOKEN,
      base: TEST_BASE,
      fetch: async (i, init) => {
        inFlight++
        maxInFlight = Math.max(maxInFlight, inFlight)
        await new Promise((r) => setTimeout(r, 1))
        inFlight--
        return api.fetch(i, init)
      },
      sleep: time.sleep,
      clock: time.clock,
    })
    await Promise.all([client.me(), client.me(), client.me()])
    expect(maxInFlight).toBe(1)
    expect(time.sleeps).toEqual([1000, 1000])
  })
})

describe('token hygiene', () => {
  it('never puts the token in a log line or error message, even if the server echoes it', async () => {
    const echo = { error: { code: 'BAD', message: 'token ' + TEST_TOKEN + ' is weird' } }
    const api = createFakeThrone()
    const logs: string[] = []
    const errors: string[] = []
    api.script.push(
      () => jsonResponse(echo, 429, { 'retry-after': '1' }),
      () => jsonResponse(echo, 500),
      () => new TypeError('fetch failed: ' + TEST_TOKEN),
      () => jsonResponse(echo, 422),
    )
    const { client } = setup(api, { log: (l) => logs.push(l), minIntervalMs: 0 })
    await client.me().catch((e: Error) => errors.push(e.message, String(e.stack)))
    for (let i = 0; i < 5; i++) api.script.push(() => new TypeError('boom ' + TEST_TOKEN))
    await client.me().catch((e: Error) => errors.push(e.message, String(e.stack)))
    api.script.push(() => jsonResponse(echo, 401))
    await client.me().catch((e: Error) => errors.push(e.message))
    expect(errors.length).toBeGreaterThanOrEqual(5)
    expect(logs.length).toBeGreaterThanOrEqual(3)
    for (const line of [...logs, ...errors]) {
      expect(line).not.toContain(TEST_TOKEN)
      expect(line).not.toContain('Abc123')
      // Changed with sync-04: server and fetch message text is no longer quoted at all,
      // so there is nothing left to redact (the old assertion looked for the marker).
      expect(line).not.toContain('is weird')
      expect(line).not.toContain('thr_pat_')
    }
  })
})

// ---------------------------------------------------------------------------
// Review findings
// ---------------------------------------------------------------------------

/** Shaped like a real token (no test prefix). Built at run time so no scanner sees a literal. */
const REAL_SHAPED = ['thr', 'pat', 'Zq7ClientRealShape0042'].join('_')

async function failure(p: Promise<unknown>): Promise<ThroneApiError> {
  const err = await p.then(
    () => undefined,
    (e: unknown) => e,
  )
  expect(err).toBeInstanceOf(SyncError)
  return err as ThroneApiError
}

describe('test origin only with a test token (sync-02, sync-sec-15)', () => {
  it('refuses a real-shaped or shapeless token for a loopback base before any request', () => {
    // A truncated test prefix is not a test token; built at run time like every negative control.
    for (const token of [REAL_SHAPED, 'opaque-token-without-any-prefix', ['thr', 'pat', 'tes'].join('_')]) {
      const api = createFakeThrone()
      let err: unknown
      try {
        createThroneClient({ token, base: TEST_BASE, fetch: api.fetch })
      } catch (e) {
        err = e
      }
      expect(err).toBeInstanceOf(InvalidApiBaseError)
      expect((err as SyncError).code).toBe('invalid_api_base')
      const msg = (err as Error).message
      expect(msg).toContain('test')
      // Value-free: neither the token nor any part of it.
      expect(msg).not.toContain(token)
      expect(msg).not.toContain('RealShape')
      expect(msg).not.toContain('opaque')
      expect(api.requests).toHaveLength(0)
    }
  })

  it('accepts any header-safe token for the real origin and a test token for loopback', async () => {
    const seen: string[] = []
    const fetchSpy: typeof fetch = async (input, init) => {
      seen.push(new URL(String(input)).origin + ' ' + new Headers(init?.headers).get('authorization'))
      return jsonResponse({ id: 'u' })
    }
    await createThroneClient({ token: REAL_SHAPED, base: THRONE_API_ORIGIN, fetch: fetchSpy }).me()
    await createThroneClient({ token: TEST_TOKEN, base: TEST_BASE, fetch: fetchSpy }).me()
    expect(seen).toEqual([THRONE_API_ORIGIN + ' Bearer ' + REAL_SHAPED, TEST_BASE + ' Bearer ' + TEST_TOKEN])
  })

  it('refuses https for loopback and http for the real host', () => {
    for (const base of ['https://127.0.0.1:8787', 'http://api.thronescience.com']) {
      expect(() => createThroneClient({ token: TEST_TOKEN, base }), base).toThrow(InvalidApiBaseError)
    }
  })
})

describe('token-bearing responses are rejected as a unit (sync-03, sync-sec-02)', () => {
  const ESCAPED = '\\u0074hr_pat_test_Abc123_xyz-SECRET'

  it('rejects a 2xx body with the token in a value, a key, or a JSON-escaped string', async () => {
    const s = makeSession(1)
    const bodies = [
      JSON.stringify({ ...s, insights: { title: 'Bearer ' + TEST_TOKEN } }),
      JSON.stringify({ ...s, [TEST_TOKEN]: 1 }),
      JSON.stringify({ ...s, metrics: [{ series: 'hydration', timestamp: s.startTime, value: 'ESC' }] }).replace('ESC', ESCAPED),
      // Any token-shaped string, not only the active one.
      JSON.stringify({ ...s, debug: 'thr_pat_test_someone-elses.token/value' }),
    ]
    expect(JSON.parse(bodies[2]!).metrics[0].value).toBe(TEST_TOKEN)
    for (const text of bodies) {
      const api = createFakeThrone([s])
      api.detailText.set(s.id, text)
      const { client, logs } = setup(api)
      const err = await failure(client.getSession(s.id))
      expect(err.code).toBe('invalid_response')
      expect(err.message).toMatch(/contains an API token/)
      for (const line of [err.message, String(err.stack), ...logs]) expect(line).not.toContain('thr_pat_')
    }
  })

  it('rejects /me and list pages the same way', async () => {
    const api = createFakeThrone()
    api.script.push(() => jsonResponse({ id: 'u', firstName: TEST_TOKEN }))
    const { client } = setup(api)
    expect((await failure(client.me())).code).toBe('invalid_response')
    api.script.push(() => jsonResponse({ sessions: [{ ...makeSession(1), note: TEST_TOKEN }] }))
    expect((await failure(client.listSessions())).code).toBe('invalid_response')
  })

  it('a token returned as nextPageToken never reaches a request URL', async () => {
    const api = createFakeThrone()
    api.script.push(() => jsonResponse({ sessions: [makeSession(1)], nextPageToken: TEST_TOKEN }))
    const { client } = setup(api)
    const err = await failure(client.listAllSessions())
    expect(err.code).toBe('invalid_response')
    expect(api.requests).toHaveLength(1)
    for (const r of api.requests) expect(r.url.toString()).not.toContain('thr_pat_')
  })

  it('finds a token of any shape by its literal value', async () => {
    // No thr_pat_ shape at all, so only the literal comparison can catch the echo. Such a
    // token is accepted for the real origin only; fetch is injected, nothing is sent.
    const shapeless = 'opaque-token-without-any-prefix-0042'
    const s = makeSession(1)
    for (const text of [
      JSON.stringify({ ...s, debug: 'auth=' + shapeless }),
      JSON.stringify({ ...s, [shapeless]: true }),
      JSON.stringify({ ...s, debug: 'auth=X' }).replace('X', '\\u006fpaque-token-without-any-prefix-0042'),
    ]) {
      expect(JSON.stringify(JSON.parse(text))).toContain(shapeless)
      const api = createFakeThrone([s])
      api.detailText.set(s.id, text)
      const { client } = setup(api, { token: shapeless, base: THRONE_API_ORIGIN })
      const err = await failure(client.getSession(s.id))
      expect(err.code).toBe('invalid_response')
      expect(err.message).not.toContain('opaque')
    }
  })
})

describe('redaction (sync-sec-04)', () => {
  it('a token containing ".", "/", "+" or "=" is redacted whole (delegated to the contract helpers)', () => {
    for (const ch of ['.', '/', '+', '=']) {
      const tok = 'thr_pat_test_Ab' + ch + 'TAIL' + ch + 'END'
      expect(redactTokens('x ' + tok + ' y')).toBe('x thr_pat_[REDACTED] y')
      expect(redactTokens('x ' + tok)).toBe(redactThroneTokens('x ' + tok))
      expect(containsToken(tok)).toBe(true)
      expect(createScrubber(undefined)('[' + tok + ']')).not.toContain('TAIL')
    }
    expect(REDACTED_TOKEN).toBe(REDACTED_THRONE_TOKEN)
  })

  it('the strict pattern covers characters outside the documented token alphabet', () => {
    const odd = 'thr_pat_test_Zk9q.8JdP/1sGf+4AuE=6oKi'
    expect(redactTokens('hdr Bearer ' + odd + ' end')).toBe('hdr Bearer thr_pat_[REDACTED] end')
    expect(redactTokens('{"a":"' + odd + '","b":1}')).toBe('{"a":"thr_pat_[REDACTED]","b":1}')
    expect(containsToken('x ' + odd)).toBe(true)
    expect(containsToken('no token here, only the word thr_pat_')).toBe(false)
    // Idempotent, and punctuation after an already redacted token survives.
    const once = redactTokens('failed (' + odd + ').')
    expect(redactTokens(once)).toBe(once)
    expect(redactTokens('(thr_pat_[REDACTED]).')).toBe('(thr_pat_[REDACTED]).')
    expect(containsToken('thr_pat_[REDACTED]')).toBe(false)
  })

  it('SyncError messages are redacted with the strict pattern and lose control characters', () => {
    const err = new SyncError('http_error', 'bad thr_pat_test_Zk9q.TAIL-after-dot \u001b[2J\r\u0000 done')
    expect(err.message).not.toContain('TAIL-after-dot')
    expect(err.message).not.toMatch(/[\u0000-\u001f\u007f-\u009f]/)
    expect(err.message).toContain('done')
  })

  it('the literal token is scrubbed whatever its shape, before the pattern runs', () => {
    const scrub = createScrubber('thr_pat_test_Zk9q.8JdP1sGf')
    expect(scrub('Bearer thr_pat_test_Zk9q.8JdP1sGf!')).not.toContain('8JdP1sGf')
    const shapeless = createScrubber('opaque-token-0042')
    expect(shapeless('sent opaque-token-0042 twice: opaque-token-0042')).toBe('sent [REDACTED] twice: [REDACTED]')
  })

  it('a token with a character outside the usual set never leaks its tail (CLI scenario B)', async () => {
    const odd = 'thr_pat_test_Zk9qW3xT7bLm2NvR5cYh.8JdP1sGf4AuE6oKi0XzQ'
    const api = createFakeThrone()
    const logs: string[] = []
    const echo = () => jsonResponse({ error: { code: 'INVALID_ARGUMENT', message: 'hdr Bearer ' + odd } }, 400)
    const client = createThroneClient({
      token: odd,
      base: TEST_BASE,
      fetch: async (input, init) => {
        const out = api.script.shift()
        if (out) return out({ url: new URL(String(input)), init }) as Response
        throw new TypeError('Headers.append: "Bearer ' + odd + '" is an invalid header value.')
      },
      sleep: async () => undefined,
      log: (l) => logs.push(l),
      minIntervalMs: 0,
    })
    api.script.push(echo)
    const e1 = await failure(client.me())
    const e2 = await failure(client.me())
    expect(e1.message).toBe('GET /me failed with HTTP 400 (INVALID_ARGUMENT).')
    expect(e2.code).toBe('network')
    for (const line of [e1.message, e2.message, String(e1.stack), String(e2.stack), ...logs]) {
      expect(line).not.toContain('8JdP1sGf4AuE6oKi0XzQ')
      expect(line).not.toContain('Zk9qW3xT7bLm2NvR5cYh')
      expect(line).not.toContain('Headers.append')
    }
  })

  it('refuses a token that is not header-safe at construction, without echoing it', () => {
    const api = createFakeThrone()
    for (const bad of ['thr_pat_test_Zk9q\n2NvR5cYhSECONDHALF', 'thr_pat_test_with space', 'thr_pat_test_café']) {
      let err: unknown
      try {
        createThroneClient({ token: bad, base: TEST_BASE, fetch: api.fetch })
      } catch (e) {
        err = e
      }
      expect(err).toBeInstanceOf(SyncError)
      expect((err as Error).message).not.toContain('SECONDHALF')
      expect((err as Error).message).not.toContain('thr_pat_')
    }
    expect(api.requests).toHaveLength(0)
  })
})

describe('server text is never surfaced (sync-04, sync-sec-12)', () => {
  const NOTE = 'synthetic-private-note session sess-0042 volume 412 mL'

  it('errors carry the endpoint template, the status and at most a known error code', async () => {
    const api = createFakeThrone()
    const { client, logs } = setup(api, { minIntervalMs: 0 })
    api.script.push(() => jsonResponse({ error: { code: 'INVALID_ARGUMENT', message: NOTE } }, 422))
    expect((await failure(client.me())).message).toBe('GET /me failed with HTTP 422 (INVALID_ARGUMENT).')
    // A known code in another case is reported in its one canonical spelling.
    api.script.push(() => jsonResponse({ error: { code: 'not_found', message: NOTE } }, 422))
    expect((await failure(client.me())).message).toBe('GET /me failed with HTTP 422 (NOT_FOUND).')
    api.script.push(() => jsonResponse({ error: { message: NOTE } }, 400))
    expect((await failure(client.listSessions())).message).toBe('GET /me/sessions failed with HTTP 400.')
    api.script.push(() => new Response('upstream said: ' + NOTE, { status: 409, headers: { 'content-type': 'text/plain' } }))
    expect((await failure(client.getSession('sess-0042'))).message).toBe('GET /me/sessions/{id} failed with HTTP 409.')
    for (let i = 0; i < 5; i++) api.script.push(() => jsonResponse({ error: { code: 'UNAVAILABLE', message: NOTE } }, 503))
    const e = await failure(client.me())
    expect(e.message).toBe('GET /me failed after 5 attempts: HTTP 503 (UNAVAILABLE).')
    for (const line of logs) {
      expect(line).not.toContain('synthetic-private-note')
      expect(line).not.toContain('sess-0042')
    }
  })

  it('an error code outside the safe alphabet is dropped, including control characters', async () => {
    const api = createFakeThrone()
    const { client } = setup(api)
    const hostile = [
      'boom \u001b[2J\u001b]0;pwned\u0007 \r overwritten\u0000',
      'two words',
      'x'.repeat(65),
      'semi;colon',
      '',
    ]
    for (const code of hostile) {
      api.script.push(() => jsonResponse({ error: { code, message: 'boom \u001b[2J\u001b]0;pwned\u0007 \r\u0000' } }, 400))
      const e = await failure(client.me())
      expect(e.message, JSON.stringify(code)).toBe('GET /me failed with HTTP 400.')
    }
    api.script.push(() => jsonResponse({ error: { code: 42 } }, 400))
    expect((await failure(client.me())).message).toBe('GET /me failed with HTTP 400.')
  })

  it('gate2-23: a code that is not a known code never reaches the exception, however harmless it looks', async () => {
    const api = createFakeThrone()
    const { client, logs } = setup(api, { minIntervalMs: 0 })
    // All of these are inside a "safe alphabet", and any of them could be an id or a value.
    for (const code of ['sess-0001-guest-abcd', 'ok.Code-1_x', 'BAD', 'user-synthetic-0001', '412', 'x'.repeat(33)]) {
      api.script.push(() => jsonResponse({ error: { code } }, 422))
      const e = await failure(client.me())
      expect(e.message, code).toBe('GET /me failed with HTTP 422.')
      expect(e.status).toBe(422)
    }
    for (let i = 0; i < 5; i++) api.script.push(() => jsonResponse({ error: { code: 'sess-0001-guest-abcd' } }, 503))
    expect((await failure(client.me())).message).toBe('GET /me failed after 5 attempts: HTTP 503.')
    for (const line of logs) expect(line).not.toContain('sess-0001')
  })

  it('a fetch failure is described by error class and system code only', async () => {
    const api = createFakeThrone()
    const { client } = setup(api, { minIntervalMs: 0 })
    for (let i = 0; i < 5; i++) {
      api.script.push(() =>
        new TypeError('fetch failed for ' + NOTE, {
          cause: Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:8787 ' + NOTE), { code: 'ECONNREFUSED' }),
        }),
      )
    }
    const e = await failure(client.me())
    expect(e.code).toBe('network')
    expect(e.message).toBe('GET /me failed after 5 attempts: network error (TypeError, Error, ECONNREFUSED).')
  })
})

describe('list integrity (sync-08, sync-sec-06)', () => {
  const A1 = makeSession(1)
  const malformed: [string, unknown][] = [
    ['a row without an id', { sessions: [A1, {}] }],
    ['a row with a numeric id', { sessions: [A1, { ...makeSession(2), id: 2 }] }],
    ['a row with an empty id', { sessions: [{ ...A1, id: '' }] }],
    ['a null row', { sessions: [A1, null] }],
    ['a row that is a string', { sessions: ['sess-0001'] }],
    ['sessions: null', { sessions: null }],
    ['sessions as an object', { sessions: { a: A1 } }],
    ['a numeric nextPageToken', { sessions: [A1], nextPageToken: 42 }],
    ['an object nextPageToken', { sessions: [A1], nextPageToken: { t: 'p2' } }],
    ['an error object and no list', { error: { code: 'maintenance' } }],
    ['a top-level array', [A1]],
  ]

  it.each(malformed)('a page with %s fails the listing', async (_label, body) => {
    const api = createFakeThrone([A1])
    api.script.push(() => jsonResponse(body))
    const { client } = setup(api)
    const err = await failure(client.listAllSessions())
    expect(err.code).toBe('invalid_response')
    expect(api.requests).toHaveLength(1)
  })

  it('a malformed later page fails the whole listing, not just that page', async () => {
    const api = createFakeThrone(sessions(450))
    api.script.push((req) =>
      req.url.searchParams.get('pageToken') === 'p200' ? jsonResponse({ sessions: [makeSession(900), {}], nextPageToken: 42 }) : undefined,
    )
    const { client } = setup(api)
    expect((await failure(client.listAllSessions())).code).toBe('invalid_response')
  })

  it('a valid empty page with a valid continuation still advances', async () => {
    const api = createFakeThrone()
    api.script.push(
      () => jsonResponse({ sessions: [], nextPageToken: 'p2' }),
      () => jsonResponse({ nextPageToken: 'p3' }),
      () => jsonResponse({ sessions: [makeSession(1)], nextPageToken: null }),
    )
    const { client } = setup(api)
    expect(await client.listAllSessions()).toHaveLength(1)
    expect(api.requests.map((r) => r.url.searchParams.get('pageToken'))).toEqual([null, 'p2', 'p3'])
  })
})

describe('Retry-After as an HTTP date (sync-13, sync-sec-18)', () => {
  const NOW = Date.UTC(2026, 11, 9, 22, 28, 6)
  const at = (seconds: number) => new Date(NOW + seconds * 1000).toUTCString()

  it('parses delta seconds and all three HTTP date forms against the given clock', () => {
    expect(parseRetryAfter('120', NOW)).toBe(120)
    expect(parseRetryAfter(at(240), NOW)).toBe(240)
    expect(parseRetryAfter(at(1), NOW)).toBe(1)
    expect(parseRetryAfter(at(600), NOW)).toBe(600) // release-S10: no longer clamped to 300
    expect(parseRetryAfter(at(-50), NOW)).toBe(0)
    expect(parseRetryAfterSeconds('Wed, 09 Dec 2026 22:32:06 GMT', NOW)).toBe(240)
    expect(parseRetryAfter('Wednesday, 09-Dec-26 22:32:06 GMT', NOW)).toBe(240)
    expect(parseRetryAfter('Wed Dec  9 22:32:06 2026', NOW)).toBe(240)
    for (const junk of ['soon', '', '1.5', '-3', 'Wed, 09 Dec 2026', '2026-12-09T22:32:06Z']) {
      expect(parseRetryAfter(junk, NOW), junk).toBeNull()
    }
    expect(parseRetryAfter(null, NOW)).toBeNull()
    expect(parseRetryAfterSeconds('99999999999999999999999', NOW)).toBe(1e23) // release-S10: not clamped
  })

  it('waits until the date on a 429, measured with the injected clock', async () => {
    const api = createFakeThrone()
    api.script.push(
      () => jsonResponse({}, 429, { 'retry-after': at(240) }),
      () => jsonResponse({}, 429, { 'retry-after': at(1) }),
      () => jsonResponse({}, 429, { 'retry-after': at(300) }),
    )
    const { client, time } = setup(api, { minIntervalMs: 0, now: () => new Date(NOW) })
    await client.me()
    // release-S10: a date one hour out now stops the run instead of a 300 s sleep (see
    // the retries block); 300 s is the longest wait taken in full.
    expect(time.sleeps).toEqual([240_000, 1000, 300_000])
  })

  it('on a 5xx honours a real Retry-After and ignores an unparsable one', async () => {
    const api = createFakeThrone()
    api.script.push(
      () => jsonResponse({}, 503, { 'retry-after': 'garbage' }),
      () => jsonResponse({}, 503, { 'retry-after': at(45) }),
      () => jsonResponse({}, 503, { 'retry-after': '7' }),
    )
    const { client, time } = setup(api, { minIntervalMs: 0, random: () => 1, now: () => new Date(NOW) })
    await client.me()
    // Backoff ceilings with random() = 1 are 1000, 2000, 4000 ms.
    expect(time.sleeps).toEqual([1000, 45_000, 7000])
  })
})

describe('response size and depth (sync-sec-09, sync-sec-10)', () => {
  it('caps the body at 32 MiB by default', () => {
    expect(MAX_BODY_BYTES).toBe(32 * 1024 * 1024)
  })

  it('stops reading a streamed body at the cap and reports it without retrying', async () => {
    let pulled = 0
    let cancelled = false
    const chunk = new Uint8Array(1024).fill(0x20)
    const endless = () =>
      new Response(
        new ReadableStream<Uint8Array>({
          pull(controller) {
            pulled++
            if (pulled > 10_000) controller.close()
            else controller.enqueue(chunk)
          },
          cancel() {
            cancelled = true
          },
        }),
        { status: 200 },
      )
    const api = createFakeThrone()
    api.script.push(endless)
    const { client } = setup(api, { maxBodyBytes: 64 * 1024 })
    const err = await failure(client.me())
    expect(err.code).toBe('invalid_response')
    expect(err.message).toBe('GET /me returned a body larger than the 65536 byte limit; it was discarded.')
    expect(cancelled).toBe(true)
    // About 64 chunks were needed to cross the cap; the other ten thousand were never read.
    expect(pulled).toBeLessThan(200)
    expect(api.requests).toHaveLength(1)
  })

  it('refuses a declared Content-Length above the cap without reading the body', async () => {
    const api = createFakeThrone()
    api.script.push(() => new Response('{"id":"u"}', { status: 200, headers: { 'content-length': String(MAX_BODY_BYTES + 1) } }))
    const { client } = setup(api)
    const err = await failure(client.me())
    expect(err.code).toBe('invalid_response')
    expect(err.message).toContain('32 MiB')
  })

  it('accepts a body just under the cap, verbatim', async () => {
    const s = makeSession(1)
    const text = JSON.stringify(s) + ' '.repeat(2000)
    const api = createFakeThrone([s])
    api.detailText.set(s.id, text)
    const { client } = setup(api, { maxBodyBytes: text.length })
    expect((await client.getSession(s.id)).text).toBe(text)
  })

  it('a huge error body is not buffered: the error is still reported by status', async () => {
    const api = createFakeThrone()
    api.script.push(() => new Response('{"error":{"code":"BAD"},"pad":"' + 'x'.repeat(200_000) + '"}', { status: 400 }))
    const { client } = setup(api)
    expect((await failure(client.me())).message).toBe('GET /me failed with HTTP 400.')
  })

  it('rejects deeply nested JSON as invalid_response instead of overflowing the stack', async () => {
    const deep = '['.repeat(200_000) + ']'.repeat(200_000)
    const s = makeSession(1)
    const api = createFakeThrone([s])
    api.detailText.set(s.id, '{"id":"sess-0001","x":' + deep + '}')
    const { client } = setup(api)
    const err = await failure(client.getSession(s.id))
    expect(err.code).toBe('invalid_response')
    expect(err.message).toMatch(/nested too deeply/)
    api.script.push(() => new Response('{"sessions":[{"id":"a","updated":"u1","x":' + deep + '}]}', { status: 200 }))
    expect((await failure(client.listAllSessions())).code).toBe('invalid_response')
  })
})

// ---------------------------------------------------------------------------
// Third review (gate2)
// ---------------------------------------------------------------------------

/** A Response whose body arrives in the given chunks. */
function chunked(chunks: Uint8Array[], status = 200): Response {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const c of chunks) controller.enqueue(c)
      controller.close()
    },
  })
  return new Response(stream, { status, headers: { 'content-type': 'application/json' } })
}

function split(bytes: Uint8Array, ...at: number[]): Uint8Array[] {
  const out: Uint8Array[] = []
  let from = 0
  for (const i of [...at, bytes.length]) {
    out.push(bytes.subarray(from, i))
    from = i
  }
  return out
}

const isDetail = (url: URL) => /\/me\/sessions\/[^/]+$/.test(url.pathname)

describe('gate2-07: a list page that carries an error is an error (I3)', () => {
  it('an empty sessions list next to an error object does not end the listing cleanly', async () => {
    const api = createFakeThrone()
    api.script.push((req) =>
      isList(req.url) ? jsonResponse({ sessions: [makeSession(1)], nextPageToken: 'p2' }) : undefined,
    )
    api.script.push((req) => (isList(req.url) ? jsonResponse({ sessions: [], error: { code: 'x' } }) : undefined))
    const { client } = setup(api)
    const err = await failure(client.listAllSessions())
    expect(err.code).toBe('invalid_response')
    expect(err.message).toMatch(/error object/)
  })

  it('holds for every shape of error next to every shape of sessions', async () => {
    const pages: unknown[] = [
      { sessions: [], error: { code: 'x' } },
      { sessions: [makeSession(1)], error: { code: 'x' } },
      { error: { code: 'x' } },
      { sessions: [], error: 'boom' },
      { sessions: [], error: {} },
      { sessions: [], error: 0 },
      { sessions: [], error: false },
      { sessions: [], nextPageToken: '', error: [] },
    ]
    for (const page of pages) {
      const api = createFakeThrone()
      api.script.push((req) => (isList(req.url) ? jsonResponse(page) : undefined))
      const { client } = setup(api)
      expect((await failure(client.listSessions())).code, JSON.stringify(page)).toBe('invalid_response')
    }
  })

  it('a clean empty page, an explicit null error and an empty page with a continuation still work', async () => {
    const api = createFakeThrone()
    const { client } = setup(api)
    api.script.push((req) => (isList(req.url) ? jsonResponse({ sessions: [], error: null }) : undefined))
    expect(await client.listSessions()).toEqual({ sessions: [] })
    api.script.push((req) => (isList(req.url) ? jsonResponse({}) : undefined))
    expect(await client.listSessions()).toEqual({ sessions: [] })
    api.script.push((req) => (isList(req.url) ? jsonResponse({ sessions: [], nextPageToken: 'p2' }) : undefined))
    api.script.push((req) => (isList(req.url) ? jsonResponse({ sessions: [makeSession(7)] }) : undefined))
    expect((await client.listAllSessions()).map((s) => s.id)).toEqual(['sess-0007'])
  })

  it('a page that repeats a member name is refused: the last "sessions" must not hide the first', async () => {
    const api = createFakeThrone()
    const text = '{"sessions":[' + JSON.stringify(makeSession(1)) + '],"sessions":[]}'
    api.script.push((req) => (isList(req.url) ? new Response(text, { status: 200 }) : undefined))
    const { client } = setup(api)
    const err = await failure(client.listAllSessions())
    expect(err.code).toBe('invalid_response')
    expect(err.message).toMatch(/repeats a member name/)
  })
})

describe('gate2-05: duplicate members and escapes cannot hide a token', () => {
  it('a detail whose first duplicate member holds the escaped token is discarded', async () => {
    const s = makeSession(1)
    const escaped = TEST_TOKEN.replace('_', '\\u005f')
    const text = JSON.stringify(s).slice(0, -1) + ',"note":"' + escaped + '","note":"clean"}'
    expect(text).not.toContain(TEST_TOKEN)
    expect(JSON.stringify(JSON.parse(text))).not.toContain(TEST_TOKEN)
    const api = createFakeThrone([s])
    api.detailText.set(s.id, text)
    const { client } = setup(api)
    const err = await failure(client.getSession(s.id))
    expect(err.code).toBe('invalid_response')
    expect(err.message).toMatch(/contains an API token/)
  })

  it('the same for /me and for a list page, with an opaque token found only by its literal', async () => {
    const opaque = 'opaque-token-without-any-prefix-0077'
    const esc = [...opaque].map((c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0')).join('')
    for (const body of [
      '{"id":"user-synthetic-0001","x":"' + esc + '","x":"clean"}',
      '{"sessions":[],"debug":{"k":"' + esc + '","k":1}}',
    ]) {
      const api = createFakeThrone()
      api.script.push(() => new Response(body, { status: 200 }))
      const { client } = setup(api, { token: opaque, base: THRONE_API_ORIGIN })
      const err = await failure(body.startsWith('{"id"') ? client.me() : client.listSessions())
      expect(err.code).toBe('invalid_response')
      expect(err.message).toMatch(/contains an API token/)
      expect(err.message).not.toContain('opaque')
    }
  })
})

describe('gate2-06: every accepted token is long enough to be scrubbed', () => {
  it('a token shorter than 8 characters is refused when the client is built', () => {
    for (const token of ['a', 'abc1234', 'thr_pat']) {
      expect(
        () => createThroneClient({ token, base: THRONE_API_ORIGIN, fetch: createFakeThrone().fetch }),
        token,
      ).toThrow(/too short/)
    }
    expect(() =>
      createThroneClient({ token: 'abc12345', base: THRONE_API_ORIGIN, fetch: createFakeThrone().fetch }),
    ).not.toThrow()
  })

  it('an 8 character opaque token is found literally in a response', async () => {
    const token = 'Zq7Lm2Xw'
    const s = makeSession(1)
    const api = createFakeThrone([s])
    api.detailText.set(s.id, JSON.stringify({ ...s, note: 'echo ' + token }))
    const { client } = setup(api, { token, base: THRONE_API_ORIGIN })
    expect((await failure(client.getSession(s.id))).code).toBe('invalid_response')
  })
})

describe('gate2-20: a credential never enters a request target', () => {
  it('refuses the active token, or anything shaped like a token, as a page token, bound or id', async () => {
    const api = createFakeThrone(sessions(2))
    const { client } = setup(api)
    const other = 'thr_pat_test_SomeOtherToken99'
    for (const value of [TEST_TOKEN, 'prefix-' + TEST_TOKEN + '-suffix', other]) {
      for (const call of [
        () => client.listSessions({ pageToken: value }),
        () => client.listSessions({ startAfter: value }),
        () => client.listSessions({ startBefore: value }),
        () => client.getSession(value),
      ]) {
        const err = await failure(call())
        expect(err).toBeInstanceOf(ThroneApiError)
        expect(err.message).toMatch(/Nothing was sent/)
        expect(err.message).not.toContain('thr_pat_test_')
      }
    }
    expect(api.requests).toHaveLength(0)
  })

  it('refuses an opaque token by its literal value, and still sends ordinary values', async () => {
    const opaque = 'opaque-token-without-any-prefix-0099'
    const api = createFakeThrone(sessions(1))
    const { client } = setup(api, { token: opaque, base: THRONE_API_ORIGIN })
    await failure(client.getSession(opaque))
    await failure(client.listSessions({ pageToken: 'x' + opaque }))
    expect(api.requests).toHaveLength(0)
    await client.listSessions({ pageToken: 'p0', startAfter: '2026-01-01T00:00:00Z' })
    await client.getSession('sess-0001')
    expect(api.requests).toHaveLength(2)
    for (const r of api.requests) expect(decodeURIComponent(r.url.href)).not.toContain(opaque)
  })
})

describe('gate2-24: the text handed on is exactly the bytes received (I4)', () => {
  const s = makeSession(1)
  const json = Buffer.from(JSON.stringify({ ...s, note: 'grüße ☃ ' + String.fromCodePoint(0x1f600) }))

  it('a byte order mark is refused instead of being stripped', async () => {
    const api = createFakeThrone([s])
    api.script.push((req) =>
      isDetail(req.url) ? new Response(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), json]), { status: 200 }) : undefined,
    )
    const { client } = setup(api)
    const err = await failure(client.getSession(s.id))
    expect(err.code).toBe('invalid_response')
    expect(err.message).toMatch(/not JSON/)
  })

  it('invalid UTF-8 is refused instead of being replaced', async () => {
    for (const at of [json.indexOf('COMPLETE') + 3, json.length - 2]) {
      const bad = Buffer.from(json)
      bad[at] = 0xff
      const api = createFakeThrone([s])
      api.script.push((req) => (isDetail(req.url) ? new Response(bad, { status: 200 }) : undefined))
      const { client } = setup(api)
      const err = await failure(client.getSession(s.id))
      expect(err.code).toBe('invalid_response')
      expect(err.message).toMatch(/not valid UTF-8/)
      // Not retried: the bytes will not get better.
      expect(api.requests).toHaveLength(1)
    }
  })

  it('an accepted body encodes back to the received bytes, however it was chunked', async () => {
    // Cut inside the two byte, three byte and four byte characters, and one byte at a time.
    const cuts = [json.indexOf(0xc3) + 1, json.indexOf(0xe2) + 2, json.indexOf(0xf0) + 1, json.indexOf(0xf0) + 3]
    const layouts = [split(json), split(json, ...cuts), split(json, ...Array.from({ length: json.length - 1 }, (_, i) => i + 1))]
    for (const chunks of layouts) {
      const api = createFakeThrone([s])
      api.script.push((req) => (isDetail(req.url) ? chunked(chunks) : undefined))
      const { client } = setup(api)
      const { text } = await client.getSession(s.id)
      expect(Buffer.from(text, 'utf8').equals(json)).toBe(true)
    }
  })

  it('a token split across chunk boundaries is still found', async () => {
    const withToken = Buffer.from(JSON.stringify({ ...s, note: TEST_TOKEN }))
    const at = withToken.indexOf('thr_pat_')
    for (const cuts of [[at + 3], [at + 8], [at + 4, at + 9, at + 15]]) {
      const api = createFakeThrone([s])
      api.script.push((req) => (isDetail(req.url) ? chunked(split(withToken, ...cuts)) : undefined))
      const { client } = setup(api)
      expect((await failure(client.getSession(s.id))).message).toMatch(/contains an API token/)
    }
  })

  it('the size cap still counts bytes across chunks', async () => {
    const api = createFakeThrone([s])
    api.script.push((req) => (isDetail(req.url) ? chunked(split(json, 10, 20, 30)) : undefined))
    const { client } = setup(api, { maxBodyBytes: json.length - 1 })
    expect((await failure(client.getSession(s.id))).message).toMatch(/larger than/)
  })
})
