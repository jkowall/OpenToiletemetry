/**
 * Bounds on an Apple Health import. The parser streams, so memory does not grow with the
 * number of records, but a single huge token (an attribute value, a text node, a DOCTYPE
 * or comment) is buffered whole by the XML parser, and a zip entry can inflate far beyond
 * its compressed size. These caps turn a hostile or corrupt file into a clear error
 * instead of hundreds of MB of heap or an out-of-memory crash. Real exports stay far
 * below every one of them (a Record element is well under 1 kB).
 */
export interface ImportLimits {
  /** size of the export.zip file on disk */
  maxZipBytes: number
  /** decompressed size of export.xml (or the size of a bare export.xml) */
  maxXmlBytes: number
  /** zip entries looked at while searching for export.xml */
  maxZipEntries: number
  /** declared uncompressed / compressed ratio of the export.xml entry (when over 1 MiB) */
  maxCompressionRatio: number
  /** characters in any single XML token: one tag with its attributes, a text node, a DOCTYPE or a comment */
  maxTokenChars: number
  /** characters in a single attribute value */
  maxAttributeChars: number
  /** top-level Record elements */
  maxRecords: number
}

const GiB = 1024 ** 3
const MiB = 1024 ** 2

export const DEFAULT_LIMITS: Readonly<ImportLimits> = {
  maxZipBytes: 8 * GiB,
  maxXmlBytes: 32 * GiB,
  maxZipEntries: 500_000,
  maxCompressionRatio: 1000,
  maxTokenChars: 1 * MiB,
  maxAttributeChars: 64 * 1024,
  maxRecords: 500_000_000,
}

export function resolveLimits(partial: Partial<ImportLimits> | undefined): ImportLimits {
  return { ...DEFAULT_LIMITS, ...(partial ?? {}) }
}

/** An export that exceeds one of the import limits. The message names the limit. */
export class ImportLimitError extends Error {
  constructor(message: string) {
    super(`Apple Health export refused: ${message}`)
    this.name = 'ImportLimitError'
  }
}

export function formatBytes(n: number): string {
  if (n >= GiB) return `${(n / GiB).toFixed(n % GiB === 0 ? 0 : 1)} GiB`
  if (n >= MiB) return `${(n / MiB).toFixed(n % MiB === 0 ? 0 : 1)} MiB`
  if (n >= 1024) return `${Math.round(n / 1024)} KiB`
  return `${n} bytes`
}
