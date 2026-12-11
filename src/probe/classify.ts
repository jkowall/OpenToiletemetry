/**
 * Value format classification. The report describes what values look like (their
 * format class and order of magnitude), never what they are.
 */
import { DECIMAL_RE } from '../contracts/throne.ts'
import type { SeriesParse } from '../contracts/throne.ts'
import { jsType, parseTimestamp } from './access.ts'
import { compareText } from './stats.ts'

export interface Classified {
  /** printable format class */
  label: string
  /** the numeric value for integer and decimal classes, else null (never printed) */
  numeric: number | null
  /** the parsed document for the JSON classes, else undefined (never printed) */
  json?: unknown
}

const INTEGER_RE = /^-?\d+$/
const HEX_WITH_HASH_RE = /^#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i
const HEX_BARE_RE = /^[0-9a-f]{6}$/i
const CLASS_TOKEN_RE = /^[A-Za-z][A-Za-z0-9_-]{0,31}$/
const NUMBER_WITH_EXTRAS_RE = /^[+-]?\d[\d.,]*(?:\s?[A-Za-z%/µ]{1,12})?$/
const DATE_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/

function finiteOrNull(text: string): number | null {
  const n = Number(text)
  return Number.isFinite(n) ? n : null
}

/**
 * Classifies one metric value. `rule` is the series' documented parse rule when there
 * is one; it only settles the one real ambiguity, six hexadecimal digits with no '#',
 * which is read as a colour for a colour series and as an integer or token otherwise.
 */
export function classifyValue(value: unknown, rule?: SeriesParse): Classified {
  if (typeof value !== 'string') return { label: `non-string (${jsType(value)})`, numeric: null }
  const text = value.trim()
  if (text === '') return { label: 'empty', numeric: null }
  if (/^(?:true|false)$/i.test(text)) return { label: 'boolean', numeric: null }
  if (HEX_WITH_HASH_RE.test(text)) {
    return { label: `hex colour with '#', ${text.length - 1} digits`, numeric: null }
  }
  const bareHex = HEX_BARE_RE.test(text)
  if (bareHex && rule === 'hex') return { label: "hex colour without '#', 6 digits", numeric: null }
  if (INTEGER_RE.test(text)) return { label: 'integer', numeric: finiteOrNull(text) }
  if (DECIMAL_RE.test(text)) return { label: 'decimal', numeric: finiteOrNull(text) }
  if (bareHex && /\d/.test(text) && /[a-f]/i.test(text)) {
    return { label: "hex colour without '#', 6 digits", numeric: null }
  }
  if (parseTimestamp(text) !== null) return { label: 'timestamp', numeric: null }
  if (DATE_ONLY_RE.test(text)) return { label: 'date', numeric: null }
  if (text.startsWith('{') || text.startsWith('[')) {
    try {
      const json: unknown = JSON.parse(text)
      return { label: Array.isArray(json) ? 'JSON array' : 'JSON object', numeric: null, json }
    } catch {
      return { label: 'free text', numeric: null }
    }
  }
  if (CLASS_TOKEN_RE.test(text)) return { label: 'class token', numeric: null }
  if (NUMBER_WITH_EXTRAS_RE.test(text)) return { label: 'number with unit, sign or separators', numeric: null }
  return { label: 'free text', numeric: null }
}

const SIZE_TOKENS: ReadonlySet<string> = new Set(['small', 'medium', 'large', 's', 'm', 'l'])
const BUOYANCY_TOKENS: ReadonlySet<string> = new Set(['sinking', 'floating', 'mixed', 'sink', 'float'])

/** Accepted tokens per class series, from docs/METRIC_SPEC.md ("Normalisation"). */
export const CLASS_TOKENS: Readonly<Record<string, ReadonlySet<string>>> = {
  'poo.buoyancy': BUOYANCY_TOKENS,
  'poo.diameter': SIZE_TOKENS,
  'poo.volume': SIZE_TOKENS,
}

/**
 * True when the value would become null under the series' SERIES_PARSE rule, as
 * defined in src/contracts/throne.ts and docs/METRIC_SPEC.md.
 */
export function failsParseRule(series: string, rule: SeriesParse, value: unknown): boolean {
  if (typeof value !== 'string') return true
  if (rule === 'text') return false
  const text = value.trim()
  switch (rule) {
    case 'decimal':
      return !(DECIMAL_RE.test(text) && Number.isFinite(Number(text)))
    case 'micros':
    case 'seconds': {
      if (!DECIMAL_RE.test(text)) return true
      const n = Number(text)
      return !(Number.isFinite(n) && n >= 0)
    }
    case 'count':
      return !(/^\d+$/.test(text) && Number(text) <= Number.MAX_SAFE_INTEGER)
    case 'hex':
      return !(/^#?[0-9a-f]{6}$/i.test(text) || /^#[0-9a-f]{3}$/i.test(text))
    case 'class': {
      const accepted = Object.hasOwn(CLASS_TOKENS, series) ? CLASS_TOKENS[series] : undefined
      return accepted === undefined ? !CLASS_TOKEN_RE.test(text) : !accepted.has(text.toLowerCase())
    }
    default:
      return false
  }
}

export interface ShapeOptions {
  /** print object key names (through `name`); false prints only how many keys there are */
  showKeys: boolean
  /** sanitises a key name for printing */
  name: (raw: string) => string
  /**
   * When given, only keys for which it returns true are named; the others are only
   * counted ("+2 unnamed keys"). An object with no nameable key uses the counts-only form.
   */
  keyAllowed?: (raw: string) => boolean
}

const MAX_SHAPE_KEYS = 8
const MAX_SHAPE_DEPTH = 3

/**
 * The structure of a parsed JSON value: key names and value types, no values.
 * Examples: `{gain: number, ok: boolean}`, `[string]`, `{2 keys: boolean}`.
 */
export function jsonShape(value: unknown, options: ShapeOptions, depth = 1): string {
  if (value === null) return 'null'
  if (Array.isArray(value)) {
    if (value.length === 0) return '[]'
    if (depth >= MAX_SHAPE_DEPTH) return '[...]'
    const kinds = [...new Set(value.map((item) => jsonShape(item, options, depth + 1)))].sort(compareText)
    return `[${kinds.join(' or ')}]`
  }
  if (typeof value !== 'object') return typeof value
  const entries = Object.entries(value as Record<string, unknown>)
  if (entries.length === 0) return '{}'
  if (depth >= MAX_SHAPE_DEPTH) return '{...}'
  const allowed = options.keyAllowed
  const nameable = !options.showKeys
    ? []
    : allowed === undefined
      ? entries
      : entries.filter(([key]) => allowed(key))
  if (nameable.length === 0) {
    const kinds = [...new Set(entries.map(([, v]) => jsonShape(v, options, depth + 1)))].sort(compareText)
    return `{${entries.length} ${entries.length === 1 ? 'key' : 'keys'}: ${kinds.join(' or ')}}`
  }
  const parts = nameable
    .map(([key, v]): [string, string] => [options.name(key), jsonShape(v, options, depth + 1)])
    .sort((a, b) => compareText(a[0], b[0]))
  const shown = parts.slice(0, MAX_SHAPE_KEYS).map(([key, kind]) => `${key}: ${kind}`)
  if (parts.length > MAX_SHAPE_KEYS) shown.push(`+${parts.length - MAX_SHAPE_KEYS} more`)
  const unnamed = entries.length - nameable.length
  if (unnamed > 0) shown.push(`+${unnamed} unnamed ${unnamed === 1 ? 'key' : 'keys'}`)
  return `{${shown.join(', ')}}`
}

/** The format of a timestamp field: zone style and sub-second precision, no value. */
export function timestampFormat(value: unknown): string {
  if (typeof value !== 'string') return jsType(value) === 'absent' ? 'absent' : `non-string (${jsType(value)})`
  const parsed = parseTimestamp(value)
  if (parsed === null) {
    const text = value.trim()
    if (text === '') return 'empty'
    if (DATE_ONLY_RE.test(text)) return 'date only'
    if (/^\d+$/.test(text)) return 'digits only'
    return 'unrecognised text'
  }
  const zone = parsed.zone === 'Z' ? "UTC 'Z'" : parsed.zone === 'offset' ? 'numeric offset' : 'no zone'
  const precision = !parsed.hasSeconds
    ? 'no seconds'
    : parsed.fractionDigits === 0
      ? 'whole seconds'
      : `${parsed.fractionDigits} fractional digits`
  return `RFC 3339, ${zone}, ${precision}`
}
