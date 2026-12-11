/**
 * Static server for the built dashboard. It serves health data, so it is deliberately
 * narrow:
 *
 *  - binds 127.0.0.1 only (listenLoopback);
 *  - answers only when the Host header is exactly 127.0.0.1:<port>, which defeats DNS
 *    rebinding (a hostile page that re-points its own name at 127.0.0.1 still sends its
 *    own name as Host). localhost:<port> is refused with a 403 that names the 127.0.0.1
 *    address: the browser keeps the access key per origin, so a localhost tab could never
 *    hold the key that the printed 127.0.0.1 address carries;
 *  - GET and HEAD only;
 *  - path traversal is refused before any file system access, and every resolved path
 *    (symlinks included) must stay inside the UI root;
 *  - a least-privilege Content-Security-Policy with no remote origins, plus no-referrer.
 *
 * Two data routes: /data/derived.json (one file) and /data/context.json (a ContextBundle
 * rebuilt on every request, so a connector run shows up on reload; 404 when empty). The
 * derived file passes checkDerived on every request first ("serve" checks it against the
 * current exclusion list; 409 when it was built before it).
 *
 * Access key. Loopback is shared by every account on the machine, so with real data the
 * data routes also require a per-run random key (accessKey). "serve" prints
 * http://127.0.0.1:<port>/#k=<key> once. The key is in the URL fragment, which a browser
 * never sends to any server. The dashboard moves it into sessionStorage,
 * which is isolated per origin and so per port, removes it from the address bar, and sends
 * it in the X-OTM-Key header on its own same-origin /data/* requests. /data/* compares
 * that header with the key in constant time and answers 401 otherwise. There is no cookie:
 * a cookie for 127.0.0.1 is sent to every port on that host, so any other local listener
 * would receive it. A ?k= query parameter gets no special treatment and is never echoed.
 * A page on another origin cannot add the header without a CORS preflight, and OPTIONS is
 * answered 405; /data/* also refuses a request whose Sec-Fetch-Site or Origin says it
 * comes from another origin. The browser may keep the printed address in its history;
 * the key in it stops working when this serve run ends. Static assets stay open: they are
 * the public build.
 *
 * Fail closed. The data routes are open only when the caller says so explicitly with
 * access: { kind: 'open-demo' }, and even then only for bytes that pass the synthetic demo
 * checks (src/cli/serve-demo.ts): the derived payload is checked once and served from
 * memory, the context bundle on every request. A payload that fails refuses to start the
 * server. With no access choice and no accessKey, /data/* answers 401: forgetting the key
 * never publishes real data.
 */
import { createHash, timingSafeEqual } from 'node:crypto'
import { readFileSync, realpathSync, statSync } from 'node:fs'
import { createServer } from 'node:http'
import type { IncomingMessage, Server, ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { extname, isAbsolute, join, relative, resolve } from 'node:path'
import type { ContextBundle } from '../contracts/context.ts'
import { demoContextProblems, demoDatasetProblems } from './serve-demo.ts'

export const LOOPBACK_HOST = '127.0.0.1'

/**
 * Least-privilege Content-Security-Policy, validated in headless Chromium against the real
 * "serve" with the full build: every route, a replay played with sound (Web Audio
 * oscillators and generated buffers need no media source), and PNG, GIF and MP4 (with
 * sound) exports, with zero violations. Everything not listed falls back to
 * default-src 'none'. The only sources other than 'self' and 'none':
 *
 *  - style-src 'unsafe-inline': Svelte writes style attributes and Observable Plot inserts
 *    <style> elements; both were blocked without it (style-src-attr and style-src-elem).
 *  - img-src data: the favicon in index.html is an inline data: SVG.
 *
 * Deliberately absent, and verified unnecessary: 'wasm-unsafe-eval' (no WebAssembly in
 * the build; mediabunny uses WebCodecs, gifenc is plain JS), blob: anywhere (an export is
 * offered through <a download href="blob:...">, a navigation that CSP does not govern),
 * media-src, font-src and worker-src (mediabunny's blob: timer worker serves only
 * MediaStream sources, which the export does not use). connect-src is 'self' so the page
 * can read /data/*.json and send nothing anywhere else.
 */
export const CONTENT_SECURITY_POLICY = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "connect-src 'self'",
  "media-src 'none'",
  "font-src 'none'",
  "worker-src 'none'",
  "manifest-src 'none'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ')

export const SECURITY_HEADERS: Readonly<Record<string, string>> = {
  'Content-Security-Policy': CONTENT_SECURITY_POLICY,
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
  'Cache-Control': 'no-store',
}

const MIME: Readonly<Record<string, string>> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.wasm': 'application/wasm',
  '.map': 'application/json; charset=utf-8',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
}

export interface StaticServerOptions {
  /** directory holding the built dashboard (index.html and assets/) */
  uiRoot: string
  /** the DerivedDataset file served at /data/derived.json (read on every request) */
  derivedFile?: string
  /**
   * An in-memory DerivedDataset served at /data/derived.json instead of derivedFile.
   * "serve --demo" passes the payload it regenerated from the synthetic generators.
   */
  derivedJson?: string
  /** called per request for /data/context.json; null answers 404 */
  loadContext: () => ContextBundle | null
  /**
   * When set, /data/* answers 401 unless the request carries this key in the X-OTM-Key
   * header. Use at least 128 random bits, URL-safe characters only. Same as
   * access: { kind: 'key', key }; `access` wins when both are given.
   */
  accessKey?: string
  /**
   * Who may read /data/*: holders of the key, or anyone ('open-demo', synthetic demo data
   * only: createStaticServer throws when the derived payload fails the synthetic checks).
   * When neither this nor accessKey is given the data routes answer 401 (fail closed).
   */
  access?: ServeAccess
  /**
   * Called with the bytes of derivedFile on every /data/derived.json request, before they
   * are sent. A string refuses them: the request is answered 409 with that (value-free)
   * text. "serve" passes the exclusion check (release-S2), so an exclusion saved while the
   * server runs stops the dataset built before it until derive runs again. Not applied to
   * the in-memory synthetic demo payload.
   */
  checkDerived?: (bytes: Buffer) => string | null
}

export type ServeAccess = { kind: 'key'; key: string } | { kind: 'open-demo' }

/** The effective access choice: explicit, else the key, else closed (null). */
export function resolveServeAccess(opts: Pick<StaticServerOptions, 'access' | 'accessKey'>): ServeAccess | null {
  if (opts.access !== undefined) {
    if (opts.access.kind === 'open-demo') return opts.access
    return opts.access.key.length > 0 ? opts.access : null
  }
  if (opts.accessKey !== undefined && opts.accessKey.length > 0) return { kind: 'key', key: opts.accessKey }
  return null
}

/** The request header that carries the access key from the dashboard. */
export const ACCESS_KEY_HEADER = 'X-OTM-Key'

/** Constant-time comparison of two strings of any length (both are hashed first). */
export function sameSecret(a: string, b: string): boolean {
  const da = createHash('sha256').update(a).digest()
  const db = createHash('sha256').update(b).digest()
  return timingSafeEqual(da, db)
}

/** The single value of the access header, or null when it is absent or repeated. */
export function readAccessKeyHeader(headers: IncomingMessage['headers']): string | null {
  const v = headers[ACCESS_KEY_HEADER.toLowerCase()]
  return typeof v === 'string' ? v : null
}

export const UNAUTHORIZED_HINT =
  'Unauthorized: this dashboard serves your own data and needs the key for this run. ' +
  'Open the URL that "opentoiletemetry serve" printed (http://127.0.0.1:<port>/#k=...) in a browser tab; ' +
  'the page then sends the key with its own data requests.\n'

/** True when `host` (a Host header) is exactly 127.0.0.1:<port>. */
export function isAllowedHost(host: string | undefined, port: number): boolean {
  if (!host) return false
  return host === `${LOOPBACK_HOST}:${port}`
}

/**
 * True when fetch metadata or Origin says a request comes from another origin. Both
 * headers are optional (curl sends neither), so their absence is not a refusal; the key
 * is the gate. A same-origin fetch sends Sec-Fetch-Site: same-origin.
 */
export function isCrossOriginRequest(headers: IncomingMessage['headers'], port: number): boolean {
  const site = headers['sec-fetch-site']
  if (site !== undefined && site !== 'same-origin' && site !== 'none') return true
  const origin = headers['origin']
  return origin !== undefined && origin !== `http://${LOOPBACK_HOST}:${port}`
}

/**
 * Turn a request target into a path relative to the UI root, or null when it must be
 * refused. Decodes exactly once (so %2e%2e%2f is seen as ../) and rejects any parent
 * segment, backslash or NUL in the result. Only origin-form targets are accepted.
 */
export function safeRelativePath(target: string): string | null {
  if (!target.startsWith('/') || target.startsWith('//')) return null
  const rawPath = target.split(/[?#]/, 1)[0] ?? '/'
  let decoded: string
  try {
    decoded = decodeURIComponent(rawPath)
  } catch {
    return null
  }
  if (decoded.includes('\0') || decoded.includes('\\')) return null
  const segments = decoded.split('/')
  if (segments.some((s) => s === '..')) return null
  return segments.filter((s) => s !== '' && s !== '.').join('/')
}

function send(
  req: IncomingMessage,
  res: ServerResponse,
  status: number,
  body: string | Buffer,
  contentType = 'text/plain; charset=utf-8',
  extra: Record<string, string> = {},
): void {
  const buf = typeof body === 'string' ? Buffer.from(body) : body
  res.writeHead(status, {
    ...SECURITY_HEADERS,
    'Content-Type': contentType,
    'Content-Length': String(buf.length),
    ...extra,
  })
  res.end(req.method === 'HEAD' ? undefined : buf)
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile()
  } catch {
    return false
  }
}

function inside(root: string, path: string): boolean {
  const rel = relative(root, path)
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

/** A server that is not listening yet. Bind it with listenLoopback (port 0 in tests). */
export function createStaticServer(opts: StaticServerOptions): Server {
  const uiRoot = resolve(opts.uiRoot)
  const access = resolveServeAccess(opts)
  // Open access is decided by content, never by a path: the bytes are checked once here
  // and then served from memory, so the file cannot be swapped after the check.
  const openDerived = access?.kind === 'open-demo' ? checkedDemoBytes(opts) : null
  // Resolve the root's own symlinks once so the containment check compares like with like.
  let realRoot: string
  try {
    realRoot = realpathSync(uiRoot)
  } catch {
    realRoot = uiRoot
  }

  const server = createServer((req, res) => {
    try {
      handle(req, res)
    } catch {
      if (!res.headersSent) send(req, res, 500, 'Internal error')
      else res.destroy()
    }
  })

  function handle(req: IncomingMessage, res: ServerResponse): void {
    const port = (server.address() as AddressInfo | null)?.port ?? -1
    if (!isAllowedHost(req.headers.host, port)) {
      send(req, res, 403, `Forbidden: use the address that "opentoiletemetry serve" printed, http://${LOOPBACK_HOST}:${port}/ (not localhost).\n`)
      return
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      send(req, res, 405, 'Method not allowed', undefined, { Allow: 'GET, HEAD' })
      return
    }
    const rel = safeRelativePath(req.url ?? '/')
    if (rel === null) {
      send(req, res, 400, 'Bad request')
      return
    }

    const isData = rel === 'data' || rel.startsWith('data/')
    if (access === null) {
      // No access was chosen: real data must never be served by omission.
      if (isData) return send(req, res, 401, UNAUTHORIZED_HINT)
    } else if (access.kind === 'key' && isData) {
      // The key travels only in the X-OTM-Key header. No cookie and no query parameter is
      // accepted: a cookie for 127.0.0.1 reaches every port on the host.
      const given = readAccessKeyHeader(req.headers)
      if (given === null || !sameSecret(given, access.key)) return send(req, res, 401, UNAUTHORIZED_HINT)
    }
    if (isData && isCrossOriginRequest(req.headers, port)) return send(req, res, 403, 'Forbidden: cross-origin request')

    if (rel === 'data/derived.json') {
      if (openDerived !== null) return send(req, res, 200, openDerived, MIME['.json'])
      if (opts.derivedJson !== undefined) return send(req, res, 200, opts.derivedJson, MIME['.json'])
      if (opts.derivedFile === undefined || !isFile(opts.derivedFile)) return send(req, res, 404, 'No derived data')
      const bytes = readFileSync(opts.derivedFile)
      const refusal = opts.checkDerived?.(bytes) ?? null
      if (refusal !== null) return send(req, res, 409, `${refusal}\n`)
      return send(req, res, 200, bytes, MIME['.json'])
    }
    if (rel === 'data/context.json') {
      const bundle = opts.loadContext()
      if (!bundle) return send(req, res, 404, 'No context data')
      if (access?.kind === 'open-demo' && demoContextProblems(bundle).length > 0) {
        return send(req, res, 403, 'Forbidden: the demo serves only synthetic context data')
      }
      return send(req, res, 200, JSON.stringify(bundle), MIME['.json'])
    }
    if (rel === 'data' || rel.startsWith('data/')) return send(req, res, 404, 'Not found')

    let file = join(uiRoot, rel || 'index.html')
    if (!inside(uiRoot, file)) return send(req, res, 400, 'Bad request')
    if (!isFile(file)) {
      // Client-side routes have no extension and get the app shell; missing assets get 404.
      if (extname(rel) !== '') return send(req, res, 404, 'Not found')
      file = join(uiRoot, 'index.html')
    }
    let real: string
    try {
      real = realpathSync(file)
    } catch {
      return send(req, res, 404, 'Not found')
    }
    if (!inside(realRoot, real)) return send(req, res, 403, 'Forbidden')
    send(req, res, 200, readFileSync(real), MIME[extname(real)] ?? 'application/octet-stream')
  }

  return server
}

/** Thrown when open demo access is asked for a payload that is not the synthetic demo. */
export class NotSyntheticDemoError extends Error {}

/** The derived bytes for open demo access, after the synthetic checks; throws otherwise. */
function checkedDemoBytes(opts: Pick<StaticServerOptions, 'derivedFile' | 'derivedJson'>): Buffer {
  let bytes: Buffer
  if (opts.derivedJson !== undefined) bytes = Buffer.from(opts.derivedJson)
  else if (opts.derivedFile !== undefined && isFile(opts.derivedFile)) bytes = readFileSync(opts.derivedFile)
  else throw new NotSyntheticDemoError('Open demo access needs a derived dataset, and none was given.')
  let parsed: unknown
  try {
    parsed = JSON.parse(bytes.toString('utf8'))
  } catch {
    parsed = undefined
  }
  const problems = demoDatasetProblems(parsed)
  if (problems.length > 0) {
    throw new NotSyntheticDemoError(
      `Refusing to serve this dataset without a key: it is not the synthetic demo (${problems.join('; ')}).`,
    )
  }
  return bytes
}

/** Listen on 127.0.0.1 only. Resolves with the bound port (useful with port 0). */
export function listenLoopback(server: Server, port: number): Promise<number> {
  return new Promise((ok, fail) => {
    server.once('error', fail)
    server.listen(port, LOOPBACK_HOST, () => {
      server.off('error', fail)
      ok((server.address() as AddressInfo).port)
    })
  })
}
