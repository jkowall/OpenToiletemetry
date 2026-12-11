import { chmod, mkdir, mkdtemp, readdir, readFile, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ensureConnectorDir, ensurePrivateDir, writePrivateFileAtomic } from './private-fs.ts'
import { dataPath, run as runOpenMeteo } from './openmeteo/index.ts'
import { run as runAppleHealth } from './applehealth/index.ts'
import { run as runWhoop } from './whoop/index.ts'
import { exportXml, rec } from './applehealth/testutil.ts'

const mode = async (p: string): Promise<number> => (await stat(p)).mode & 0o777

let dir: string
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'private-fs-'))
})
afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

describe('writePrivateFileAtomic', () => {
  it('ends 0600 even when the target existed with a wider mode', async () => {
    const file = join(dir, 'data.json')
    await writeFile(file, 'old')
    await chmod(file, 0o666)
    await writePrivateFileAtomic(file, 'new')
    expect(await readFile(file, 'utf8')).toBe('new')
    expect(await mode(file)).toBe(0o600)
    expect(await readdir(dir)).toEqual(['data.json'])
  })

  it('never reuses a stale temp file left at the old predictable name', async () => {
    const file = join(dir, 'data.json')
    const stale = `${file}.${process.pid}.tmp`
    await writeFile(stale, 'stale')
    await chmod(stale, 0o644)
    await writePrivateFileAtomic(file, 'fresh')
    expect(await mode(file)).toBe(0o600)
    expect(await readFile(file, 'utf8')).toBe('fresh')
  })

  it('removes its temp file when the write fails', async () => {
    await expect(writePrivateFileAtomic(join(dir, 'missing', 'data.json'), 'x')).rejects.toThrow()
    expect(await readdir(dir)).toEqual([])
  })
})

describe('ensurePrivateDir', () => {
  it('forces 0700 on a directory that already existed with a wider mode', async () => {
    const ctx = join(dir, 'context')
    const source = join(ctx, 'openmeteo')
    await mkdir(source, { recursive: true })
    await chmod(ctx, 0o755)
    await chmod(source, 0o777)
    await ensurePrivateDir(source, [ctx])
    expect(await mode(source)).toBe(0o700)
    expect(await mode(ctx)).toBe(0o700)
  })
})

describe('connectors end with private modes (ctx-01)', () => {
  it('Open-Meteo: data.json 0600 and directory 0700 despite a stale 0644 temp file and a 0755 dir', async () => {
    const source = join(dir, 'context', 'openmeteo')
    await mkdir(source, { recursive: true })
    await chmod(source, 0o755)
    await writeFile(join(source, 'config.json'), JSON.stringify({ latitude: 51.48, longitude: -0.01, startDate: '2026-12-01' }))
    const stale = `${dataPath(dir)}.${process.pid}.tmp`
    await writeFile(stale, 'stale')
    await chmod(stale, 0o644)
    await writeFile(dataPath(dir), '{}')
    await chmod(dataPath(dir), 0o644)
    const fetch = (async () =>
      new Response(JSON.stringify({ hourly: { time: ['2026-12-01T00:00'], temperature_2m: [20] } }), { status: 200 })) as unknown as typeof globalThis.fetch
    await runOpenMeteo({ dataDir: dir, fetch, now: () => new Date('2026-12-09T12:00:00Z') })
    expect(await mode(dataPath(dir))).toBe(0o600)
    expect(await mode(source)).toBe(0o700)
  })

  it('Apple Health: data.json 0600 over a pre-existing 0644 file', async () => {
    const source = join(dir, 'data', 'context', 'applehealth')
    await mkdir(source, { recursive: true })
    await writeFile(join(source, 'data.json'), '{}')
    await chmod(join(source, 'data.json'), 0o644)
    const exportPath = join(dir, 'export.xml')
    await writeFile(exportPath, exportXml(rec('HKQuantityTypeIdentifierStepCount', 10, 'count', '2024-03-10 09:00:00 -0500')))
    await runAppleHealth({ dataDir: join(dir, 'data'), exportPath, now: () => new Date('2024-04-01T12:00:00Z') })
    expect(await mode(join(source, 'data.json'))).toBe(0o600)
    expect(await mode(source)).toBe(0o700)
  })
})

describe('connector writes stay inside the data directory (release-S6)', () => {
  const NOW_AH = () => new Date('2024-04-01T12:00:00Z')

  async function symlinkedSource(source: string): Promise<{ data: string; outside: string }> {
    const data = join(dir, 'data')
    const outside = join(dir, 'checkout', 'leak')
    await mkdir(join(data, 'context'), { recursive: true })
    await mkdir(outside, { recursive: true })
    await chmod(outside, 0o755)
    await symlink(outside, join(data, 'context', source))
    return { data, outside }
  }

  it('Apple Health refuses a symlinked context/applehealth: nothing written, target mode unchanged', async () => {
    const { data, outside } = await symlinkedSource('applehealth')
    const exportPath = join(dir, 'export.xml')
    await writeFile(exportPath, exportXml(rec('HKQuantityTypeIdentifierStepCount', 10, 'count', '2024-03-10 09:00:00 -0500')))
    await expect(runAppleHealth({ dataDir: data, exportPath, now: NOW_AH })).rejects.toThrow(/symbolic link/)
    expect(await readdir(outside)).toEqual([])
    expect(await mode(outside)).toBe(0o755)
  })

  it('Open-Meteo refuses a symlinked context/openmeteo before reading its config or fetching', async () => {
    const { data, outside } = await symlinkedSource('openmeteo')
    await writeFile(join(outside, 'config.json'), JSON.stringify({ latitude: 51.48, longitude: -0.01, startDate: '2026-12-01' }))
    let fetched = 0
    const fetch = (async () => {
      fetched += 1
      return new Response(JSON.stringify({ hourly: { time: ['2026-12-01T00:00'], temperature_2m: [20] } }), { status: 200 })
    }) as unknown as typeof globalThis.fetch
    await expect(runOpenMeteo({ dataDir: data, fetch, now: () => new Date('2026-12-09T12:00:00Z') })).rejects.toThrow(/symbolic link/)
    expect(fetched).toBe(0)
    expect(await readdir(outside)).toEqual(['config.json'])
    expect(await mode(outside)).toBe(0o755)
  })

  it('WHOOP refuses a symlinked context/whoop before any request', async () => {
    const { data, outside } = await symlinkedSource('whoop')
    await writeFile(join(outside, 'config.json'), JSON.stringify({ startDate: '2026-01-01' }))
    let fetched = 0
    const fetch = (async () => {
      fetched += 1
      return new Response(JSON.stringify({ records: [] }), { status: 200 })
    }) as unknown as typeof globalThis.fetch
    await expect(
      runWhoop({ dataDir: data, env: { WHOOP_ACCESS_TOKEN: 'test-access-token' }, fetch, now: () => new Date('2026-02-01T00:00:00Z') }),
    ).rejects.toThrow(/symbolic link/)
    expect(fetched).toBe(0)
    expect(await readdir(outside)).toEqual(['config.json'])
  })

  it('refuses a symlinked context directory too, and a source directory that is a file', async () => {
    const data = join(dir, 'data')
    const outside = join(dir, 'elsewhere')
    await mkdir(data, { recursive: true })
    await mkdir(outside, { recursive: true })
    await symlink(outside, join(data, 'context'))
    await expect(ensureConnectorDir(data, 'applehealth')).rejects.toThrow(/symbolic link or not a directory/)
    expect(await readdir(outside)).toEqual([])

    const data2 = join(dir, 'data2')
    await mkdir(join(data2, 'context'), { recursive: true })
    await writeFile(join(data2, 'context', 'whoop'), 'x')
    await expect(ensureConnectorDir(data2, 'whoop')).rejects.toThrow(/symbolic link or not a directory/)
  })

  it('a symlinked data directory root is still followed (it is resolved once, like the sync write gate)', async () => {
    const real = join(dir, 'real-data')
    await mkdir(real, { recursive: true })
    await symlink(real, join(dir, 'link-data'))
    const out = await ensureConnectorDir(join(dir, 'link-data'), 'openmeteo')
    expect(out).toBe(join(await realpath(real), 'context', 'openmeteo'))
    expect(await mode(out)).toBe(0o700)
  })

  it('refuses a source name that is not one path component', async () => {
    await expect(ensureConnectorDir(dir, '../x')).rejects.toThrow()
    await expect(ensureConnectorDir(dir, 'a/b')).rejects.toThrow()
  })

  it('re-checks the directory before the final rename', async () => {
    const out = await ensureConnectorDir(join(dir, 'data'), 'applehealth')
    const target = join(out, 'data.json')
    await expect(
      writePrivateFileAtomic(target, 'x', {
        beforeRename: async () => {
          throw new Error('directory changed')
        },
      }),
    ).rejects.toThrow('directory changed')
    expect(await readdir(out)).toEqual([])
  })
})
