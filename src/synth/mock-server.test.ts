import { connect } from 'node:net'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { ThroneSession, ThroneSessionList, ThroneSessionSummary } from '../contracts/throne.ts'
import { generateSessions } from './generate.ts'
import { startMockThroneServer } from './mock-server.ts'
import type { MockServerHandle } from './mock-server.ts'

const TOKEN = 'thr_pat_test_mockserver'
const sessions = generateSessions({ seed: 7, days: 40, endDate: '2026-06-30' })
const AUTH = { Authorization: `Bearer ${TOKEN}` }
const API = '/personal/v1'

async function get(base: string, path: string, headers: Record<string, string> = AUTH): Promise<Response> {
  return fetch(`${base}${API}${path}`, { headers })
}

/** Send a raw request line (fetch would normalise a malformed target) and return the status line. */
function rawStatusLine(base: string, target: string): Promise<string> {
  const port = Number(new URL(base).port)
  return new Promise((resolve, reject) => {
    const sock = connect(port, '127.0.0.1', () => {
      sock.write(`GET ${target} HTTP/1.1\r\nHost: 127.0.0.1\r\nAuthorization: Bearer ${TOKEN}\r\nConnection: close\r\n\r\n`)
    })
    let buf = ''
    sock.on('data', (d: Buffer) => (buf += d.toString('utf8')))
    sock.on('close', () => resolve(buf.split('\r\n')[0] ?? ''))
    sock.on('error', reject)
  })
}

async function listAll(base: string, query = ''): Promise<ThroneSessionSummary[]> {
  const out: ThroneSessionSummary[] = []
  let token = ''
  for (let guard = 0; guard < 100; guard++) {
    const sep = query ? '&' : ''
    const res = await get(base, `/me/sessions?${query}${token ? `${sep}pageToken=${token}` : ''}`)
    expect(res.status).toBe(200)
    const body = (await res.json()) as ThroneSessionList
    out.push(...(body.sessions ?? []))
    if (!body.nextPageToken) return out
    token = body.nextPageToken
  }
  throw new Error('paging did not terminate')
}

describe('mock Throne server', () => {
  let server: MockServerHandle
  beforeAll(async () => {
    server = await startMockThroneServer({ sessions, token: TOKEN })
  })
  afterAll(async () => {
    await server.close()
  })

  it('serves /me', async () => {
    const res = await get(server.url, '/me')
    expect(res.status).toBe(200)
    expect(((await res.json()) as { id: string }).id).toBe('demo-user')
  })

  it('pages every session exactly once, newest first, summaries only', async () => {
    const all = await listAll(server.url, 'pageSize=37')
    expect(all).toHaveLength(sessions.length)
    expect(new Set(all.map((s) => s.id)).size).toBe(sessions.length)
    const starts = all.map((s) => Date.parse(s.startTime))
    expect([...starts].sort((a, b) => b - a)).toEqual(starts)
    for (const s of all) {
      expect(s).not.toHaveProperty('metrics')
      expect(s).not.toHaveProperty('insights')
      expect(s).not.toHaveProperty('bathroomHabits')
    }
  })

  it('defaults to 50 per page and has an empty nextPageToken on the last page', async () => {
    const first = (await (await get(server.url, '/me/sessions')).json()) as ThroneSessionList
    expect(first.sessions).toHaveLength(50)
    expect(first.nextPageToken).toBeTruthy()
    const big = (await (await get(server.url, '/me/sessions?pageSize=200')).json()) as ThroneSessionList
    expect(big.sessions).toHaveLength(200)
    const last = (await (await get(server.url, `/me/sessions?pageSize=200&pageToken=${big.nextPageToken}`)).json()) as ThroneSessionList
    expect(last.sessions).toHaveLength(sessions.length - 200)
    expect(last.nextPageToken).toBe('')
  })

  it('clamps pageSize at 200', async () => {
    const big = generateSessions({ seed: 8, days: 40, endDate: '2026-06-30' })
    const s = await startMockThroneServer({ sessions: [...big, ...big.map((x) => ({ ...x, id: `${x.id}-b` }))], token: TOKEN })
    try {
      const body = (await (await get(s.url, '/me/sessions?pageSize=500')).json()) as ThroneSessionList
      expect(body.sessions).toHaveLength(200)
    } finally {
      await s.close()
    }
  })

  it('rejects a bad token or page size with 400 INVALID_ARGUMENT', async () => {
    for (const q of ['pageToken=%%%', 'pageToken=abcd', 'pageSize=0', 'pageSize=-3', 'pageSize=abc', 'startAfter=yesterday']) {
      const res = await get(server.url, `/me/sessions?${q}`)
      expect(res.status, q).toBe(400)
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe('INVALID_ARGUMENT')
    }
  })

  it('filters by startAfter and startBefore', async () => {
    const sorted = [...sessions].sort((a, b) => Date.parse(a.startTime) - Date.parse(b.startTime))
    const lo = sorted[100]!.startTime
    const hi = sorted[200]!.startTime
    const after = await listAll(server.url, `startAfter=${lo}`)
    expect(after.map((s) => s.id).sort()).toEqual(
      sorted.filter((s) => Date.parse(s.startTime) > Date.parse(lo)).map((s) => s.id).sort(),
    )
    const between = await listAll(server.url, `startAfter=${lo}&startBefore=${hi}&pageSize=25`)
    expect(between).toHaveLength(
      sorted.filter((s) => Date.parse(s.startTime) > Date.parse(lo) && Date.parse(s.startTime) < Date.parse(hi)).length,
    )
  })

  it('returns the full session on detail, and 404 for unknown ids', async () => {
    const target = sessions.find((s) => (s.metrics?.length ?? 0) > 3)!
    const res = await get(server.url, `/me/sessions/${target.id}`)
    expect(res.status).toBe(200)
    expect((await res.json()) as ThroneSession).toEqual(target)
    const missing = await get(server.url, '/me/sessions/SE-nope')
    expect(missing.status).toBe(404)
    expect(((await missing.json()) as { error: { code: string } }).error.code).toBe('NOT_FOUND')
    expect((await get(server.url, '/nothing')).status).toBe(404)
  })

  it('enforces auth with a JSON error', async () => {
    const bad: Array<Record<string, string>> = [{}, { Authorization: 'Bearer wrong' }, { Authorization: TOKEN }, { Authorization: `bearer ${TOKEN}` }]
    for (const headers of bad) {
      const res = await get(server.url, '/me', headers)
      expect(res.status).toBe(401)
      const body = (await res.json()) as { error: { code: string; message: string } }
      expect(body.error.code).toBe('UNAUTHENTICATED')
      expect(JSON.stringify(body)).not.toContain(TOKEN)
    }
  })

  it('enforces auth on the session list and detail routes too', async () => {
    for (const path of ['/me/sessions', `/me/sessions/${sessions[0]!.id}`]) {
      const res = await get(server.url, path, { Authorization: 'Bearer thr_pat_test_wrong' })
      expect(res.status, path).toBe(401)
      expect(await res.text()).not.toContain(sessions[0]!.id)
    }
  })

  it('answers 400 to a malformed request target and keeps serving', async () => {
    expect(await rawStatusLine(server.url, 'http://[')).toMatch(/^HTTP\/1\.1 400 /)
    expect(await rawStatusLine(server.url, '//[')).toMatch(/^HTTP\/1\.1 400 /)
    expect((await get(server.url, '/me')).status).toBe(200)
  })

  it('answers 405 for other methods and counts requests', async () => {
    const before = server.requestCount()
    const res = await fetch(`${server.url}${API}/me`, { method: 'POST', headers: AUTH })
    expect(res.status).toBe(405)
    expect(res.headers.get('allow')).toBe('GET')
    expect(server.requestCount()).toBe(before + 1)
  })
})

describe('mock Throne server faults', () => {
  it('rate limits every Nth request with Retry-After', async () => {
    const s = await startMockThroneServer({ sessions, token: TOKEN, faults: { rateLimitEvery: 3, retryAfterS: 7 } })
    try {
      const statuses: number[] = []
      for (let i = 0; i < 6; i++) {
        const res = await get(s.url, '/me')
        statuses.push(res.status)
        if (res.status === 429) {
          expect(res.headers.get('retry-after')).toBe('7')
          expect(((await res.json()) as { error: { code: string } }).error.code).toBe('RESOURCE_EXHAUSTED')
        }
      }
      expect(statuses).toEqual([200, 200, 429, 200, 200, 429])
      expect(s.requestCount()).toBe(6)
    } finally {
      await s.close()
    }
  })

  it('fails once with 500 and then recovers', async () => {
    const s = await startMockThroneServer({ sessions, token: TOKEN, faults: { serverErrorOnce: true } })
    try {
      expect((await get(s.url, '/me')).status).toBe(500)
      expect((await get(s.url, '/me')).status).toBe(200)
    } finally {
      await s.close()
    }
  })

  it('returns 404 on detail for notFoundIds but still lists them', async () => {
    const gone = sessions[5]!.id
    const s = await startMockThroneServer({ sessions, token: TOKEN, faults: { notFoundIds: [gone] } })
    try {
      expect((await get(s.url, `/me/sessions/${gone}`)).status).toBe(404)
      expect((await listAll(s.url)).some((x) => x.id === gone)).toBe(true)
    } finally {
      await s.close()
    }
  })

  it('does not apply faults to unauthenticated requests', async () => {
    const s = await startMockThroneServer({ sessions, token: TOKEN, faults: { serverErrorOnce: true } })
    try {
      expect((await get(s.url, '/me', {})).status).toBe(401)
      expect((await get(s.url, '/me')).status).toBe(500)
    } finally {
      await s.close()
    }
  })
})

describe('mock Throne server: hostile faults and updates', () => {
  it('echoes the Authorization header in JSON and text error bodies when asked', async () => {
    const gone = sessions[2]!.id
    const json = await startMockThroneServer({
      sessions,
      token: TOKEN,
      faults: { echoAuthInErrors: true, notFoundIds: [gone] },
    })
    const text = await startMockThroneServer({
      sessions,
      token: TOKEN,
      faults: { echoAuthInErrors: true, textErrors: true, badRequestIds: [gone] },
    })
    try {
      const a = await get(json.url, `/me/sessions/${gone}`)
      expect(a.status).toBe(404)
      expect(((await a.json()) as { error: { message: string } }).error.message).toContain(`Bearer ${TOKEN}`)
      const b = await get(text.url, `/me/sessions/${gone}`)
      expect(b.status).toBe(400)
      expect(b.headers.get('content-type')).toContain('text/plain')
      expect(await b.text()).toContain(`Bearer ${TOKEN}`)
    } finally {
      await json.close()
      await text.close()
    }
  })

  it('puts the bearer token in an unknown field of 2xx detail bodies when asked', async () => {
    const target = sessions[4]!.id
    const other = sessions[6]!.id
    const s = await startMockThroneServer({ sessions, token: TOKEN, faults: { tokenInBody: [target] } })
    try {
      const hit = (await (await get(s.url, `/me/sessions/${target}`)).json()) as Record<string, unknown>
      expect(hit['debugToken']).toBe(TOKEN)
      const miss = (await (await get(s.url, `/me/sessions/${other}`)).json()) as Record<string, unknown>
      expect(miss).not.toHaveProperty('debugToken')
    } finally {
      await s.close()
    }
  })

  it('rate limits detail requests after the first N', async () => {
    const s = await startMockThroneServer({
      sessions,
      token: TOKEN,
      faults: { rateLimitDetailsAfter: 2, retryAfterS: 0 },
    })
    try {
      const statuses: number[] = []
      for (let i = 0; i < 4; i++) statuses.push((await get(s.url, `/me/sessions/${sessions[i]!.id}`)).status)
      expect(statuses).toEqual([200, 200, 429, 429])
      expect((await get(s.url, '/me')).status).toBe(200)
    } finally {
      await s.close()
    }
  })

  it('updateSession changes what is served, and the caller objects are never shared', async () => {
    const own = generateSessions({ seed: 7, days: 5, endDate: '2026-06-30' })
    const s = await startMockThroneServer({ sessions: own, token: TOKEN })
    try {
      const target = own[3]!
      const before = target.updated
      target.updated = '2030-01-01T00:00:00Z' // mutating the input has no effect
      let served = (await (await get(s.url, `/me/sessions/${target.id}`)).json()) as ThroneSession
      expect(served.updated).toBe(before)

      s.updateSession(target.id, { updated: '2026-07-01T00:00:00Z' })
      served = (await (await get(s.url, `/me/sessions/${target.id}`)).json()) as ThroneSession
      expect(served.updated).toBe('2026-07-01T00:00:00Z')
      expect((await listAll(s.url)).find((x) => x.id === target.id)?.updated).toBe('2026-07-01T00:00:00Z')

      // A new startTime moves the session in the newest-first list.
      s.updateSession(target.id, { startTime: '2026-07-02T00:00:00Z', endTime: '2026-07-02T00:01:00Z' })
      expect((await listAll(s.url))[0]?.id).toBe(target.id)
      expect(() => s.updateSession('SE-unknown', { updated: '2026-07-01T00:00:00Z' })).toThrow(/unknown session/)
    } finally {
      await s.close()
    }
  })

  it('removeSessions deletes upstream: gone from the list, detail 404; no argument empties the account', async () => {
    const own = generateSessions({ seed: 7, days: 2, endDate: '2026-06-30' })
    const s = await startMockThroneServer({ sessions: own, token: TOKEN })
    try {
      const target = own[1]!
      s.removeSessions([target.id, 'SE-unknown'])
      expect((await listAll(s.url)).map((x) => x.id)).not.toContain(target.id)
      expect((await listAll(s.url)).length).toBe(own.length - 1)
      expect((await get(s.url, `/me/sessions/${target.id}`)).status).toBe(404)
      s.removeSessions()
      expect(await listAll(s.url)).toEqual([])
      expect((await get(s.url, '/me')).status).toBe(200)
    } finally {
      await s.close()
    }
  })
})

describe('mock Throne server: revocation and request log', () => {
  it('revokes the token after N authenticated requests and logs every request path', async () => {
    const s = await startMockThroneServer({ sessions, token: TOKEN, faults: { revokeTokenAfter: 2 } })
    try {
      expect((await get(s.url, '/me')).status).toBe(200)
      expect((await get(s.url, '/me/sessions?pageSize=1')).status).toBe(200)
      expect((await get(s.url, '/me')).status).toBe(401)
      const log = s.requests()
      expect(log.map((r) => r.path)).toEqual([`${API}/me`, `${API}/me/sessions`, `${API}/me`])
      expect(log.every((r) => Number.isFinite(r.at))).toBe(true)
    } finally {
      await s.close()
    }
  })
})
