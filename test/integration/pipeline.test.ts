/**
 * Whole pipeline against the mock Throne server: sync -> raw store -> derive -> probe ->
 * status, then incremental behaviour (no refetch, one late update, one new version).
 */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { DerivedDataset } from '../../src/contracts/derived.ts'
import type { RawIndex } from '../../src/contracts/settings.ts'
import type { ThroneSession } from '../../src/contracts/throne.ts'
import { startMockThroneServer } from '../../src/synth/index.ts'
import type { MockServerHandle } from '../../src/synth/index.ts'
import {
  MOCK_USER_ID,
  TEST_TOKEN,
  baseEnv,
  filesContaining,
  readJson,
  removeDir,
  runCli,
  smallAccount,
  tempDir,
} from './helpers.ts'
import type { Env } from './helpers.ts'

describe('sync -> derive -> probe -> status', () => {
  let sessions: ThroneSession[]
  let mock: MockServerHandle
  let dir: string
  let env: Env

  beforeAll(async () => {
    sessions = smallAccount()
    mock = await startMockThroneServer({ sessions, token: TEST_TOKEN })
    dir = tempDir('pipeline')
    env = baseEnv(dir, mock.url)
  })

  afterAll(async () => {
    await mock.close()
    removeDir(dir)
  })

  it('first sync stores every session and derives the dataset', async () => {
    const run = await runCli(['sync'], env)
    expect(run.stderr).not.toContain('error:')
    expect(run.code).toBe(0)
    expect(run.stdout).toContain(`listed ${sessions.length}, fetched ${sessions.length}`)

    const index = readJson<RawIndex>(join(dir, 'raw', 'index.json'))
    expect(index.userId).toBe(MOCK_USER_ID)
    expect(Object.keys(index.sessions)).toHaveLength(sessions.length)
    expect(index.syncedAt).toBe('2026-12-09T12:00:00.000Z')

    const derived = readJson<DerivedDataset>(join(dir, 'derived', 'derived.json'))
    expect(derived.schemaVersion).toBe(1)
    expect(derived.sessions).toHaveLength(sessions.length)
    expect(derived.demo).toBe(true) // the mock's user id is the demo user
    expect(derived.generatedAt).toBe('2026-12-09T12:00:00.000Z')
    expect(derived.days.length).toBeGreaterThanOrEqual(8)
  })

  it('probe reports aggregates only: no ids, no user id, no token, no raw values', async () => {
    const run = await runCli(['probe'], env)
    expect(run.code).toBe(0)
    const report = run.stdout
    expect(report).toContain('# OpenToiletemetry field-coverage probe')
    expect(report).toContain(`Sessions analysed: ${sessions.length}`)
    expect(readFileSync(join(dir, 'probe-report.md'), 'utf8')).toBe(report.replace(/\n$/, ''))

    expect(report).not.toContain(TEST_TOKEN)
    expect(report).not.toContain(MOCK_USER_ID)
    for (const s of sessions) expect(report, `session id ${s.id}`).not.toContain(s.id)

    // Raw values at full precision: every distinctive value (long numbers, decimals with
    // two or more places, hex colours) must be absent.
    const distinctive = new Set(
      sessions
        .flatMap((s) => s.metrics ?? [])
        .map((m) => m.value)
        .filter((v) => /^\d{6,}$/.test(v) || /^\d+\.\d{2,}$/.test(v) || /^#[0-9a-f]{6}$/i.test(v)),
    )
    expect(distinctive.size).toBeGreaterThan(20)
    const leaked = [...distinctive].filter((v) => report.includes(v))
    expect(leaked).toEqual([])
  })

  it('status shows counts and settings without secrets', async () => {
    const run = await runCli(['status'], { ...env, OTEL_EXPORTER_OTLP_HEADERS: 'x-api-key=supersecretvalue42' })
    expect(run.code).toBe(0)
    expect(run.stdout).toContain(
      `Sessions: ${sessions.length} current, 0 quarantined, 0 no longer upstream (${sessions.length} in the index)`,
    )
    expect(run.stdout).toContain('Token-bearing blobs: 0')
    expect(run.stdout).toContain(`Versions: ${sessions.length}`)
    expect(run.stdout).toContain('Last full sync: 2026-12-09T12:00:00.000Z')
    expect(run.stdout).toContain('Timezone: UTC')
    expect(run.stdout).toContain('API token: THRONE_TOKEN is set (value hidden)')
    expect(run.stdout).toContain('OTLP headers: 1 from OTEL_EXPORTER_OTLP_HEADERS (x-api-key; values hidden)')
    expect(run.stdout).not.toContain('supersecretvalue42')
    expect(run.stdout).not.toContain(TEST_TOKEN)
  })

  it('a second sync fetches no details', async () => {
    const before = mock.requestCount()
    const run = await runCli(['sync'], env)
    expect(run.code).toBe(0)
    expect(run.stdout).toContain(`listed ${sessions.length}, fetched 0, unchanged ${sessions.length}, new versions 0`)
    // /me plus one list page; no detail requests.
    expect(mock.requestCount() - before).toBe(2)
  })

  it('a late upstream change yields exactly one new version and a lateUpdate flag', async () => {
    const target = sessions[Math.floor(sessions.length / 2)]!
    const derivedBefore = readJson<DerivedDataset>(join(dir, 'derived', 'derived.json'))
    expect(derivedBefore.sessions.find((s) => s.id === target.id)?.lateUpdate).toBe(false)

    // Throne recomputes a score three hours after the session was created.
    const updated = new Date(Date.parse(target.created) + 3 * 3_600_000).toISOString().replace('.000Z', 'Z')
    mock.updateSession(target.id, {
      updated,
      ...(target.scores ? { scores: { ...target.scores, hydrationScore: 3 } } : {}),
    })

    const run = await runCli(['sync'], env)
    expect(run.code).toBe(0)
    expect(run.stdout).toContain('fetched 1,')
    expect(run.stdout).toContain('new versions 1,')

    const index = readJson<RawIndex>(join(dir, 'raw', 'index.json'))
    expect(index.sessions[target.id]?.versions).toHaveLength(2)
    const versionCount = Object.values(index.sessions).reduce((n, e) => n + e.versions.length, 0)
    expect(versionCount).toBe(sessions.length + 1)

    const derived = readJson<DerivedDataset>(join(dir, 'derived', 'derived.json'))
    const late = derived.sessions.filter((s) => s.lateUpdate)
    expect(late.map((s) => s.id)).toEqual([target.id])
    expect(Date.parse(late[0]?.updated ?? '')).toBe(Date.parse(updated))
  })

  it('never writes the token anywhere under the data directory', () => {
    expect(existsSync(join(dir, 'raw', 'index.json'))).toBe(true)
    expect(filesContaining(dir, TEST_TOKEN)).toEqual([])
    expect(filesContaining(dir, 'thr_pat_')).toEqual([])
  })
})
