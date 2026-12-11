/**
 * Test support for src/sync: a synthetic in-memory Throne API behind a fake fetch, a
 * fake clock, and temp data directories. Synthetic data only; tokens use thr_pat_test_.
 */
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ThroneSession, ThroneSessionSummary } from '../contracts/throne.ts'

export const TEST_TOKEN = 'thr_pat_test_Abc123_xyz-SECRET'
export const TEST_BASE = 'http://127.0.0.1:8787'
export const TEST_USER = 'user-synthetic-0001'

export function makeTempDir(label = 'otm-sync-'): string {
  return mkdtempSync(join(tmpdir(), label))
}

export function removeDir(dir: string): void {
  rmSync(dir, { recursive: true, force: true })
}

/** Every regular file under dir, recursively. */
export function listFiles(dir: string): string[] {
  const out: string[] = []
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) out.push(...listFiles(p))
    else out.push(p)
  }
  return out
}

export function listDirs(dir: string): string[] {
  const out: string[] = [dir]
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) out.push(...listDirs(p))
  }
  return out
}

export function readAllText(dir: string): string {
  return listFiles(dir)
    .map((p) => readFileSync(p, 'utf8'))
    .join('\n')
}

export function makeSession(n: number, overrides: Partial<ThroneSession> = {}): ThroneSession {
  const id = 'sess-' + String(n).padStart(4, '0')
  const start = new Date(Date.UTC(2026, 10, 1, 6, 0, 0) + n * 3_600_000)
  return {
    id,
    userId: TEST_USER,
    startTime: start.toISOString(),
    endTime: new Date(start.getTime() + 90_000).toISOString(),
    created: start.toISOString(),
    updated: start.toISOString(),
    status: 'COMPLETE',
    type: 'THRONE_DEVICE',
    hasStool: n % 3 === 0,
    hasUrination: true,
    scores: { hydrationScore: 3 },
    metrics: [{ series: 'urine.volume', timestamp: start.toISOString(), value: String(200 + n) }],
    ...overrides,
  }
}

export function summaryOf(s: ThroneSession): ThroneSessionSummary {
  const { tags: _t, bathroomHabits: _b, insights: _i, metrics: _m, deletedAt: _d, ...summary } = s
  return summary
}

export interface RecordedRequest {
  url: URL
  init: RequestInit | undefined
}

/** A scripted response that overrides the fake API for one matching request. */
export type Scripted = (req: RecordedRequest) => Response | Error | undefined

export interface FakeThrone {
  fetch: typeof fetch
  requests: RecordedRequest[]
  me: { id: string }
  /** current upstream sessions, in list order */
  sessions: ThroneSession[]
  /** optional custom detail text per id (to serve a non-canonical byte layout) */
  detailText: Map<string, string>
  /** one-shot interceptors, consumed in order when they return a value */
  script: Scripted[]
  detailCalls(): number
}

export function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  })
}

/**
 * A synthetic Personal API. Page tokens are opaque strings "p<offset>". pageSize from
 * the query is honoured, so 3 pages of 200 need 401..600 sessions, or a smaller default.
 */
export function createFakeThrone(
  sessions: ThroneSession[] = [],
  opts: { pageSizeCap?: number; userId?: string } = {},
): FakeThrone {
  const api: FakeThrone = {
    requests: [],
    me: { id: opts.userId ?? TEST_USER },
    sessions,
    detailText: new Map(),
    script: [],
    detailCalls: () =>
      api.requests.filter((r) => /\/me\/sessions\/[^/]+$/.test(r.url.pathname)).length,
    fetch: async (input, init) => {
      const url = new URL(String(input))
      const req = { url, init }
      api.requests.push(req)
      for (let i = 0; i < api.script.length; i++) {
        const out = api.script[i]!(req)
        if (out !== undefined) {
          api.script.splice(i, 1)
          if (out instanceof Error) throw out
          return out
        }
      }
      const path = url.pathname.replace(/^\/personal\/v1/, '')
      if (path === '/me') return jsonResponse({ ...api.me, firstName: 'Test' })
      if (path === '/me/sessions') {
        const size = Math.min(
          Number(url.searchParams.get('pageSize') ?? '50'),
          opts.pageSizeCap ?? Number.POSITIVE_INFINITY,
        )
        const tok = url.searchParams.get('pageToken')
        const offset = tok === null ? 0 : Number(tok.slice(1))
        const page = api.sessions.slice(offset, offset + size).map(summaryOf)
        const next = offset + size < api.sessions.length ? 'p' + (offset + size) : ''
        return jsonResponse({ sessions: page, nextPageToken: next })
      }
      const m = /^\/me\/sessions\/([^/]+)$/.exec(path)
      if (m) {
        const id = decodeURIComponent(m[1]!)
        const s = api.sessions.find((x) => x.id === id)
        if (!s) return jsonResponse({ error: { code: 'NOT_FOUND', message: 'no such session' } }, 404)
        const text = api.detailText.get(id) ?? JSON.stringify(s)
        return new Response(text, { status: 200, headers: { 'content-type': 'application/json' } })
      }
      return jsonResponse({ error: { code: 'NOT_FOUND' } }, 404)
    },
  }
  return api
}

/** A clock that only moves when the injected sleep is called. */
export function fakeTime(): {
  clock: () => number
  sleep: (ms: number) => Promise<void>
  sleeps: number[]
} {
  let t = 0
  const sleeps: number[] = []
  return {
    clock: () => t,
    sleep: async (ms: number) => {
      sleeps.push(ms)
      t += ms
    },
    sleeps,
  }
}
