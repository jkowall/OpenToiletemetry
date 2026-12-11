/**
 * Minimal WHOOP developer API (v2) client: sequential requests, nextToken
 * pagination, 429 Retry-After handling, one token refresh on 401.
 * The only host ever contacted is api.prod.whoop.com.
 */

export const WHOOP_HOST = 'api.prod.whoop.com'
export const API_BASE = `https://${WHOOP_HOST}/developer/v2`
export const TOKEN_URL = `https://${WHOOP_HOST}/oauth/oauth2/token`

const PAGE_LIMIT = 25
const MAX_PAGES = 2000
const MAX_RATE_LIMIT_RETRIES = 5
const MAX_RETRY_WAIT_S = 120
const DEFAULT_RETRY_WAIT_S = 5
/** Per-request ceiling so a stalled connection cannot hang the run forever. */
const REQUEST_TIMEOUT_MS = 60_000

export interface Credentials {
  accessToken: string
  refreshToken?: string
  clientId?: string
  clientSecret?: string
}

export interface ClientDeps {
  fetch: typeof fetch
  sleep: (ms: number) => Promise<void>
  now: () => Date
  log: (line: string) => void
}

/** Error whose message is already free of credentials. */
export class WhoopError extends Error {
  override name = 'WhoopError'
}

export function redact(text: string, secrets: Array<string | undefined>): string {
  let out = text
  for (const s of secrets) {
    if (s && s.length >= 4) out = out.split(s).join('[redacted]')
  }
  return out
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [redacted]')
    .replace(/("?(?:access_token|refresh_token|client_secret)"?\s*[:=]\s*"?)[^"&\s,}]+/gi, '$1[redacted]')
}

export class WhoopClient {
  readonly #deps: ClientDeps
  readonly #creds: Credentials
  #refreshed = false
  /** Every credential value seen during this client's life, including ones replaced by a refresh. */
  readonly #known = new Set<string>()
  /** Set when WHOOP rotated the refresh token; the new one is deliberately not stored. */
  refreshTokenRotated = false

  constructor(creds: Credentials, deps: ClientDeps) {
    this.#creds = { ...creds }
    this.#deps = deps
    this.#remember(creds.accessToken, creds.refreshToken, creds.clientId, creds.clientSecret)
  }

  #remember(...values: Array<string | undefined>): void {
    for (const v of values) if (v) this.#known.add(v)
  }

  /** Redact every credential this client has held, so errors stay clean even after a refresh. */
  redact(text: string): string {
    return redact(text, [...this.#known])
  }

  get canRefresh(): boolean {
    const c = this.#creds
    return Boolean(c.refreshToken && c.clientId && c.clientSecret)
  }

  #fail(message: string): WhoopError {
    return new WhoopError(this.redact(message))
  }

  async #send(url: URL, init: RequestInit): Promise<Response> {
    if (url.protocol !== 'https:' || url.hostname !== WHOOP_HOST) {
      throw this.#fail(`Refusing to call host other than ${WHOOP_HOST}`)
    }
    try {
      return await this.#deps.fetch(url.toString(), {
        ...init,
        redirect: 'error',
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      })
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err)
      throw this.#fail(`WHOOP request failed: ${reason}`)
    }
  }

  async #bodySnippet(res: Response): Promise<string> {
    try {
      // Server-written text: drop ANSI escapes, control and bidi characters before it can
      // reach a terminal (the CLI sanitises its output again at the boundary).
      return (await res.text())
        .slice(0, 400)
        .replace(/\u001b\[[\u0030-\u003f]*[\u0020-\u002f]*[\u0040-\u007e]?|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)?/g, '')
        .replace(/[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, ' ')
        .slice(0, 200)
    } catch {
      return ''
    }
  }

  async #refresh(): Promise<void> {
    const c = this.#creds
    if (this.#refreshed) {
      throw this.#fail('WHOOP still rejected the access token (401) after a refresh. Obtain new tokens (see src/context/whoop/README.md).')
    }
    if (!this.canRefresh) {
      throw this.#fail(
        'WHOOP rejected the access token (401). Set WHOOP_REFRESH_TOKEN, WHOOP_CLIENT_ID and WHOOP_CLIENT_SECRET to enable refresh, or supply a new WHOOP_ACCESS_TOKEN.',
      )
    }
    this.#refreshed = true
    const body = new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: c.refreshToken ?? '',
      client_id: c.clientId ?? '',
      client_secret: c.clientSecret ?? '',
      scope: 'offline',
    })
    const res = await this.#send(new URL(TOKEN_URL), {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
      body: body.toString(),
    })
    if (!res.ok) {
      throw this.#fail(`WHOOP token refresh failed (HTTP ${res.status}): ${await this.#bodySnippet(res)}`)
    }
    let json: unknown
    try {
      json = await res.json()
    } catch {
      throw this.#fail('WHOOP token refresh returned a non-JSON response')
    }
    const access = (json as { access_token?: unknown } | null)?.access_token
    const newRefresh = (json as { refresh_token?: unknown } | null)?.refresh_token
    this.#remember(typeof access === 'string' ? access : undefined, typeof newRefresh === 'string' ? newRefresh : undefined)
    if (typeof access !== 'string' || access === '') {
      throw this.#fail('WHOOP token refresh response had no access_token')
    }
    if (typeof newRefresh === 'string' && newRefresh !== '' && newRefresh !== c.refreshToken) {
      this.refreshTokenRotated = true
      c.refreshToken = newRefresh
    }
    c.accessToken = access
    this.#deps.log('WHOOP access token refreshed')
  }

  #retryWaitMs(res: Response): number {
    const raw = res.headers.get('retry-after')
    let seconds = DEFAULT_RETRY_WAIT_S
    if (raw !== null && raw.trim() !== '') {
      const n = Number(raw)
      if (Number.isFinite(n)) {
        seconds = n
      } else {
        const when = Date.parse(raw)
        if (!Number.isNaN(when)) seconds = (when - this.#deps.now().getTime()) / 1000
      }
    }
    return Math.round(Math.min(Math.max(seconds, 0), MAX_RETRY_WAIT_S) * 1000)
  }

  /** GET one JSON document with 401 and 429 handling. */
  async getJson(path: string, params: Record<string, string>): Promise<unknown> {
    const url = new URL(`${API_BASE}${path}`)
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v)
    let rateLimited = 0
    for (;;) {
      const res = await this.#send(url, {
        method: 'GET',
        headers: { authorization: `Bearer ${this.#creds.accessToken}`, accept: 'application/json' },
      })
      if (res.status === 401) {
        await this.#refresh()
        continue
      }
      if (res.status === 429) {
        if (++rateLimited > MAX_RATE_LIMIT_RETRIES) {
          throw this.#fail(`WHOOP rate limit (429) persisted after ${MAX_RATE_LIMIT_RETRIES} retries`)
        }
        const waitMs = this.#retryWaitMs(res)
        this.#deps.log(`WHOOP rate limited on ${path}; waiting ${Math.ceil(waitMs / 1000)}s`)
        await this.#deps.sleep(waitMs)
        continue
      }
      if (!res.ok) {
        throw this.#fail(`WHOOP ${path} failed (HTTP ${res.status}): ${await this.#bodySnippet(res)}`)
      }
      try {
        return await res.json()
      } catch {
        throw this.#fail(`WHOOP ${path} returned a non-JSON response`)
      }
    }
  }

  /** Walk a collection endpoint via next_token, sequentially. Unknown shapes yield no records. */
  async collect(path: string, startIso: string, endIso: string): Promise<unknown[]> {
    const out: unknown[] = []
    let token: string | undefined
    const seen = new Set<string>()
    for (let page = 0; page < MAX_PAGES; page++) {
      const params: Record<string, string> = { limit: String(PAGE_LIMIT), start: startIso, end: endIso }
      if (token) params.nextToken = token
      const body = await this.getJson(path, params)
      const rec = (body as { records?: unknown } | null)?.records
      if (Array.isArray(rec)) out.push(...rec)
      const next = (body as { next_token?: unknown } | null)?.next_token
      if (typeof next !== 'string' || next === '' || seen.has(next)) return out
      seen.add(next)
      token = next
    }
    this.#deps.log(`WHOOP ${path}: stopped after ${MAX_PAGES} pages`)
    return out
  }
}
