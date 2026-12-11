/**
 * Open an Apple Health export as a byte stream of export.xml, from either the zip that
 * the Health app produces or a bare XML file. Nothing is buffered whole; yauzl reads the
 * zip central directory and then streams the single entry we need.
 */
import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import type { Readable } from 'node:stream'
import yauzl from 'yauzl'
import { ImportLimitError, formatBytes, resolveLimits } from './limits.ts'
import type { ImportLimits } from './limits.ts'

export interface ExportSource {
  /** raw bytes of export.xml (decompressed); the parser counts them against maxXmlBytes */
  stream: Readable
  /** release the underlying zip file handle */
  close: () => void
}

function isZipPath(path: string): boolean {
  return path.toLowerCase().endsWith('.zip')
}

/** Match 'apple_health_export/export.xml' or a bare 'export.xml', not export_cda.xml. */
export function isExportEntry(fileName: string): boolean {
  const base = fileName.split('/').pop()?.toLowerCase()
  return base === 'export.xml'
}

export async function openExport(path: string, limitsIn?: Partial<ImportLimits>): Promise<ExportSource> {
  const limits = resolveLimits(limitsIn)
  // Fail early with a clear message for a missing or unreadable path, instead of letting
  // the error surface mid-parse looking like corrupt XML.
  let info
  try {
    info = await stat(path)
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code
    throw new Error(`Apple Health export not found or unreadable at ${path}${code ? ` (${code})` : ''}`)
  }
  if (!info.isFile()) throw new Error(`Apple Health export path is not a file: ${path}`)
  if (!isZipPath(path)) {
    if (info.size > limits.maxXmlBytes) {
      throw new ImportLimitError(`export.xml is too large (${formatBytes(info.size)}; the limit is ${formatBytes(limits.maxXmlBytes)}).`)
    }
    const stream = createReadStream(path)
    return { stream, close: () => stream.destroy() }
  }
  if (info.size > limits.maxZipBytes) {
    throw new ImportLimitError(`the zip is too large (${formatBytes(info.size)}; the limit is ${formatBytes(limits.maxZipBytes)}).`)
  }
  const zip = await new Promise<yauzl.ZipFile>((resolve, reject) => {
    yauzl.open(path, { lazyEntries: true, autoClose: false }, (err, zf) => (err || !zf ? reject(err ?? new Error('zip open failed')) : resolve(zf)))
  })
  try {
    const entry = await new Promise<yauzl.Entry>((resolve, reject) => {
      let seen = 0
      zip.on('entry', (e: yauzl.Entry) => {
        seen += 1
        if (isExportEntry(e.fileName)) resolve(e)
        else if (seen >= limits.maxZipEntries) {
          reject(new ImportLimitError(`the zip has too many entries (export.xml not found in the first ${limits.maxZipEntries}).`))
        } else zip.readEntry()
      })
      zip.on('end', () => reject(new Error('export.xml not found inside the zip (expected apple_health_export/export.xml)')))
      zip.on('error', reject)
      zip.readEntry()
    })
    // Declared sizes first (yauzl also checks that the inflated bytes match the declared
    // size, so a lying header fails mid-stream); the parser counts real bytes as well.
    if (entry.uncompressedSize > limits.maxXmlBytes) {
      throw new ImportLimitError(
        `export.xml is too large once decompressed (${formatBytes(entry.uncompressedSize)}; the limit is ${formatBytes(limits.maxXmlBytes)}).`,
      )
    }
    if (
      entry.uncompressedSize > 1024 * 1024 &&
      entry.uncompressedSize > limits.maxCompressionRatio * Math.max(1, entry.compressedSize)
    ) {
      throw new ImportLimitError(
        `export.xml is too large for its compressed size (compression ratio over ${limits.maxCompressionRatio}:1), ` +
          'which a real Health export never reaches.',
      )
    }
    const stream = await new Promise<Readable>((resolve, reject) => {
      zip.openReadStream(entry, (err, rs) => (err || !rs ? reject(err ?? new Error('zip entry open failed')) : resolve(rs)))
    })
    return { stream, close: () => zip.close() }
  } catch (err) {
    zip.close()
    throw err
  }
}
