/**
 * How the CLI reads a sync run: whether it succeeded, how errors are summarised, and how
 * the request pacing override is parsed. Pure functions, no I/O.
 */

import { DEFAULT_REQUEST_INTERVAL_MS } from '../sync/index.ts'

/** The client's default gap between request starts, re-exported for the CLI's tests. */
export { DEFAULT_REQUEST_INTERVAL_MS }
/** Upper bound for OTM_REQUEST_INTERVAL_MS; larger values are ignored. */
export const MAX_REQUEST_INTERVAL_MS = 60_000

/** The fields of SyncResult the CLI depends on; `ok` may be absent in older sync layers. */
export interface SyncOutcome {
  ok?: unknown
  completed: boolean
  errors: ReadonlyArray<{ code: string }>
}

/**
 * True only for a run that may exit 0. Uses SyncResult.ok when the sync layer provides
 * it (true only when the list was complete and every required detail was stored or was a
 * benign not_found); otherwise falls back to "completed with no errors".
 */
export function syncSucceeded(result: SyncOutcome): boolean {
  if (typeof result.ok === 'boolean') return result.ok
  return result.completed && result.errors.length === 0
}

/**
 * "http_error 2, not_found 1": counts by code, most frequent first, then by name. Codes
 * are reduced to a safe charset so a hostile value can never inject text; no id or value
 * is ever included.
 */
export function describeSyncErrors(errors: ReadonlyArray<{ code: string }>): string {
  const counts = new Map<string, number>()
  for (const e of errors) {
    const code = typeof e.code === 'string' && /^[a-z_]{1,32}$/.test(e.code) ? e.code : 'unknown'
    counts.set(code, (counts.get(code) ?? 0) + 1)
  }
  return [...counts]
    .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    .map(([code, n]) => `${code} ${n}`)
    .join(', ')
}

export interface RequestInterval {
  /** the interval to pass to the client, or undefined for the client default */
  ms?: number
  /** a one-line explanation when the variable was set but ignored */
  warning?: string
}

/**
 * Parse OTM_REQUEST_INTERVAL_MS. Unset, empty or blank means the default (Number('') is
 * 0, which must never disable pacing). Only whole decimal milliseconds are accepted. A
 * value below the default is honoured only for a test origin (`testOrigin`), so the real
 * API is never paced faster than one request per second.
 */
export function parseRequestInterval(raw: string | undefined, testOrigin: boolean): RequestInterval {
  if (raw === undefined) return {}
  const text = raw.trim()
  if (text === '') return {}
  if (!/^\d{1,9}$/.test(text)) {
    return { warning: 'OTM_REQUEST_INTERVAL_MS must be a whole number of milliseconds; using the default.' }
  }
  const ms = Number(text)
  if (ms > MAX_REQUEST_INTERVAL_MS) {
    return { warning: `OTM_REQUEST_INTERVAL_MS above ${MAX_REQUEST_INTERVAL_MS} is ignored; using the default.` }
  }
  if (ms < DEFAULT_REQUEST_INTERVAL_MS && !testOrigin) {
    return {
      warning:
        `OTM_REQUEST_INTERVAL_MS below ${DEFAULT_REQUEST_INTERVAL_MS} applies only to a test THRONE_API_BASE; ` +
        'using the default.',
    }
  }
  return { ms }
}
