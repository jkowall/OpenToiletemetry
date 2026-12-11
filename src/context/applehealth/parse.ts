/**
 * Streaming SAX parse of Apple Health export.xml. Chunks are fed to saxes as they arrive
 * and only top-level <Record> elements of wanted types are looked at; nothing else is
 * retained, so memory does not grow with the number of records.
 *
 * saxes does buffer one token whole (a tag with its attributes, a text node, a DOCTYPE, a
 * comment) before emitting it, so a single huge token would grow the heap without limit.
 * The parser's position is compared with the position of the last event after every
 * chunk, and the import stops with ImportLimitError once one token passes maxTokenChars.
 * Decompressed bytes and the record count are capped too (see limits.ts).
 */
import { SaxesParser } from 'saxes'
import type { Readable } from 'node:stream'
import { Aggregator } from './aggregate.ts'
import { parseAppleDate } from './dates.ts'
import { isWantedType } from './metrics.ts'
import { ImportLimitError, formatBytes, resolveLimits } from './limits.ts'
import type { ImportLimits } from './limits.ts'

export interface ParseSummary {
  /** top-level Record elements seen (any type) */
  recordsSeen: number
  /** records that contributed to a point */
  recordsUsed: number
  /** records dropped for malformed or unsupported content */
  recordsSkipped: number
  warnings: string[]
}

const MAX_DETAILED_WARNINGS = 20

/** The byte stream was read fine but is not well-formed XML. */
class XmlFormatError extends Error {
  constructor(cause: unknown) {
    super(`Apple Health export is not well-formed XML (truncated or corrupt file?): ${cause instanceof Error ? cause.message : String(cause)}`)
    this.name = 'XmlFormatError'
  }
}

/** Collects warnings, keeping the first few verbatim and counting the rest. */
class WarningSink {
  readonly lines: string[] = []
  private suppressed = 0
  push(line: string): void {
    if (this.lines.length < MAX_DETAILED_WARNINGS) this.lines.push(line)
    else this.suppressed += 1
  }
  finish(): string[] {
    if (this.suppressed > 0) return [...this.lines, `${this.suppressed} further record warnings suppressed`]
    return this.lines
  }
}

/**
 * Parse an export.xml byte stream into the given aggregator. Rejects on malformed XML
 * (for example a truncated file) with a message that says so.
 */
/** Attribute values echoed into warnings are cut to this many characters. */
const MAX_ECHO_CHARS = 40

function echo(value: string | undefined): string {
  const v = value ?? ''
  return v.length > MAX_ECHO_CHARS ? `${v.slice(0, MAX_ECHO_CHARS)}...` : v
}

export async function parseExportStream(
  input: Readable,
  agg: Aggregator,
  limitsIn?: Partial<ImportLimits>,
): Promise<ParseSummary> {
  const limits = resolveLimits(limitsIn)
  const parser = new SaxesParser()
  // Position (in characters) at the last event: everything after it is one buffered token.
  let lastEventAt = 0
  const mark = (): void => {
    lastEventAt = parser.position
  }
  for (const ev of ['xmldecl', 'text', 'processinginstruction', 'doctype', 'comment', 'opentagstart', 'cdata'] as const) {
    parser.on(ev, mark)
  }
  const warnings = new WarningSink()
  let depth = 0
  let recordsSeen = 0
  let recordsUsed = 0
  let recordsSkipped = 0

  parser.on('opentag', (tag) => {
    mark()
    for (const [name, value] of Object.entries(tag.attributes)) {
      if (value.length > limits.maxAttributeChars) {
        throw new ImportLimitError(
          `an XML attribute (${echo(name)}) is too large (over ${formatBytes(limits.maxAttributeChars)} characters); this is not a normal Health export.`,
        )
      }
    }
    // Depth 0 is the document root (HealthData); Records nested inside Correlation or
    // Workout elements repeat top-level records and must not be counted twice.
    const topLevel = depth === 1
    depth += 1
    if (!topLevel || tag.name !== 'Record') return
    recordsSeen += 1
    if (recordsSeen > limits.maxRecords) {
      throw new ImportLimitError(`the export has too many records (more than ${limits.maxRecords}).`)
    }
    const a = tag.attributes
    const type = a.type
    if (type === undefined || !isWantedType(type)) return

    const start = parseAppleDate(a.startDate)
    const end = parseAppleDate(a.endDate ?? a.startDate)
    if (!start || !end) {
      recordsSkipped += 1
      warnings.push(`skipped ${echo(type)} record with unparseable date (startDate='${echo(a.startDate)}')`)
      return
    }
    const outcome = agg.add({
      type,
      unit: a.unit,
      value: a.value,
      sourceName: a.sourceName ?? '',
      start,
      end,
    })
    if (outcome.ok) recordsUsed += 1
    else if (outcome.reason !== 'filtered' && outcome.reason !== 'ignored') {
      recordsSkipped += 1
      warnings.push(`skipped record: ${outcome.reason}`)
    }
  })
  parser.on('closetag', () => {
    mark()
    depth -= 1
  })

  const decoder = new TextDecoder('utf-8')
  let bytes = 0
  const feed = (text: string): void => {
    try {
      parser.write(text)
    } catch (err) {
      if (err instanceof ImportLimitError) throw err
      throw new XmlFormatError(err)
    }
    if (parser.position - lastEventAt > limits.maxTokenChars) {
      throw new ImportLimitError(
        `a single XML element or text run is too large (over ${formatBytes(limits.maxTokenChars)} characters; record too large). ` +
          'This is not a normal Health export.',
      )
    }
  }
  try {
    for await (const chunk of input) {
      const buf = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : (chunk as Buffer)
      bytes += buf.length
      if (bytes > limits.maxXmlBytes) {
        throw new ImportLimitError(`export.xml is too large once decompressed (over ${formatBytes(limits.maxXmlBytes)}).`)
      }
      // Feed at most 64 KiB at a time so the token check runs often enough to bound memory.
      const text = decoder.decode(buf, { stream: true })
      for (let i = 0; i < text.length; i += 65_536) feed(text.slice(i, i + 65_536))
    }
    const tail = decoder.decode()
    if (tail) feed(tail)
  } catch (err) {
    if (err instanceof XmlFormatError || err instanceof ImportLimitError) throw err
    // I/O or decompression failure on the byte stream (for example a zip CRC mismatch).
    const msg = err instanceof Error ? err.message : String(err)
    throw new Error(`Apple Health export could not be read: ${msg}`)
  }
  try {
    parser.close()
  } catch (err) {
    throw new XmlFormatError(err)
  }
  return { recordsSeen, recordsUsed, recordsSkipped, warnings: warnings.finish() }
}
