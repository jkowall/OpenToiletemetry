/**
 * Exit codes and one-line, actionable messages for failures. Scripts that wrap the CLI
 * (cron, launchd) can branch on the code; people read the line.
 */
import { CliError } from './io.ts'

export const EXIT_OK = 0
export const EXIT_FAILURE = 1
export const EXIT_AUTH = 2
export const EXIT_LOCKED = 3
export const EXIT_ACCOUNT_MISMATCH = 4

/** Structural view of SyncError so this module needs no import from src/sync. */
interface CodedError {
  code: string
  message: string
}

function codeOf(e: unknown): string | null {
  if (e instanceof Error && typeof (e as Partial<CodedError>).code === 'string') {
    return (e as unknown as CodedError).code
  }
  return null
}

export function exitCodeFor(e: unknown): number {
  if (e instanceof CliError) return e.exitCode
  switch (codeOf(e)) {
    case 'auth':
      return EXIT_AUTH
    case 'locked':
      return EXIT_LOCKED
    case 'account_mismatch':
      return EXIT_ACCOUNT_MISMATCH
    default:
      return EXIT_FAILURE
  }
}

function httpStatusOf(e: unknown): number | null {
  const status = (e as { status?: unknown } | null)?.status
  return typeof status === 'number' && Number.isInteger(status) && status >= 100 && status <= 599 ? status : null
}

/**
 * Fixed wording for failures that come from the Throne API. Their messages may carry
 * server-written text (ids, values, echoed headers), so the CLI never prints them: only
 * the code and the HTTP status reach the terminal.
 */
function apiFailureLine(code: string, status: number | null): string | null {
  const http = status !== null ? ` (HTTP ${status})` : ''
  switch (code) {
    case 'rate_limited':
      return `The Throne API kept rate limiting the requests${http}.`
    case 'server_error':
      return `The Throne API answered with a server error${http}.`
    case 'network':
      return 'Could not reach the Throne API (network error).'
    case 'http_error':
      return `The Throne API refused a request${http}.`
    case 'invalid_response':
      return 'The Throne API returned a response this client could not read.'
    case 'not_found':
      return `The Throne API did not find a required resource${http}.`
    default:
      return null
  }
}

/**
 * The single line printed for a failure. Sync errors carry their own explanation, except
 * API failures, which get fixed wording (no server text). For the codes a person can act
 * on, this makes sure the next step is on the same line.
 */
export function errorLine(e: unknown): string {
  const code = codeOf(e)
  const fixed = code === null ? null : apiFailureLine(code, httpStatusOf(e))
  const message = fixed ?? (e instanceof Error ? e.message : String(e)).replace(/\s*\n\s*/g, ' ').trim()
  switch (code) {
    case 'auth':
      return message.includes('Settings > API access')
        ? message
        : `${message} Create a new token in the Throne app under Settings > API access.`
    case 'locked':
      return message.includes('sync.lock') ? message : `${message} If no sync is running, delete sync.lock.`
    case 'rate_limited':
    case 'server_error':
    case 'network':
      return `${message} Run "opentoiletemetry sync" again later; what was already stored is kept.`
    default:
      return message
  }
}
