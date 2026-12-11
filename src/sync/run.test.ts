import fs, {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ThroneSession, ThroneSessionSummary } from '../contracts/throne.ts'
import { bodyHash } from './canonical.ts'
import { createThroneClient } from './client.ts'
import type { ThroneClient } from './client.ts'
import {
  AccountMismatchError,
  InvalidSettingsError,
  RawStoreError,
  SyncLockedError,
  ThroneApiError,
  ThroneAuthError,
} from './errors.ts'
import { EMPTY_LIST_WARNING, SHRINK_GUARD_MIN_SESSIONS, UNATTRIBUTED_LIST_WARNING, runSync } from './run.ts'
import {
  blobPath,
  blobsDir,
  describeStore,
  indexPath,
  loadCurrentSessions,
  loadRawIndex,
  openRawStore,
} from './store.ts'
import {
  TEST_BASE,
  TEST_TOKEN,
  TEST_USER,
  createFakeThrone,
  fakeTime,
  jsonResponse,
  listDirs,
  listFiles,
  makeSession,
  makeTempDir,
  readAllText,
  removeDir,
  summaryOf,
} from './test-support.ts'
import type { FakeThrone } from './test-support.ts'

const dirs: string[] = []
function tmp(): string {
  const d = makeTempDir()
  dirs.push(d)
  return d
}
afterEach(() => {
  vi.restoreAllMocks()
  while (dirs.length) removeDir(dirs.pop()!)
})

function sessions(n: number) {
  return Array.from({ length: n }, (_, i) => makeSession(i + 1))
}

function clock() {
  let t = Date.UTC(2026, 11, 1)
  return () => new Date((t += 1000))
}

function harness(api: FakeThrone) {
  const logs: string[] = []
  const time = fakeTime()
  const client = createThroneClient({
    token: TEST_TOKEN,
    base: TEST_BASE,
    fetch: api.fetch,
    sleep: time.sleep,
    clock: time.clock,
    random: () => 0.5,
    log: (l) => logs.push(l),
  })
  return { client, logs, now: clock() }
}

async function sync(dataDir: string, api: FakeThrone, force = false, now?: () => Date) {
  const h = harness(api)
  const result = await runSync({ dataDir, client: h.client, now: now ?? h.now, log: (l) => h.logs.push(l), force })
  return { result, logs: h.logs }
}

describe('runSync', () => {
  it('first run fetches everything, sets userId and syncedAt', async () => {
    const d = tmp()
    const api = createFakeThrone(sessions(5))
    const { result } = await sync(d, api)
    expect(result).toEqual({
      listed: 5,
      fetched: 5,
      unchanged: 0,
      newVersions: 5,
      missing: 0,
      reappeared: 0,
      errors: [],
      completed: true,
      ok: true,
      warnings: [],
    })
    const idx = loadRawIndex(d)!
    expect(idx.userId).toBe('user-synthetic-0001')
    expect(idx.syncedAt).not.toBeNull()
    expect(Object.keys(idx.sessions)).toHaveLength(5)
    expect(loadCurrentSessions(d).sessions).toEqual(api.sessions)
  })

  it('a second run with no upstream change fetches 0 details', async () => {
    const d = tmp()
    const api = createFakeThrone(sessions(5))
    await sync(d, api)
    const before = api.detailCalls()
    const { result } = await sync(d, api)
    expect(api.detailCalls()).toBe(before)
    expect(result).toMatchObject({ listed: 5, fetched: 0, unchanged: 5, newVersions: 0, completed: true })
  })

  it('refetches only sessions whose summary.updated changed', async () => {
    const d = tmp()
    const api = createFakeThrone(sessions(4))
    await sync(d, api)
    api.sessions[2] = { ...api.sessions[2]!, updated: '2026-12-05T00:00:00.000Z', scores: { gutHealthScore: 80 } }
    const before = api.detailCalls()
    const { result } = await sync(d, api)
    expect(api.detailCalls() - before).toBe(1)
    expect(result).toMatchObject({ fetched: 1, newVersions: 1, unchanged: 3 })
    expect(loadRawIndex(d)!.sessions[api.sessions[2]!.id]!.versions).toHaveLength(2)
  })

  it('force refetches every detail but adds no versions for identical bodies', async () => {
    const d = tmp()
    const api = createFakeThrone(sessions(3))
    await sync(d, api)
    const { result } = await sync(d, api, true)
    expect(result).toMatchObject({ fetched: 3, newVersions: 0, unchanged: 3 })
  })

  it('refetches a session whose current blob went missing', async () => {
    const d = tmp()
    const api = createFakeThrone(sessions(2))
    await sync(d, api)
    const idx = loadRawIndex(d)!
    const hash = idx.sessions['sess-0001']!.versions[0]!.hash
    removeDir(join(d, 'raw', 'blobs', hash + '.json'))
    const { result } = await sync(d, api)
    expect(result.fetched).toBe(1)
    expect(result.newVersions).toBe(0)
    expect(loadCurrentSessions(d).problems).toEqual([])
  })

  it('marks missing after a complete list and clears it on reappearance', async () => {
    const d = tmp()
    const api = createFakeThrone(sessions(3))
    await sync(d, api)
    const removed = api.sessions.splice(1, 1)[0]!
    const r2 = (await sync(d, api)).result
    expect(r2).toMatchObject({ listed: 2, missing: 1, reappeared: 0 })
    expect(loadRawIndex(d)!.sessions[removed.id]!.missingSince).toBeDefined()
    expect(loadCurrentSessions(d).sessions.map((s) => s.id)).not.toContain(removed.id)

    const r3 = (await sync(d, api)).result
    expect(r3.missing).toBe(0)

    api.sessions.push(removed)
    const r4 = (await sync(d, api)).result
    expect(r4).toMatchObject({ listed: 3, missing: 0, reappeared: 1 })
    expect(loadRawIndex(d)!.sessions[removed.id]!.missingSince).toBeUndefined()
    expect(loadCurrentSessions(d).sessions).toHaveLength(3)
  })

  it('an incomplete list marks nothing missing and does not set syncedAt', async () => {
    const d = tmp()
    const api = createFakeThrone(sessions(250))
    await sync(d, api)
    const syncedAt = loadRawIndex(d)!.syncedAt
    // Page 2 fails for good: 5 server errors in a row.
    for (let i = 0; i < 5; i++) {
      api.script.push((req) =>
        req.url.searchParams.get('pageToken') === 'p200' ? jsonResponse({}, 503) : undefined,
      )
    }
    await expect(sync(d, api)).rejects.toMatchObject({ code: 'server_error' })
    const idx = loadRawIndex(d)!
    expect(Object.values(idx.sessions).filter((e) => e.missingSince !== undefined)).toHaveLength(0)
    expect(idx.syncedAt).toBe(syncedAt)
    expect(Object.keys(idx.sessions)).toHaveLength(250)
    expect(statSync(d).isDirectory()).toBe(true)
    // The lock was released.
    expect(listFiles(d).some((f) => f.endsWith('sync.lock'))).toBe(false)
  })

  it('refuses to run against a different account and changes nothing', async () => {
    const d = tmp()
    const api = createFakeThrone(sessions(2))
    await sync(d, api)
    const before = readFileSync(indexPath(d), 'utf8')
    api.me.id = 'user-synthetic-0002'
    const err = await sync(d, api).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(AccountMismatchError)
    expect((err as Error).message).not.toContain('user-synthetic')
    expect(readFileSync(indexPath(d), 'utf8')).toBe(before)
    expect(api.requests.at(-1)!.url.pathname).toBe('/personal/v1/me')
  })

  it('records a detail 404 and carries on', async () => {
    const d = tmp()
    const api = createFakeThrone(sessions(3))
    api.script.push((req) =>
      req.url.pathname.endsWith('/sess-0002') ? jsonResponse({ error: { code: 'NOT_FOUND' } }, 404) : undefined,
    )
    const { result } = await sync(d, api)
    expect(result).toMatchObject({ listed: 3, fetched: 2, newVersions: 2, completed: true, ok: true })
    expect(result.errors).toEqual([{ id: 'sess-0002', code: 'not_found' }])
    // Not stored yet, so the next run tries again.
    const again = (await sync(d, api)).result
    expect(again).toMatchObject({ fetched: 1, newVersions: 1, errors: [] })
  })

  it('stops early after repeated transient detail failures and leaves syncedAt unset', async () => {
    const d = tmp()
    const api = createFakeThrone(sessions(10))
    for (let i = 0; i < 15; i++) {
      api.script.push((req) => (req.url.pathname.includes('/me/sessions/') ? jsonResponse({}, 500) : undefined))
    }
    const { result, logs } = await sync(d, api)
    expect(result.completed).toBe(false)
    expect(result.ok).toBe(false)
    expect(result.errors.map((e) => e.code)).toEqual(['server_error', 'server_error', 'server_error'])
    // I3: a first run that stored nothing leaves no index at all (no owner, no syncedAt).
    expect(loadRawIndex(d)).toBeNull()
    expect(logs.some((l) => l.includes('stopping early'))).toBe(true)
  })

  it('aborts on an auth failure during details but keeps what was stored', async () => {
    const d = tmp()
    const api = createFakeThrone(sessions(3))
    api.script.push((req) => (req.url.pathname.endsWith('/sess-0003') ? jsonResponse({}, 401) : undefined))
    await expect(sync(d, api)).rejects.toBeInstanceOf(ThroneAuthError)
    const idx = loadRawIndex(d)!
    expect(Object.keys(idx.sessions).sort()).toEqual(['sess-0001', 'sess-0002'])
    expect(idx.syncedAt).toBeNull()
  })

  it('persists the index every 50 sessions', async () => {
    const d = tmp()
    const api = createFakeThrone(sessions(120))
    const counts: number[] = []
    // Observe the on-disk index whenever a detail is requested.
    const original = api.fetch
    api.fetch = async (input, init) => {
      if (String(input).includes('/me/sessions/')) {
        const idx = loadRawIndex(d)
        counts.push(idx ? Object.keys(idx.sessions).length : 0)
      }
      return original(input, init)
    }
    await sync(d, api)
    expect(counts[0]).toBe(0)
    expect(counts[50]).toBe(50)
    expect(counts[100]).toBe(100)
    expect(counts[119]).toBe(100)
    expect(Object.keys(loadRawIndex(d)!.sessions)).toHaveLength(120)
  })

  it('refuses while another writer holds the lock', async () => {
    const d = tmp()
    const other = openRawStore(d)
    other.acquireLock()
    const api = createFakeThrone(sessions(1))
    await expect(sync(d, api)).rejects.toBeInstanceOf(SyncLockedError)
    expect(api.requests).toHaveLength(0)
    other.releaseLock()
  })

  it('logs counts only, and never writes or logs the token', async () => {
    const d = tmp()
    const api = createFakeThrone(sessions(60))
    api.script.push(() => jsonResponse({}, 429, { 'retry-after': '1' }))
    const { logs } = await sync(d, api)
    expect(logs.length).toBeGreaterThan(2)
    for (const line of logs) {
      expect(line).not.toContain(TEST_TOKEN)
      expect(line).not.toMatch(/sess-\d/)
      expect(line).not.toContain('user-synthetic')
    }
    expect(readAllText(d)).not.toContain(TEST_TOKEN)
    expect(readAllText(d)).not.toContain('thr_pat_')
    for (const f of listFiles(d)) expect(statSync(f).mode & 0o777).toBe(0o600)
    for (const dir of listDirs(d)) expect(statSync(dir).mode & 0o777).toBe(0o700)
  })
})

// ---------------------------------------------------------------------------
// Review findings
// ---------------------------------------------------------------------------

/** A hand-written ThroneClient, to show the guarantees do not depend on our own client. */
function stubClient(parts: {
  meId?: string
  list: () => unknown
  detail?: (id: string) => string
}): ThroneClient {
  return {
    me: async () => ({ id: parts.meId ?? TEST_USER }),
    listSessions: async () => ({ sessions: [] }),
    listAllSessions: async () => parts.list() as ThroneSessionSummary[],
    getSession: async (id) => {
      const text = parts.detail ? parts.detail(id) : JSON.stringify(makeSession(1, { id }))
      return { body: JSON.parse(text) as ThroneSession, text }
    },
  }
}

function missingIds(d: string): string[] {
  return Object.entries(loadRawIndex(d)!.sessions)
    .filter(([, e]) => e.missingSince !== undefined)
    .map(([id]) => id)
}

describe('completion semantics (sync-10, sync-sec-11)', () => {
  it('a detail that exhausts its retries: completed but not ok, and syncedAt does not move', async () => {
    const d = tmp()
    const api = createFakeThrone(sessions(1))
    await sync(d, api)
    const syncedAt = loadRawIndex(d)!.syncedAt
    expect(syncedAt).not.toBeNull()

    api.sessions.push(makeSession(2))
    for (let i = 0; i < 5; i++) {
      api.script.push((req) => (req.url.pathname.endsWith('/sess-0002') ? jsonResponse({}, 503) : undefined))
    }
    const { result, logs } = await sync(d, api)
    expect(result).toMatchObject({ completed: true, ok: false, fetched: 0 })
    expect(result.errors).toEqual([{ id: 'sess-0002', code: 'server_error' }])
    expect(loadRawIndex(d)!.syncedAt).toBe(syncedAt)
    expect(logs.some((l) => l.startsWith('sync finished with errors'))).toBe(true)

    // The next clean run is a full sync again.
    const later = new Date('2026-12-05T10:00:00.000Z')
    const again = (await sync(d, api, false, () => later)).result
    expect(again).toMatchObject({ completed: true, ok: true, fetched: 1 })
    expect(loadRawIndex(d)!.syncedAt).toBe(later.toISOString())
  })

  it('every detail failing with a non-transient error never counts as a full sync', async () => {
    const d = tmp()
    const api = createFakeThrone(sessions(5))
    for (let i = 0; i < 5; i++) {
      api.script.push((req) =>
        req.url.pathname.includes('/me/sessions/') ? new Response('<html>oops</html>', { status: 200 }) : undefined,
      )
    }
    const { result } = await sync(d, api)
    expect(result).toMatchObject({ listed: 5, fetched: 0, completed: true, ok: false })
    expect(result.errors.map((e) => e.code)).toEqual(Array(5).fill('invalid_response'))
    // I3: a first run that stored nothing leaves no index at all (no owner, no syncedAt).
    expect(loadRawIndex(d)).toBeNull()
  })

  it('a benign 404 keeps ok true and lets syncedAt advance', async () => {
    const d = tmp()
    const api = createFakeThrone(sessions(2))
    api.script.push((req) =>
      req.url.pathname.endsWith('/sess-0002') ? jsonResponse({ error: { code: 'NOT_FOUND' } }, 404) : undefined,
    )
    const { result } = await sync(d, api)
    expect(result).toMatchObject({ completed: true, ok: true })
    expect(result.errors).toEqual([{ id: 'sess-0002', code: 'not_found' }])
    expect(loadRawIndex(d)!.syncedAt).not.toBeNull()
  })
})

describe('release-S9: the list revision that was last verified is remembered', () => {
  it('a list `updated` that moves while the detail stays identical is fetched once, not on every run', async () => {
    const d = tmp()
    const s = makeSession(1)
    const api = createFakeThrone([s])
    expect((await sync(d, api)).result).toMatchObject({ fetched: 1, newVersions: 1 })
    // The list row now carries a later revision; the detail body is byte for byte the same.
    api.detailText.set(s.id, JSON.stringify(s))
    api.sessions[0] = { ...s, updated: '2026-12-30T00:00:00.000Z' }
    const callsBefore = api.detailCalls()
    const first = (await sync(d, api)).result
    expect(first).toMatchObject({ fetched: 1, newVersions: 0, unchanged: 1, ok: true })
    expect(api.detailCalls()).toBe(callsBefore + 1)
    for (let run = 0; run < 2; run++) {
      const again = (await sync(d, api)).result
      expect(again, 'run ' + run).toMatchObject({ fetched: 0, newVersions: 0, unchanged: 1, ok: true })
    }
    expect(api.detailCalls()).toBe(callsBefore + 1)
    // A further move of the list revision is fetched again.
    api.sessions[0] = { ...s, updated: '2026-12-31T00:00:00.000Z' }
    expect((await sync(d, api)).result).toMatchObject({ fetched: 1 })
  })
})

describe('release-S10: a Retry-After longer than a run waits stops the run', () => {
  it('a detail answered 429 with Retry-After 3600 stops at once and reports when to retry', async () => {
    const d = tmp()
    const api = createFakeThrone(sessions(3))
    api.script.push((req) =>
      req.url.pathname.endsWith('/sess-0002') ? jsonResponse({}, 429, { 'retry-after': '3600' }) : undefined,
    )
    const before = Date.now()
    const { result } = await sync(d, api)
    expect(result).toMatchObject({ completed: false, ok: false, fetched: 1 })
    expect(result.errors).toEqual([{ id: 'sess-0002', code: 'rate_limited' }])
    // Nothing more was requested inside the window the server asked us to stay out of.
    expect(api.detailCalls()).toBe(2)
    expect(api.requests.filter((r) => r.url.pathname.endsWith('/sess-0003'))).toEqual([])
    const at = Date.parse(result.retryAt!)
    expect(at).toBeGreaterThanOrEqual(before + 3600_000 - 1000)
    expect(result.warnings.some((w) => w.includes(result.retryAt!))).toBe(true)
    expect(loadRawIndex(d)!.syncedAt).toBeNull()
  })

  it('on the list request it is thrown with the time in the message', async () => {
    const d = tmp()
    const api = createFakeThrone(sessions(1))
    api.script.push((req) =>
      req.url.pathname.endsWith('/me/sessions') ? jsonResponse({}, 429, { 'retry-after': '900' }) : undefined,
    )
    await expect(sync(d, api)).rejects.toMatchObject({ name: 'ThroneRetryLaterError', code: 'rate_limited' })
    expect(api.requests.filter((r) => r.url.pathname.endsWith('/me/sessions'))).toHaveLength(1)
  })
})

describe('list integrity (sync-08, sync-sec-06)', () => {
  it.each<[string, unknown]>([
    ['a row without an id and a numeric page token', { sessions: [summaryOf(makeSession(1)), {}], nextPageToken: 42 }],
    ['an error object in a 200 body', { error: { code: 'maintenance' } }],
    ['sessions: null', { sessions: null }],
    ['numeric ids', { sessions: [summaryOf(makeSession(1)), { ...summaryOf(makeSession(2)), id: 2 }] }],
  ])('%s: the run fails and nothing is marked missing', async (_label, body) => {
    const d = tmp()
    const api = createFakeThrone(sessions(2))
    await sync(d, api)
    const before = loadRawIndex(d)!
    api.script.push((req) => (req.url.pathname.endsWith('/me/sessions') ? jsonResponse(body) : undefined))
    await expect(sync(d, api)).rejects.toMatchObject({ code: 'invalid_response' })
    expect(missingIds(d)).toEqual([])
    expect(loadRawIndex(d)!.syncedAt).toBe(before.syncedAt)
    expect(loadCurrentSessions(d).sessions).toHaveLength(2)
    expect(existsSync(join(d, 'sync.lock'))).toBe(false)
  })

  it('holds for any client: a malformed list from a hand-written client marks nothing missing', async () => {
    const d = tmp()
    await sync(d, createFakeThrone(sessions(2)))
    for (const list of [
      () => [summaryOf(makeSession(1)), { noId: true }],
      () => [summaryOf(makeSession(1)), null],
      () => ({ sessions: [] }),
      () => undefined,
    ]) {
      await expect(runSync({ dataDir: d, client: stubClient({ list }) })).rejects.toMatchObject({
        code: 'invalid_response',
      })
      expect(missingIds(d)).toEqual([])
    }
  })

  // This test used to assert that an empty list marks everything missing with ok: true.
  // The empty-list guard (sync-sec-06) now refuses that: nothing is marked, ok is false.
  it('sync-sec-06: an empty, well-formed list against a non-empty store marks nothing missing', async () => {
    const d = tmp()
    const api = createFakeThrone(sessions(2))
    await sync(d, api)
    const syncedBefore = loadRawIndex(d)!.syncedAt
    api.sessions.length = 0
    const { result, logs } = await sync(d, api)
    expect(result).toMatchObject({ listed: 0, missing: 0, completed: true, ok: false, errors: [] })
    expect(result.warnings).toEqual([EMPTY_LIST_WARNING])
    expect(EMPTY_LIST_WARNING).toBe('the API returned no sessions; nothing was marked as removed')
    expect(missingIds(d)).toEqual([])
    expect(loadCurrentSessions(d).sessions).toHaveLength(2)
    // Not a full sync: "last full sync" does not move.
    expect(loadRawIndex(d)!.syncedAt).toBe(syncedBefore)
    expect(logs.some((l) => l.includes('finished with warnings'))).toBe(true)
  })

  it('sync-sec-06: an empty list is fine when nothing current is stored', async () => {
    const d = tmp()
    const api = createFakeThrone([])
    const first = await sync(d, api)
    expect(first.result).toMatchObject({ listed: 0, missing: 0, ok: true, warnings: [] })
    // Everything already marked missing: an empty list still counts as complete.
    const d2 = tmp()
    const api2 = createFakeThrone(sessions(2))
    await sync(d2, api2)
    api2.sessions.length = 1
    await sync(d2, api2)
    api2.sessions.length = 0
    // One session is still current, so the guard holds.
    expect((await sync(d2, api2)).result).toMatchObject({ ok: false, missing: 0 })
    expect(missingIds(d2)).toEqual(['sess-0002'])
  })

  it('sync-sec-06: a non-empty list after the guard fired marks missing as usual', async () => {
    const d = tmp()
    const api = createFakeThrone(sessions(3))
    await sync(d, api)
    const keep = api.sessions[0]!
    api.sessions.length = 0
    await sync(d, api)
    api.sessions.push(keep)
    const { result } = await sync(d, api)
    expect(result).toMatchObject({ listed: 1, missing: 2, ok: true, warnings: [] })
  })

  it('sync-sec-06: a list that loses more than half of over 20 stored sessions warns with counts', async () => {
    const d = tmp()
    const api = createFakeThrone(sessions(SHRINK_GUARD_MIN_SESSIONS + 4))
    await sync(d, api)
    api.sessions.length = 10
    const { result } = await sync(d, api)
    expect(result).toMatchObject({ listed: 10, missing: 14, ok: true })
    expect(result.warnings).toHaveLength(1)
    expect(result.warnings[0]).toContain('listed 10 sessions')
    expect(result.warnings[0]).toContain('14 of the 24 stored sessions')
    expect(result.warnings[0]).not.toMatch(/sess-/)
    expect(missingIds(d)).toHaveLength(14)
  })

  it('sync-sec-06: no shrink warning at exactly half, or with 20 or fewer stored sessions', async () => {
    const d = tmp()
    const api = createFakeThrone(sessions(24))
    await sync(d, api)
    api.sessions.length = 12
    expect((await sync(d, api)).result.warnings).toEqual([])
    const d2 = tmp()
    const api2 = createFakeThrone(sessions(SHRINK_GUARD_MIN_SESSIONS))
    await sync(d2, api2)
    api2.sessions.length = 1
    const small = (await sync(d2, api2)).result
    expect(small).toMatchObject({ missing: 19, ok: true, warnings: [] })
  })
})

describe('ownership (sync-06, sync-11)', () => {
  it('sync-06: sessions of another account are refused; all rows foreign is fatal', async () => {
    const d = tmp()
    const api = createFakeThrone([makeSession(1, { userId: 'user-OTHER-B' })])
    const err = await sync(d, api).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(AccountMismatchError)
    expect((err as Error).message).not.toContain('user-OTHER-B')
    expect(api.detailCalls()).toBe(0)
    expect(loadCurrentSessions(d).sessions).toEqual([])
    expect(readAllText(d)).not.toContain('user-OTHER-B')
    // I3: a refused run commits nothing, not even the owner.
    expect(loadRawIndex(d)).toBeNull()
  })

  it('sync-06: a foreign row among our own is recorded as an error and not stored', async () => {
    const d = tmp()
    const foreign = makeSession(2, { userId: 'user-OTHER-B' })
    const api = createFakeThrone([makeSession(1), foreign, makeSession(3)])
    const { result } = await sync(d, api)
    expect(result).toMatchObject({ listed: 3, fetched: 2, newVersions: 2, completed: true, ok: false })
    expect(result.errors).toEqual([{ id: foreign.id, code: 'account_mismatch' }])
    expect(loadCurrentSessions(d).sessions.map((s) => s.id)).toEqual(['sess-0001', 'sess-0003'])
    expect(loadRawIndex(d)!.sessions[foreign.id]).toBeUndefined()
    expect(readAllText(d)).not.toContain('user-OTHER-B')
    // The foreign detail was never even requested.
    expect(api.requests.some((r) => r.url.pathname.endsWith('/' + foreign.id))).toBe(false)
    expect(loadRawIndex(d)!.syncedAt).toBeNull()
  })

  it('sync-06: a detail whose owner differs from its (owned) summary is not stored', async () => {
    const d = tmp()
    const api = createFakeThrone(sessions(2))
    api.detailText.set('sess-0002', JSON.stringify(makeSession(2, { userId: 'user-OTHER-B' })))
    const { result } = await sync(d, api)
    expect(result.errors).toEqual([{ id: 'sess-0002', code: 'account_mismatch' }])
    expect(result.ok).toBe(false)
    expect(loadCurrentSessions(d).sessions.map((s) => s.id)).toEqual(['sess-0001'])
    expect(readAllText(d)).not.toContain('user-OTHER-B')
  })

  it('sync-06: summaries without an owner and only foreign details is an account mismatch', async () => {
    const d = tmp()
    const list = () => [1, 2].map((n) => ({ id: makeSession(n).id, updated: 'u' }))
    const detail = (id: string) => JSON.stringify(makeSession(1, { id, userId: 'user-OTHER-B' }))
    await expect(runSync({ dataDir: d, client: stubClient({ list, detail }) })).rejects.toBeInstanceOf(
      AccountMismatchError,
    )
    expect(loadCurrentSessions(d).sessions).toEqual([])
    expect(readAllText(d)).not.toContain('user-OTHER-B')
  })

  it('gate2-18: a detail that does not name its owner is an invalid response and is never stored', async () => {
    // The contract (ThroneSessionSummary.userId): a detail whose userId is missing or not
    // a string is an invalid response, never a session of unknown ownership.
    for (const userId of [undefined, null, 42, '', { id: TEST_USER }]) {
      const d = tmp()
      const bare = { ...makeSession(1), userId } as unknown as ThroneSession
      if (userId === undefined) delete (bare as Partial<ThroneSession>).userId
      const api = createFakeThrone([bare])
      const { result } = await sync(d, api)
      expect(result, JSON.stringify(userId)).toMatchObject({ listed: 1, fetched: 0, newVersions: 0, ok: false })
      expect(result.errors).toEqual([{ id: bare.id, code: 'invalid_response' }])
      expect(loadCurrentSessions(d).sessions).toEqual([])
      expect(loadRawIndex(d)).toBeNull()
    }
  })

  it('gate2-18: a summary without an owner is fine when its detail names the account', async () => {
    const d = tmp()
    const s = makeSession(1)
    const list = () => [{ id: s.id, updated: s.updated }]
    const result = await runSync({ dataDir: d, client: stubClient({ list, detail: () => JSON.stringify(s) }) })
    expect(result).toMatchObject({ fetched: 1, ok: true })
    expect(loadCurrentSessions(d).sessions.map((x) => x.id)).toEqual([s.id])
  })

  it('sync-11: a populated index whose owner was nulled is refused, not rebound to the next account', async () => {
    const d = tmp()
    const api = createFakeThrone(sessions(2))
    await sync(d, api)
    const index = JSON.parse(readFileSync(indexPath(d), 'utf8')) as Record<string, unknown>
    const tampered = JSON.stringify({ ...index, userId: null })
    writeFileSync(indexPath(d), tampered)

    const other = createFakeThrone([], { userId: 'user-synthetic-0002' })
    const err = await sync(d, other).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(RawStoreError)
    expect(readFileSync(indexPath(d), 'utf8')).toBe(tampered)
    expect(existsSync(join(d, 'sync.lock'))).toBe(false)
    // Even the original account does not silently adopt it.
    await expect(sync(d, api)).rejects.toBeInstanceOf(RawStoreError)
  })
})

describe('storage failures are fatal (sync-07, sync-09)', () => {
  function injectErrno(method: 'openSync' | 'fsyncSync', code: string, when: (arg: unknown) => boolean): { count: number } {
    const state = { count: 0 }
    const real = fs[method] as (...a: unknown[]) => unknown
    vi.spyOn(fs, method).mockImplementation(((...args: unknown[]) => {
      if (when(args[0])) {
        state.count++
        throw Object.assign(new Error(code + ': injected'), { code })
      }
      return real(...args)
    }) as never)
    return state
  }

  it('sync-09: a blob that cannot be written ends the run; no phantom entry, no new syncedAt', async () => {
    const d = tmp()
    const api = createFakeThrone(sessions(1))
    await sync(d, api)
    const syncedAt = loadRawIndex(d)!.syncedAt

    api.sessions.push(makeSession(2), makeSession(3))
    const injected = injectErrno('openSync', 'ENOSPC', (p) => String(p).includes('/raw/blobs/') && String(p).endsWith('.tmp'))
    const err = await sync(d, api).catch((e: unknown) => e)
    vi.restoreAllMocks()
    expect((err as NodeJS.ErrnoException).code).toBe('ENOSPC')
    expect(injected.count).toBe(1)
    const idx = loadRawIndex(d)!
    expect(Object.keys(idx.sessions)).toEqual(['sess-0001'])
    expect(idx.syncedAt).toBe(syncedAt)
    // The run stopped at the first storage failure instead of trying the next session.
    expect(api.requests.some((r) => r.url.pathname.endsWith('/sess-0003'))).toBe(false)
    expect(existsSync(join(d, 'sync.lock'))).toBe(false)
  })

  it('sync-07: EIO on the blob directory fsync ends the run before the index is published', async () => {
    const d = tmp()
    const api = createFakeThrone(sessions(1))
    const injected = injectErrno('fsyncSync', 'EIO', (fd) => fs.fstatSync(fd as number).isDirectory())
    const err = await sync(d, api).catch((e: unknown) => e)
    vi.restoreAllMocks()
    expect((err as NodeJS.ErrnoException).code).toBe('EIO')
    expect(injected.count).toBeGreaterThanOrEqual(1)
    expect(loadRawIndex(d)).toBeNull()
    expect(existsSync(join(d, 'sync.lock'))).toBe(false)
  })
})

describe('repair (sync-12, sync-sec-05)', () => {
  it.each([
    ['overwritten with other JSON', '{}'],
    ['truncated to 20 bytes', null],
  ])('a current blob that was %s is refetched and rewritten by a plain sync', async (_label, damage) => {
    const d = tmp()
    const api = createFakeThrone(sessions(2))
    await sync(d, api)
    const hash = loadRawIndex(d)!.sessions['sess-0001']!.versions[0]!.hash
    const original = readFileSync(blobPath(d, hash), 'utf8')
    writeFileSync(blobPath(d, hash), damage ?? original.slice(0, 20))
    expect(loadCurrentSessions(d).sessions).toHaveLength(1)

    const { result } = await sync(d, api)
    expect(result).toMatchObject({ fetched: 1, newVersions: 0, unchanged: 2, ok: true })
    expect(readFileSync(blobPath(d, hash), 'utf8')).toBe(original)
    expect(loadCurrentSessions(d)).toMatchObject({ problems: [] })
    expect(loadCurrentSessions(d).sessions).toHaveLength(2)
  })

  it('force verifies every current blob and repairs the damaged ones', async () => {
    const d = tmp()
    const api = createFakeThrone(sessions(3))
    await sync(d, api)
    const idx = loadRawIndex(d)!
    for (const id of ['sess-0001', 'sess-0003']) {
      writeFileSync(blobPath(d, idx.sessions[id]!.versions[0]!.hash), '{"id":"' + id + '"}')
    }
    const { result } = await sync(d, api, true)
    expect(result).toMatchObject({ fetched: 3, newVersions: 0, unchanged: 3, ok: true })
    expect(loadCurrentSessions(d)).toMatchObject({ problems: [] })
    expect(loadCurrentSessions(d).sessions).toEqual(api.sessions)
  })

  it('a damaged blob whose session changed upstream gets a new version as usual', async () => {
    const d = tmp()
    const api = createFakeThrone(sessions(1))
    await sync(d, api)
    const first = loadRawIndex(d)!.sessions['sess-0001']!.versions[0]!.hash
    writeFileSync(blobPath(d, first), '{}')
    api.sessions[0] = { ...api.sessions[0]!, scores: { hydrationScore: 1 } }
    const { result } = await sync(d, api)
    expect(result).toMatchObject({ fetched: 1, newVersions: 1 })
    const versions = loadRawIndex(d)!.sessions['sess-0001']!.versions
    expect(versions.map((v) => v.hash)).toEqual([first, bodyHash(api.sessions[0])])
    expect(loadCurrentSessions(d).problems).toEqual([])
  })
})

describe('tokens never reach the store (sync-03, sync-sec-02)', () => {
  it('a server that echoes the token in 2xx bodies: nothing on disk contains it', async () => {
    const d = tmp()
    const all = sessions(4)
    const api = createFakeThrone(all)
    // sess-0002: the Authorization header reflected into an insight. sess-0003: escaped.
    api.detailText.set('sess-0002', JSON.stringify({ ...all[1], insights: { title: 'Bearer ' + TEST_TOKEN } }))
    api.detailText.set(
      'sess-0003',
      JSON.stringify({ ...all[2], debug: 'X' }).replace('X', '\\u0074hr_pat_test_Abc123_xyz-SECRET'),
    )
    const { result, logs } = await sync(d, api)
    expect(result.errors).toEqual([
      { id: 'sess-0002', code: 'invalid_response' },
      { id: 'sess-0003', code: 'invalid_response' },
    ])
    expect(result).toMatchObject({ fetched: 2, completed: true, ok: false })
    const text = readAllText(d)
    expect(text).not.toContain(TEST_TOKEN)
    expect(text).not.toContain('thr_pat_')
    expect(text).not.toContain('Abc123')
    expect(loadCurrentSessions(d).sessions.map((s) => s.id)).toEqual(['sess-0001', 'sess-0004'])
    for (const line of logs) expect(line).not.toContain('thr_pat_')
  })

  it('a token in a list summary fails the listing before anything is stored or marked', async () => {
    const d = tmp()
    const api = createFakeThrone(sessions(2))
    await sync(d, api)
    api.script.push((req) =>
      req.url.pathname.endsWith('/me/sessions')
        ? jsonResponse({ sessions: [{ ...summaryOf(makeSession(1)), echoed: TEST_TOKEN }] })
        : undefined,
    )
    await expect(sync(d, api)).rejects.toMatchObject({ code: 'invalid_response' })
    expect(readAllText(d)).not.toContain('thr_pat_')
    expect(missingIds(d)).toEqual([])
  })

  it('holds for any client: a hand-written client cannot get a token into the store either', async () => {
    const d = tmp()
    const list = () => [1, 2].map((n) => summaryOf(makeSession(n)))
    const detail = (id: string) =>
      JSON.stringify(makeSession(Number(id.slice(-1)), id === 'sess-0002' ? { tags: [TEST_TOKEN] } : {}))
    const result = await runSync({ dataDir: d, client: stubClient({ list, detail }) })
    expect(result.errors).toEqual([{ id: 'sess-0002', code: 'invalid_response' }])
    expect(readAllText(d)).not.toContain('thr_pat_')
    await expect(
      runSync({
        dataDir: d,
        client: stubClient({ list: () => [{ ...summaryOf(makeSession(1)), echoed: TEST_TOKEN }] }),
      }),
    ).rejects.toMatchObject({ code: 'invalid_response' })
    expect(readAllText(d)).not.toContain('thr_pat_')
  })
})

describe('deep nesting (sync-sec-09)', () => {
  const deep = JSON.parse('['.repeat(200_000) + ']'.repeat(200_000)) as unknown

  it('a deeply nested list summary fails the listing cleanly; what is stored stays committed', async () => {
    const d = tmp()
    await sync(d, createFakeThrone(sessions(2)))
    const before = readFileSync(indexPath(d), 'utf8')
    const list = () => [{ id: 'a', updated: 'u1', x: deep }]
    const err = await runSync({ dataDir: d, client: stubClient({ list }) }).catch((e: unknown) => e)
    expect(err).not.toBeInstanceOf(RangeError)
    expect(err).toMatchObject({ code: 'invalid_response' })
    expect(readFileSync(indexPath(d), 'utf8')).toBe(before)
  })

  it('a deeply nested detail body is an invalid_response for that session only', async () => {
    const d = tmp()
    const list = () => [1, 2].map((n) => summaryOf(makeSession(n)))
    const deepText = '{"id":"sess-0001","x":' + '['.repeat(200_000) + ']'.repeat(200_000) + '}'
    const detail = (id: string) => (id === 'sess-0001' ? deepText : JSON.stringify(makeSession(2)))
    const client: ThroneClient = {
      ...stubClient({ list }),
      getSession: async (id) => ({ body: { id } as ThroneSession, text: detail(id) }),
    }
    const result = await runSync({ dataDir: d, client })
    expect(result.errors).toEqual([{ id: 'sess-0001', code: 'invalid_response' }])
    expect(loadCurrentSessions(d).sessions.map((s) => s.id)).toEqual(['sess-0002'])
  })
})

describe('housekeeping during a run (sync-sec-16)', () => {
  it('a sync removes crash leftovers and tightens loose modes', async () => {
    const d = tmp()
    const api = createFakeThrone(sessions(1))
    await sync(d, api)
    const blob = listFiles(blobsDir(d))[0]!
    const leftover = join(blobsDir(d), '.' + 'f'.repeat(64) + '.json.abcdef123456.tmp')
    writeFileSync(leftover, '{"partial":')
    writeFileSync(join(d, 'settings.json'), '{}')
    fs.chmodSync(blob, 0o644)
    fs.chmodSync(join(d, 'settings.json'), 0o644)
    await sync(d, api)
    expect(existsSync(leftover)).toBe(false)
    expect(statSync(blob).mode & 0o777).toBe(0o600)
    expect(statSync(join(d, 'settings.json')).mode & 0o777).toBe(0o600)
    expect(statSync(indexPath(d)).mode & 0o777).toBe(0o600)
  })
})

// ---------------------------------------------------------------------------
// Third review (gate2)
// ---------------------------------------------------------------------------

const isListUrl = (url: URL) => url.pathname === '/personal/v1/me/sessions'
const isDetailUrl = (url: URL) => /\/me\/sessions\/[^/]+$/.test(url.pathname)

/** Everything derive reads, as one comparable value. */
function deriveView(d: string): string {
  const index = loadRawIndex(d)
  return JSON.stringify({ index, current: loadCurrentSessions(d) })
}

/** Every file under the data directory with its bytes: "nothing changed" means this is equal. */
function snapshot(d: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const f of listFiles(d)) out[f] = readFileSync(f, 'utf8')
  return out
}

function fakeCheckout(): string {
  const checkout = tmp()
  mkdirSync(join(checkout, '.git'))
  return checkout
}

describe('I1: runSync writes only behind the write gate (gate2-01, gate2-02)', () => {
  it('gate2-01: a raw/ that is a symbolic link into a checkout: refused, nothing lands there', async () => {
    const checkout = fakeCheckout()
    mkdirSync(join(checkout, 'x'))
    const d = tmp()
    symlinkSync(join(checkout, 'x'), join(d, 'raw'))
    const api = createFakeThrone(sessions(1))
    const err = await sync(d, api).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(InvalidSettingsError)
    expect((err as Error).message).toMatch(/symbolic link/)
    expect(readdirSync(join(checkout, 'x'))).toEqual([])
    expect(readdirSync(d)).toEqual(['raw'])
    // Refused before the token was used for anything.
    expect(api.requests).toHaveLength(0)
  })

  it('gate2-02: a data directory inside a checkout: refused by runSync itself, nothing created', async () => {
    const checkout = fakeCheckout()
    const d = join(checkout, 'data')
    const api = createFakeThrone(sessions(1))
    const err = await sync(d, api).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(InvalidSettingsError)
    expect((err as Error).message).toMatch(/git work tree/)
    expect(existsSync(d)).toBe(false)
    expect(readdirSync(checkout)).toEqual(['.git'])
    expect(api.requests).toHaveLength(0)
  })

  it('a data directory that is a link to a safe place keeps working, and the files land at the target', async () => {
    const target = join(tmp(), 'real')
    const link = join(tmp(), 'data')
    symlinkSync(target, link)
    const { result } = await sync(link, createFakeThrone(sessions(2)))
    expect(result.ok).toBe(true)
    expect(loadCurrentSessions(target).sessions).toHaveLength(2)
    expect(statSync(target).mode & 0o777).toBe(0o700)
  })
})

describe('I3: a refused or failed run changes nothing derive reads (gate2-03, gate2-07)', () => {
  it('gate2-03: a list of one unowned row whose detail names another account leaves the store as it was', async () => {
    const d = tmp()
    const api = createFakeThrone(sessions(2))
    await sync(d, api)
    const before = snapshot(d)
    const x = makeSession(9, { userId: 'user-OTHER-B' })
    api.sessions = [x]
    api.script.push((req) => {
      if (!isListUrl(req.url)) return undefined
      const { userId: _u, ...noOwner } = summaryOf(x)
      return jsonResponse({ sessions: [noOwner], nextPageToken: '' })
    })
    const err = await sync(d, api).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(AccountMismatchError)
    expect(snapshot(d)).toEqual(before)
    expect(missingIds(d)).toEqual([])
    expect(loadCurrentSessions(d).sessions.map((s) => s.id)).toEqual(['sess-0001', 'sess-0002'])
    expect(readAllText(d)).not.toContain('user-OTHER-B')
  })

  it('gate2-03: the same when good details were stored earlier in the refused run', async () => {
    // 60 unowned rows: the first 50 details are... also foreign. The periodic commit
    // inside the loop must not persist anything of a run that ends in a refusal.
    const d = tmp()
    await sync(d, createFakeThrone(sessions(2)))
    const before = snapshot(d)
    const list = () => Array.from({ length: 60 }, (_, i) => ({ id: 'x-' + i, updated: 'u' }))
    const detail = (id: string) => JSON.stringify(makeSession(1, { id, userId: 'user-OTHER-B' }))
    await expect(runSync({ dataDir: d, client: stubClient({ list, detail }) })).rejects.toBeInstanceOf(
      AccountMismatchError,
    )
    expect(snapshot(d)).toEqual(before)
  })

  it('gate2-03: a mixed list does not clear missingSince for an explicitly foreign row', async () => {
    const d = tmp()
    const api = createFakeThrone(sessions(3))
    await sync(d, api)
    // sess-0002 disappears upstream and is marked.
    api.sessions = [makeSession(1), makeSession(3)]
    await sync(d, api)
    expect(missingIds(d)).toEqual(['sess-0002'])
    const since = loadRawIndex(d)!.sessions['sess-0002']!.missingSince
    // It comes back, but the row now names another account.
    api.sessions = [makeSession(1), makeSession(2, { userId: 'user-OTHER-B' }), makeSession(3)]
    const { result } = await sync(d, api)
    expect(result.errors).toEqual([{ id: 'sess-0002', code: 'account_mismatch' }])
    expect(result).toMatchObject({ ok: false, reappeared: 0 })
    expect(loadRawIndex(d)!.sessions['sess-0002']!.missingSince).toBe(since)
    expect(loadCurrentSessions(d).sessions.map((s) => s.id)).toEqual(['sess-0001', 'sess-0003'])
    // Listed again as ours: restored.
    api.sessions = sessions(3)
    const again = await sync(d, api)
    expect(again.result).toMatchObject({ ok: true, reappeared: 1 })
    expect(missingIds(d)).toEqual([])
  })

  it('a reappearing row without an owner is restored only by a detail that names the account', async () => {
    const d = tmp()
    const api = createFakeThrone(sessions(2))
    await sync(d, api)
    api.sessions = [makeSession(1)]
    await sync(d, api)
    expect(missingIds(d)).toEqual(['sess-0002'])
    const unowned = () => {
      const { userId: _u, ...row } = summaryOf(makeSession(2))
      return row
    }
    // The detail cannot be fetched: stays missing.
    api.sessions = sessions(2)
    api.script.push((req) => (isListUrl(req.url) ? jsonResponse({ sessions: [summaryOf(makeSession(1)), unowned()] }) : undefined))
    for (let i = 0; i < 8; i++) api.script.push((req) => (req.url.pathname.endsWith('/sess-0002') ? jsonResponse({}, 500) : undefined))
    const failed = await sync(d, api)
    expect(failed.result.ok).toBe(false)
    expect(missingIds(d)).toEqual(['sess-0002'])
    // The detail arrives and names us: restored.
    api.script.length = 0
    api.script.push((req) => (isListUrl(req.url) ? jsonResponse({ sessions: [summaryOf(makeSession(1)), unowned()] }) : undefined))
    const ok = await sync(d, api)
    expect(ok.result).toMatchObject({ ok: true, reappeared: 1 })
    expect(missingIds(d)).toEqual([])
  })

  it('a list that nothing ties to this account decides no presence', async () => {
    const d = tmp()
    await sync(d, createFakeThrone(sessions(2)))
    const before = deriveView(d)
    // One unowned row, and its detail cannot be read at all.
    const list = () => [{ id: 'x-1', updated: 'u' }]
    const detail = () => '{"id":"x-1"}'
    const result = await runSync({ dataDir: d, client: stubClient({ list, detail }) })
    expect(result.ok).toBe(false)
    expect(result.warnings).toEqual([UNATTRIBUTED_LIST_WARNING])
    expect(result.missing).toBe(0)
    expect(deriveView(d)).toBe(before)
  })

  it('gate2-07: a later page with an error object fails the list, and the run changes nothing', async () => {
    const d = tmp()
    const api = createFakeThrone(sessions(2))
    await sync(d, api)
    const before = snapshot(d)
    api.script.push((req) =>
      isListUrl(req.url) ? jsonResponse({ sessions: [summaryOf(makeSession(1))], nextPageToken: 'p1' }) : undefined,
    )
    api.script.push((req) => (isListUrl(req.url) ? jsonResponse({ sessions: [], error: { code: 'x' } }) : undefined))
    const err = await sync(d, api).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(ThroneApiError)
    expect((err as Error).message).toMatch(/error object/)
    expect(snapshot(d)).toEqual(before)
    expect(missingIds(d)).toEqual([])
  })

  it('a first run that fails leaves no index at all: no owner, no syncedAt', async () => {
    const d = tmp()
    const api = createFakeThrone(sessions(1))
    for (let i = 0; i < 8; i++) api.script.push((req) => (isListUrl(req.url) ? jsonResponse({}, 500) : undefined))
    await expect(sync(d, api)).rejects.toBeInstanceOf(ThroneApiError)
    expect(loadRawIndex(d)).toBeNull()
    expect(listFiles(d)).toEqual([])
  })

  it('when the final commit fails, presence changes are not persisted by the error path', async () => {
    const d = tmp()
    const api = createFakeThrone(sessions(3))
    await sync(d, api)
    const before = deriveView(d)
    api.sessions = [makeSession(1)]
    // The only write of this run is the final commit (two sessions become missing).
    const realRename = fs.renameSync
    let failed = 0
    vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
      if (String(to) === indexPath(d)) {
        failed++
        const e: NodeJS.ErrnoException = new Error('EIO: injected')
        e.code = 'EIO'
        throw e
      }
      return realRename(from, to)
    })
    await expect(sync(d, api)).rejects.toThrow(/EIO/)
    vi.restoreAllMocks()
    // Exactly one attempt: the error handler did not try to commit the marks again.
    expect(failed).toBe(1)
    expect(deriveView(d)).toBe(before)
    expect(listFiles(d).filter((f) => f.endsWith('.tmp'))).toEqual([])
    expect(existsSync(join(d, 'sync.lock'))).toBe(false)
  })
})

describe('I2 in a run: what is not ours or carries a token is refetched, not trusted (gate2-04)', () => {
  function plantLegacy(d: string, s: ThroneSession, patch: Record<string, unknown>): string {
    const text = JSON.stringify({ ...s, ...patch })
    const hash = bodyHash(JSON.parse(text))
    writeFileSync(blobPath(d, hash), text)
    const index = JSON.parse(readFileSync(indexPath(d), 'utf8')) as {
      sessions: Record<string, { versions: unknown[] }>
    }
    index.sessions[s.id]!.versions.push({ hash, updated: s.updated, fetchedAt: '2026-11-01T00:00:00Z' })
    writeFileSync(indexPath(d), JSON.stringify(index))
    return hash
  }

  it('gate2-04: an unchanged `updated` does not keep a foreign, token-bearing body current', async () => {
    const d = tmp()
    const a = makeSession(1)
    const api = createFakeThrone([a, makeSession(2)])
    await sync(d, api)
    plantLegacy(d, a, { userId: 'user-OTHER-B', note: 'thr_pat_test_LEGACYSECRET123' })
    // Before any sync: already out of derive, and reported.
    expect(loadCurrentSessions(d).sessions.map((s) => s.id)).toEqual(['sess-0002'])
    expect(describeStore(d)).toMatchObject({ current: 1, quarantined: 1 })
    const calls = api.detailCalls()
    const { result } = await sync(d, api)
    // Fetched again although the list reports the same `updated`.
    expect(api.detailCalls() - calls).toBe(1)
    expect(result).toMatchObject({ ok: true, fetched: 1, newVersions: 1, unchanged: 1 })
    const current = loadCurrentSessions(d)
    expect(current.problems).toEqual([])
    expect(current.sessions.map((s) => [s.id, s.userId])).toEqual([
      ['sess-0001', TEST_USER],
      ['sess-0002', TEST_USER],
    ])
    expect(JSON.stringify(current.sessions)).not.toContain('thr_pat_')
  })

  it('gate2-04: a rejected refresh does not make the old body eligible again', async () => {
    const d = tmp()
    const a = makeSession(1)
    const api = createFakeThrone([a])
    await sync(d, api)
    plantLegacy(d, a, { note: 'thr_pat_test_LEGACYSECRET123' })
    // The refetch is answered with a body that is refused too.
    api.detailText.set(a.id, JSON.stringify({ ...a, userId: 'user-OTHER-B' }))
    const { result } = await sync(d, api, true)
    expect(result.ok).toBe(false)
    expect(result.errors).toEqual([{ id: a.id, code: 'account_mismatch' }])
    expect(loadCurrentSessions(d).sessions).toEqual([])
    expect(describeStore(d)).toMatchObject({ current: 0, quarantined: 1 })
    // An empty list must not now pass for "the account has no sessions": the store still
    // holds a session, it just cannot be served. (Nothing current, so no guard either;
    // the entry is marked missing like any other unlisted one.)
    api.detailText.delete(a.id)
    const repaired = await sync(d, api)
    expect(repaired.result.ok).toBe(true)
    expect(loadCurrentSessions(d).sessions.map((s) => s.id)).toEqual([a.id])
  })
})

describe('I4 in a run: what is stored is what was received (gate2-05, gate2-24)', () => {
  it('gate2-05: a duplicate member hiding an escaped token is never written to disk', async () => {
    const d = tmp()
    const a = makeSession(1)
    const escaped = TEST_TOKEN.replace('_', '\\u005f')
    const api = createFakeThrone([a, makeSession(2)])
    api.detailText.set(a.id, JSON.stringify(a).slice(0, -1) + ',"note":"' + escaped + '","note":"clean"}')
    const { result } = await sync(d, api)
    expect(result.ok).toBe(false)
    expect(result.errors).toEqual([{ id: a.id, code: 'invalid_response' }])
    const all = readAllText(d)
    expect(all).not.toContain(escaped)
    expect(all).not.toContain(TEST_TOKEN)
    expect(all).not.toContain('thr_pat')
    expect(loadCurrentSessions(d).sessions.map((s) => s.id)).toEqual(['sess-0002'])
  })

  it('gate2-05: the same through a client that does not check anything', async () => {
    const d = tmp()
    const escaped = TEST_TOKEN.replace('_', '\\u005f')
    const list = () => [summaryOf(makeSession(1))]
    const detail = (id: string) =>
      JSON.stringify(makeSession(1, { id })).slice(0, -1) + ',"note":"' + escaped + '","note":"clean"}'
    const result = await runSync({ dataDir: d, client: stubClient({ list, detail }) })
    expect(result.errors).toEqual([{ id: 'sess-0001', code: 'invalid_response' }])
    expect(readAllText(d)).not.toContain(escaped)
    expect(loadCurrentSessions(d).sessions).toEqual([])
  })

  it('gate2-24: a body with a byte order mark or invalid UTF-8 is refused, never stored altered', async () => {
    const a = makeSession(1)
    const json = Buffer.from(JSON.stringify(a))
    const bad = Buffer.from(json)
    bad[json.indexOf('COMPLETE') + 3] = 0xff
    for (const bytes of [Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), json]), bad]) {
      const d = tmp()
      const api = createFakeThrone([a, makeSession(2)])
      api.script.push((req) => (req.url.pathname.endsWith('/' + a.id) ? new Response(bytes, { status: 200 }) : undefined))
      const { result } = await sync(d, api)
      expect(result.ok).toBe(false)
      expect(result.errors).toEqual([{ id: a.id, code: 'invalid_response' }])
      expect(loadRawIndex(d)!.sessions[a.id]).toBeUndefined()
      // Every blob on disk is byte for byte a body that was received.
      for (const f of readdirSync(blobsDir(d))) {
        expect(readFileSync(join(blobsDir(d), f)).equals(Buffer.from(JSON.stringify(makeSession(2))))).toBe(true)
      }
    }
  })

  it('gate2-24: an accepted multi-byte body is on disk as the received bytes', async () => {
    const d = tmp()
    const a = makeSession(1)
    const text = JSON.stringify({ ...a, note: 'grüße ☃ ' + String.fromCodePoint(0x1f600) }, null, 1)
    const bytes = Buffer.from(text)
    const api = createFakeThrone([a])
    api.script.push((req) => {
      if (!isDetailUrl(req.url)) return undefined
      // One byte per chunk: every multi-byte character is split.
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          for (let i = 0; i < bytes.length; i++) controller.enqueue(bytes.subarray(i, i + 1))
          controller.close()
        },
      })
      return new Response(stream, { status: 200 })
    })
    const { result } = await sync(d, api)
    expect(result.ok).toBe(true)
    const hash = loadRawIndex(d)!.sessions[a.id]!.versions.at(-1)!.hash
    expect(readFileSync(blobPath(d, hash)).equals(bytes)).toBe(true)
  })
})

describe('gate2-08: a 404 for a session that is stored is not benign', () => {
  it('gate2-08: the stored copy is kept, the run is not ok, and syncedAt does not move', async () => {
    const d = tmp()
    const a = makeSession(1)
    const api = createFakeThrone([a, makeSession(2)])
    await sync(d, api)
    const syncedAt = loadRawIndex(d)!.syncedAt
    api.sessions = [{ ...a, updated: '2026-12-01T00:00:00.000Z' }, makeSession(2)]
    api.script.push((req) =>
      req.url.pathname.endsWith('/' + a.id) ? jsonResponse({ error: { code: 'NOT_FOUND' } }, 404) : undefined,
    )
    const { result } = await sync(d, api)
    expect(result.completed).toBe(true)
    expect(result.ok).toBe(false)
    expect(result.errors).toEqual([{ id: a.id, code: 'not_found' }])
    expect(result.warnings.join(' ')).toMatch(/answered 404 for their detail/)
    expect(loadRawIndex(d)!.syncedAt).toBe(syncedAt)
    // The copy is kept (nothing says it was deleted: the list still names it) ...
    expect(loadCurrentSessions(d).sessions.map((s) => s.updated)).toContain(a.updated)
    // ... and the stored summary still says which `updated` the stored body has, so the
    // next run asks again instead of treating the session as up to date.
    const calls = api.detailCalls()
    const next = await sync(d, api)
    expect(api.detailCalls() - calls).toBe(1)
    expect(next.result).toMatchObject({ ok: true, newVersions: 1 })
    expect(loadCurrentSessions(d).sessions.find((s) => s.id === a.id)!.updated).toBe('2026-12-01T00:00:00.000Z')
  })

  it('a 404 for a session of which nothing is stored is still benign', async () => {
    const d = tmp()
    const api = createFakeThrone(sessions(2))
    api.script.push((req) =>
      req.url.pathname.endsWith('/sess-0002') ? jsonResponse({ error: { code: 'NOT_FOUND' } }, 404) : undefined,
    )
    const { result } = await sync(d, api)
    expect(result).toMatchObject({ ok: true, fetched: 1 })
    expect(result.errors).toEqual([{ id: 'sess-0002', code: 'not_found' }])
    expect(loadRawIndex(d)!.syncedAt).not.toBeNull()
  })

  it('once the list stops naming it, the session is marked missing as usual', async () => {
    const d = tmp()
    const a = makeSession(1)
    const api = createFakeThrone([a, makeSession(2)])
    await sync(d, api)
    api.sessions = [makeSession(2)]
    const { result } = await sync(d, api)
    expect(result).toMatchObject({ ok: true, missing: 1 })
    expect(missingIds(d)).toEqual([a.id])
  })
})

describe('gate2-12: a run removes no file it did not create', () => {
  it('gate2-12: an old, unrelated .tmp dotfile in the data directory survives a sync', async () => {
    const d = tmp()
    const notes = join(d, '.notes.0123456789ab.tmp')
    writeFileSync(notes, 'user notes')
    const old = new Date(Date.now() - 3_600_000)
    utimesSync(notes, old, old)
    const { result } = await sync(d, createFakeThrone(sessions(1)))
    expect(result.ok).toBe(true)
    expect(readFileSync(notes, 'utf8')).toBe('user notes')
  })
})

describe('gate2-21: an entry without a stored version does not hold up an empty account', () => {
  it('gate2-21: an empty list against a store that holds only a phantom is a full sync', async () => {
    const d = tmp()
    mkdirSync(join(d, 'raw'), { recursive: true })
    writeFileSync(
      indexPath(d),
      JSON.stringify({ schemaVersion: 1, userId: TEST_USER, syncedAt: null, sessions: { ghost: { summary: {}, versions: [] } } }),
    )
    const api = createFakeThrone([])
    const first = await sync(d, api)
    expect(first.result).toMatchObject({ ok: true, warnings: [] })
    const second = await sync(d, api)
    expect(second.result).toMatchObject({ ok: true, warnings: [], missing: 0 })
    expect(loadRawIndex(d)!.syncedAt).not.toBeNull()
    expect(loadCurrentSessions(d)).toEqual({ sessions: [], problems: [] })
  })

  it('the empty-list guard still protects a store that holds real sessions', async () => {
    const d = tmp()
    const api = createFakeThrone(sessions(2))
    await sync(d, api)
    const before = deriveView(d)
    api.sessions = []
    const { result } = await sync(d, api)
    expect(result).toMatchObject({ ok: false, warnings: [EMPTY_LIST_WARNING], missing: 0 })
    expect(deriveView(d)).toBe(before)
  })
})
