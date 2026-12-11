/**
 * POST OTLP/HTTP JSON metrics to a collector. This moves health data off the machine, so
 * the guard is strict: loopback only unless allowRemote, and https for anything remote.
 * Header values (which may carry credentials) and URL userinfo are never logged.
 */
import type { DerivedDataset } from '../contracts/derived.ts'
import { buildOtlpRequests } from './build.ts'

export interface ExportOptions {
  /** FULL endpoint URL, e.g. http://localhost:4318/v1/metrics */
  endpoint: string
  fetch?: typeof fetch
  headers?: Record<string, string>
  allowRemote?: boolean
  includeModeled?: boolean
  maxPointsPerRequest?: number
  version?: string
  log?: (line: string) => void
  /** Retries after the first attempt for 429, 502, 503 and 504. Default 3. */
  maxRetries?: number
  /** Injectable for tests. Default setTimeout. */
  sleep?: (ms: number) => Promise<void>
  /** Injectable clock for HTTP-date Retry-After. Default Date.now. */
  now?: () => number
}

export interface ExportResult {
  /** requests accepted by the endpoint */
  requests: number
  /** data points sent (rejected ones included) */
  points: number
  /** data points the backend reported as rejected via partialSuccess */
  rejected: number
}

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]'])
/** Retryable per the OTLP/HTTP spec: https://opentelemetry.io/docs/specs/otlp/#retryable-response-codes */
const RETRY_STATUS = new Set([429, 502, 503, 504])
const MAX_BACKOFF_MS = 30_000

/** Validate the endpoint and return the parsed URL. Throws with a clear message. */
export function checkEndpoint(endpoint: string, allowRemote: boolean): URL {
  let url: URL
  try {
    url = new URL(endpoint)
  } catch {
    throw new Error('OTLP endpoint is not a valid URL')
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('OTLP endpoint must use http or https')
  }
  if (url.username || url.password) {
    throw new Error('OTLP endpoint must not contain credentials; use headers instead')
  }
  // A query string is where api_key=... style credentials live: refuse it like userinfo.
  if (url.search || url.hash || endpoint.includes('?') || endpoint.includes('#')) {
    throw new Error('OTLP endpoint must not contain a query string or fragment; put credentials in headers instead')
  }
  const loopback = LOOPBACK_HOSTS.has(url.hostname.toLowerCase())
  if (!loopback) {
    if (!allowRemote) {
      throw new Error(
        `Refusing to send health data to non-loopback host ${url.host}. Pass allowRemote to export to a remote collector.`,
      )
    }
    if (url.protocol !== 'https:') {
      throw new Error('Remote OTLP endpoints require https')
    }
  }
  return url
}

/** Delay in ms from a Retry-After header (delta-seconds or HTTP-date), or null. */
export function parseRetryAfter(value: string | null, nowMs: number): number | null {
  if (!value) return null
  const v = value.trim()
  if (/^\d+(\.\d+)?$/.test(v)) return Math.round(Number(v) * 1000)
  const at = Date.parse(v)
  return Number.isFinite(at) ? Math.max(0, at - nowMs) : null
}

/**
 * Text written by the collector, made safe to log: ANSI escape sequences, control
 * characters and bidi overrides removed (a hostile collector must not be able to retitle
 * the terminal or forge a line), then cut to 200 characters. The CLI's output boundary
 * sanitises again; this keeps any other log sink safe too.
 */
export function collectorText(text: string): string {
  return text
    .replace(/(?:\u001b\[|\u009b)[\u0030-\u003f]*[\u0020-\u002f]*[\u0040-\u007e]?|(?:\u001b[\]PX^_]|[\u0090\u0098\u009d\u009e\u009f])[^\u0007\u001b\u009c]*(?:\u0007|\u001b\\|\u009c)?|\u001b[\u0020-\u002f]*[\u0030-\u007e]?/g, '')
    .replace(/[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, ' ')
    .slice(0, 200)
}

function rejectedCount(body: unknown): { rejected: number; message: string } {
  const ps = (body as { partialSuccess?: { rejectedDataPoints?: unknown; errorMessage?: unknown } } | null)?.partialSuccess
  if (!ps || typeof ps !== 'object') return { rejected: 0, message: '' }
  const raw = ps.rejectedDataPoints
  const n = typeof raw === 'string' || typeof raw === 'number' ? Number(raw) : 0
  return {
    rejected: Number.isFinite(n) && n > 0 ? Math.trunc(n) : 0,
    message: typeof ps.errorMessage === 'string' ? collectorText(ps.errorMessage) : '',
  }
}

/**
 * Build the request headers. Content-Type is always application/json (any caller value, in
 * any letter case, is replaced). Invalid names or values are rejected here with a message
 * that names neither, because the platform's own error would echo the value (which may be
 * a credential) into logs.
 */
export function buildHeaders(extra: Record<string, string> | undefined): Headers {
  const headers = new Headers()
  for (const [name, value] of Object.entries(extra ?? {})) {
    if (name.toLowerCase() === 'content-type') continue
    try {
      headers.set(name, value)
    } catch {
      throw new Error('An OTLP header has an invalid name or value (values are not shown)')
    }
  }
  headers.set('Content-Type', 'application/json')
  return headers
}

/** Replace every header value that appears in a message with [redacted]. */
function redact(message: string, extra: Record<string, string> | undefined): string {
  let out = message
  for (const value of Object.values(extra ?? {})) {
    const v = String(value).trim()
    if (v.length >= 4) out = out.split(v).join('[redacted]')
  }
  return out
}

function countPoints(req: object): number {
  let n = 0
  const r = req as { resourceMetrics: Array<{ scopeMetrics: Array<{ metrics: Array<{ gauge: { dataPoints: unknown[] } }> }> }> }
  for (const rm of r.resourceMetrics) for (const sm of rm.scopeMetrics) for (const m of sm.metrics) n += m.gauge.dataPoints.length
  return n
}

export async function exportOtlp(dataset: DerivedDataset, opts: ExportOptions): Promise<ExportResult> {
  const url = checkEndpoint(opts.endpoint, opts.allowRemote === true)
  const doFetch = opts.fetch ?? fetch
  const log = opts.log ?? (() => {})
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  const now = opts.now ?? Date.now
  const maxRetries = opts.maxRetries ?? 3
  const target = `${url.origin}${url.pathname}`

  const requests = buildOtlpRequests(dataset, {
    includeModeled: opts.includeModeled,
    maxPointsPerRequest: opts.maxPointsPerRequest,
    version: opts.version,
  })
  const result: ExportResult = { requests: 0, points: 0, rejected: 0 }
  if (requests.length === 0) {
    log('otlp: nothing to export')
    return result
  }

  const headers = buildHeaders(opts.headers)

  for (const [i, req] of requests.entries()) {
    const body = JSON.stringify(req)
    const points = countPoints(req)
    let attempt = 0
    for (;;) {
      let res: Response
      try {
        res = await doFetch(url, { method: 'POST', headers, body, redirect: 'error' })
      } catch (e) {
        const reason = redact(e instanceof Error ? e.message : String(e), opts.headers)
        throw new Error(`OTLP request to ${target} failed: ${reason}`)
      }
      if (res.ok) {
        let rejected = 0
        const text = await res.text().catch(() => '')
        if (text.trim()) {
          try {
            const parsed = rejectedCount(JSON.parse(text))
            rejected = Math.min(parsed.rejected, points)
            if (rejected > 0) log(`otlp: ${rejected} data points rejected by the backend${parsed.message ? `: ${parsed.message}` : ''}`)
          } catch {
            // Non-JSON success body: treat as full success.
          }
        }
        result.requests += 1
        result.points += points
        result.rejected += rejected
        log(`otlp: sent request ${i + 1}/${requests.length} (${points} points) to ${target}`)
        break
      }
      if (RETRY_STATUS.has(res.status) && attempt < maxRetries) {
        const hinted = parseRetryAfter(res.headers.get('retry-after'), now())
        const delay = Math.min(hinted ?? 500 * 2 ** attempt, MAX_BACKOFF_MS)
        attempt += 1
        log(`otlp: HTTP ${res.status}, retry ${attempt}/${maxRetries} in ${delay} ms`)
        void res.body?.cancel().catch(() => {})
        await sleep(delay)
        continue
      }
      void res.body?.cancel().catch(() => {})
      throw new Error(`OTLP export to ${target} failed with HTTP ${res.status} after ${result.requests} of ${requests.length} requests`)
    }
  }
  return result
}
