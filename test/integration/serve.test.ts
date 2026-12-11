/**
 * The dashboard server: data routes, context bundle, security headers, Host guard and
 * path traversal, exercised over real loopback HTTP with raw (unnormalised) paths.
 */
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs'
import { request } from 'node:http'
import { connect } from 'node:net'
import type { Server } from 'node:http'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { ContextBundle, ContextFile } from '../../src/contracts/context.ts'
import { DEMO_DIR, resolveServeSources } from '../../src/cli.ts'
import { ACCESS_KEY_HEADER, createStaticServer, listenLoopback } from '../../src/cli/serve.ts'
import { readJson, removeDir, tempDir } from './helpers.ts'

interface Reply {
  status: number
  headers: Record<string, string | string[] | undefined>
  body: string
}

/** The real-data server's access key (serve prints it once; the page sends it in X-OTM-Key). */
const KEY = 'test-access-key-0123456789abcdefghijklmnop'

function get(port: number, path: string, host = `127.0.0.1:${port}`, method = 'GET', key: string | null = KEY): Promise<Reply> {
  return new Promise((ok, fail) => {
    const headers: Record<string, string> = { Host: host }
    if (key !== null) headers[ACCESS_KEY_HEADER] = key
    const req = request({ host: '127.0.0.1', port, path, method, headers }, (res) => {
      let body = ''
      res.setEncoding('utf8')
      res.on('data', (c: string) => (body += c))
      res.on('end', () => ok({ status: res.statusCode ?? 0, headers: res.headers, body }))
    })
    req.on('error', fail)
    req.end()
  })
}

const SECRET = 'SECRET-OUTSIDE-UI-ROOT'

function contextFile(source: string): ContextFile {
  return {
    schemaVersion: 1,
    source,
    fetchedAt: '2026-12-01T00:00:00Z',
    points: [
      { t: '2026-11-30T12:00:00Z', tEnd: '2026-11-30T13:00:00Z', metric: 'weather.temperature', v: 21.5, unit: 'Cel' },
      { t: 'not a time', metric: 'weather.temperature', v: 1, unit: 'Cel' },
    ],
  }
}

describe('serve', () => {
  let root: string
  let server: Server
  let port: number
  let demoServer: Server
  let demoPort: number

  beforeAll(async () => {
    root = tempDir('serve')
    const ui = join(root, 'ui')
    const dataDir = join(root, 'data')
    mkdirSync(join(ui, 'assets'), { recursive: true })
    writeFileSync(join(ui, 'index.html'), '<!doctype html><title>app shell</title>')
    writeFileSync(join(ui, 'assets', 'app.js'), 'console.log("app")')
    writeFileSync(join(root, 'secret.txt'), SECRET)
    writeFileSync(join(root, 'ui-sibling.txt'), SECRET)
    symlinkSync(join(root, 'secret.txt'), join(ui, 'assets', 'link.txt'))

    mkdirSync(join(dataDir, 'derived'), { recursive: true })
    writeFileSync(join(dataDir, 'derived', 'derived.json'), '{"schemaVersion":1,"marker":"user-derived"}')
    for (const source of ['openmeteo', 'whoop']) {
      mkdirSync(join(dataDir, 'context', source), { recursive: true })
      writeFileSync(join(dataDir, 'context', source, 'data.json'), JSON.stringify(contextFile(source)))
      writeFileSync(join(dataDir, 'context', source, 'config.json'), '{"startDate":"2026-01-01"}')
    }
    mkdirSync(join(dataDir, 'context', 'broken'), { recursive: true })
    writeFileSync(join(dataDir, 'context', 'broken', 'data.json'), '{"schemaVersion":2}')

    server = createStaticServer(resolveServeSources({ demo: false, dataDir, uiRoot: ui, accessKey: KEY }))
    port = await listenLoopback(server, 0)
    demoServer = createStaticServer(resolveServeSources({ demo: true, dataDir: '', uiRoot: ui }))
    demoPort = await listenLoopback(demoServer, 0)
  })

  afterAll(async () => {
    await new Promise((r) => server.close(r))
    await new Promise((r) => demoServer.close(r))
    removeDir(root)
  })

  it('binds to 127.0.0.1 only', () => {
    expect(server.address()).toMatchObject({ address: '127.0.0.1' })
  })

  it('serves the app shell and assets with strict security headers', async () => {
    const r = await get(port, '/')
    expect(r.status).toBe(200)
    expect(r.body).toContain('app shell')
    const csp = String(r.headers['content-security-policy'])
    expect(csp).toContain("default-src 'none'")
    expect(csp).toContain("script-src 'self'")
    expect(csp).toContain("connect-src 'self'")
    expect(csp).toContain("object-src 'none'")
    expect(csp).toContain("frame-ancestors 'none'")
    expect(csp).not.toMatch(/https?:/)
    expect(csp).not.toContain("'unsafe-eval'")
    expect(r.headers['referrer-policy']).toBe('no-referrer')
    expect(r.headers['x-content-type-options']).toBe('nosniff')

    const js = await get(port, '/assets/app.js')
    expect(js.status).toBe(200)
    expect(js.headers['content-type']).toMatch(/^text\/javascript/)
    expect((await get(port, '/some/client/route')).body).toContain('app shell')
    expect((await get(port, '/assets/missing.js')).status).toBe(404)
  })

  it('serves derived.json and a ContextBundle of every valid connector file', async () => {
    const d = await get(port, '/data/derived.json')
    expect(d.status).toBe(200)
    expect(d.headers['content-type']).toMatch(/^application\/json/)
    expect(d.body).toContain('user-derived')
    expect(d.headers['content-security-policy']).toBeDefined()

    const c = await get(port, '/data/context.json?x=1')
    expect(c.status).toBe(200)
    const bundle = JSON.parse(c.body) as ContextBundle
    expect(bundle.schemaVersion).toBe(1)
    expect(bundle.files.map((f) => f.source)).toEqual(['openmeteo', 'whoop'])
    expect(bundle.files[0]!.points).toHaveLength(1) // the malformed point is dropped
    expect(c.body).not.toContain('startDate') // config.json is never served
    expect((await get(port, '/data/settings.json')).status).toBe(404)
  })

  it('real data needs the access key header; the demo needs none', async () => {
    for (const path of ['/data/derived.json', '/data/context.json']) {
      const none = await get(port, path, undefined, 'GET', null)
      expect(none.status).toBe(401)
      expect(none.body).not.toContain('user-derived')
      expect((await get(port, path, undefined, 'GET', 'wrong-key')).status).toBe(401)
    }
    expect((await get(port, '/', undefined, 'GET', null)).status).toBe(200)
    expect(resolveServeSources({ demo: true, dataDir: '' }).accessKey).toBeUndefined()
    expect(resolveServeSources({ demo: false, dataDir: root }).accessKey).toMatch(/^[A-Za-z0-9_-]{43}$/)
  })

  it('demo mode serves the committed demo fixtures', async () => {
    const d = await get(demoPort, '/data/derived.json', undefined, 'GET', null)
    expect(d.status).toBe(200)
    expect((JSON.parse(d.body) as { demo: boolean }).demo).toBe(true)
    const c = await get(demoPort, '/data/context.json')
    expect(c.status).toBe(200)
    const bundle = JSON.parse(c.body) as ContextBundle
    expect(bundle.schemaVersion).toBe(1)
    expect(bundle.files.length).toBe(readJson<ContextBundle>(join(DEMO_DIR, 'context.json')).files.length)
  })

  it('answers 404 for context.json when no connector has data', async () => {
    const empty = tempDir('serve-empty')
    const s = createStaticServer(resolveServeSources({ demo: false, dataDir: empty, uiRoot: join(root, 'ui'), accessKey: KEY }))
    const p = await listenLoopback(s, 0)
    try {
      expect((await get(p, '/data/context.json')).status).toBe(404)
      expect((await get(p, '/data/derived.json')).status).toBe(404)
    } finally {
      await new Promise((r) => s.close(r))
      removeDir(empty)
    }
  })

  it.each([
    '/../secret.txt',
    '/assets/../../secret.txt',
    '/%2e%2e/secret.txt',
    '/%2E%2E%2Fsecret.txt',
    '/assets/%2e%2e%2f%2e%2e%2fsecret.txt',
    '/..%2fsecret.txt',
    '/..%5csecret.txt',
    '/%2e%2e%5csecret.txt',
    '/assets/..\\..\\secret.txt',
    '/%c0%ae%c0%ae/secret.txt',
    '/%252e%252e/secret.txt',
    '/assets/link.txt',
    '/index.html%00.js',
    '//etc/passwd',
    'http://127.0.0.1/../secret.txt',
    '/../ui-sibling.txt',
  ])('never serves a file outside the UI root: %s', async (path) => {
    const r = await get(port, path)
    expect(r.body).not.toContain(SECRET)
    expect([400, 403, 404]).toContain(r.status)
  })

  it.each([
    'evil.example',
    `evil.example:${0}`,
    '127.0.0.1',
    '127.0.0.1:1',
    'localhost.evil.example',
    '[::1]:1',
  ])('rejects a foreign Host header: "%s"', async (host) => {
    const r = await get(port, '/data/derived.json', host.replace(':0', `:${port}`))
    expect(r.status).toBe(403)
    expect(r.body).not.toContain('user-derived')
  })

  it('rejects a request without a Host header', async () => {
    for (const version of ['1.0', '1.1']) {
      const raw = await new Promise<string>((ok, fail) => {
        const sock = connect(port, '127.0.0.1', () => sock.end(`GET /data/derived.json HTTP/${version}\r\n\r\n`))
        let text = ''
        sock.setEncoding('utf8')
        sock.on('data', (c: string) => (text += c))
        sock.on('end', () => ok(text))
        sock.on('error', fail)
      })
      expect(raw).toMatch(/^HTTP\/1\.[01] 4\d\d/)
      expect(raw).not.toContain('user-derived')
    }
  })

  it('refuses localhost:<port> as Host and names the 127.0.0.1 address', async () => {
    for (const host of [`localhost:${port}`, `LOCALHOST:${port}`]) {
      const r = await get(port, '/data/derived.json', host)
      expect(r.status).toBe(403)
      expect(r.body).toContain(`http://127.0.0.1:${port}/`)
    }
  })

  it('allows GET and HEAD only', async () => {
    const head = await get(port, '/data/derived.json', undefined, 'HEAD')
    expect(head.status).toBe(200)
    expect(head.body).toBe('')
    const post = await get(port, '/data/derived.json', undefined, 'POST')
    expect(post.status).toBe(405)
    expect(post.headers['allow']).toBe('GET, HEAD')
  })
})
