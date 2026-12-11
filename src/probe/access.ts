/**
 * Tolerant accessors for raw API bodies. The probe exists because the real shape of
 * the data is not yet known, so nothing here assumes a field is present or well typed
 * and nothing here throws.
 */
import { DECIMAL_RE } from '../contracts/throne.ts'

export type Dict = Record<string, unknown>

export function asDict(v: unknown): Dict | null {
  return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Dict) : null
}

export function asArray(v: unknown): unknown[] | null {
  return Array.isArray(v) ? v : null
}

export function asString(v: unknown): string | null {
  return typeof v === 'string' ? v : null
}

export function asBoolean(v: unknown): boolean | null {
  return typeof v === 'boolean' ? v : null
}

export function isNil(v: unknown): v is null | undefined {
  return v === null || v === undefined
}

/** `typeof`, with null, arrays and absent values told apart. */
export function jsType(v: unknown): string {
  if (v === undefined) return 'absent'
  if (v === null) return 'null'
  if (Array.isArray(v)) return 'array'
  return typeof v
}

/** A finite number, or a string that satisfies the contract's decimal rule. */
export function toNumber(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null
  if (typeof v !== 'string') return null
  const trimmed = v.trim()
  if (!DECIMAL_RE.test(trimmed)) return null
  const n = Number(trimmed)
  return Number.isFinite(n) ? n : null
}

export interface ParsedTimestamp {
  /** epoch milliseconds, keeping any sub-millisecond fraction */
  ms: number
  zone: 'Z' | 'offset' | 'none'
  hasSeconds: boolean
  /** digits after the decimal point of the seconds; 0 when there is no fraction */
  fractionDigits: number
}

const TIMESTAMP_RE =
  /^(\d{4}-\d{2}-\d{2})[Tt](\d{2}:\d{2})(?::(\d{2})(?:[.,](\d+))?)?(Z|z|[+-]\d{2}(?::?\d{2})?)?$/

/**
 * Parses an RFC 3339 style timestamp without relying on the machine's timezone. A
 * timestamp with no zone designator is parsed (its `ms` reads the digits as UTC) only so
 * that its format can be described; it carries zone 'none' and is NOT an instant: use
 * parseTimeMs, which refuses it, for anything that places or orders. Returns null for
 * anything that is not a timestamp.
 */
export function parseTimestamp(v: unknown): ParsedTimestamp | null {
  if (typeof v !== 'string') return null
  const m = TIMESTAMP_RE.exec(v.trim())
  if (m === null) return null
  const [, date, hourMinute, seconds, fraction, zoneRaw] = m
  let zone: ParsedTimestamp['zone'] = 'none'
  let zoneIso = 'Z'
  if (zoneRaw === 'Z' || zoneRaw === 'z') {
    zone = 'Z'
  } else if (zoneRaw !== undefined) {
    zone = 'offset'
    const digits = zoneRaw.slice(1).replace(':', '')
    zoneIso = `${zoneRaw.charAt(0)}${digits.slice(0, 2)}:${digits.slice(2, 4) || '00'}`
  }
  const whole = Date.parse(`${date}T${hourMinute}:${seconds ?? '00'}${zoneIso}`)
  if (!Number.isFinite(whole)) return null
  const fractionMs = fraction === undefined ? 0 : Number(`0.${fraction}`) * 1000
  return {
    ms: whole + fractionMs,
    zone,
    hasSeconds: seconds !== undefined,
    fractionDigits: fraction === undefined ? 0 : fraction.length,
  }
}

/**
 * The instant of a timestamp in epoch milliseconds, or null when it is unreadable or
 * zone-less. The contract (end of src/contracts/derived.ts) treats a timestamp without Z
 * or an explicit offset as unusable, so it never takes part in placement or ordering.
 */
export function parseTimeMs(v: unknown): number | null {
  const t = parseTimestamp(v)
  return t === null || t.zone === 'none' ? null : t.ms
}

/** True for a timestamp that is well formed but has neither Z nor an offset. */
export function isZoneless(v: unknown): boolean {
  return parseTimestamp(v)?.zone === 'none'
}
