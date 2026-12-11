/**
 * Mock Throne Personal API on node:http, 127.0.0.1 only. Implements just enough of
 * https://api.thronescience.com/personal/v1 for sync tests and offline demos:
 *
 *   GET /personal/v1/me
 *   GET /personal/v1/me/sessions?pageSize&pageToken&startAfter&startBefore
 *   GET /personal/v1/me/sessions/{id}
 *
 * The list is newest first (startTime descending, id as tie-break) and returns summaries
 * only. Page tokens are opaque offsets into the filtered list. The token is never logged.
 *
 * The server keeps its own deep copy of the sessions: change one after start with
 * updateSession() or removeSessions(), never by mutating the objects passed in.
 */
import { createServer } from 'node:http'
import type { IncomingMessage, Server, ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { ThroneSession, ThroneSessionSummary } from '../contracts/throne.ts'
import { THRONE_API_PREFIX } from '../contracts/throne.ts'

export interface MockServerFaults {
  /** Every Nth request (1-based, counting all requests) gets 429. */
  rateLimitEvery?: number
  /** Seconds sent in Retry-After on 429 (default 1). */
  retryAfterS?: number
  /** The first authenticated request gets a 500, later ones are fine. */
  serverErrorOnce?: boolean
  /** Detail requests for these ids return 404 (they still appear in the list). */
  notFoundIds?: string[]
  /** Detail requests for these ids return 400 INVALID_ARGUMENT (a permanent failure). */
  badRequestIds?: string[]
  /**
   * After this many detail requests have been answered normally, every further detail
   * request gets 429 with Retry-After (retryAfterS). Simulates a run that gives up.
   */
  rateLimitDetailsAfter?: number
  /**
   * Hostile server: every error body repeats the request's Authorization header verbatim
   * inside its message (the token included).
   */
  echoAuthInErrors?: boolean
  /** Error bodies are sent as free text/plain instead of the JSON error object. */
  textErrors?: boolean
  /**
   * Hostile server: 2xx detail bodies carry the bearer token of the request in an unknown
   * field (`debugToken`). true for every session, or a list of ids.
   */
  tokenInBody?: boolean | string[]
  /**
   * The token is revoked after this many authenticated requests have been answered:
   * every later request gets 401, as when a token is revoked in the app mid-sync.
   */
  revokeTokenAfter?: number
}

export interface MockServerOptions {
  sessions: ThroneSession[]
  token: string
  /** Default 0 (any free port). */
  port?: number
  faults?: MockServerFaults
}

export interface MockServerHandle {
  /** Origin, e.g. http://127.0.0.1:41234 (append /personal/v1/...). */
  url: string
  close(): Promise<void>
  requestCount(): number
  /**
   * Change one session as the upstream service would (for example a later `updated`).
   * The list order follows the new startTime. Throws for an unknown id.
   */
  updateSession(id: string, patch: Partial<ThroneSession>): void
  /**
   * Delete sessions upstream: they leave the list and their detail answers 404. With no
   * argument every session is removed (an empty account). Unknown ids are ignored.
   */
  removeSessions(ids?: readonly string[]): void
  /** Path (without query) and arrival time (ms since the epoch) of every request so far. */
  requests(): ReadonlyArray<{ path: string; at: number }>
}

const DEFAULT_PAGE_SIZE = 50
const MAX_PAGE_SIZE = 200
const TOKEN_PREFIX = 'otm1:'

export function startMockThroneServer(opts: MockServerOptions): Promise<MockServerHandle> {
  const faults = opts.faults ?? {}
  // A private copy, so a test can never change the served data by accident.
  const all: ThroneSession[] = structuredClone(opts.sessions)
  const byId = new Map(all.map((s) => [s.id, s]))
  let newestFirst = sortNewestFirst(all)
  const notFound = new Set(faults.notFoundIds ?? [])
  const badRequest = new Set(faults.badRequestIds ?? [])
  const tokenIds = Array.isArray(faults.tokenInBody) ? new Set(faults.tokenInBody) : null
  const expectedAuth = `Bearer ${opts.token}`
  let count = 0
  let authed = 0
  let detailCount = 0
  const log: Array<{ path: string; at: number }> = []
  let serverErrorSent = false

  /** Error replies, with the hostile variants applied. */
  const sendFault = (
    req: IncomingMessage,
    res: ServerResponse,
    status: number,
    code: string,
    message: string,
    headers: Record<string, string> = {},
  ): void => {
    const echoed = faults.echoAuthInErrors ? `${message} (request had Authorization: ${String(req.headers.authorization ?? '')})` : message
    if (faults.textErrors) return sendText(res, status, `upstream error ${code}: ${echoed}`, headers)
    sendError(res, status, code, echoed, headers)
  }

  /**
   * Never let a malformed request take the test process down: an exception in a node:http
   * request listener is uncaught and would crash the whole runner.
   */
  const handler = (req: IncomingMessage, res: ServerResponse): void => {
    try {
      route(req, res)
    } catch {
      if (!res.headersSent) sendFault(req, res, 500, 'INTERNAL', 'Unexpected mock server error.')
      else res.destroy()
    }
  }

  const route = (req: IncomingMessage, res: ServerResponse): void => {
    count++
    const n = count
    log.push({ path: (req.url ?? '').split('?', 1)[0] ?? '', at: Date.now() })

    const revoked = faults.revokeTokenAfter !== undefined && authed >= faults.revokeTokenAfter
    if (req.headers.authorization !== expectedAuth || revoked) {
      return sendFault(req, res, 401, 'UNAUTHENTICATED', 'Missing or invalid bearer token.')
    }
    authed++
    if (faults.serverErrorOnce && !serverErrorSent) {
      serverErrorSent = true
      return sendFault(req, res, 500, 'INTERNAL', 'Injected one-off server error.')
    }
    if (faults.rateLimitEvery && faults.rateLimitEvery > 0 && n % faults.rateLimitEvery === 0) {
      return sendFault(req, res, 429, 'RESOURCE_EXHAUSTED', 'Rate limit exceeded.', {
        'Retry-After': String(faults.retryAfterS ?? 1),
      })
    }
    if (req.method !== 'GET') {
      return sendFault(req, res, 405, 'METHOD_NOT_ALLOWED', 'Only GET is supported.', { Allow: 'GET' })
    }
    let url: URL
    try {
      url = new URL(req.url ?? '/', 'http://127.0.0.1')
    } catch {
      return sendFault(req, res, 400, 'INVALID_ARGUMENT', 'Malformed request URL.')
    }

    const path = url.pathname.replace(/\/+$/, '')
    if (path === `${THRONE_API_PREFIX}/me`) {
      return sendJson(res, 200, {
        id: 'demo-user',
        firstName: 'Demo',
        lastName: 'User',
        created: all.length > 0 ? earliestCreated(all) : '2026-01-01T00:00:00Z',
      })
    }
    if (path === `${THRONE_API_PREFIX}/me/sessions`) return listSessions(req, url, res)
    const prefix = `${THRONE_API_PREFIX}/me/sessions/`
    if (path.startsWith(prefix)) {
      let id: string
      try {
        id = decodeURIComponent(path.slice(prefix.length))
      } catch {
        return sendFault(req, res, 400, 'INVALID_ARGUMENT', 'Malformed session id.')
      }
      const session = byId.get(id)
      if (!session || notFound.has(id)) return sendFault(req, res, 404, 'NOT_FOUND', 'Session not found.')
      if (badRequest.has(id)) return sendFault(req, res, 400, 'INVALID_ARGUMENT', 'Session id rejected.')
      detailCount++
      if (faults.rateLimitDetailsAfter !== undefined && detailCount > faults.rateLimitDetailsAfter) {
        return sendFault(req, res, 429, 'RESOURCE_EXHAUSTED', 'Rate limit exceeded.', {
          'Retry-After': String(faults.retryAfterS ?? 1),
        })
      }
      if (faults.tokenInBody === true || tokenIds?.has(id)) {
        const bearer = String(req.headers.authorization ?? '').replace(/^Bearer /, '')
        return sendJson(res, 200, { ...session, debugToken: bearer })
      }
      return sendJson(res, 200, session)
    }
    return sendFault(req, res, 404, 'NOT_FOUND', 'No such route.')
  }

  function listSessions(req: IncomingMessage, url: URL, res: ServerResponse): void {
    const q = url.searchParams
    let pageSize = DEFAULT_PAGE_SIZE
    const rawSize = q.get('pageSize')
    if (rawSize !== null && rawSize !== '') {
      if (!/^\d+$/.test(rawSize) || Number(rawSize) < 1) {
        return sendFault(req, res, 400, 'INVALID_ARGUMENT', 'pageSize must be a positive integer.')
      }
      pageSize = Math.min(Number(rawSize), MAX_PAGE_SIZE)
    }
    let offset = 0
    const rawToken = q.get('pageToken')
    if (rawToken) {
      const decoded = decodeToken(rawToken)
      if (decoded === null) return sendFault(req, res, 400, 'INVALID_ARGUMENT', 'Invalid pageToken.')
      offset = decoded
    }
    const after = parseTime(q.get('startAfter'))
    const before = parseTime(q.get('startBefore'))
    if (after === 'bad' || before === 'bad') {
      return sendFault(req, res, 400, 'INVALID_ARGUMENT', 'startAfter and startBefore must be RFC 3339 timestamps.')
    }
    const filtered = newestFirst.filter((s) => {
      const t = Date.parse(s.startTime)
      return (after === null || t > after) && (before === null || t < before)
    })
    const page = filtered.slice(offset, offset + pageSize).map(toSummary)
    const next = offset + pageSize < filtered.length ? encodeToken(offset + pageSize) : ''
    sendJson(res, 200, { sessions: page, nextPageToken: next })
  }

  return new Promise((resolve, reject) => {
    const server: Server = createServer(handler)
    server.once('error', reject)
    server.listen(opts.port ?? 0, '127.0.0.1', () => {
      const addr = server.address() as AddressInfo
      resolve({
        url: `http://127.0.0.1:${addr.port}`,
        requestCount: () => count,
        requests: () => log.map((r) => ({ ...r })),
        updateSession: (id, patch) => {
          const session = byId.get(id)
          if (!session) throw new Error(`mock server: unknown session id ${id}`)
          Object.assign(session, structuredClone(patch), { id })
          newestFirst = sortNewestFirst(all)
        },
        removeSessions: (ids) => {
          const gone = new Set(ids ?? all.map((s) => s.id))
          for (let i = all.length - 1; i >= 0; i--) {
            const s = all[i]!
            if (gone.has(s.id)) {
              all.splice(i, 1)
              byId.delete(s.id)
            }
          }
          newestFirst = sortNewestFirst(all)
        },
        close: () =>
          new Promise<void>((done, fail) => {
            server.close((err) => (err ? fail(err) : done()))
            server.closeAllConnections()
          }),
      })
    })
  })
}

function sortNewestFirst(sessions: ThroneSession[]): ThroneSession[] {
  return [...sessions].sort((a, b) => {
    const d = Date.parse(b.startTime) - Date.parse(a.startTime)
    return d !== 0 ? d : a.id < b.id ? -1 : a.id > b.id ? 1 : 0
  })
}

function toSummary(s: ThroneSession): ThroneSessionSummary {
  const out: ThroneSessionSummary = {
    id: s.id,
    userId: s.userId,
    startTime: s.startTime,
    endTime: s.endTime,
    created: s.created,
    updated: s.updated,
    status: s.status,
    type: s.type,
    hasStool: s.hasStool,
    hasUrination: s.hasUrination,
  }
  if (s.scores) out.scores = s.scores
  return out
}

function earliestCreated(sessions: ThroneSession[]): string {
  let best = sessions[0]!.created
  for (const s of sessions) if (s.created < best) best = s.created
  return best
}

function encodeToken(offset: number): string {
  return Buffer.from(`${TOKEN_PREFIX}${offset}`).toString('base64url')
}

function decodeToken(token: string): number | null {
  if (!/^[A-Za-z0-9_-]+$/.test(token)) return null
  const text = Buffer.from(token, 'base64url').toString('utf8')
  if (!text.startsWith(TOKEN_PREFIX)) return null
  const num = text.slice(TOKEN_PREFIX.length)
  return /^\d+$/.test(num) ? Number(num) : null
}

function parseTime(raw: string | null): number | null | 'bad' {
  if (raw === null || raw === '') return null
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/.test(raw)) return 'bad'
  const t = Date.parse(raw)
  return Number.isNaN(t) ? 'bad' : t
}

function sendJson(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  const text = JSON.stringify(body)
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(text),
    ...headers,
  })
  res.end(text)
}

function sendText(res: ServerResponse, status: number, text: string, headers: Record<string, string> = {}): void {
  res.writeHead(status, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Content-Length': Buffer.byteLength(text),
    ...headers,
  })
  res.end(text)
}

function sendError(
  res: ServerResponse,
  status: number,
  code: string,
  message: string,
  headers: Record<string, string> = {},
): void {
  sendJson(res, status, { error: { code, message } }, headers)
}
