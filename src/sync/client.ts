/**
 * Throne Personal API client.
 *
 * - One request at a time, paced at `minIntervalMs` between request starts.
 * - `Authorization: Bearer <token>`, `redirect: 'error'` so the token never follows a redirect.
 * - The token goes to the real Throne origin over https, or to a loopback test server
 *   over http, and to the latter ONLY when it is a synthetic test token (thr_pat_test_).
 * - 429: wait Retry-After (delta seconds or an HTTP date; default 30 s, cap 300 s), at
 *   most 8 attempts.
 * - 5xx and network errors: exponential backoff with jitter, at most 5 attempts.
 * - 401/403: ThroneAuthError. 404: ThroneNotFoundError. Other 4xx: ThroneApiError.
 * - Errors and log lines carry the endpoint template, the HTTP status and at most the
 *   server's error code when it is one of a fixed list of known codes. Anything else the
 *   server says is never surfaced, so neither session ids nor values nor control
 *   characters reach a terminal or an exception message.
 * - Every message and log line is scrubbed of the literal token (whatever its shape) and
 *   of anything shaped like a token. A token shorter than MIN_CREDENTIAL_LENGTH is refused
 *   when the client is built, so every accepted token is also searched for literally.
 * - A 2xx response is rejected as a unit when it is larger than the body cap, is not
 *   strict UTF-8 (invalid bytes, or a byte order mark), is nested too deeply, repeats a
 *   member name, or carries a token (raw text, every decoded string literal including
 *   earlier duplicates, keys), before anything from it is returned, stored or used in a
 *   URL. The text handed on is therefore exactly the bytes that were received (I4).
 * - Nothing that is, or looks like, a credential is ever placed in a request target: path
 *   and query values are checked before they are encoded.
 * - A list page that carries an error object is an error, whether or not it also carries
 *   sessions.
 */
import { THRONE_API_PREFIX } from '../contracts/throne.ts'
import type {
  ThroneMe,
  ThroneSession,
  ThroneSessionList,
  ThroneSessionSummary,
} from '../contracts/throne.ts'
import { TEST_TOKEN_PREFIX, assertAllowedApiBase, isHeaderSafeToken, isThroneOrigin } from './config.ts'
import { InvalidApiBaseError, ThroneApiError, ThroneAuthError, ThroneNotFoundError, ThroneRetryLaterError } from './errors.ts'
import type { SyncErrorCode } from './errors.ts'
import { decodeUtf8Strict, inspectJsonText } from './record-guard.ts'
import { MIN_CREDENTIAL_LENGTH, containsCredential, createScrubber, registerCredential } from './redact.ts'

export interface ListSessionsParams {
  pageSize?: number
  pageToken?: string
  startAfter?: string
  startBefore?: string
}

export interface ThroneClient {
  me(): Promise<ThroneMe>
  listSessions(p?: ListSessionsParams): Promise<ThroneSessionList>
  listAllSessions(): Promise<ThroneSessionSummary[]>
  getSession(id: string): Promise<{ body: ThroneSession; text: string }>
}

export interface ThroneClientOptions {
  token: string
  base: string
  fetch?: typeof fetch
  sleep?: (ms: number) => Promise<void>
  /** minimum gap between the starts of two requests; default DEFAULT_REQUEST_INTERVAL_MS */
  minIntervalMs?: number
  /** jitter source in [0, 1); default Math.random */
  random?: () => number
  log?: (line: string) => void
  /** monotonic clock in ms used for pacing; default performance.now */
  clock?: () => number
  /** wall clock used to interpret a Retry-After HTTP date; default () => new Date() */
  now?: () => Date
  /** per-attempt timeout; default 60000 */
  timeoutMs?: number
  /** largest 2xx body accepted, in bytes; default MAX_BODY_BYTES (32 MiB) */
  maxBodyBytes?: number
}

export const LIST_PAGE_SIZE = 200
export const MAX_RATE_LIMIT_ATTEMPTS = 8
export const MAX_TRANSIENT_ATTEMPTS = 5
export const DEFAULT_RETRY_AFTER_S = 30
/**
 * The longest server-requested wait (Retry-After, on a 429 or a 5xx) the client sleeps
 * through within one run. A longer one is never shortened: the request is not retried and
 * ThroneRetryLaterError reports the earliest permitted retry time instead.
 */
export const MAX_RETRY_AFTER_S = 300
/** Cap for a 2xx response body. A session detail is a few kilobytes. */
export const MAX_BODY_BYTES = 32 * 1024 * 1024
/** Error bodies are read only to find the server's error code. */
const MAX_ERROR_BODY_BYTES = 64 * 1024
/** Default minimum gap between the starts of two requests (ThroneClientOptions.minIntervalMs). */
export const DEFAULT_REQUEST_INTERVAL_MS = 1000
const BACKOFF_BASE_MS = 1000
const BACKOFF_CAP_MS = 30_000
/** Safety net against a server that never stops paging. */
const MAX_PAGES = 10_000

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms))

const HTTP_DATE_GMT_RE = /^[A-Za-z]{3,9}, \d{1,2}[ -][A-Za-z]{3}[ -]\d{2,4} \d{2}:\d{2}:\d{2} GMT$/
const ASCTIME_RE = /^[A-Za-z]{3} [A-Za-z]{3} [ \d]\d \d{2}:\d{2}:\d{2} \d{4}$/

/**
 * Parse a Retry-After header (RFC 9110 section 10.2.3): delta seconds, or an HTTP date
 * measured against `nowMs`. Returns the full requested wait in seconds (never shortened;
 * a date in the past gives 0; a number too large for a double gives Infinity). Null when
 * the header is absent or is neither form. Whether to wait that long is the caller's
 * decision (see MAX_RETRY_AFTER_S).
 */
export function parseRetryAfter(header: string | null | undefined, nowMs: number): number | null {
  if (header === null || header === undefined) return null
  const value = header.trim()
  if (/^\d+$/.test(value)) return Number(value)
  let at = Number.NaN
  if (HTTP_DATE_GMT_RE.test(value)) at = Date.parse(value)
  else if (ASCTIME_RE.test(value)) at = Date.parse(value + ' GMT')
  if (!Number.isFinite(at)) return null
  return Math.max(Math.ceil((at - nowMs) / 1000), 0)
}

/**
 * Seconds the server asks for after a 429: Retry-After as delta seconds or as an HTTP
 * date (against `nowMs`, default the current time), not shortened; 30 when absent or
 * unparsable.
 */
export function parseRetryAfterSeconds(header: string | null, nowMs: number = Date.now()): number {
  return parseRetryAfter(header, nowMs) ?? DEFAULT_RETRY_AFTER_S
}

/** Delay before retry number `n` (1-based) of a transient failure. */
export function backoffMs(n: number, random: () => number): number {
  const ceiling = Math.min(BACKOFF_CAP_MS, BACKOFF_BASE_MS * 2 ** (n - 1))
  // "Equal jitter": half fixed, half random, so retries spread out but never collapse to 0.
  return Math.round(ceiling / 2 + random() * (ceiling / 2))
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

/**
 * The only server error codes that are ever repeated in a message: the canonical status
 * names an API of this kind uses. A code is data from the server; an arbitrary one could
 * be a session id or anything else, so whatever is not in this list is dropped and the
 * numeric HTTP status stands alone.
 */
const KNOWN_SERVER_CODES: ReadonlySet<string> = new Set([
  'CANCELLED',
  'UNKNOWN',
  'INVALID_ARGUMENT',
  'DEADLINE_EXCEEDED',
  'NOT_FOUND',
  'ALREADY_EXISTS',
  'PERMISSION_DENIED',
  'RESOURCE_EXHAUSTED',
  'FAILED_PRECONDITION',
  'ABORTED',
  'OUT_OF_RANGE',
  'UNIMPLEMENTED',
  'INTERNAL',
  'UNAVAILABLE',
  'DATA_LOSS',
  'UNAUTHENTICATED',
  'BAD_REQUEST',
  'UNAUTHORIZED',
  'FORBIDDEN',
  'CONFLICT',
  'GONE',
  'UNPROCESSABLE_ENTITY',
  'TOO_MANY_REQUESTS',
  'INTERNAL_ERROR',
  'SERVICE_UNAVAILABLE',
  'VALIDATION_ERROR',
  'RATE_LIMITED',
])

/**
 * The server's machine-readable error code, if the body has one of the KNOWN codes
 * (compared in upper case; the known spelling is what is returned). The free-form message
 * is never read: it can hold ids, values or terminal escapes.
 */
function serverErrorCode(text: string): string {
  try {
    const parsed: unknown = JSON.parse(text)
    if (!isRecord(parsed) || !isRecord(parsed.error)) return ''
    const code = parsed.error.code
    if (typeof code !== 'string' || code.length > 32) return ''
    const upper = code.toUpperCase()
    return KNOWN_SERVER_CODES.has(upper) ? upper : ''
  } catch {
    return ''
  }
}

function isRedirectFailure(err: unknown): boolean {
  const seen = new Set<unknown>()
  let cur: unknown = err
  while (cur instanceof Error && !seen.has(cur)) {
    seen.add(cur)
    if (/redirect/i.test(cur.message)) return true
    cur = (cur as { cause?: unknown }).cause
  }
  return false
}

/**
 * A value-free description of a failed fetch: the error class and the system error code
 * (for example "TypeError, ECONNREFUSED"). The message text is deliberately left out; it
 * can quote header values or other request details.
 */
function describeNetworkError(err: unknown): string {
  const parts: string[] = []
  const seen = new Set<unknown>()
  let cur: unknown = err
  while (cur instanceof Error && !seen.has(cur) && seen.size < 4) {
    seen.add(cur)
    if (/^[A-Za-z]{1,40}$/.test(cur.name) && !parts.includes(cur.name)) parts.push(cur.name)
    const code = (cur as { code?: unknown }).code
    if (typeof code === 'string' && /^[A-Z][A-Z0-9_]{1,40}$/.test(code) && !parts.includes(code)) {
      parts.push(code)
    }
    cur = (cur as { cause?: unknown }).cause
  }
  return parts.length > 0 ? 'network error (' + parts.join(', ') + ')' : 'network error'
}

function describeBytes(n: number): string {
  return n >= 1024 * 1024 && n % (1024 * 1024) === 0 ? n / (1024 * 1024) + ' MiB' : n + ' byte'
}

class BodyTooLargeError extends Error {}
class BodyNotUtf8Error extends Error {}

/**
 * Read a response body, counting bytes as they arrive and stopping at `maxBytes`, and
 * decode it as STRICT UTF-8 once all of it is there (so a multi-byte character or a token
 * split across two chunks is seen whole). Throws BodyTooLargeError when the body (or its
 * declared Content-Length) is larger; the rest of the stream is cancelled, not buffered.
 * Throws BodyNotUtf8Error for invalid UTF-8. A byte order mark is kept in the text (and
 * then fails JSON parsing). The text returned therefore encodes back to exactly the bytes
 * that were received.
 */
async function readBodyCapped(res: Response, maxBytes: number): Promise<string> {
  const declared = res.headers.get('content-length')
  if (declared !== null && /^\d+$/.test(declared.trim()) && Number(declared) > maxBytes) {
    await res.body?.cancel().catch(() => undefined)
    throw new BodyTooLargeError()
  }
  const stream = res.body
  if (stream === null) return ''
  const reader = stream.getReader()
  const chunks: Uint8Array[] = []
  let received = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    received += value.byteLength
    if (received > maxBytes) {
      await reader.cancel().catch(() => undefined)
      throw new BodyTooLargeError()
    }
    chunks.push(value)
  }
  const text = decodeUtf8Strict(chunks.length === 1 ? chunks[0]! : Buffer.concat(chunks, received))
  if (text === null) throw new BodyNotUtf8Error()
  return text
}

export function createThroneClient(opts: ThroneClientOptions): ThroneClient {
  const token = opts.token.trim()
  if (!token) throw new ThroneApiError('auth', 'An empty API token was supplied.')
  if (!isHeaderSafeToken(token)) {
    // Never hand such a value to fetch: its error message would quote the header.
    throw new ThroneApiError(
      'auth',
      'The API token contains spaces or unprintable characters, so it cannot be sent. Store the token again.',
    )
  }
  if (token.length < MIN_CREDENTIAL_LENGTH) {
    // Too short to be searched for and scrubbed literally, so it would go unprotected.
    throw new ThroneApiError('auth', 'The API token is too short to be a Throne API token. Store the token again.')
  }
  // From here on every sink of the sync layer knows this literal, whatever its shape.
  registerCredential(token)
  const allowedBase = assertAllowedApiBase(opts.base)
  if (!isThroneOrigin(allowedBase) && !token.startsWith(TEST_TOKEN_PREFIX)) {
    // The loopback override exists for tests. A real token (for example the one in the
    // Keychain) must never be sent to whatever happens to listen on a local port.
    throw new InvalidApiBaseError(
      'The API base points at a local test server, and only a synthetic test token may be sent there. ' +
        'Refusing to send this token. Unset THRONE_API_BASE to sync with the real Throne API.',
    )
  }
  const base = allowedBase + THRONE_API_PREFIX
  const doFetch = opts.fetch ?? globalThis.fetch.bind(globalThis)
  const sleep = opts.sleep ?? defaultSleep
  const minIntervalMs = opts.minIntervalMs ?? DEFAULT_REQUEST_INTERVAL_MS
  const random = opts.random ?? Math.random
  const clock = opts.clock ?? (() => performance.now())
  const wallNow = opts.now ?? (() => new Date())
  const timeoutMs = opts.timeoutMs ?? 60_000
  const maxBodyBytes = opts.maxBodyBytes ?? MAX_BODY_BYTES
  /** Literal token first, then anything token-shaped, then control characters. */
  const scrub = createScrubber(token)
  /** The literal searched for in responses and refused in request targets. */
  const echoSecret = token
  const log = (line: string): void => opts.log?.(scrub(line))
  const apiError = (code: SyncErrorCode, message: string, status?: number): ThroneApiError =>
    new ThroneApiError(code, scrub(message), status)

  let lastStart: number | undefined
  // Requests are serialised through this chain, so concurrent callers still go one at a time.
  let queue: Promise<unknown> = Promise.resolve()

  async function pace(): Promise<void> {
    if (lastStart !== undefined && minIntervalMs > 0) {
      const wait = minIntervalMs - (clock() - lastStart)
      if (wait > 0) await sleep(wait)
    }
    lastStart = clock()
  }

  /**
   * One logical GET with retries. `label` is a template such as "GET /me/sessions/{id}"
   * used in logs and errors so ids never leak into output.
   */
  async function requestOnce(path: string, label: string): Promise<string> {
    let rateLimited = 0
    let transient = 0

    /** Count a transient failure; throw when the budget is spent, else wait and return. */
    async function retryTransient(
      reason: string,
      code: 'network' | 'server_error',
      status?: number,
      retryAfter?: string | null,
    ): Promise<void> {
      transient++
      // A Retry-After the server really sent is honoured in full; an unparsable one is
      // ignored. One longer than MAX_RETRY_AFTER_S stops here instead of being shortened.
      const nowMs = wallNow().getTime()
      const asked = parseRetryAfter(retryAfter, nowMs)
      if (asked !== null && asked > MAX_RETRY_AFTER_S && status !== undefined) {
        throw new ThroneRetryLaterError('server_error', label, asked, nowMs, status)
      }
      if (transient >= MAX_TRANSIENT_ATTEMPTS) {
        throw apiError(code, label + ' failed after ' + transient + ' attempts: ' + reason + '.', status)
      }
      let wait = backoffMs(transient, random)
      if (asked !== null) wait = Math.max(wait, asked * 1000)
      log(
        label + ' ' + (code === 'network' ? 'network error' : 'HTTP ' + status) +
          ', retrying in ' + wait + ' ms (attempt ' + (transient + 1) + ' of ' +
          MAX_TRANSIENT_ATTEMPTS + ')',
      )
      await sleep(wait)
    }

    for (;;) {
      await pace()
      let res: Response
      try {
        res = await doFetch(base + path, {
          method: 'GET',
          headers: {
            Authorization: 'Bearer ' + token,
            Accept: 'application/json',
          },
          redirect: 'error',
          signal: AbortSignal.timeout(timeoutMs),
        })
      } catch (err) {
        if (isRedirectFailure(err)) {
          throw apiError(
            'http_error',
            label + ' tried to redirect. Redirects are refused so the token is never forwarded.',
          )
        }
        await retryTransient(describeNetworkError(err), 'network')
        continue
      }

      const status = res.status
      if (status >= 200 && status < 300) {
        try {
          return await readBodyCapped(res, maxBodyBytes)
        } catch (err) {
          if (err instanceof BodyTooLargeError) {
            throw apiError(
              'invalid_response',
              label + ' returned a body larger than the ' + describeBytes(maxBodyBytes) +
                ' limit; it was discarded.',
              status,
            )
          }
          if (err instanceof BodyNotUtf8Error) {
            throw apiError(
              'invalid_response',
              label + ' returned a body that is not valid UTF-8; it was discarded.',
              status,
            )
          }
          await retryTransient(describeNetworkError(err), 'network')
          continue
        }
      }

      // Read a bounded part of the body only to find the server's error code.
      const text = await readBodyCapped(res, MAX_ERROR_BODY_BYTES).catch(() => '')
      const serverCode = serverErrorCode(text)
      const detail = 'HTTP ' + status + (serverCode ? ' (' + serverCode + ')' : '')

      if (status === 429) {
        rateLimited++
        if (rateLimited >= MAX_RATE_LIMIT_ATTEMPTS) {
          throw apiError(
            'rate_limited',
            label + ' was rate limited ' + rateLimited + ' times in a row. Try again later.',
            429,
          )
        }
        const nowMs = wallNow().getTime()
        const seconds = parseRetryAfterSeconds(res.headers.get('retry-after'), nowMs)
        if (seconds > MAX_RETRY_AFTER_S) {
          // Never retry inside a window the server asked us to stay out of.
          log(label + ' rate limited (429), the server asks for ' + seconds + ' s; stopping, not retrying early')
          throw new ThroneRetryLaterError('rate_limited', label, seconds, nowMs, 429)
        }
        log(
          label + ' rate limited (429), waiting ' + seconds + ' s (attempt ' +
            (rateLimited + 1) + ' of ' + MAX_RATE_LIMIT_ATTEMPTS + ')',
        )
        await sleep(seconds * 1000)
        continue
      }
      if (status >= 500) {
        await retryTransient(detail, 'server_error', status, res.headers.get('retry-after'))
        continue
      }
      if (status === 401 || status === 403) throw new ThroneAuthError(status)
      if (status === 404) throw new ThroneNotFoundError(label)
      if (status >= 300 && status < 400) {
        throw apiError(
          'http_error',
          label + ' answered with a redirect (HTTP ' + status + '), which is refused.',
          status,
        )
      }
      throw apiError('http_error', label + ' failed with ' + detail + '.', status)
    }
  }

  function request(path: string, label: string): Promise<string> {
    const run = queue.then(() => requestOnce(path, label))
    queue = run.catch(() => undefined)
    return run
  }

  /**
   * Parse a 2xx body and reject it as a unit when it must not be trusted: not JSON,
   * token-bearing (raw text, the parsed value, and every string literal of the text, so
   * an earlier duplicate member or an escaped spelling is seen too), ambiguous (a
   * repeated member name), or nested too deeply.
   */
  function parseJson(text: string, label: string): unknown {
    const tokenFound = (): ThroneApiError =>
      apiError(
        'invalid_response',
        label + ' returned a response that contains an API token; the response was discarded.',
      )
    if (text.includes(echoSecret) || containsCredential(text)) throw tokenFound()
    let parsed: unknown
    try {
      parsed = JSON.parse(text)
    } catch {
      throw apiError('invalid_response', label + ' returned a body that is not JSON.')
    }
    const inspected = inspectJsonText(text, parsed, echoSecret)
    if (inspected.hasToken) throw tokenFound()
    if (inspected.tooDeep) {
      throw apiError('invalid_response', label + ' returned a body that is nested too deeply.')
    }
    if (inspected.duplicateKey) {
      throw apiError(
        'invalid_response',
        label + ' returned a body that repeats a member name, so its content is ambiguous; it was discarded.',
      )
    }
    return parsed
  }

  /**
   * A value about to be placed in a request target (path or query). The target is the
   * part of a request that proxies and servers log, so it must never hold the token or
   * anything shaped like one. Throws before the value is encoded or sent.
   */
  function assertSafeTargetValue(value: string, what: string): void {
    if (value.includes(echoSecret) || containsCredential(value)) {
      throw apiError(
        'invalid_response',
        'Refusing to send a request whose ' + what + ' contains an API token. Nothing was sent.',
      )
    }
  }

  async function me(): Promise<ThroneMe> {
    const label = 'GET /me'
    const body = parseJson(await request('/me', label), label)
    if (!isRecord(body) || typeof body.id !== 'string' || body.id === '') {
      throw apiError('invalid_response', label + ' returned no user id.')
    }
    return body as unknown as ThroneMe
  }

  /**
   * One page of the list. A page that is not exactly well formed throws invalid_response:
   * dropping a row or guessing "last page" would make the listing look complete, and the
   * caller would mark stored sessions as missing.
   */
  async function listSessions(p: ListSessionsParams = {}): Promise<ThroneSessionList> {
    const label = 'GET /me/sessions'
    const q = new URLSearchParams()
    if (p.pageSize !== undefined) {
      if (!Number.isInteger(p.pageSize) || p.pageSize < 1) {
        throw new RangeError('pageSize must be a positive integer')
      }
      q.set('pageSize', String(p.pageSize))
    }
    if (p.pageToken) {
      assertSafeTargetValue(p.pageToken, 'page token')
      q.set('pageToken', p.pageToken)
    }
    if (p.startAfter) {
      assertSafeTargetValue(p.startAfter, 'startAfter value')
      q.set('startAfter', p.startAfter)
    }
    if (p.startBefore) {
      assertSafeTargetValue(p.startBefore, 'startBefore value')
      q.set('startBefore', p.startBefore)
    }
    const qs = q.toString()
    const body = parseJson(await request('/me/sessions' + (qs ? '?' + qs : ''), label), label)
    if (!isRecord(body)) {
      throw apiError('invalid_response', label + ' returned an unexpected shape.')
    }
    // A body that reports an error is an error, whatever else it carries: an empty
    // `sessions` next to an error object is not an empty page, and treating it as one
    // would let the caller mark stored sessions as removed.
    if (body.error !== undefined && body.error !== null) {
      throw apiError('invalid_response', label + ' returned an error object; the listing is incomplete.')
    }
    // `sessions` may be absent (an empty page), but when present it must be a list.
    if (body.sessions !== undefined && !Array.isArray(body.sessions)) {
      throw apiError('invalid_response', label + ' returned sessions that are not a list.')
    }
    const raw = Array.isArray(body.sessions) ? (body.sessions as unknown[]) : []
    const sessions: ThroneSessionSummary[] = []
    for (const s of raw) {
      if (!isRecord(s) || typeof s.id !== 'string' || s.id === '') {
        throw apiError(
          'invalid_response',
          label + ' returned a list entry without a session id; the listing is incomplete.',
        )
      }
      sessions.push(s as unknown as ThroneSessionSummary)
    }
    const next = body.nextPageToken
    if (next !== undefined && next !== null && typeof next !== 'string') {
      throw apiError(
        'invalid_response',
        label + ' returned a page token of the wrong type; the listing is incomplete.',
      )
    }
    const out: ThroneSessionList = { sessions }
    if (typeof next === 'string' && next !== '') out.nextPageToken = next
    return out
  }

  async function listAllSessions(): Promise<ThroneSessionSummary[]> {
    let restarted = false
    for (;;) {
      const byId = new Map<string, ThroneSessionSummary>()
      const seenTokens = new Set<string>()
      let pageToken: string | undefined
      let pages = 0
      let restart = false
      do {
        let page: ThroneSessionList
        try {
          page = await listSessions({ pageSize: LIST_PAGE_SIZE, pageToken })
        } catch (err) {
          // The API documents that a page token can expire; start over from page one, once.
          if (
            pageToken !== undefined &&
            !restarted &&
            err instanceof ThroneApiError &&
            err.status === 400
          ) {
            log('GET /me/sessions rejected the page token (HTTP 400), restarting the listing')
            restart = true
            break
          }
          throw err
        }
        pages++
        for (const s of page.sessions ?? []) byId.set(s.id, s)
        pageToken = page.nextPageToken
        if (pageToken !== undefined) {
          if (seenTokens.has(pageToken) || pages >= MAX_PAGES) {
            throw apiError(
              'invalid_response',
              'GET /me/sessions kept returning page tokens without finishing.',
            )
          }
          seenTokens.add(pageToken)
        }
      } while (pageToken !== undefined)
      if (restart) {
        restarted = true
        continue
      }
      log('GET /me/sessions listed ' + byId.size + ' sessions in ' + pages + ' page(s)')
      return [...byId.values()]
    }
  }

  async function getSession(id: string): Promise<{ body: ThroneSession; text: string }> {
    const label = 'GET /me/sessions/{id}'
    if (!id) throw new RangeError('session id must not be empty')
    assertSafeTargetValue(id, 'session id')
    const text = await request('/me/sessions/' + encodeURIComponent(id), label)
    const body = parseJson(text, label)
    if (!isRecord(body) || typeof body.id !== 'string') {
      throw apiError('invalid_response', label + ' returned no session id.')
    }
    if (body.id !== id) {
      throw apiError('invalid_response', label + ' returned a different session.')
    }
    return { body: body as unknown as ThroneSession, text }
  }

  return { me, listSessions, listAllSessions, getSession }
}
