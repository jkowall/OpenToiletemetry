/**
 * Guards for JSON that came from outside (API responses, files on disk) before it is
 * hashed, stored or serialised again.
 *
 * - Nesting depth. JSON.parse accepts hundreds of thousands of levels, while the
 *   recursive canonical serialiser and JSON.stringify overflow the stack long before
 *   that. Real Throne bodies are three or four levels deep.
 * - Token-shaped strings and registered literal credentials in keys or values (decoded,
 *   so `thr_pat_...` is caught).
 * - What JSON.parse hides: a parsed value holds only the LAST of several members with the
 *   same name, while the text that is stored verbatim still holds all of them. scanJsonText
 *   reads the text itself and decodes every string literal, so an earlier duplicate member
 *   and an escaped spelling are inspected too.
 *
 * Both walks are iterative, so they never overflow the stack themselves.
 */
import { containsCredential } from './redact.ts'

/** Deepest nesting the sync layer accepts. A scalar is depth 0, `{}` is depth 1. */
export const MAX_JSON_DEPTH = 64

export interface JsonInspection {
  /** nesting deeper than the limit (the walk stops there) */
  tooDeep: boolean
  /** a key or string value is shaped like a Throne token, or contains the literal secret */
  hasToken: boolean
}

export interface InspectOptions {
  /** a literal secret (the active API token) to look for besides the token pattern */
  secret?: string
  maxDepth?: number
}

function stringHasToken(s: string, secret: string | undefined): boolean {
  return containsCredential(s) || (secret !== undefined && secret !== '' && s.includes(secret))
}

/** Inspect a parsed JSON value. Never throws. */
export function inspectJson(value: unknown, opts: InspectOptions = {}): JsonInspection {
  const maxDepth = opts.maxDepth ?? MAX_JSON_DEPTH
  const out: JsonInspection = { tooDeep: false, hasToken: false }
  const stack: { v: unknown; depth: number }[] = [{ v: value, depth: 0 }]
  while (stack.length > 0) {
    const { v, depth } = stack.pop()!
    if (typeof v === 'string') {
      if (!out.hasToken && stringHasToken(v, opts.secret)) out.hasToken = true
      continue
    }
    if (typeof v !== 'object' || v === null) continue
    const childDepth = depth + 1
    if (childDepth > maxDepth) {
      out.tooDeep = true
      return out
    }
    if (Array.isArray(v)) {
      for (const item of v) stack.push({ v: item, depth: childDepth })
    } else {
      for (const [key, item] of Object.entries(v as Record<string, unknown>)) {
        if (!out.hasToken && stringHasToken(key, opts.secret)) out.hasToken = true
        stack.push({ v: item, depth: childDepth })
      }
    }
  }
  return out
}

/** True when the value is safe to hash and serialise: bounded depth, no token. */
export function isCleanJson(value: unknown, opts: InspectOptions = {}): boolean {
  const r = inspectJson(value, opts)
  return !r.tooDeep && !r.hasToken
}

export interface JsonTextScan {
  /** a string literal (key or value, any duplicate member included) decodes to a token or credential */
  hasToken: boolean
  /** an object in the text has two members with the same name */
  duplicateKey: boolean
  /**
   * a number literal that is not accepted by isLosslessNumber: one beyond the range of a
   * double (1e400 becomes Infinity, 1e-400 becomes 0), or one whose decimal value is not
   * the shortest round-trip form of its double (9007199254740993, 0.10000000000000001,
   * and also the exact 18446744073709551616, whose shortest form is 18446744073709552000).
   * A literal is accepted only when it is, as a decimal value, the shortest round-trip
   * form of its double, so no two accepted spellings of different values share a hash.
   * This is not "parses to exactly the written value": see isLosslessNumber.
   */
  lossyNumber: boolean
}

const NUMBER_RE = /-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/y

/**
 * The exact decimal value of a JSON number literal (or of the text String(number)
 * prints) in one normal form: sign, significant digits without leading or trailing
 * zeros, and a power of ten. All spellings of one value give the same form ("1", "1.0",
 * "10e-1"); every zero gives "0".
 */
function decimalForm(literal: string): string {
  const m = /^(-?)(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(literal)
  if (m === null) return 'NaN'
  const frac = m[3] ?? ''
  let digits = (m[2]! + frac).replace(/^0+/, '')
  if (digits === '') return '0'
  // BigInt keeps an exponent of any length exact.
  let exp = BigInt(m[4] ?? '0') - BigInt(frac.length)
  const trimmed = digits.replace(/0+$/, '')
  exp += BigInt(digits.length - trimmed.length)
  digits = trimmed
  return m[1]! + digits + 'e' + exp.toString()
}

/**
 * True when `literal` is accepted: it is finite as a double and is, as a decimal value,
 * the shortest round-trip form of its double (String(Number(literal)) up to spelling, so
 * "1", "1.0" and "10e-1" all pass). At most one decimal value is accepted per double, so
 * no two accepted spellings of different values share a content hash.
 *
 * This is NOT "parses to exactly the written value", and must not be changed to that
 * rule: the exact 18446744073709551616 (2^64) is refused because its shortest form is
 * 18446744073709552000, while 18446744073709552000 (not 2^64) is accepted. Accepting both
 * would let two different written values hash alike.
 */
export function isLosslessNumber(literal: string): boolean {
  const n = Number(literal)
  if (!Number.isFinite(n)) return false
  // String(n) is the shortest text that parses back to n. Every literal with the same
  // double but another decimal value differs from it, and is refused.
  return decimalForm(literal) === decimalForm(String(n))
}

const QUOTE = 0x22
const BACKSLASH = 0x5c

/**
 * Lexical scan of a JSON text that JSON.parse has ALREADY accepted (for any other text the
 * result is meaningless, though the scan still terminates and never throws). Every string
 * literal is decoded and checked, every object is checked for repeated member names, and
 * every number literal is checked with isLosslessNumber.
 */
export function scanJsonText(text: string, opts: InspectOptions = {}): JsonTextScan {
  const out: JsonTextScan = { hasToken: false, duplicateKey: false, lossyNumber: false }
  /** one frame per open container: the member names seen (objects) or null (arrays) */
  const names: (Set<string> | null)[] = []
  /** for an object frame: the next string literal is a member name */
  const expectName: boolean[] = []
  const n = text.length
  let i = 0
  while (i < n) {
    const c = text.charCodeAt(i)
    if (c === QUOTE) {
      let j = i + 1
      let escaped = false
      while (j < n) {
        const d = text.charCodeAt(j)
        if (d === BACKSLASH) {
          escaped = true
          j += 2
          continue
        }
        if (d === QUOTE) break
        j++
      }
      let value = text.slice(i + 1, j)
      if (escaped) {
        try {
          value = JSON.parse(text.slice(i, j + 1)) as string
        } catch {
          // Not a valid literal: keep the raw spelling, which is still inspected.
        }
      }
      if (!out.hasToken && stringHasToken(value, opts.secret)) out.hasToken = true
      const top = names.length - 1
      if (top >= 0 && expectName[top] === true) {
        const seen = names[top]
        if (seen !== null && seen !== undefined) {
          if (seen.has(value)) out.duplicateKey = true
          else seen.add(value)
        }
        expectName[top] = false
      }
      i = j + 1
      continue
    }
    if (c === 0x2d || (c >= 0x30 && c <= 0x39)) {
      // A number literal (strings were skipped above, so this is never inside one).
      NUMBER_RE.lastIndex = i
      const m = NUMBER_RE.exec(text)
      if (m !== null) {
        if (!out.lossyNumber && !isLosslessNumber(m[0])) out.lossyNumber = true
        i += m[0].length
        continue
      }
    }
    if (c === 0x7b) {
      names.push(new Set())
      expectName.push(true)
    } else if (c === 0x5b) {
      names.push(null)
      expectName.push(false)
    } else if (c === 0x7d || c === 0x5d) {
      names.pop()
      expectName.pop()
    } else if (c === 0x2c) {
      const top = names.length - 1
      if (top >= 0 && names[top] !== null) expectName[top] = true
    }
    i++
  }
  return out
}
