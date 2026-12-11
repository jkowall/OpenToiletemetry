/**
 * Privacy controls for the probe report.
 *
 * Two layers:
 *  1. A name guard. Key names, series names and the few categorical values the report
 *     may list are printed only when they look like plain identifiers and do not
 *     contain a known id. Anything else becomes a numbered placeholder.
 *  2. A final scrub over the finished report that removes any known id, insight
 *     sentence or date/time that slipped through. It is a backstop: in normal
 *     operation it removes nothing, and the report footer says how often it fired.
 */
import { REDACTED_THRONE_TOKEN, redactThroneTokens } from '../contracts/throne.ts'
import { asArray, asDict, asString } from './access.ts'

export const MISSING = '(missing or not a string)'
export const EMPTY = '(empty)'
export const WITHHELD_VALUE = '(value withheld)'
export const NON_STRING_SERIES = '(non-string series name)'
export const SCRUBBED = '[removed]'

const NAME_RE = /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/
/** One word: a categorical with spaces in it is free text, which is never printed. */
const TOKEN_RE = /^[a-z][a-z0-9_-]{0,23}$/
/** Names and tokens with many digits look like ids, dates or measurements. */
const MAX_NAME_DIGITS = 4
const MAX_TOKEN_DIGITS = 3
/** Shorter ids are only matched exactly: a substring match would hit ordinary words. */
const MIN_ID_SUBSTRING = 6
const MIN_SCRUB_LENGTH = 8
const MIN_SENTENCE_LENGTH = 16

function digitCount(text: string): number {
  let n = 0
  for (const ch of text) if (ch >= '0' && ch <= '9') n += 1
  return n
}

export interface Guard {
  /** A key or series name, or a numbered placeholder when it is not a plain identifier. */
  name(raw: string): string
  /**
   * A categorical value, lowercased, or a placeholder. Used for session type, status,
   * tags and the stool class series only.
   */
  category(raw: unknown): string
  withheldNames(): number
  withheldValues(): number
}

export function createGuard(deniedIds: Iterable<string>): Guard {
  const denied = [...new Set([...deniedIds].map((id) => id.toLowerCase()).filter((id) => id !== ''))]
  const names = new Map<string, string>()
  const categories = new Map<string, string>()
  let withheldNames = 0
  let withheldValues = 0

  const containsId = (text: string): boolean => {
    const lower = text.toLowerCase()
    return denied.some((id) => lower === id || (id.length >= MIN_ID_SUBSTRING && lower.includes(id)))
  }

  return {
    name(raw) {
      if (raw === NON_STRING_SERIES) return raw
      const known = names.get(raw)
      if (known !== undefined) return known
      const safe = NAME_RE.test(raw) && digitCount(raw) <= MAX_NAME_DIGITS && !containsId(raw)
      if (!safe) withheldNames += 1
      const label = safe ? raw : `(name withheld ${withheldNames})`
      names.set(raw, label)
      return label
    },
    category(raw) {
      if (typeof raw !== 'string') return MISSING
      const token = raw.trim().toLowerCase()
      if (token === '') return EMPTY
      const known = categories.get(token)
      if (known !== undefined) return known
      const safe = TOKEN_RE.test(token) && digitCount(token) <= MAX_TOKEN_DIGITS && !containsId(token)
      if (!safe) withheldValues += 1
      const label = safe ? token : WITHHELD_VALUE
      categories.set(token, label)
      return label
    },
    withheldNames: () => withheldNames,
    withheldValues: () => withheldValues,
  }
}

/** Every session id and user id in the input, including the index keys. */
export function collectIds(sessions: readonly unknown[], index: unknown): string[] {
  const ids = new Set<string>()
  const add = (v: unknown): void => {
    const s = asString(v)
    if (s !== null && s !== '') ids.add(s)
  }
  for (const raw of sessions) {
    const body = asDict(raw)
    if (body === null) continue
    add(body['id'])
    add(body['userId'])
  }
  const indexDict = asDict(index)
  if (indexDict !== null) {
    add(indexDict['userId'])
    const entries = asDict(indexDict['sessions'])
    if (entries !== null) {
      for (const [id, entry] of Object.entries(entries)) {
        add(id)
        const summary = asDict(asDict(entry)?.['summary'])
        add(summary?.['id'])
        add(summary?.['userId'])
      }
    }
  }
  return [...ids]
}

/** Insight sentences. Single words are left out: they could equal a report heading. */
export function collectInsightTexts(sessions: readonly unknown[]): string[] {
  const texts = new Set<string>()
  for (const raw of sessions) {
    const insights = asDict(asDict(raw)?.['insights'])
    if (insights === null) continue
    for (const value of Object.values(insights)) {
      const text = asString(value)?.trim()
      if (text !== undefined && text.length >= MIN_SENTENCE_LENGTH && /\s/.test(text)) texts.add(text)
    }
  }
  return [...texts]
}

/** Any full calendar date, with or without a time of day. The report prints months only. */
const DATE_TIME_RE =
  /\d{4}-\d{2}-\d{2}(?:[Tt ]\d{2}:\d{2}(?::\d{2})?(?:[.,]\d+)?(?:Z|z|[+-]\d{2}:?\d{2})?)?/g
/** A bare clock time such as 07:15:22. */
const CLOCK_TIME_RE = /\b\d{2}:\d{2}:\d{2}(?:[.,]\d+)?\b/g

export interface ScrubResult {
  text: string
  removed: number
}

/**
 * Removes known sensitive strings and any date or time pattern from the report.
 * Strings shorter than 8 characters are ignored because they would also match
 * ordinary report text (a count, a word).
 */
export function scrubReport(report: string, sensitive: Iterable<string>): ScrubResult {
  let text = report
  let removed = 0
  const candidates = [...new Set(sensitive)]
    .filter((s) => s.length >= MIN_SCRUB_LENGTH)
    .sort((a, b) => b.length - a.length)
  for (const secret of candidates) {
    if (!text.includes(secret)) continue
    const parts = text.split(secret)
    removed += parts.length - 1
    text = parts.join(SCRUBBED)
  }
  // A token can only reach the report through a key or series name; it never survives.
  // Uses the contract's redactor (thr_pat_ followed by any non-whitespace, non-quote run).
  const markers = (t: string): number => t.split(REDACTED_THRONE_TOKEN).length - 1
  const before = markers(text)
  text = redactThroneTokens(text)
  removed += markers(text) - before
  for (const pattern of [DATE_TIME_RE, CLOCK_TIME_RE]) {
    text = text.replace(pattern, () => {
      removed += 1
      return SCRUBBED
    })
  }
  return { text, removed }
}

/** Convenience for callers holding the raw probe input. */
export function collectSensitive(sessions: unknown, index: unknown): string[] {
  const list = asArray(sessions) ?? []
  return [...collectIds(list, index), ...collectInsightTexts(list)]
}
