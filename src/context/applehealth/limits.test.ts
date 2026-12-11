/**
 * ctx-01: an Apple Health import is bounded. Generated bombs (synthetic only): one huge
 * attribute, a huge text run, a huge DOCTYPE, a zip whose entry inflates far beyond its
 * compressed size, too many records and too many zip entries.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { afterAll, describe, expect, it } from 'vitest'
import { Aggregator } from './aggregate.ts'
import { run } from './index.ts'
import { ImportLimitError } from './limits.ts'
import { parseExportStream } from './parse.ts'
import { XML_HEAD, XML_TAIL, exportXml, makeZip, rec } from './testutil.ts'

const tmp = mkdtempSync(join(tmpdir(), 'otm-ah-limits-'))
afterAll(() => rmSync(tmp, { recursive: true, force: true }))
let n = 0
const dataDir = () => join(tmp, `data${n++}`)

const MiB = 1024 * 1024

/** export.xml with one Record whose sourceName is `size` bytes of 'A', streamed lazily. */
function bombXml(size: number): Buffer {
  return Buffer.concat([
    Buffer.from(XML_HEAD + '  <Record type="HKQuantityTypeIdentifierBodyMass" sourceName="'),
    Buffer.alloc(size, 0x41),
    Buffer.from('" unit="kg" startDate="2024-03-01 08:00:00 -0500" endDate="2024-03-01 08:00:00 -0500" value="70"/>\n' + XML_TAIL),
  ])
}

describe('Apple Health import limits', () => {
  it('a 64 MB attribute inside a small zip is refused as too large with flat memory', async () => {
    const xml = bombXml(64 * MiB)
    const zip = makeZip([{ name: 'apple_health_export/export.xml', data: xml }])
    expect(zip.length).toBeLessThan(MiB) // a small file on disk
    const path = join(tmp, 'bomb.zip')
    writeFileSync(path, zip)
    global.gc?.()
    const base = process.memoryUsage().rss
    let peak = base
    const timer = setInterval(() => (peak = Math.max(peak, process.memoryUsage().rss)), 2)
    let err: unknown
    try {
      // The ratio check would refuse this up front; switch it off to exercise the parser's
      // own token cap on a stream that really inflates.
      await run({ dataDir: dataDir(), exportPath: path, limits: { maxCompressionRatio: Infinity } })
    } catch (e) {
      err = e
    } finally {
      clearInterval(timer)
    }
    expect(err).toBeInstanceOf(ImportLimitError)
    expect((err as Error).message).toMatch(/too large/i)
    // The zip buffer and the source XML in this test already take ~64 MB; the import
    // itself must not add anything near the size of the attribute.
    expect((peak - base) / MiB).toBeLessThan(48)
  }, 60_000)

  it('the default ratio cap refuses a zip bomb before inflating it', async () => {
    const path = join(tmp, 'ratio.zip')
    writeFileSync(path, makeZip([{ name: 'export.xml', data: bombXml(16 * MiB) }]))
    await expect(run({ dataDir: dataDir(), exportPath: path })).rejects.toThrow(/compression ratio/)
  })

  it('a huge text run or DOCTYPE is refused by the token cap', async () => {
    const text = Buffer.from(XML_HEAD + ' '.repeat(3 * MiB) + XML_TAIL)
    await expect(parseExportStream(Readable.from([text]), new Aggregator(undefined), { maxTokenChars: MiB })).rejects.toThrow(/too large/)
    const doctype = Buffer.from(`<?xml version="1.0"?>\n<!DOCTYPE HealthData [${'<!-- x -->'.repeat(300_000)}]>\n<HealthData/>`)
    await expect(parseExportStream(Readable.from([doctype]), new Aggregator(undefined), { maxTokenChars: MiB })).rejects.toThrow(/too large/)
  })

  it('an attribute over the attribute cap is refused', async () => {
    const xml = bombXml(100 * 1024)
    await expect(parseExportStream(Readable.from([xml]), new Aggregator(undefined))).rejects.toThrow(/attribute .*too large/)
  })

  it('decompressed size, record count and zip entry count are capped', async () => {
    const xml = Buffer.from(exportXml(...Array.from({ length: 50 }, () => rec('HKQuantityTypeIdentifierBodyMass', 70, 'kg', '2024-03-01 08:00:00 -0500'))))
    await expect(parseExportStream(Readable.from([xml]), new Aggregator(undefined), { maxXmlBytes: 1024 })).rejects.toThrow(/too large once decompressed/)
    await expect(parseExportStream(Readable.from([xml]), new Aggregator(undefined), { maxRecords: 10 })).rejects.toThrow(/too many records/)
    const path = join(tmp, 'many.zip')
    writeFileSync(
      path,
      makeZip([...Array.from({ length: 20 }, (_, i) => ({ name: `workout-routes/r${i}.gpx`, data: Buffer.from('x') })), { name: 'export.xml', data: xml }]),
    )
    await expect(run({ dataDir: dataDir(), exportPath: path, limits: { maxZipEntries: 10 } })).rejects.toThrow(/too many entries/)
    await expect(run({ dataDir: dataDir(), exportPath: path, limits: { maxZipBytes: 100 } })).rejects.toThrow(/zip is too large/)
    const bare = join(tmp, 'export.xml')
    writeFileSync(bare, xml)
    await expect(run({ dataDir: dataDir(), exportPath: bare, limits: { maxXmlBytes: 100 } })).rejects.toThrow(/too large/)
  })

  it('a normal export is unaffected and multi-byte text split across chunks parses', async () => {
    const xml = Buffer.from(exportXml(rec('HKQuantityTypeIdentifierBodyMass', 70, 'kg', '2024-03-01 08:00:00 -0500', undefined, 'Téléphone ✓')))
    const chunks = Array.from({ length: xml.length }, (_, i) => xml.subarray(i, i + 1))
    const agg = new Aggregator(undefined)
    const summary = await parseExportStream(Readable.from(chunks), agg)
    expect(summary.recordsUsed).toBe(1)
    expect(agg.points()).toHaveLength(1)
  })
})
