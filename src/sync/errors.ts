/**
 * Error types for the sync layer. Every message is passed through sanitizeMessage before
 * it is stored (token-shaped text is redacted with the strict pattern in redact.ts and
 * control characters are replaced), so an error can be printed or logged safely.
 */
import { sanitizeMessage } from './redact.ts'

/** Stable machine codes. Used in SyncResult.errors and for CLI exit handling. */
export type SyncErrorCode =
  | 'token_missing'
  | 'invalid_api_base'
  | 'auth'
  | 'not_found'
  | 'rate_limited'
  | 'server_error'
  | 'network'
  | 'http_error'
  | 'invalid_response'
  | 'account_mismatch'
  | 'locked'
  | 'raw_store'
  | 'invalid_settings'

export class SyncError extends Error {
  readonly code: SyncErrorCode
  constructor(code: SyncErrorCode, message: string) {
    super(sanitizeMessage(message))
    this.name = 'SyncError'
    this.code = code
  }
}

export class TokenMissingError extends SyncError {
  constructor(message: string) {
    super('token_missing', message)
    this.name = 'TokenMissingError'
  }
}

export class InvalidApiBaseError extends SyncError {
  constructor(message: string) {
    super('invalid_api_base', message)
    this.name = 'InvalidApiBaseError'
  }
}

/** Any failure talking to the Throne API. `status` is the HTTP status when there was one. */
export class ThroneApiError extends SyncError {
  readonly status: number | undefined
  constructor(code: SyncErrorCode, message: string, status?: number) {
    super(code, message)
    this.name = 'ThroneApiError'
    this.status = status
  }
}

/**
 * The server asked (Retry-After on a 429 or 5xx) for a wait longer than the client waits
 * within one run (MAX_RETRY_AFTER_S in client.ts). The wait is never shortened: the
 * request is not retried and the run stops. `retryAt` is the earliest time the server
 * permits another request (ISO 8601, UTC), or null when the requested wait is too long
 * to be written as a date.
 */
export class ThroneRetryLaterError extends ThroneApiError {
  readonly retryAt: string | null
  readonly waitSeconds: number
  constructor(code: 'rate_limited' | 'server_error', endpoint: string, waitSeconds: number, nowMs: number, status: number) {
    const at = new Date(nowMs + waitSeconds * 1000)
    const retryAt = Number.isFinite(at.getTime()) ? at.toISOString() : null
    super(
      code,
      endpoint +
        ' answered HTTP ' +
        status +
        ' and asked to wait ' +
        (Number.isFinite(waitSeconds) ? waitSeconds + ' s' : 'an unbounded time') +
        ' before the next request. That is longer than a sync waits within one run, so it stopped instead of ' +
        'retrying early. ' +
        (retryAt !== null
          ? 'Run sync again after ' + retryAt + '.'
          : 'The requested wait is too long to show as a date; run sync again much later.'),
      status,
    )
    this.name = 'ThroneRetryLaterError'
    this.retryAt = retryAt
    this.waitSeconds = waitSeconds
  }
}

export class ThroneAuthError extends ThroneApiError {
  constructor(status = 401) {
    super(
      'auth',
      'The Throne API rejected the token (HTTP ' +
        status +
        '). It may be expired or revoked. Create a new token in the Throne app under ' +
        'Settings > API access, then store it again.',
      status,
    )
    this.name = 'ThroneAuthError'
  }
}

export class ThroneNotFoundError extends ThroneApiError {
  constructor(endpoint: string) {
    super('not_found', 'The Throne API returned 404 for ' + endpoint + '.', 404)
    this.name = 'ThroneNotFoundError'
  }
}

export class AccountMismatchError extends SyncError {
  /** `message` replaces the default text (the store belongs to another account). */
  constructor(message?: string) {
    super(
      'account_mismatch',
      message ??
        'This data directory belongs to a different Throne account than the current token. ' +
          'Refusing to sync, because every stored session would look deleted. Use a token for ' +
          'the original account, or point OTM_DATA_DIR at a new directory for this account.',
    )
    this.name = 'AccountMismatchError'
  }
}

export class SyncLockedError extends SyncError {
  /** pid recorded in sync.lock, or 0 when the lock does not name a readable pid */
  readonly pid: number
  constructor(pid: number) {
    super(
      'locked',
      'Another sync (pid ' +
        (pid > 0 ? String(pid) : 'unknown') +
        ') is already writing to this data directory. Wait for it to finish. If no sync ' +
        'is running, delete sync.lock in the data directory.',
    )
    this.name = 'SyncLockedError'
    this.pid = pid
  }
}

export class RawStoreError extends SyncError {
  constructor(message: string) {
    super('raw_store', message)
    this.name = 'RawStoreError'
  }
}

export class InvalidSettingsError extends SyncError {
  constructor(message: string) {
    super('invalid_settings', message)
    this.name = 'InvalidSettingsError'
  }
}
