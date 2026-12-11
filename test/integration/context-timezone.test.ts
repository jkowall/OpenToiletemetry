/**
 * "context openmeteo" hands the dataset's time zone to the connector (run option
 * `timezone`), so daily weather is cut on the same calendar days as the dataset. An
 * explicit `timezone` in the connector config wins. The connector module is replaced by
 * a spy here: no network.
 */
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { datasetTimezone } from '../../src/cli.ts'
import { DEFAULT_SETTINGS } from '../../src/contracts/settings.ts'
import { removeDir, runCli, tempDir } from './helpers.ts'

const runSpy = vi.hoisted(() =>
  vi.fn(async (_opts: Record<string, unknown>) => ({ source: 'openmeteo', points: 0, warnings: [] as string[] })),
)
vi.mock('../../src/context/openmeteo/index.ts', () => ({ run: runSpy, parseConfig: (raw: unknown) => raw }))

const root = tempDir('ctx-tz')
afterAll(() => removeDir(root))
beforeEach(() => runSpy.mockClear())

let n = 0
function dataDir(): string {
  const d = join(root, `d${n++}`)
  mkdirSync(d, { recursive: true })
  return d
}

function writeDerived(dir: string, timezone: string): void {
  mkdirSync(join(dir, 'derived'), { recursive: true })
  writeFileSync(join(dir, 'derived', 'derived.json'), JSON.stringify({ schemaVersion: 1, settings: { timezone } }))
}

describe('context openmeteo time zone', () => {
  it('passes the derived dataset time zone', async () => {
    const dir = dataDir()
    writeFileSync(join(dir, 'settings.json'), JSON.stringify({ timezone: 'Europe/Berlin' }))
    writeDerived(dir, 'America/New_York')
    const run = await runCli(['context', 'openmeteo'], { OTM_DATA_DIR: dir })
    expect(run.code).toBe(0)
    expect(runSpy).toHaveBeenCalledTimes(1)
    // The connector gets the data directory's checked real path (the sync write gate).
    expect(runSpy.mock.calls[0]![0]).toMatchObject({ dataDir: realpathSync(dir), timezone: 'America/New_York' })
  })

  it('falls back to settings.json before anything is derived', async () => {
    const dir = dataDir()
    writeFileSync(join(dir, 'settings.json'), JSON.stringify({ timezone: 'Europe/Berlin' }))
    await runCli(['context', 'openmeteo'], { OTM_DATA_DIR: dir })
    expect(runSpy.mock.calls[0]![0]).toMatchObject({ timezone: 'Europe/Berlin' })
  })

  it('an explicit timezone in the connector config wins (no run option is passed)', async () => {
    const dir = dataDir()
    writeDerived(dir, 'America/New_York')
    const set = await runCli(
      ['context', 'openmeteo', '--set', 'latitude=1', '--set', 'longitude=1', '--set', 'startDate=2026-01-01', '--set', 'timezone=Asia/Tokyo'],
      { OTM_DATA_DIR: dir },
    )
    expect(set.code).toBe(0)
    await runCli(['context', 'openmeteo'], { OTM_DATA_DIR: dir })
    expect(runSpy.mock.calls[0]![0]).not.toHaveProperty('timezone')
  })

  it('context --set refuses an unknown time zone name', async () => {
    const dir = dataDir()
    const run = await runCli(
      ['context', 'openmeteo', '--set', 'latitude=1', '--set', 'longitude=1', '--set', 'startDate=2026-01-01', '--set', 'timezone=Mars/Olympus'],
      { OTM_DATA_DIR: dir },
    )
    expect(run.code).toBe(1)
    expect(run.stderr).toContain('timezone must be an IANA time zone name')
  })

  it('datasetTimezone ignores an invalid derived zone and an unreadable derived.json', () => {
    const dir = dataDir()
    writeDerived(dir, 'Not/AZone')
    expect(datasetTimezone(dir, { ...DEFAULT_SETTINGS, timezone: 'Europe/Paris' })).toBe('Europe/Paris')
    writeFileSync(join(dir, 'derived', 'derived.json'), '{broken')
    expect(datasetTimezone(dir, { ...DEFAULT_SETTINGS, timezone: 'UTC' })).toBe('UTC')
  })
})
