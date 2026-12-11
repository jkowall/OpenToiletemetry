import { createWriteStream } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { once } from 'node:events'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { ContextFile, ContextPoint } from '../../contracts/context.ts'
import { run } from './index.ts'
import { exportXml, makeZip, rec } from './testutil.ts'

const T = 'HKQuantityTypeIdentifier'
const NOW = () => new Date('2024-04-01T12:00:00Z')

let dir: string
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'applehealth-'))
})
afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

async function runXml(xml: string, extra: { config?: object } = {}) {
  const exportPath = join(dir, 'export.xml')
  await writeFile(exportPath, xml)
  if (extra.config) {
    await mkdir(join(dir, 'data', 'context', 'applehealth'), { recursive: true })
    await writeFile(join(dir, 'data', 'context', 'applehealth', 'config.json'), JSON.stringify(extra.config))
  }
  const result = await run({ dataDir: join(dir, 'data'), exportPath, now: NOW })
  const file = JSON.parse(await readFile(join(dir, 'data', 'context', 'applehealth', 'data.json'), 'utf8')) as ContextFile
  return { result, file }
}

const byMetric = (pts: ContextPoint[], metric: string) => pts.filter((p) => p.metric === metric)

describe('applehealth connector', () => {
  it('aggregates nutrition and activity sums per local day with unit conversion', async () => {
    const { file, result } = await runXml(
      exportXml(
        rec(`${T}DietaryWater`, 500, 'mL', '2024-03-09 08:00:00 -0500'),
        rec(`${T}DietaryWater`, 1, 'L', '2024-03-09 13:00:00 -0500'),
        rec(`${T}DietaryCaffeine`, 0.095, 'g', '2024-03-09 09:00:00 -0500'),
        rec(`${T}DietaryCaffeine`, 80, 'mg', '2024-03-09 15:00:00 -0500'),
        rec(`${T}DietaryFiber`, 12000, 'mg', '2024-03-09 12:00:00 -0500'),
        rec(`${T}NumberOfAlcoholicBeverages`, 1, 'count', '2024-03-09 20:00:00 -0500'),
        rec(`${T}NumberOfAlcoholicBeverages`, 2, 'count', '2024-03-09 22:00:00 -0500'),
        rec(`${T}StepCount`, 1000, 'count', '2024-03-09 10:00:00 -0500', '2024-03-09 10:10:00 -0500'),
        rec(`${T}StepCount`, 2500, 'count', '2024-03-09 18:00:00 -0500', '2024-03-09 18:30:00 -0500'),
        rec(`${T}ActiveEnergyBurned`, 418.4, 'kJ', '2024-03-09 18:00:00 -0500'),
        rec(`${T}ActiveEnergyBurned`, 50, 'kcal', '2024-03-09 19:00:00 -0500'),
      ),
    )
    const get = (m: string) => byMetric(file.points, m)[0]!
    expect(get('nutrition.water')).toMatchObject({ v: 1500, unit: 'mL', t: '2024-03-09T05:00:00Z', tEnd: '2024-03-10T05:00:00Z' })
    expect(get('nutrition.caffeine')).toMatchObject({ v: 175, unit: 'mg' })
    expect(get('nutrition.fiber')).toMatchObject({ v: 12, unit: 'g' })
    expect(get('nutrition.alcohol')).toMatchObject({ v: 3, unit: '{drink}' })
    expect(get('activity.steps')).toMatchObject({ v: 3500 })
    expect(get('activity.energy.active')).toMatchObject({ v: 150, unit: 'kcal' })
    expect(result.points).toBe(file.points.length)
    expect(result.warnings).toEqual([])
    expect(result.source).toBe('applehealth')
    expect(file.schemaVersion).toBe(1)
    expect(file.fetchedAt).toBe('2024-04-01T12:00:00.000Z')
  })

  it('averages body readings per day and converts units', async () => {
    const { file } = await runXml(
      exportXml(
        rec(`${T}RestingHeartRate`, 60, 'count/min', '2024-03-09 07:00:00 -0500'),
        rec(`${T}RestingHeartRate`, 64, 'count/min', '2024-03-09 19:00:00 -0500'),
        rec(`${T}BodyMass`, 200, 'lb', '2024-03-09 07:00:00 -0500'),
        rec(`${T}BloodGlucose`, 5, 'mmol&lt;180.1558800000541&gt;/L', '2024-03-09 07:00:00 -0500'),
        rec(`${T}BloodGlucose`, 100, 'mg/dL', '2024-03-09 12:00:00 -0500'),
        rec(`${T}BodyTemperature`, 98.6, 'degF', '2024-03-09 07:00:00 -0500'),
      ),
    )
    expect(byMetric(file.points, 'body.heart_rate.resting')[0]).toMatchObject({ v: 62, unit: '{beat}/min' })
    expect(byMetric(file.points, 'body.mass')[0]!.v).toBeCloseTo(90.7185, 3)
    expect(byMetric(file.points, 'body.glucose')[0]!.v).toBeCloseTo(95.04, 1)
    expect(byMetric(file.points, 'body.temperature')[0]).toMatchObject({ v: 37, unit: 'Cel' })
  })

  it('does not double count when two sources record the same steps', async () => {
    const { file } = await runXml(
      exportXml(
        rec(`${T}StepCount`, 4000, 'count', '2024-03-09 09:00:00 -0500', '2024-03-09 09:30:00 -0500', 'Test Phone'),
        rec(`${T}StepCount`, 4200, 'count', '2024-03-09 09:00:00 -0500', '2024-03-09 09:30:00 -0500', 'Test Watch'),
      ),
    )
    expect(byMetric(file.points, 'activity.steps')[0]!.v).toBe(4200)
  })

  it('sums only asleep stages per night and merges overlapping sources', async () => {
    const S = 'HKCategoryTypeIdentifierSleepAnalysis'
    const stage = (v: string, a: string, b: string, src = 'Test Watch') =>
      rec(S, `HKCategoryValueSleepAnalysis${v}`, undefined, a, b, src)
    const { file } = await runXml(
      exportXml(
        stage('InBed', '2024-03-09 22:30:00 -0500', '2024-03-10 06:30:00 -0500'),
        stage('AsleepCore', '2024-03-09 23:00:00 -0500', '2024-03-10 01:00:00 -0500'),
        stage('AsleepDeep', '2024-03-10 01:00:00 -0500', '2024-03-10 02:00:00 -0500'),
        stage('Awake', '2024-03-10 02:00:00 -0500', '2024-03-10 02:30:00 -0500'),
        stage('AsleepREM', '2024-03-10 02:30:00 -0500', '2024-03-10 06:00:00 -0500'),
        // phone reports an overlapping unspecified block; union must not double count
        stage('Asleep', '2024-03-09 23:30:00 -0500', '2024-03-10 00:30:00 -0500', 'Test Phone'),
      ),
    )
    const sleep = byMetric(file.points, 'body.sleep.duration')
    expect(sleep).toHaveLength(1)
    expect(sleep[0]).toMatchObject({ v: 6.5, unit: 'h', t: '2024-03-10T04:00:00Z', tEnd: '2024-03-10T11:00:00Z' })
  })

  it('honours since using the source local day', async () => {
    const { file } = await runXml(
      exportXml(
        rec(`${T}StepCount`, 100, 'count', '2024-03-08 23:59:00 -0500'),
        rec(`${T}StepCount`, 200, 'count', '2024-03-09 00:01:00 -0500'),
        rec('HKCategoryTypeIdentifierSleepAnalysis', 'HKCategoryValueSleepAnalysisAsleepCore', undefined, '2024-03-08 01:00:00 -0500', '2024-03-08 07:00:00 -0500'),
      ),
      { config: { exportPath: 'unused.xml', since: '2024-03-09' } },
    )
    expect(file.points).toHaveLength(1)
    expect(file.points[0]).toMatchObject({ metric: 'activity.steps', v: 200 })
  })

  it('rejects an invalid since value', async () => {
    await expect(runXml(exportXml(), { config: { since: 'March' } })).rejects.toThrow(/since/)
  })

  it('skips malformed records with warnings and keeps the rest', async () => {
    const { file, result } = await runXml(
      exportXml(
        rec(`${T}StepCount`, 100, 'count', 'not a date'),
        rec(`${T}StepCount`, 'abc', 'count', '2024-03-09 10:00:00 -0500'),
        rec(`${T}DietaryWater`, 5, 'bucket', '2024-03-09 10:00:00 -0500'),
        rec(`${T}StepCount`, 300, 'count', '2024-03-09 11:00:00 -0500'),
      ),
    )
    expect(file.points).toHaveLength(1)
    expect(file.points[0]!.v).toBe(300)
    expect(result.warnings).toHaveLength(3)
    expect(result.warnings.join('\n')).toMatch(/unparseable date/)
    expect(result.warnings.join('\n')).toMatch(/non-numeric/)
    expect(result.warnings.join('\n')).toMatch(/unsupported unit 'bucket'/)
  })

  it('skips a record whose unit names an Object.prototype member instead of failing the run', async () => {
    const { file, result } = await runXml(
      exportXml(
        rec(`${T}StepCount`, 5, 'valueOf', '2024-03-09 10:00:00 -0500'),
        rec(`${T}DietaryWater`, 5, 'constructor', '2024-03-09 10:00:00 -0500'),
        rec(`${T}StepCount`, 300, 'count', '2024-03-09 11:00:00 -0500'),
      ),
    )
    expect(file.points.map((p) => [p.metric, p.v])).toEqual([['activity.steps', 300]])
    expect(result.warnings).toHaveLength(2)
    expect(result.warnings.join('\n')).toMatch(/unsupported unit 'valueOf'/)
  })

  it('caps detailed warnings and reports the suppressed count', async () => {
    const bad = Array.from({ length: 25 }, () => rec(`${T}StepCount`, 'x', 'count', '2024-03-09 10:00:00 -0500'))
    const { result } = await runXml(exportXml(...bad))
    expect(result.warnings).toHaveLength(21)
    expect(result.warnings[20]).toBe('5 further record warnings suppressed')
  })

  it('reports a missing export file clearly rather than as corrupt XML', async () => {
    await expect(run({ dataDir: join(dir, 'data'), exportPath: join(dir, 'missing.zip') })).rejects.toThrow(/not found or unreadable.*ENOENT/)
    await expect(run({ dataDir: join(dir, 'data'), exportPath: dir })).rejects.toThrow(/not a file/)
  })

  it('reports a damaged zip entry as a read error, not as malformed XML', async () => {
    const xml = Buffer.from(exportXml(rec(`${T}StepCount`, 1, 'count', '2024-03-09 10:00:00 -0500')))
    const zip = makeZip([{ name: 'apple_health_export/export.xml', data: xml }])
    // Understate the uncompressed size in the central directory so yauzl's size check fails mid-stream.
    const cdOffset = zip.readUInt32LE(zip.length - 6)
    zip.writeUInt32LE(xml.length - 10, cdOffset + 24)
    const zipPath = join(dir, 'export.zip')
    await writeFile(zipPath, zip)
    const err = await run({ dataDir: join(dir, 'data'), exportPath: zipPath }).catch((e: unknown) => e as Error)
    expect(err).toBeInstanceOf(Error)
    expect((err as Error).message).toMatch(/could not be read/)
    await expect(stat(join(dir, 'data', 'context', 'applehealth', 'data.json'))).rejects.toThrow()
  })

  it('ignores unknown types and records nested in correlations', async () => {
    const { file } = await runXml(
      exportXml(
        rec(`${T}HeartRate`, 70, 'count/min', '2024-03-09 10:00:00 -0500'),
        rec(`${T}SomethingNew`, 1, 'furlong', '2024-03-09 10:00:00 -0500'),
        `  <Correlation type="HKCorrelationTypeIdentifierFood" sourceName="x" startDate="2024-03-09 10:00:00 -0500" endDate="2024-03-09 10:00:00 -0500">\n  ${rec(`${T}DietaryWater`, 999, 'mL', '2024-03-09 10:00:00 -0500')}  </Correlation>\n`,
        rec(`${T}DietaryWater`, 250, 'mL', '2024-03-09 10:00:00 -0500'),
      ),
    )
    expect(file.points.map((p) => [p.metric, p.v])).toEqual([['nutrition.water', 250]])
  })

  it('reports the covered range and an empty result', async () => {
    const full = await runXml(exportXml(rec(`${T}StepCount`, 1, 'count', '2024-03-09 10:00:00 -0500'), rec(`${T}StepCount`, 1, 'count', '2024-03-11 10:00:00 -0500')))
    expect(full.result.range).toEqual(['2024-03-09T05:00:00Z', '2024-03-12T05:00:00Z'])
    const empty = await runXml(exportXml())
    expect(empty.result).toMatchObject({ points: 0, range: null })
  })

  it('writes data.json with mode 0600', async () => {
    await runXml(exportXml(rec(`${T}StepCount`, 1, 'count', '2024-03-09 10:00:00 -0500')))
    const st = await stat(join(dir, 'data', 'context', 'applehealth', 'data.json'))
    expect(st.mode & 0o777).toBe(0o600)
  })

  it('reads a zip containing apple_health_export/export.xml', async () => {
    const xml = exportXml(rec(`${T}StepCount`, 777, 'count', '2024-03-09 10:00:00 -0500'))
    const zip = makeZip([
      { name: 'apple_health_export/export_cda.xml', data: Buffer.from('<ClinicalDocument/>') },
      { name: 'apple_health_export/export.xml', data: Buffer.from(xml) },
    ])
    const zipPath = join(dir, 'export.zip')
    await writeFile(zipPath, zip)
    const result = await run({ dataDir: join(dir, 'data'), exportPath: zipPath, now: NOW })
    expect(result.points).toBe(1)
    const file = JSON.parse(await readFile(join(dir, 'data', 'context', 'applehealth', 'data.json'), 'utf8')) as ContextFile
    expect(file.points[0]!.v).toBe(777)
  })

  it('fails clearly when the zip has no export.xml', async () => {
    const zipPath = join(dir, 'export.zip')
    await writeFile(zipPath, makeZip([{ name: 'other.txt', data: Buffer.from('x') }]))
    await expect(run({ dataDir: join(dir, 'data'), exportPath: zipPath })).rejects.toThrow(/export\.xml not found/)
  })

  it('falls back to exportPath from config.json and errors when neither is given', async () => {
    const xmlPath = join(dir, 'cfg.xml')
    await writeFile(xmlPath, exportXml(rec(`${T}StepCount`, 5, 'count', '2024-03-09 10:00:00 -0500')))
    const cfgDir = join(dir, 'data', 'context', 'applehealth')
    await mkdir(cfgDir, { recursive: true })
    await writeFile(join(cfgDir, 'config.json'), JSON.stringify({ exportPath: xmlPath }))
    expect((await run({ dataDir: join(dir, 'data') })).points).toBe(1)

    await expect(run({ dataDir: join(dir, 'empty') })).rejects.toThrow(/no export path/)
  })

  it('rejects a truncated export without writing data.json', async () => {
    const xml = exportXml(rec(`${T}StepCount`, 5, 'count', '2024-03-09 10:00:00 -0500')).replace('</HealthData>', '')
    await expect(runXml(xml)).rejects.toThrow(/not well-formed/)
    await expect(stat(join(dir, 'data', 'context', 'applehealth', 'data.json'))).rejects.toThrow()
  })

  it('streams a large export with bounded memory', async () => {
    const path = join(dir, 'big.xml')
    const out = createWriteStream(path)
    const records = 300_000
    out.write(exportXml().replace('</HealthData>\n', ''))
    for (let i = 0; i < records; i++) {
      const day = String(1 + (i % 28)).padStart(2, '0')
      const hh = String(i % 24).padStart(2, '0')
      const line = rec(`${T}StepCount`, 10, 'count', `2024-02-${day} ${hh}:00:00 -0500`, `2024-02-${day} ${hh}:05:00 -0500`, 'Synthetic Phone')
      if (!out.write(line)) await once(out, 'drain')
    }
    out.write('</HealthData>\n')
    out.end()
    await once(out, 'finish')
    const size = (await stat(path)).size
    expect(size).toBeGreaterThan(50_000_000)

    globalThis.gc?.()
    const baseline = process.memoryUsage().heapUsed
    let peak = baseline
    const timer = setInterval(() => {
      peak = Math.max(peak, process.memoryUsage().heapUsed)
    }, 5)
    let result
    try {
      result = await run({ dataDir: join(dir, 'data'), exportPath: path, now: NOW })
    } finally {
      clearInterval(timer)
    }
    expect(result.points).toBe(28)
    const total = JSON.parse(await readFile(join(dir, 'data', 'context', 'applehealth', 'data.json'), 'utf8')) as ContextFile
    expect(total.points.reduce((a, p) => a + p.v, 0)).toBe(records * 10)
    // Holding the file (or all records) would cost far more than the file size; streaming stays well under half of it.
    expect(peak - baseline).toBeLessThan(size / 2)
  }, 60000)
})

describe('a Throne token is never used as an export path (release-S3)', () => {
  it('refuses a config exportPath that holds a Throne token, without logging or echoing it', async () => {
    const lines: string[] = []
    await mkdir(join(dir, 'data', 'context', 'applehealth'), { recursive: true })
    await writeFile(
      join(dir, 'data', 'context', 'applehealth', 'config.json'),
      JSON.stringify({ exportPath: 'thr_pat_test_MISPLACEDINPATH0123456789' }),
    )
    const err = await run({ dataDir: join(dir, 'data'), now: NOW, log: (l) => lines.push(l) }).catch((e: unknown) => e as Error)
    expect(err).toBeInstanceOf(Error)
    expect((err as Error).message).toMatch(/Throne API token/)
    expect((err as Error).message).not.toContain('thr_pat_')
    expect(lines.join('\n')).not.toContain('thr_pat_')
  })
})
