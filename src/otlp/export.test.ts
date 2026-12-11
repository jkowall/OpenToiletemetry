import { describe, expect, it, vi } from 'vitest'
import { buildHeaders, buildOtlpRequests, checkEndpoint, exportOtlp, parseRetryAfter } from './index.ts'
import { makeDataset } from './test-fixture.ts'

const LOCAL = 'http://localhost:4318/v1/metrics'
interface Call { url: string; init: RequestInit }

function fakeFetch(responses: Array<() => Response | Error>) {
  const calls: Call[] = []
  const fn = vi.fn(async (url: URL | string, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} })
    const r = responses[Math.min(calls.length - 1, responses.length - 1)]!()
    if (r instanceof Error) throw r
    return r
  })
  return { fn: fn as unknown as typeof fetch, calls }
}
const ok = (body?: unknown) => () => new Response(body === undefined ? '{}' : JSON.stringify(body), { status: 200 })
const st = (status: number, headers?: Record<string, string>) => () => new Response('', { status, headers })
const sleeps: number[] = []
const base = { sleep: async (ms: number) => void sleeps.push(ms) }

describe('endpoint guard', () => {
  it('accepts loopback http', () => {
    for (const e of ['http://127.0.0.1:4318/v1/metrics', LOCAL, 'http://[::1]:4318/v1/metrics', 'https://localhost/v1/metrics']) {
      expect(() => checkEndpoint(e, false)).not.toThrow()
    }
  })

  it('refuses remote hosts without allowRemote and never calls fetch', async () => {
    const { fn, calls } = fakeFetch([ok()])
    await expect(exportOtlp(makeDataset(), { endpoint: 'https://otel.example.com/v1/metrics', fetch: fn })).rejects.toThrow(/non-loopback/)
    expect(calls).toHaveLength(0)
  })

  it('also refuses look-alike hosts', () => {
    expect(() => checkEndpoint('http://localhost.evil.example/v1/metrics', false)).toThrow(/non-loopback/)
    expect(() => checkEndpoint('http://127.0.0.1.evil.example/v1/metrics', false)).toThrow(/non-loopback/)
  })

  it('requires https for remote even with allowRemote', () => {
    expect(() => checkEndpoint('http://otel.example.com/v1/metrics', true)).toThrow(/https/)
    expect(() => checkEndpoint('https://otel.example.com/v1/metrics', true)).not.toThrow()
  })

  it('rejects bad URLs, other schemes and embedded credentials', () => {
    expect(() => checkEndpoint('not a url', true)).toThrow(/valid URL/)
    expect(() => checkEndpoint('ftp://localhost/x', true)).toThrow(/http or https/)
    expect(() => checkEndpoint('http://user:pw@localhost:4318/v1/metrics', true)).toThrow(/credentials/)
  })
})

describe('exportOtlp', () => {
  it('POSTs JSON with redirect:error and merges headers', async () => {
    const { fn, calls } = fakeFetch([ok()])
    const ds = makeDataset()
    const res = await exportOtlp(ds, { endpoint: LOCAL, fetch: fn, headers: { Authorization: 'Bearer test-secret', 'Content-Type': 'text/plain' }, ...base })
    expect(calls).toHaveLength(1)
    const init = calls[0]!.init
    expect(calls[0]!.url).toBe(LOCAL)
    expect(init.method).toBe('POST')
    expect(init.redirect).toBe('error')
    const h = init.headers as Headers
    expect(h.get('authorization')).toBe('Bearer test-secret')
    expect(h.get('content-type')).toBe('application/json')
    expect(JSON.parse(init.body as string)).toEqual(buildOtlpRequests(ds)[0])
    expect(res).toEqual({ requests: 1, points: res.points, rejected: 0 })
    expect(res.points).toBeGreaterThan(0)
  })

  it('sends one request per batch and sums points', async () => {
    const { fn, calls } = fakeFetch([ok()])
    const res = await exportOtlp(makeDataset(), { endpoint: LOCAL, fetch: fn, maxPointsPerRequest: 3, ...base })
    expect(calls.length).toBe(res.requests)
    expect(res.requests).toBeGreaterThan(1)
    expect(res.points).toBe(calls.reduce((n, c) => n + (c.init.body as string).split('timeUnixNano').length - 1, 0))
  })

  it('does nothing for an empty dataset', async () => {
    const { fn, calls } = fakeFetch([ok()])
    expect(await exportOtlp(makeDataset({ sessions: [], days: [] }), { endpoint: LOCAL, fetch: fn })).toEqual({ requests: 0, points: 0, rejected: 0 })
    expect(calls).toHaveLength(0)
  })

  it('accounts for partial success (string and number counts)', async () => {
    const { fn } = fakeFetch([ok({ partialSuccess: { rejectedDataPoints: '2', errorMessage: 'too old' } })])
    const lines: string[] = []
    const res = await exportOtlp(makeDataset(), { endpoint: LOCAL, fetch: fn, log: (l) => lines.push(l), ...base })
    expect(res.rejected).toBe(2)
    expect(lines.some((l) => l.includes('2 data points rejected') && l.includes('too old'))).toBe(true)

    const second = fakeFetch([ok({ partialSuccess: { rejectedDataPoints: 1 } })])
    expect((await exportOtlp(makeDataset(), { endpoint: LOCAL, fetch: second.fn, ...base })).rejected).toBe(1)
  })

  it('tolerates empty and non-JSON success bodies and empty partialSuccess', async () => {
    for (const body of ['', 'ok', '{"partialSuccess":{}}']) {
      const { fn } = fakeFetch([() => new Response(body, { status: 200 })])
      expect((await exportOtlp(makeDataset(), { endpoint: LOCAL, fetch: fn, ...base })).rejected).toBe(0)
    }
  })

  it('retries 429 and 503 honouring Retry-After, then succeeds', async () => {
    sleeps.length = 0
    const { fn, calls } = fakeFetch([
      st(429, { 'Retry-After': '2' }),
      st(503),
      ok(),
    ])
    const res = await exportOtlp(makeDataset(), { endpoint: LOCAL, fetch: fn, ...base })
    expect(res.requests).toBe(1)
    expect(calls).toHaveLength(3)
    expect(sleeps).toEqual([2000, 1000])
  })

  it('gives up after maxRetries and reports the status', async () => {
    const { fn, calls } = fakeFetch([st(503)])
    await expect(exportOtlp(makeDataset(), { endpoint: LOCAL, fetch: fn, maxRetries: 2, ...base })).rejects.toThrow(/HTTP 503/)
    expect(calls).toHaveLength(3)
  })

  it('retries 502 and 504 like 503, as the OTLP/HTTP spec lists them retryable (otlp-02)', async () => {
    for (const status of [502, 504]) {
      sleeps.length = 0
      const { fn, calls } = fakeFetch([st(status, { 'Retry-After': '1' }), st(status), ok()])
      const res = await exportOtlp(makeDataset(), { endpoint: LOCAL, fetch: fn, ...base })
      expect(res.requests).toBe(1)
      expect(calls).toHaveLength(3)
      expect(sleeps).toEqual([1000, 1000])
    }
  })

  it('does not retry other client or server errors', async () => {
    for (const status of [400, 401, 404, 500, 501]) {
      const { fn, calls } = fakeFetch([st(status)])
      await expect(exportOtlp(makeDataset(), { endpoint: LOCAL, fetch: fn, ...base })).rejects.toThrow(`HTTP ${status}`)
      expect(calls).toHaveLength(1)
    }
  })

  it('wraps network errors without leaking header values', async () => {
    const { fn } = fakeFetch([() => new TypeError('fetch failed')])
    await expect(exportOtlp(makeDataset(), { endpoint: LOCAL, fetch: fn, headers: { Authorization: 'Bearer test-secret' }, ...base })).rejects.toThrow(/fetch failed/)
  })

  it('never logs header values', async () => {
    const { fn } = fakeFetch([st(503), ok({ partialSuccess: { rejectedDataPoints: '1' } })])
    const lines: string[] = []
    await exportOtlp(makeDataset(), { endpoint: LOCAL, fetch: fn, headers: { Authorization: 'Bearer test-secret' }, log: (l) => lines.push(l), ...base })
    const all = lines.join('\n')
    expect(lines.length).toBeGreaterThan(0)
    expect(all).not.toContain('test-secret')
  })

  it.each([`${LOCAL}?api_key=abc123secret`, `${LOCAL}#abc123secret`, `${LOCAL}?`])(
    'refuses an endpoint with a query string or fragment (credentials in the URL) without echoing it: %s',
    async (endpoint) => {
      const { fn, calls } = fakeFetch([ok()])
      const err = await exportOtlp(makeDataset(), { endpoint, fetch: fn, ...base }).catch((e: Error) => e)
      expect(err).toBeInstanceOf(Error)
      expect((err as Error).message).toMatch(/query string or fragment/)
      expect((err as Error).message).not.toContain('abc123secret')
      expect(calls).toHaveLength(0)
    },
  )

  it('strips escape sequences, control and bidi characters from a collector partialSuccess message', async () => {
    const hostile = '\u001b]0;PWNED\u0007\u001b[2J\u001b[31merror: token rejected\u009b2J\u202eEVIL\r\nforged'
    const { fn } = fakeFetch([ok({ partialSuccess: { rejectedDataPoints: 1, errorMessage: hostile } })])
    const lines: string[] = []
    await exportOtlp(makeDataset(), { endpoint: LOCAL, fetch: fn, log: (l) => lines.push(l), ...base })
    const all = lines.join('\n')
    expect(all).toContain('error: token rejected')
    expect(all).not.toMatch(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/)
    expect(all).not.toContain('PWNED')
  })
})

describe('header safety', () => {
  it('replaces a caller Content-Type in any letter case', () => {
    const h = buildHeaders({ 'content-type': 'application/x-protobuf', 'X-Scope-OrgID': 'tenant' })
    expect(h.get('content-type')).toBe('application/json')
    expect(h.get('x-scope-orgid')).toBe('tenant')
  })

  it('rejects an invalid header value without echoing it and never calls fetch', async () => {
    const { fn, calls } = fakeFetch([ok()])
    const secret = 'Bearer thr_pat_test_leak\nX-Injected: 1'
    const err = await exportOtlp(makeDataset(), { endpoint: LOCAL, fetch: fn, headers: { Authorization: secret }, ...base }).catch((e: Error) => e)
    expect(err).toBeInstanceOf(Error)
    expect((err as Error).message).toMatch(/invalid name or value/)
    expect((err as Error).message).not.toContain('thr_pat_test_leak')
    expect(calls).toHaveLength(0)
  })

  it('redacts header values that a network error happens to echo', async () => {
    const { fn } = fakeFetch([() => new TypeError('connect failed while sending Bearer test-secret-xyz')])
    const err = await exportOtlp(makeDataset(), { endpoint: LOCAL, fetch: fn, headers: { Authorization: 'Bearer test-secret-xyz' }, ...base }).catch((e: Error) => e)
    expect((err as Error).message).toContain('[redacted]')
    expect((err as Error).message).not.toContain('test-secret-xyz')
  })
})

describe('parseRetryAfter', () => {
  it('parses seconds, HTTP dates and garbage', () => {
    expect(parseRetryAfter('3', 0)).toBe(3000)
    expect(parseRetryAfter('Thu, 01 Jan 2026 00:00:10 GMT', Date.parse('2026-01-01T00:00:00Z'))).toBe(10_000)
    expect(parseRetryAfter('Thu, 01 Jan 2026 00:00:00 GMT', Date.parse('2026-01-01T00:00:05Z'))).toBe(0)
    expect(parseRetryAfter('soon', 0)).toBeNull()
    expect(parseRetryAfter(null, 0)).toBeNull()
  })
})
