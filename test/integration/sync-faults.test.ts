/**
 * Sync under hostile or broken conditions: rate limits, server errors, a rejected token,
 * a held lock, a different account, an aborted run, a non-loopback API base, and a server
 * that echoes the token back in its error bodies.
 */
import { existsSync, readFileSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { DerivedDataset } from '../../src/contracts/derived.ts'
import type { RawIndex } from '../../src/contracts/settings.ts'
import { startMockThroneServer } from '../../src/synth/index.ts'
import {
  TEST_TOKEN,
  baseEnv,
  filesContaining,
  listFiles,
  readJson,
  removeDir,
  runBin,
  runCli,
  smallAccount,
  tempDir,
} from './helpers.ts'

const cleanups: Array<() => Promise<void> | void> = []
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()!()
  vi.restoreAllMocks()
})

async function mockWith(opts: Parameters<typeof startMockThroneServer>[0]) {
  const mock = await startMockThroneServer(opts)
  cleanups.push(() => mock.close())
  return mock
}

function scratch(label: string): string {
  const dir = tempDir(label)
  cleanups.push(() => removeDir(dir))
  return dir
}

/** A lock in the current format (src/contracts/settings.ts, COMMIT PROTOCOL 1). */
function lockRecord(pid: number, nonce: string, startedAt: string): string {
  return JSON.stringify({ pid, nonce, startedAt }) + '\n'
}
const NONCE_FOREIGN = 'f00dfeedf00dfeedf00dfeedf00dfeed'

describe('sync faults', () => {
  it('completes through 429 with Retry-After and a one-off 500', async () => {
    const sessions = smallAccount(3)
    const mock = await mockWith({
      sessions,
      token: TEST_TOKEN,
      faults: { rateLimitEvery: 12, retryAfterS: 1, serverErrorOnce: true },
    })
    const dir = scratch('faults')
    const run = await runCli(['sync'], baseEnv(dir, mock.url))
    expect(run.code).toBe(0)
    expect(run.stderr).toMatch(/rate limited \(429\), waiting 1 s/)
    expect(run.stderr).toMatch(/HTTP 500, retrying/)
    expect(run.stdout).toContain(`Sync complete: listed ${sessions.length}, fetched ${sessions.length}`)
    const derived = readJson<DerivedDataset>(join(dir, 'derived', 'derived.json'))
    expect(derived.sessions).toHaveLength(sessions.length)
  }, 30_000)

  it('exits 2 with the Settings > API access hint when the token is rejected (real process)', async () => {
    const mock = await mockWith({ sessions: smallAccount(1), token: TEST_TOKEN })
    const dir = scratch('auth')
    const wrong = 'thr_pat_test_WrongToken_77aa'
    const run = await runBin(['sync'], baseEnv(dir, mock.url, { THRONE_TOKEN: wrong }))
    expect(run.code).toBe(2)
    expect(run.stderr).toContain('Settings > API access')
    expect(run.stderr.trim().split('\n').filter((l) => l.startsWith('error:'))).toHaveLength(1)
    expect(run.stdout + run.stderr).not.toContain(wrong)
    expect(existsSync(join(dir, 'derived', 'derived.json'))).toBe(false)
  })

  it('exits 3 when another live sync holds the lock', async () => {
    const mock = await mockWith({ sessions: smallAccount(1), token: TEST_TOKEN })
    // A different process that is certainly alive: our parent. Both lock formats.
    const other = process.ppid
    expect(other).not.toBe(process.pid)
    for (const content of [lockRecord(other, NONCE_FOREIGN, new Date().toISOString()), String(other)]) {
      const dir = scratch('locked')
      writeFileSync(join(dir, 'sync.lock'), content)
      const run = await runCli(['sync'], baseEnv(dir, mock.url))
      expect(run.code).toBe(3)
      expect(run.stderr).toMatch(new RegExp(`^error: Another sync \\(pid ${other}\\).*sync\\.lock`, 'm'))
      expect(readFileSync(join(dir, 'sync.lock'), 'utf8')).toBe(content)
    }
    expect(mock.requestCount()).toBe(0)
  })

  it('reclaims a dead run\'s lock that carries our own pid (another nonce, old file or old start time)', async () => {
    const mock = await mockWith({ sessions: smallAccount(1), token: TEST_TOKEN })
    const beforeUs = new Date(Date.now() - process.uptime() * 1000 - 3_600_000)
    const cases: Array<{ label: string; content: string; aged: boolean }> = [
      // Another nonce, file older than this process.
      { label: 'aged-record', content: lockRecord(process.pid, NONCE_FOREIGN, beforeUs.toISOString()), aged: true },
      // Another nonce, fresh file, but a start time before this process existed.
      { label: 'old-start', content: lockRecord(process.pid, NONCE_FOREIGN, beforeUs.toISOString()), aged: false },
      // The bare-pid format from older builds, file older than this process.
      { label: 'aged-bare', content: String(process.pid), aged: true },
    ]
    for (const c of cases) {
      const dir = scratch('own-pid-' + c.label)
      const lock = join(dir, 'sync.lock')
      writeFileSync(lock, c.content)
      if (c.aged) utimesSync(lock, beforeUs, beforeUs)
      const run = await runCli(['sync'], baseEnv(dir, mock.url))
      expect({ label: c.label, code: run.code, stderr: run.stderr }).toMatchObject({ label: c.label, code: 0 })
      expect(existsSync(lock)).toBe(false)
    }
  })

  it('exits 4 when the data directory belongs to another account', async () => {
    const mock = await mockWith({ sessions: smallAccount(1), token: TEST_TOKEN })
    const dir = scratch('account')
    expect((await runCli(['sync'], baseEnv(dir, mock.url))).code).toBe(0)
    const indexPath = join(dir, 'raw', 'index.json')
    const index = readJson<RawIndex>(indexPath)
    writeFileSync(indexPath, JSON.stringify({ ...index, userId: 'someone-else' }))
    const run = await runCli(['sync'], baseEnv(dir, mock.url))
    expect(run.code).toBe(4)
    expect(run.stderr).toContain('different Throne account')
    expect(run.stderr).toContain('OTM_DATA_DIR')
  })

  it('an aborted sync still derives what was stored and exits 1', async () => {
    const sessions = smallAccount(2)
    // After five good details every detail is rate limited with Retry-After: 0, so the
    // client gives up quickly and the run stops after three consecutive transient failures.
    const mock = await mockWith({ sessions, token: TEST_TOKEN, faults: { rateLimitDetailsAfter: 5, retryAfterS: 0 } })
    const dir = scratch('aborted')
    const run = await runCli(['sync'], baseEnv(dir, mock.url))
    expect(run.code).toBe(1)
    expect(run.stdout).toContain('Sync INCOMPLETE')
    expect(run.stderr).toContain('run "opentoiletemetry sync" again later')
    expect(run.stderr).toMatch(/^errors by code: rate_limited \d+$/m)
    const derived = readJson<DerivedDataset>(join(dir, 'derived', 'derived.json'))
    expect(derived.sessions).toHaveLength(5)
    expect(readJson<RawIndex>(join(dir, 'raw', 'index.json')).syncedAt).toBeNull()
  })

  it('a token revoked mid-run (fatal) still derives what was committed, then exits 2', async () => {
    const sessions = smallAccount(2)
    // /me, one list page, five details, then every request is 401.
    const mock = await mockWith({ sessions, token: TEST_TOKEN, faults: { revokeTokenAfter: 7 } })
    const dir = scratch('revoked')
    const run = await runCli(['sync'], baseEnv(dir, mock.url))
    expect(run.code).toBe(2)
    expect(run.stderr.split('\n').filter((l) => l.startsWith('error:'))).toHaveLength(1)
    expect(run.stderr).toContain('Settings > API access')
    const derived = readJson<DerivedDataset>(join(dir, 'derived', 'derived.json'))
    expect(derived.sessions).toHaveLength(5)
    expect(readJson<RawIndex>(join(dir, 'raw', 'index.json')).syncedAt).toBeNull()
  })

  it('a fatal failure before anything is committed derives nothing', async () => {
    const mock = await mockWith({ sessions: smallAccount(1), token: TEST_TOKEN, faults: { revokeTokenAfter: 1 } })
    const dir = scratch('revoked-early')
    const run = await runCli(['sync'], baseEnv(dir, mock.url))
    expect(run.code).toBe(2)
    expect(existsSync(join(dir, 'derived', 'derived.json'))).toBe(false)
  })

  it('exits 0 when the only per-session failures are sessions gone upstream (not_found)', async () => {
    const sessions = smallAccount(1)
    const mock = await mockWith({ sessions, token: TEST_TOKEN, faults: { notFoundIds: [sessions[0]!.id] } })
    const dir = scratch('notfound')
    const run = await runCli(['sync'], baseEnv(dir, mock.url))
    expect(run.code).toBe(0)
    expect(run.stdout).toContain('Sync complete')
    expect(run.stderr).toMatch(/^errors by code: not_found 1$/m)
    expect(run.stderr).not.toContain(sessions[0]!.id)
  })

  it.each([
    'http://192.0.2.10',
    'https://api.thronescience.com.evil.test',
    'http://127.0.0.1.nip.io:8080',
    'http://localhost@192.0.2.10',
    'https://evil.test/personal/v1',
  ])('refuses THRONE_API_BASE=%s before any request', async (base) => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
    const parent = scratch('base')
    const dir = join(parent, 'never-created')
    const run = await runCli(['sync'], baseEnv(dir, base))
    expect(run.code).toBe(1)
    expect(run.stderr).toMatch(/^error: (Refusing to send the token|The API base must not contain credentials)/)
    expect(fetchSpy).not.toHaveBeenCalled()
    expect(existsSync(dir)).toBe(false)
  })

  it('the token reaches no output line and no file, even when the server echoes it (real process)', async () => {
    const sessions = smallAccount(2)
    // Two details are rejected with 400 and the first request gets a 500; every error
    // body repeats the Authorization header (the token).
    const mock = await mockWith({
      sessions,
      token: TEST_TOKEN,
      faults: { echoAuthInErrors: true, serverErrorOnce: true, badRequestIds: [sessions[1]!.id, sessions[3]!.id] },
    })
    const dir = scratch('leak')
    const env = baseEnv(dir, mock.url)

    const runs = [
      await runBin(['sync'], env),
      await runBin(['status'], env),
      await runBin(['probe'], env),
      await runBin(['settings'], env),
    ]
    // Two permanent per-session failures: stored and derived, but not a success.
    expect(runs[0]!.code).toBe(1)
    expect(runs[0]!.stdout).toContain('Sync INCOMPLETE')
    expect(runs[0]!.stderr).toMatch(/^errors by code: [a-z_]+ 2$/m)
    for (const r of runs) {
      for (const line of (r.stdout + '\n' + r.stderr).split('\n')) {
        expect(line).not.toContain(TEST_TOKEN)
        expect(line).not.toContain('Integration_9f3c2a71bd')
        expect(line).not.toContain(sessions[1]!.id)
        expect(line).not.toContain(sessions[3]!.id)
      }
    }
    expect(existsSync(join(dir, 'derived', 'derived.json'))).toBe(true)
    expect(listFiles(dir).length).toBeGreaterThan(sessions.length)
    expect(filesContaining(dir, TEST_TOKEN)).toEqual([])
    expect(filesContaining(dir, 'Integration_9f3c2a71bd')).toEqual([])
  }, 30_000)
})
