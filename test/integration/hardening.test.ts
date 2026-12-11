/**
 * Hardening of the sync path, end to end through the CLI against the mock Throne server:
 * a real token never goes to a test origin, the data directory may not sit inside the
 * repository, a corrupt settings file is never overwritten, a token inside a 2xx body is
 * rejected before it reaches disk, server free text never reaches the terminal, and an
 * empty OTM_REQUEST_INTERVAL_MS never disables pacing.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { RawIndex } from '../../src/contracts/settings.ts'
import { startMockThroneServer } from '../../src/synth/index.ts'
import {
  REPO_ROOT,
  TEST_TOKEN,
  baseEnv,
  filesContaining,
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

/** A token shaped like a real one (not thr_pat_test_). Built at run time so no scanner sees a literal. */
const REAL_SHAPED = ['thr', 'pat', 'Zq7HardeningRealShape0042'].join('_')

describe('sync hardening', () => {
  it('refuses a real-shaped token with a loopback THRONE_API_BASE before any request', async () => {
    const mock = await mockWith({ sessions: smallAccount(1), token: REAL_SHAPED })
    const parent = scratch('realtoken')
    const dir = join(parent, 'never-created')
    const run = await runCli(['sync'], baseEnv(dir, mock.url, { THRONE_TOKEN: REAL_SHAPED }))
    expect(run.code).not.toBe(0)
    expect(run.stderr).toMatch(/^error: /m)
    expect(mock.requestCount()).toBe(0)
    expect(existsSync(dir)).toBe(false)
    expect(run.stdout + run.stderr).not.toContain(REAL_SHAPED)
    expect(run.stdout + run.stderr).not.toContain('HardeningRealShape')
  })

  it('refuses an OTM_DATA_DIR inside the repository before any request', async () => {
    const mock = await mockWith({ sessions: smallAccount(1), token: TEST_TOKEN })
    const inside = join(REPO_ROOT, 'otm-hardening-test-data-dir')
    // If the refusal is missing, the run would create this directory: never leave it behind.
    cleanups.push(() => removeDir(inside))
    const run = await runCli(['sync'], baseEnv(inside, mock.url))
    expect(run.code).not.toBe(0)
    expect(run.stderr).toMatch(/^error: /m)
    expect(mock.requestCount()).toBe(0)
    expect(existsSync(inside)).toBe(false)
  })

  it('does not overwrite a corrupt settings.json with "settings key value"', async () => {
    const dir = scratch('corrupt-settings')
    const path = join(dir, 'settings.json')
    const corrupt = '{"timezone": "UTC", "bodyMassKg": 7'
    writeFileSync(path, corrupt)
    const run = await runCli(['settings', 'timezone', 'Europe/Berlin'], { OTM_DATA_DIR: dir })
    expect(run.code).not.toBe(0)
    expect(run.stderr).toMatch(/^error: /m)
    expect(readFileSync(path, 'utf8')).toBe(corrupt)
  })

  it('rejects a 2xx session body that carries a token; nothing containing it lands on disk', async () => {
    const sessions = smallAccount(1)
    const poisoned = sessions[2]!.id
    const mock = await mockWith({ sessions, token: TEST_TOKEN, faults: { tokenInBody: [poisoned] } })
    const dir = scratch('token-body')
    const run = await runCli(['sync'], baseEnv(dir, mock.url))
    expect(run.code).not.toBe(0)
    expect(run.stdout + run.stderr).not.toContain(TEST_TOKEN)
    expect(run.stdout + run.stderr).not.toContain(poisoned)
    expect(filesContaining(dir, TEST_TOKEN)).toEqual([])
    expect(filesContaining(dir, 'Integration_9f3c2a71bd')).toEqual([])
    const index = readJson<RawIndex>(join(dir, 'raw', 'index.json'))
    expect(index.sessions[poisoned]?.versions ?? []).toHaveLength(0)
    // Every other session is stored normally.
    const stored = Object.values(index.sessions).filter((e) => e.versions.length > 0)
    expect(stored).toHaveLength(sessions.length - 1)
  })

  it.each([
    { label: 'JSON', textErrors: false },
    { label: 'text/plain', textErrors: true },
  ])('server error free text ($label) never reaches stdout or stderr (real process)', async ({ textErrors }) => {
    const sessions = smallAccount(1)
    const mock = await mockWith({
      sessions,
      token: TEST_TOKEN,
      faults: { echoAuthInErrors: true, textErrors, serverErrorOnce: true, badRequestIds: [sessions[1]!.id] },
    })
    const dir = scratch('freetext')
    const run = await runBin(['sync'], baseEnv(dir, mock.url))
    const all = run.stdout + '\n' + run.stderr
    expect(run.code).not.toBe(0)
    // The mock's own wording; none of it may be relayed.
    for (const text of ['Session id rejected', 'Injected one-off', 'request had Authorization', 'upstream error', 'Bearer']) {
      expect(all, text).not.toContain(text)
    }
    expect(all).not.toContain(TEST_TOKEN)
    expect(all).not.toContain(sessions[1]!.id)
  }, 30_000)
})

describe('request pacing (sync-sec-14)', () => {
  async function gaps(interval: string | undefined): Promise<number[]> {
    const sessions = smallAccount(1).slice(0, 1)
    const mock = await mockWith({ sessions, token: TEST_TOKEN })
    const dir = scratch('pacing')
    const env = baseEnv(dir, mock.url)
    if (interval === undefined) delete env['OTM_REQUEST_INTERVAL_MS']
    else env['OTM_REQUEST_INTERVAL_MS'] = interval
    const run = await runCli(['sync'], env)
    expect(run.code).toBe(0)
    const at = mock.requests().map((r) => r.at)
    expect(at).toHaveLength(3) // /me, one list page, one detail
    return at.slice(1).map((t, i) => t - at[i]!)
  }

  it.each(['', '   '])('an empty or blank value (%j) keeps the default one second pacing', async (raw) => {
    for (const g of await gaps(raw)) expect(g).toBeGreaterThanOrEqual(900)
  }, 15_000)

  it('an explicit 0 is honoured for a loopback test origin', async () => {
    for (const g of await gaps('0')) expect(g).toBeLessThan(900)
  }, 15_000)
})
