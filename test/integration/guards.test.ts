/**
 * Guards that keep the store and the user's choices from disappearing quietly:
 *  - a settings.json that cannot be used is reported loudly by every command that reads
 *    it (otherwise excluded sessions silently come back into derived data);
 *  - an empty session list never marks a non-empty store as removed, and a list that
 *    loses more than half of a larger store is reported with counts.
 * Synthetic data only, against the mock Throne server on loopback.
 */
import { existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { DerivedDataset } from '../../src/contracts/derived.ts'
import type { RawIndex } from '../../src/contracts/settings.ts'
import { startMockThroneServer } from '../../src/synth/index.ts'
import { TEST_TOKEN, baseEnv, readJson, removeDir, runCli, smallAccount, tempDir } from './helpers.ts'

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

const UNREADABLE = /^warning: settings\.json exists but is not a valid JSON object/m

describe('a corrupt settings.json is loud', () => {
  it.each([
    ['derive', ['derive']],
    ['status', ['status']],
    ['settings (show)', ['settings']],
    ['settings (set)', ['settings', 'timezone', 'Europe/Berlin']],
    ['exclude', ['exclude', 'SE-synthetic-0001']],
    ['serve', ['serve', '--port', '0']],
    ['otlp', ['otlp']],
    ['context', ['context', 'whoop']],
  ])('%s prints the problem as a warning on stderr', async (_label, argv) => {
    const dir = scratch('loud-settings')
    writeFileSync(join(dir, 'settings.json'), '{"timezone": "UTC", "excludedSessionIds": ["SE-x"')
    const run = await runCli(argv, { OTM_DATA_DIR: dir })
    expect(run.stderr).toMatch(UNREADABLE)
    expect(run.stdout).not.toMatch(/warning:/)
  })

  it('an invalid field is named (never its value) and the valid ones still apply', async () => {
    const dir = scratch('loud-field')
    writeFileSync(join(dir, 'settings.json'), JSON.stringify({ timezone: 'Not/AZone', bodyMassKg: 70 }))
    const run = await runCli(['status'], { OTM_DATA_DIR: dir })
    expect(run.code).toBe(0)
    expect(run.stderr).toMatch(/^warning: settings\.json has invalid value\(s\) for: timezone\./m)
    expect(run.stderr).not.toContain('Not/AZone')
  })

  it('sync warns too, because it derives with these settings', async () => {
    const mock = await mockWith({ sessions: smallAccount(1), token: TEST_TOKEN })
    const dir = scratch('loud-sync')
    writeFileSync(join(dir, 'settings.json'), 'not json')
    const run = await runCli(['sync'], baseEnv(dir, mock.url))
    // No settings.exclusions.json either, so the exclusions are unknown: the sessions are
    // stored, but nothing is derived from that state and the run exits non-zero.
    expect(run.code).toBe(1)
    expect(run.stderr).toMatch(UNREADABLE)
    expect(run.stderr).toMatch(/^error: Refusing to derive .*Fix settings\.json, or delete it/m)
    expect(existsSync(join(dir, 'derived', 'derived.json'))).toBe(false)
  })

  it('a healthy or absent settings.json prints no warning', async () => {
    const dir = scratch('quiet-settings')
    expect((await runCli(['status'], { OTM_DATA_DIR: dir })).stderr).toBe('')
    writeFileSync(join(dir, 'settings.json'), JSON.stringify({ timezone: 'Europe/Berlin' }))
    expect((await runCli(['status'], { OTM_DATA_DIR: dir })).stderr).toBe('')
  })
})

describe('empty and shrinking lists (sync-sec-06)', () => {
  it('an empty list against a non-empty store marks nothing removed, warns and exits 1', async () => {
    const sessions = smallAccount(2)
    const mock = await mockWith({ sessions, token: TEST_TOKEN })
    const dir = scratch('empty-list')
    expect((await runCli(['sync'], baseEnv(dir, mock.url))).code).toBe(0)
    const syncedAt = readJson<RawIndex>(join(dir, 'raw', 'index.json')).syncedAt

    mock.removeSessions()
    const run = await runCli(['sync'], baseEnv(dir, mock.url), () => new Date('2026-12-10T12:00:00Z'))
    expect(run.code).toBe(1)
    expect(run.stderr).toMatch(/^warning: the API returned no sessions; nothing was marked as removed$/m)
    expect(run.stderr).toMatch(/^error: sync was not fully successful/m)
    expect(run.stdout).toContain('Sync INCOMPLETE: listed 0, fetched 0, unchanged 0, new versions 0, missing 0')

    const index = readJson<RawIndex>(join(dir, 'raw', 'index.json'))
    expect(Object.values(index.sessions).filter((e) => e.missingSince !== undefined)).toEqual([])
    expect(index.syncedAt).toBe(syncedAt)
    expect(readJson<DerivedDataset>(join(dir, 'derived', 'derived.json')).sessions).toHaveLength(sessions.length)
    expect((await runCli(['status'], { OTM_DATA_DIR: dir })).stdout).toContain(
      `Sessions: ${sessions.length} current, 0 quarantined, 0 no longer upstream`,
    )
  })

  it('a list that loses more than half of over 20 stored sessions marks them and warns with counts', async () => {
    const sessions = smallAccount(6)
    expect(sessions.length).toBeGreaterThan(20)
    const mock = await mockWith({ sessions, token: TEST_TOKEN })
    const dir = scratch('shrink')
    expect((await runCli(['sync'], baseEnv(dir, mock.url))).code).toBe(0)

    const keep = 5
    const removed = sessions.length - keep
    mock.removeSessions(sessions.slice(keep).map((s) => s.id))
    const run = await runCli(['sync'], baseEnv(dir, mock.url))
    expect(run.code).toBe(0)
    expect(run.stdout).toContain(`Sync complete: listed ${keep}, fetched 0, unchanged ${keep}`)
    expect(run.stdout).toContain(`missing ${removed}`)
    expect(run.stderr).toContain(
      `warning: the API listed ${keep} sessions; ${removed} of the ${sessions.length} stored sessions are no longer listed`,
    )
    expect(readJson<DerivedDataset>(join(dir, 'derived', 'derived.json')).sessions).toHaveLength(keep)
  })
})
