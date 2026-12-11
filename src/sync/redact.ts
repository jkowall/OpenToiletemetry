/**
 * Token redaction for the sync layer.
 *
 * The token PATTERN lives in the contract (src/contracts/throne.ts): `thr_pat_` followed by
 * any run of characters that are not whitespace and not a quote, so a token containing a
 * dot, a slash, a plus or an equals sign never leaks its tail. This module delegates to it
 * and adds what the contract does not cover: literal credentials (a token does not have to
 * look like thr_pat_ at all) and the stripping of control characters.
 *
 * LITERAL CREDENTIALS. Every credential this process learns (THRONE_TOKEN in an
 * environment handed to resolveDataDir, resolveApiBase or loadToken, the token loadToken
 * returns, the token a client is built with) is registered here, in memory only. From then
 * on containsCredential finds it, sanitizeMessage removes it from every error message,
 * settings refuse to hold it, and the storage boundary refuses a body that carries it.
 * Values shorter than MIN_CREDENTIAL_LENGTH are never accepted as a token (loadToken and
 * createThroneClient refuse them), so the accepted lengths and the scrubbed lengths are the
 * same set.
 */
import { REDACTED_THRONE_TOKEN, containsThroneToken, redactThroneTokens } from '../contracts/throne.ts'

export const REDACTED_TOKEN = REDACTED_THRONE_TOKEN
export const REDACTED_SECRET = '[REDACTED]'

/**
 * Shortest value accepted as an API token. Anything shorter is no credential, would match
 * ordinary text when searched for literally, and is refused where tokens are loaded.
 */
export const MIN_CREDENTIAL_LENGTH = 8

/** Control characters (C0, DEL, C1) and bidirectional overrides: never sent to a terminal. */
const CONTROL_RE = /[\u0000-\u001f\u007f-\u009f‪-‮⁦-⁩]/g

/** Literal credentials known to this process. Never logged, never persisted. */
const knownCredentials = new Set<string>()

/**
 * Remember a literal credential so it is found and scrubbed whatever its shape. Values
 * shorter than MIN_CREDENTIAL_LENGTH are ignored. Returns true when the value is tracked.
 */
export function registerCredential(value: string | undefined | null): boolean {
  if (typeof value !== 'string') return false
  const v = value.trim()
  if (v.length < MIN_CREDENTIAL_LENGTH) return false
  knownCredentials.add(v)
  return true
}

/** Forget every registered credential. For tests. */
export function forgetCredentials(): void {
  knownCredentials.clear()
}

/** True when `text` contains a registered literal credential. */
export function containsKnownCredential(text: string): boolean {
  for (const c of knownCredentials) if (text.includes(c)) return true
  return false
}

/** True when `text` contains something shaped like a Throne token. */
export function containsToken(text: string): boolean {
  return containsThroneToken(text)
}

/** True when `text` contains a token-shaped string or a registered literal credential. */
export function containsCredential(text: string): boolean {
  return containsThroneToken(text) || containsKnownCredential(text)
}

/** Replace everything shaped like a Throne token. Idempotent. */
export function redactTokens(text: string): string {
  return redactThroneTokens(text)
}

/** Replace control characters with a space so a message cannot drive the terminal. */
export function stripControl(text: string): string {
  return text.replace(CONTROL_RE, ' ')
}

/**
 * The contract's token pattern, needed here with match positions (the contract exports
 * functions only). redact.test.ts checks that it redacts exactly what redactThroneTokens
 * redacts, so the two cannot drift apart unnoticed.
 */
const TOKEN_RUN_SOURCE = 'thr_pat_(?:\\[REDACTED\\]|[^\\s"\'`]+)'

/**
 * Redact literal credentials AND token-shaped runs in one pass over the ORIGINAL text.
 * Doing one after the other is wrong in both orders: removing a literal first can cut the
 * `thr_pat_` prefix off a longer token and leave its tail unmatched by the pattern, and
 * redacting the pattern first can cut a literal that holds a quote in two, leaving its
 * tail. Here every match of either kind marks a range, overlapping ranges are merged, and
 * each merged range is replaced whole.
 */
function redactAll(text: string, literals: Iterable<string>): string {
  const ranges: { start: number; end: number; pattern: boolean }[] = []
  for (const literal of literals) {
    if (literal === '') continue
    for (let at = text.indexOf(literal); at >= 0; at = text.indexOf(literal, at + 1)) {
      ranges.push({ start: at, end: at + literal.length, pattern: false })
    }
  }
  for (const m of text.matchAll(new RegExp(TOKEN_RUN_SOURCE, 'g'))) {
    ranges.push({ start: m.index, end: m.index + m[0].length, pattern: true })
  }
  if (ranges.length === 0) return text
  ranges.sort((x, y) => x.start - y.start || y.end - x.end)
  let out = ''
  let pos = 0
  let i = 0
  while (i < ranges.length) {
    const first = ranges[i]!
    let end = first.end
    let pattern = first.pattern
    let j = i + 1
    while (j < ranges.length && ranges[j]!.start < end) {
      end = Math.max(end, ranges[j]!.end)
      pattern = pattern || ranges[j]!.pattern
      j++
    }
    out += text.slice(pos, first.start) + (pattern ? REDACTED_THRONE_TOKEN : REDACTED_SECRET)
    pos = end
    i = j
  }
  return out + text.slice(pos)
}

/**
 * Everything a message goes through before it is stored in an error or logged: every
 * registered credential and everything shaped like a token is replaced, then control
 * characters are removed. Idempotent.
 */
export function sanitizeMessage(text: string): string {
  return stripControl(redactTokens(redactAll(text, knownCredentials)))
}

/**
 * A scrubber that removes one literal secret (whatever its shape), every registered
 * credential, and everything shaped like a token.
 */
export function createScrubber(secret: string | undefined): (text: string) => string {
  const literal = secret !== undefined && secret !== '' ? secret : null
  return (text: string): string =>
    stripControl(redactTokens(redactAll(text, literal === null ? knownCredentials : [literal, ...knownCredentials])))
}
