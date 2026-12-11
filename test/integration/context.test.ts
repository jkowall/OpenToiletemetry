/**
 * "context": configuring connectors (validated, 0600, atomic, never a credential) and
 * running the one connector that needs no network (Apple Health from a local export),
 * then reading the result back the way "serve" does.
 */
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import { loadContextBundle } from '../../src/cli/context-bundle.ts'
import { filesContaining, listFiles, removeDir, runCli, tempDir } from './helpers.ts'

const root = tempDir('context')
const dataDir = join(root, 'data')
const env = { OTM_DATA_DIR: dataDir }
afterAll(() => removeDir(root))
afterEach(() => vi.restoreAllMocks())

const configOf = (source: string): Record<string, unknown> =>
  JSON.parse(readFileSync(join(dataDir, 'context', source, 'config.json'), 'utf8')) as Record<string, unknown>

describe('context --set', () => {
  it('writes a validated openmeteo config with mode 0600 and merges later changes', async () => {
    const run = await runCli(
      ['context', 'openmeteo', '--set', 'latitude=51.48', '--set', 'longitude=-0.01', '--set', 'startDate=2026-01-01'],
      env,
    )
    expect(run.code).toBe(0)
    expect(run.stdout).toContain('Run "opentoiletemetry context openmeteo" to fetch.')
    expect(configOf('openmeteo')).toEqual({ latitude: 51.48, longitude: -0.01, startDate: '2026-01-01' })
    expect(statSync(join(dataDir, 'context', 'openmeteo', 'config.json')).mode & 0o777).toBe(0o600)

    expect((await runCli(['context', 'openmeteo', '--set', 'endDate=2026-06-30'], env)).code).toBe(0)
    expect(configOf('openmeteo')).toMatchObject({ latitude: 51.48, endDate: '2026-06-30' })
  })

  it.each([
    [['latitude=91', 'longitude=0', 'startDate=2026-01-01'], 'latitude must be a number between -90 and 90'],
    [['latitude=1', 'longitude=1', 'startDate=2026-02-30'], 'startDate must be a date formatted YYYY-MM-DD'],
    [['latitude=1', 'longitude=1'], 'missing required key(s): startDate'],
    [['latitude=1', 'longitude=1', 'startDate=2026-03-01', 'endDate=2026-01-01'], 'endDate must not be before startDate'],
    [['altitude=3'], 'unknown key "altitude"'],
    [['latitude'], 'Expected key=value'],
  ])('rejects bad openmeteo input %j', async (pairs, message) => {
    const fresh = { OTM_DATA_DIR: join(root, `bad-${Math.random().toString(36).slice(2)}`) }
    const run = await runCli(['context', 'openmeteo', ...pairs.flatMap((p) => ['--set', p])], fresh)
    expect(run.code).toBe(1)
    expect(run.stderr).toContain(message)
    expect(existsSync(join(fresh.OTM_DATA_DIR, 'context', 'openmeteo', 'config.json'))).toBe(false)
  })

  it('never writes a credential to a whoop config, and never echoes it', async () => {
    const secret = 'whoop-secret-value-123456'
    const run = await runCli(['context', 'whoop', '--set', 'startDate=2026-01-01', '--set', `accessToken=${secret}`], env)
    expect(run.code).toBe(1)
    expect(run.stderr).toContain('WHOOP_ACCESS_TOKEN')
    expect(run.stderr).not.toContain(secret)
    expect(filesContaining(dataDir, secret)).toEqual([])

    expect((await runCli(['context', 'whoop', '--set', 'startDate=2026-01-01'], env)).code).toBe(0)
    expect(configOf('whoop')).toEqual({ startDate: '2026-01-01' })
  })

  it('running whoop without credentials fails with the env variable to set and makes no request', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
    const run = await runCli(['context', 'whoop'], env)
    expect(run.code).toBe(1)
    expect(run.stderr).toContain('WHOOP_ACCESS_TOKEN is not set')
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('rejects an unknown source', async () => {
    const run = await runCli(['context', 'fitbit'], env)
    expect(run.code).toBe(1)
    expect(run.stderr).toContain('Usage: opentoiletemetry context <openmeteo|applehealth|whoop>')
  })
})

describe('context applehealth <path>', () => {
  it('imports a local export offline and the result is served as a ContextBundle', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
    const xml = join(root, 'export.xml')
    const rec = (type: string, value: number, unit: string, at: string) =>
      `  <Record type="${type}" sourceName="Synthetic Phone" unit="${unit}" creationDate="${at}" startDate="${at}" endDate="${at}" value="${value}"/>\n`
    writeFileSync(
      xml,
      '<?xml version="1.0" encoding="UTF-8"?>\n<HealthData locale="en_US">\n' +
        ' <ExportDate value="2026-11-30 08:00:00 -0500"/>\n' +
        rec('HKQuantityTypeIdentifierStepCount', 4200, 'count', '2026-11-28 09:00:00 -0500') +
        rec('HKQuantityTypeIdentifierStepCount', 3100, 'count', '2026-11-29 10:00:00 -0500') +
        rec('HKQuantityTypeIdentifierDietaryWater', 500, 'mL', '2026-11-29 12:00:00 -0500') +
        '</HealthData>\n',
    )
    const run = await runCli(['context', 'applehealth', xml], env)
    expect(run.stderr).not.toContain('error:')
    expect(run.code).toBe(0)
    expect(run.stdout).toMatch(/^applehealth: \d+ points/m)
    expect(fetchSpy).not.toHaveBeenCalled()

    const bundle = loadContextBundle(dataDir)
    const apple = bundle?.files.find((f) => f.source === 'applehealth')
    expect(apple?.points.some((p) => p.metric === 'activity.steps')).toBe(true)

    const status = await runCli(['status'], env)
    expect(status.stdout).toContain('Context data: applehealth')
    for (const f of listFiles(join(dataDir, 'context'))) expect(statSync(f).mode & 0o077).toBe(0)
  })
})
