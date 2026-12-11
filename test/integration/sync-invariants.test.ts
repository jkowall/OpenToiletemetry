/**
 * The sync layer's invariants, seen from the command line: what a person gets (exit
 * status, derived.json, files on disk) when the API or the data directory misbehaves.
 * The unit and property tests for the same invariants live in src/sync; this file checks
 * that the CLI on top of them keeps the promises end to end.
 *
 * The API is the in-process fake from src/sync/test-support.ts behind a stubbed global
 * fetch, because these cases need responses a well-behaved mock server never gives.
 * Synthetic data only; the token uses the thr_pat_test_ prefix.
 */
import { spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { describeProcess } from '../../src/sync/lock.ts'
import { forgetCredentials } from '../../src/sync/redact.ts'
import {
  TEST_BASE,
  TEST_TOKEN,
  TEST_USER,
  createFakeThrone,
  jsonResponse,
  makeSession,
  summaryOf,
} from '../../src/sync/test-support.ts'
import type { FakeThrone } from '../../src/sync/test-support.ts'
import { filesContaining, readJson, removeDir, runCli, tempDir } from './helpers.ts'
import type { Env } from './helpers.ts'

const cleanups: Array<() => void> = []
afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()!()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  forgetCredentials()
})

function scratch(label: string): string {
  const dir = tempDir(label)
  cleanups.push(() => removeDir(dir))
  return dir
}

function setup(sessions = [makeSession(1), makeSession(2)]): { dir: string; env: Env; api: FakeThrone } {
  const dir = scratch('inv')
  const api = createFakeThrone(sessions)
  vi.stubGlobal('fetch', api.fetch)
  const env: Env = {
    OTM_DATA_DIR: dir,
    THRONE_TOKEN: TEST_TOKEN,
    THRONE_API_BASE: TEST_BASE,
    OTM_REQUEST_INTERVAL_MS: '0',
  }
  return { dir, env, api }
}

function derivedIds(dir: string): string[] {
  const dataset = readJson<{ sessions: { id?: string; sessionId?: string }[] }>(join(dir, 'derived', 'derived.json'))
  return dataset.sessions.map((s) => s.id ?? s.sessionId ?? '?').sort()
}

const isList = (url: URL) => url.pathname === '/personal/v1/me/sessions'

function fakeCheckout(): string {
  const checkout = scratch('checkout')
  mkdirSync(join(checkout, '.git'))
  mkdirSync(join(checkout, 'x'))
  return checkout
}

describe('I1: no command writes into a checkout (gate2-01, gate2-02)', () => {
  it('gate2-01: sync with raw/ linked into a checkout fails and leaves the checkout empty', async () => {
    const { dir, env, api } = setup()
    const checkout = fakeCheckout()
    symlinkSync(join(checkout, 'x'), join(dir, 'raw'))
    const run = await runCli(['sync'], env)
    expect(run.code).not.toBe(0)
    expect(run.stderr).toMatch(/symbolic link/)
    expect(readdirSync(join(checkout, 'x'))).toEqual([])
    expect(api.requests).toHaveLength(0)
    expect(run.stdout + run.stderr).not.toContain(TEST_TOKEN)
  })

  it('gate2-01: the same for derived/ and context/, for sync and for derive', async () => {
    for (const managed of ['derived', 'context']) {
      const { dir, env } = setup()
      expect((await runCli(['sync'], env)).code).toBe(0)
      const checkout = fakeCheckout()
      const moved = join(dir, managed + '.moved')
      if (existsSync(join(dir, managed))) {
        // Move the real directory away and plant the link in its place.
        renameSync(join(dir, managed), moved)
      }
      symlinkSync(join(checkout, 'x'), join(dir, managed))
      for (const command of [['sync'], ['derive']]) {
        const run = await runCli(command, env)
        expect(run.code, managed + ' ' + command.join(' ')).not.toBe(0)
        expect(readdirSync(join(checkout, 'x')), managed + ' ' + command.join(' ')).toEqual([])
      }
    }
  })

  it('gate2-02: a data directory inside a checkout is refused by sync and by settings', async () => {
    const { env, api } = setup()
    const checkout = fakeCheckout()
    const inside = join(checkout, 'x', 'data')
    for (const command of [['sync'], ['settings', 'skin', 'cutaway'], ['exclude', 'sess-0001']]) {
      const run = await runCli(command, { ...env, OTM_DATA_DIR: inside })
      expect(run.code, command.join(' ')).not.toBe(0)
      expect(existsSync(inside), command.join(' ')).toBe(false)
    }
    expect(readdirSync(join(checkout, 'x'))).toEqual([])
    expect(api.requests).toHaveLength(0)
  })
})

describe('I3: a refused or failed sync leaves the dashboard data alone (gate2-03, gate2-07, gate2-08)', () => {
  it('gate2-03: an account refusal exits 4 and derived.json still holds every session', async () => {
    const { dir, env, api } = setup()
    expect((await runCli(['sync'], env)).code).toBe(0)
    expect(derivedIds(dir)).toEqual(['sess-0001', 'sess-0002'])
    const indexBefore = readFileSync(join(dir, 'raw', 'index.json'), 'utf8')
    const derivedBefore = readFileSync(join(dir, 'derived', 'derived.json'), 'utf8')
    const x = makeSession(9, { userId: 'user-OTHER-B' })
    api.sessions = [x]
    api.script.push((req) => {
      if (!isList(req.url)) return undefined
      const { userId: _u, ...row } = summaryOf(x)
      return jsonResponse({ sessions: [row], nextPageToken: '' })
    })
    const run = await runCli(['sync'], env)
    expect(run.code).toBe(4)
    expect(readFileSync(join(dir, 'raw', 'index.json'), 'utf8')).toBe(indexBefore)
    expect(readFileSync(join(dir, 'derived', 'derived.json'), 'utf8')).toBe(derivedBefore)
    expect(filesContaining(dir, 'user-OTHER-B')).toEqual([])
  })

  it('gate2-07: a list page that carries an error fails the run and marks nothing as removed', async () => {
    const { dir, env, api } = setup()
    expect((await runCli(['sync'], env)).code).toBe(0)
    const indexBefore = readFileSync(join(dir, 'raw', 'index.json'), 'utf8')
    api.script.push((req) =>
      isList(req.url) ? jsonResponse({ sessions: [summaryOf(makeSession(1))], nextPageToken: 'p1' }) : undefined,
    )
    api.script.push((req) => (isList(req.url) ? jsonResponse({ sessions: [], error: { code: 'x' } }) : undefined))
    const run = await runCli(['sync'], env)
    expect(run.code).toBe(1)
    expect(readFileSync(join(dir, 'raw', 'index.json'), 'utf8')).toBe(indexBefore)
    expect(derivedIds(dir)).toEqual(['sess-0001', 'sess-0002'])
  })

  it('gate2-08: a 404 for a stored session is an incomplete sync, not a success', async () => {
    const { dir, env, api } = setup()
    expect((await runCli(['sync'], env)).code).toBe(0)
    const syncedAt = readJson<{ syncedAt: string }>(join(dir, 'raw', 'index.json')).syncedAt
    api.sessions = [{ ...makeSession(1), updated: '2026-12-01T00:00:00.000Z' }, makeSession(2)]
    api.script.push((req) =>
      req.url.pathname.endsWith('/sess-0001') ? jsonResponse({ error: { code: 'NOT_FOUND' } }, 404) : undefined,
    )
    const run = await runCli(['sync'], env, () => new Date('2026-12-10T12:00:00Z'))
    expect(run.code).toBe(1)
    expect(run.stdout).toMatch(/Sync INCOMPLETE/)
    expect(run.stderr).toMatch(/answered 404 for their detail/)
    expect(readJson<{ syncedAt: string }>(join(dir, 'raw', 'index.json')).syncedAt).toBe(syncedAt)
    expect(derivedIds(dir)).toEqual(['sess-0001', 'sess-0002'])
    // The next run fetches it and is complete.
    const next = await runCli(['sync'], env, () => new Date('2026-12-11T12:00:00Z'))
    expect(next.code).toBe(0)
    expect(next.stdout).toMatch(/fetched 1, unchanged 1, new versions 1/)
  })

  it('gate2-21: an index entry without any version does not make every later sync fail', async () => {
    const { dir, env } = setup([])
    mkdirSync(join(dir, 'raw'), { recursive: true })
    writeFileSync(
      join(dir, 'raw', 'index.json'),
      JSON.stringify({ schemaVersion: 1, userId: TEST_USER, syncedAt: null, sessions: { ghost: { summary: {}, versions: [] } } }),
    )
    for (let i = 0; i < 2; i++) {
      const run = await runCli(['sync'], env)
      expect(run.code).toBe(0)
      expect(run.stdout).toMatch(/Sync complete/)
    }
    expect(derivedIds(dir)).toEqual([])
  })
})

describe('I2 and I4: nothing foreign or secret is stored or derived (gate2-04, gate2-05, gate2-06, gate2-18, gate2-24)', () => {
  it('gate2-04: a legacy foreign, token-bearing version leaves derive at once and is repaired by sync', async () => {
    const { dir, env } = setup()
    expect((await runCli(['sync'], env)).code).toBe(0)
    const sync = await import('../../src/sync/index.ts')
    const a = makeSession(1)
    const text = JSON.stringify({ ...a, userId: 'user-OTHER-B', note: 'thr_pat_test_LEGACYSECRET123' })
    const hash = sync.bodyHash(JSON.parse(text))
    writeFileSync(sync.blobPath(dir, hash), text)
    const index = readJson<{ sessions: Record<string, { versions: unknown[] }> }>(join(dir, 'raw', 'index.json'))
    index.sessions[a.id]!.versions.push({ hash, updated: a.updated, fetchedAt: '2026-11-01T00:00:00Z' })
    writeFileSync(join(dir, 'raw', 'index.json'), JSON.stringify(index))

    const derive = await runCli(['derive'], env)
    expect(derivedIds(dir)).toEqual(['sess-0002'])
    expect(derive.stdout + derive.stderr).not.toContain('LEGACYSECRET')
    expect(filesContaining(join(dir, 'derived'), 'LEGACYSECRET')).toEqual([])
    expect(filesContaining(join(dir, 'derived'), 'user-OTHER-B')).toEqual([])

    const run = await runCli(['sync'], env)
    expect(run.code).toBe(0)
    expect(run.stdout).toMatch(/fetched 1, unchanged 1, new versions 1/)
    expect(derivedIds(dir)).toEqual(['sess-0001', 'sess-0002'])
  })

  it('gate2-05, gate2-24: hidden tokens, a byte order mark and invalid UTF-8 never reach the disk', async () => {
    const good = JSON.stringify(makeSession(1))
    const escaped = TEST_TOKEN.replace('_', '\\u005f')
    const invalid = Buffer.from(good)
    invalid[invalid.indexOf('COMPLETE') + 3] = 0xff
    const bodies: [string, string | Buffer][] = [
      ['escaped token under a duplicate member', good.slice(0, -1) + ',"note":"' + escaped + '","note":"clean"}'],
      ['byte order mark', Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(good)])],
      ['invalid UTF-8', invalid],
    ]
    for (const [what, body] of bodies) {
      const { dir, env, api } = setup()
      const payload = typeof body === 'string' ? body : new Uint8Array(body)
      api.script.push((req) => (req.url.pathname.endsWith('/sess-0001') ? new Response(payload, { status: 200 }) : undefined))
      const run = await runCli(['sync'], env)
      expect(run.code, what).toBe(1)
      expect(run.stdout + run.stderr, what).not.toContain(TEST_TOKEN)
      expect(derivedIds(dir), what).toEqual(['sess-0002'])
      for (const needle of [TEST_TOKEN, escaped, 'thr_pat']) expect(filesContaining(dir, needle), what).toEqual([])
      const blobs = readdirSync(join(dir, 'raw', 'blobs'))
      expect(blobs, what).toHaveLength(1)
      expect(readFileSync(join(dir, 'raw', 'blobs', blobs[0]!), 'utf8'), what).toBe(JSON.stringify(makeSession(2)))
    }
  })

  it('gate2-18: a session whose detail names no account is not stored', async () => {
    const { dir, env, api } = setup()
    const { userId: _u, ...noOwner } = makeSession(1)
    api.detailText.set('sess-0001', JSON.stringify(noOwner))
    const run = await runCli(['sync'], env)
    expect(run.code).toBe(1)
    expect(derivedIds(dir)).toEqual(['sess-0002'])
    expect(readdirSync(join(dir, 'raw', 'blobs'))).toHaveLength(1)
  })

  it('gate2-06: the token cannot be saved as a setting, whatever it looks like', async () => {
    const dir = scratch('opaque')
    const opaque = 'OpaqueTok123'
    const env: Env = { OTM_DATA_DIR: dir, THRONE_TOKEN: opaque }
    const save = await runCli(['settings', 'skin', opaque], env)
    expect(save.code).toBe(1)
    expect(save.stdout + save.stderr).not.toContain(opaque)
    const status = await runCli(['status'], env)
    expect(status.stdout + status.stderr).not.toContain(opaque)
    expect(existsSync(dir) ? filesContaining(dir, opaque) : []).toEqual([])
  })
})

describe('I6: a broken settings.json never brings excluded sessions back (gate2-09)', () => {
  it('gate2-09: derive and sync keep the exclusion after settings.json is corrupted or removed', async () => {
    const { dir, env } = setup()
    expect((await runCli(['sync'], env)).code).toBe(0)
    expect((await runCli(['exclude', 'sess-0002'], env)).code).toBe(0)
    await runCli(['derive'], env)
    expect(derivedIds(dir)).toEqual(['sess-0001'])

    writeFileSync(join(dir, 'settings.json'), '{ not json')
    const derive = await runCli(['derive'], env)
    expect(derive.stderr).toMatch(/excluded at the last successful save stay excluded/)
    expect(derivedIds(dir)).toEqual(['sess-0001'])
    await runCli(['sync', '--force'], env)
    expect(derivedIds(dir)).toEqual(['sess-0001'])

    // The message says "fix the file or remove it". Removing it must be safe too.
    rmSync(join(dir, 'settings.json'))
    await runCli(['derive'], env)
    expect(derivedIds(dir)).toEqual(['sess-0001'])
  })

  it('gate2-09: when the list cannot be known at all, no excluded session reaches derived.json', async () => {
    const { dir, env } = setup()
    expect((await runCli(['sync'], env)).code).toBe(0)
    // Written by hand (never saved through the program), then broken.
    rmSync(join(dir, 'settings.exclusions.json'), { force: true })
    writeFileSync(join(dir, 'settings.json'), '{"excludedSessionIds":["sess-0002"]')
    const before = readFileSync(join(dir, 'derived', 'derived.json'), 'utf8')
    // Contract (round three): the existing derived.json is kept as it is, never replaced by
    // an empty or over-inclusive dataset, and the command exits non-zero with the repair.
    const derive = await runCli(['derive'], env)
    expect(derive.code).toBe(1)
    expect(derive.stderr).toMatch(/^error: Refusing to derive \(derived\.json was left as it was\)/m)
    expect(derive.stderr).toMatch(/Fix settings\.json, or delete it .*then run the command again/)
    expect(readFileSync(join(dir, 'derived', 'derived.json'), 'utf8')).toBe(before)
    // Nothing is published from that state either.
    expect((await runCli(['otlp'], env)).code).toBe(1)
    expect((await runCli(['serve', '--port', '0'], env)).stderr).toMatch(/Refusing to serve your data/)
  })
})

describe('I7: the lock recovers from what crashed processes leave behind (gate2-12, gate2-14, gate2-15)', () => {
  const deadPid = (): number => spawnSync(process.execPath, ['-e', '0']).pid!
  const record = (pid: number, nonce: string): string =>
    JSON.stringify({ pid, nonce, startedAt: '2026-01-01T00:00:00.000Z' }) + '\n'
  const nonce = (n: number): string => n.toString(16).padStart(32, '0')
  const old = new Date('2026-01-01T00:00:00Z')

  it('gate2-15: twenty reclaimers that died in a row do not need a manual cleanup', async () => {
    const { dir, env } = setup()
    const dead = deadPid()
    writeFileSync(join(dir, 'sync.lock'), record(dead, nonce(0)))
    for (let i = 0; i < 20; i++) writeFileSync(join(dir, '.sync.lock.reclaim.' + nonce(i)), record(dead, nonce(i + 1)))
    const run = await runCli(['sync'], env)
    expect(run.code).toBe(0)
    expect(readdirSync(dir).filter((n) => n.includes('sync.lock'))).toEqual([])
  })

  it.skipIf(describeProcess(process.pid) === null)(
    'gate2-14: an old lock whose pid now belongs to another live process does not block sync',
    async () => {
      const { dir, env } = setup()
      // The parent of this process is alive and certainly did not write this lock last January.
      writeFileSync(join(dir, 'sync.lock'), record(process.ppid, nonce(1)))
      utimesSync(join(dir, 'sync.lock'), old, old)
      const run = await runCli(['sync'], env)
      expect(run.code).toBe(0)
    },
  )

  it('gate2-12: files of the user that merely look like temp files survive a sync', async () => {
    const { dir, env } = setup()
    expect((await runCli(['sync'], env)).code).toBe(0)
    const mine = [join(dir, '.notes.0123456789ab.tmp'), join(dir, 'raw', '.notes.0123456789ab.tmp'), join(dir, '.sync.lock.notes.tmp')]
    for (const f of mine) {
      writeFileSync(f, 'user notes')
      utimesSync(f, old, old)
    }
    expect((await runCli(['sync', '--force'], env)).code).toBe(0)
    for (const f of mine) expect(readFileSync(f, 'utf8'), f).toBe('user notes')
  })
})
