/**
 * Canonical JSON and hashing, exactly as specified in src/contracts/settings.ts:
 * keys sorted by plain string comparison (UTF-16 code units), arrays in order, no
 * whitespace, strings and numbers via JSON.stringify. Serialised recursively to a
 * string, so integer-like keys ("10", "2") keep the sorted order instead of the
 * engine's integer-first property order.
 */
import { createHash } from 'node:crypto'

function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

function serialise(value: unknown, inArray: boolean): string | undefined {
  if (value === null) return 'null'
  switch (typeof value) {
    case 'string':
    case 'boolean':
      return JSON.stringify(value)
    case 'number':
      // JSON.stringify maps NaN and Infinity to null, as JSON.parse output never has them.
      return JSON.stringify(value)
    case 'bigint':
      throw new TypeError('canonicalJson: BigInt is not representable in JSON')
    case 'undefined':
    case 'function':
    case 'symbol':
      // Same as JSON.stringify: dropped from objects, null inside arrays.
      return inArray ? 'null' : undefined
    default:
      break
  }
  if (Array.isArray(value)) {
    const parts: string[] = []
    for (const item of value) parts.push(serialise(item, true) ?? 'null')
    return '[' + parts.join(',') + ']'
  }
  const obj = value as Record<string, unknown>
  const keys = Object.keys(obj).sort(compareCodeUnits)
  const parts: string[] = []
  for (const key of keys) {
    const s = serialise(obj[key], false)
    if (s !== undefined) parts.push(JSON.stringify(key) + ':' + s)
  }
  return '{' + parts.join(',') + '}'
}

/** Canonical JSON of a parsed JSON value. Throws only for values JSON cannot hold (BigInt). */
export function canonicalJson(value: unknown): string {
  return serialise(value, true) ?? 'null'
}

/** Full lowercase hex SHA-256 of the UTF-8 bytes of `text`. */
export function sha256Hex(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

/** The content address of a response body: sha256 of its canonical JSON. */
export function bodyHash(parsedBody: unknown): string {
  return sha256Hex(canonicalJson(parsedBody))
}
