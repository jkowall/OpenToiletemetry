/**
 * THE choke point for "may this text be a session body of this store?" (invariants I2 and
 * I4 in store.ts). The same function decides at every boundary:
 *
 *   - when sync accepts a fetched detail (run.ts),
 *   - when the store writes a version (store.ts, putVersion),
 *   - when the store decides that a stored version is still current (cache hits), and
 *   - when derive reads the current sessions (store.ts, loadCurrentSessions).
 *
 * So a body that would be refused today is never served either, whichever build wrote it.
 */
import { bodyHash } from './canonical.ts'
import { inspectJson, scanJsonText } from './json-guard.ts'
import { containsCredential } from './redact.ts'

/** A blob holds one response body, which the client caps at 32 MiB. Readers and writers share this. */
export const MAX_BLOB_BYTES = 64 * 1024 * 1024

export type BodyProblem =
  /** not well-formed Unicode, so the bytes written would differ from the text */
  | 'not_text'
  | 'too_large'
  | 'not_json'
  | 'too_deep'
  /** a token-shaped string or a known literal credential, in the raw text or in any decoded string */
  | 'token'
  /** two members with the same name: readers disagree about which one counts */
  | 'duplicate_key'
  /**
   * a number whose written value a double cannot hold exactly (beyond its range or its
   * precision): two bodies that differ only there would get the same content hash, so
   * the later one would be taken for the earlier and lost (release-S8)
   */
  | 'lossy_number'
  /** not an object, or its id is not the id it is stored under */
  | 'wrong_id'
  /** userId is missing or not a string: ownership is unknown */
  | 'no_owner'
  /** userId names another account than the store's owner */
  | 'foreign_owner'

export type BodyCheck =
  | { ok: true; body: Record<string, unknown>; hash: string }
  | { ok: false; problem: BodyProblem }

export interface BodyExpectation {
  /** the session id the body is stored under */
  id: string
  /** the account that owns the store; null (no owner recorded) accepts nothing */
  owner: string | null
  /** one more literal secret to look for (the active API token) */
  secret?: string
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

/** True when the string has no lone surrogate, so encoding it as UTF-8 loses nothing. */
export function isWellFormedText(text: string): boolean {
  const native = (text as unknown as { isWellFormed?: () => boolean }).isWellFormed
  if (typeof native === 'function') return native.call(text)
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i)
    if (c >= 0xd800 && c <= 0xdbff) {
      const next = i + 1 < text.length ? text.charCodeAt(i + 1) : 0
      if (next < 0xdc00 || next > 0xdfff) return false
      i++
    } else if (c >= 0xdc00 && c <= 0xdfff) {
      return false
    }
  }
  return true
}

const strictUtf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })

/**
 * Decode bytes as UTF-8 without changing them: invalid sequences are refused (null) and
 * a byte order mark is kept (and then fails JSON parsing), so text that is accepted
 * encodes back to exactly the bytes that were read.
 */
export function decodeUtf8Strict(bytes: Uint8Array): string | null {
  try {
    return strictUtf8.decode(bytes)
  } catch {
    return null
  }
}

/** Token and duplicate-member inspection of a JSON text and its parsed value, in full. */
export function inspectJsonText(
  text: string,
  parsed: unknown,
  secret?: string,
): { tooDeep: boolean; hasToken: boolean; duplicateKey: boolean; lossyNumber: boolean } {
  const opts = secret !== undefined && secret !== '' ? { secret } : {}
  const rawHit = containsCredential(text) || (opts.secret !== undefined && text.includes(opts.secret))
  const value = inspectJson(parsed, opts)
  const lexical = scanJsonText(text, opts)
  return {
    tooDeep: value.tooDeep,
    hasToken: rawHit || value.hasToken || lexical.hasToken,
    duplicateKey: lexical.duplicateKey,
    lossyNumber: lexical.lossyNumber,
  }
}

/**
 * Decide whether `text` is an acceptable session body for `expect.id` in a store owned by
 * `expect.owner`. Never throws. On success returns the parsed body and its content hash.
 */
export function checkSessionBody(text: unknown, expect: BodyExpectation): BodyCheck {
  if (typeof text !== 'string' || !isWellFormedText(text)) return { ok: false, problem: 'not_text' }
  // UTF-8 needs at most 3 bytes per UTF-16 code unit: only count when it could matter.
  if (text.length > MAX_BLOB_BYTES || (text.length * 3 > MAX_BLOB_BYTES && Buffer.byteLength(text, 'utf8') > MAX_BLOB_BYTES)) {
    return { ok: false, problem: 'too_large' }
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return { ok: false, problem: 'not_json' }
  }
  const inspected = inspectJsonText(text, parsed, expect.secret)
  if (inspected.tooDeep) return { ok: false, problem: 'too_deep' }
  if (inspected.hasToken) return { ok: false, problem: 'token' }
  if (inspected.duplicateKey) return { ok: false, problem: 'duplicate_key' }
  if (inspected.lossyNumber) return { ok: false, problem: 'lossy_number' }
  if (!isRecord(parsed) || parsed.id !== expect.id) return { ok: false, problem: 'wrong_id' }
  if (typeof parsed.userId !== 'string' || parsed.userId === '' || expect.owner === null) {
    return { ok: false, problem: 'no_owner' }
  }
  if (parsed.userId !== expect.owner) return { ok: false, problem: 'foreign_owner' }
  return { ok: true, body: parsed, hash: bodyHash(parsed) }
}

/** A value-free sentence fragment for a problem ("... is not valid JSON"). */
export function describeBodyProblem(problem: BodyProblem): string {
  switch (problem) {
    case 'not_text':
      return 'is not valid UTF-8 text'
    case 'too_large':
      return 'is too large to be a session body'
    case 'not_json':
      return 'is not valid JSON'
    case 'too_deep':
      return 'is nested too deeply to be a session body'
    case 'token':
      return 'contains an API token'
    case 'duplicate_key':
      return 'repeats a member name, so its content is ambiguous'
    case 'lossy_number':
      return 'holds a number that cannot be told apart from another after parsing (too large, or written more precisely than a double keeps)'
    case 'wrong_id':
      return 'does not hold the session its index entry names'
    case 'no_owner':
      return 'does not say which account it belongs to'
    case 'foreign_owner':
      return 'belongs to a different account'
  }
}
