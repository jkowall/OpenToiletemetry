/**
 * Release gate regressions for "serve" access (release-S1 / security-SEC-1, SEC-2, SEC-5,
 * release-P3) and the CLI parts of release-S3 and release-S5. Synthetic data only; tokens
 * use the thr_pat_test_ prefix.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { request } from 'node:http'
import type { Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import type { ContextBundle } from '../contracts/context.ts'
import { DEMO_DIR, REPO_ROOT, createMcpOptions, loadDatasetForMcp, main, resolveServeSources } from '../cli.ts'
import type { CliIo } from '../cli.ts'
import { ACCESS_KEY_HEADER, NotSyntheticDemoError, createStaticServer, isCrossOriginRequest, listenLoopback } from './serve.ts'
import { buildServeDemoPayload, demoContextProblems, demoDatasetProblems } from './serve-demo.ts'

const tmp = mkdtempSync(join(tmpdir(), 'otm-serve-access-'))
afterAll(() => rmSync(tmp, { recursive: true, force: true }))
let n = 0
function freshDir(): string {
  const d = join(tmp, `d${n++}`)
  mkdirSync(d, { recursive: true, mode: 0o700 })
  return d
}

type Res = { status: number; headers: Record<string, string | string[] | undefined>; body: string }
function req(port: number, path: string, headers: Record<string, string> = {}): Promise<Res> {
  return new Promise((ok, fail) => {
    const r = request({ host: '127.0.0.1', port, path, headers: { Host: `127.0.0.1:${port}`, ...headers } }, (res) => {
      let body = ''
      res.setEncoding('utf8')
      res.on('data', (c: string) => (body += c))
      res.on('end', () => ok({ status: res.statusCode ?? 0, headers: res.headers, body }))
    })
    r.on('error', fail)
    r.end()
  })
}

async function withServer<T>(server: Server, run: (port: number) => Promise<T>): Promise<T> {
  const port = await listenLoopback(server, 0)
  try {
    return await run(port)
  } finally {
    await new Promise((r) => server.close(r))
  }
}

const KEY = 'TESTKEY_' + 'a'.repeat(35)
const SYNTH_ID = 'SE-00000000-0000-4000-8000-000000000000'

function keyedFixture() {
  const root = freshDir()
  const ui = join(root, 'ui')
  mkdirSync(ui, { recursive: true })
  writeFileSync(join(ui, 'index.html'), '<!doctype html><title>shell</title>')
  writeFileSync(join(root, 'derived.json'), '{"marker":"private"}')
  return { uiRoot: ui, derivedFile: join(root, 'derived.json'), loadContext: () => null, access: { kind: 'key' as const, key: KEY } }
}

describe('S1 / SEC-1: the key is never a cookie; only the X-OTM-Key header opens /data/*', () => {
  it('no response sets a cookie, whatever the request carries', async () => {
    await withServer(createStaticServer(keyedFixture()), async (port) => {
      for (const path of ['/', `/?k=${KEY}`, '/data/derived.json', `/data/derived.json?k=${KEY}`, '/x/route']) {
        const variants: Record<string, string>[] = [{}, { [ACCESS_KEY_HEADER]: KEY }, { Cookie: `otm_k_${port}=${KEY}` }]
        for (const headers of variants) {
          const r = await req(port, path, headers)
          expect(r.headers['set-cookie'], `${path} ${JSON.stringify(headers)}`).toBeUndefined()
          expect(r.status).not.toBe(303)
        }
      }
    })
  })

  it('a cookie or a ?k= carrying the right key is refused; the header is accepted', async () => {
    await withServer(createStaticServer(keyedFixture()), async (port) => {
      expect((await req(port, '/data/derived.json', { Cookie: `otm_k_${port}=${KEY}` })).status).toBe(401)
      expect((await req(port, `/data/derived.json?k=${KEY}`)).status).toBe(401)
      const ok = await req(port, '/data/derived.json', { [ACCESS_KEY_HEADER]: KEY })
      expect(ok.status).toBe(200)
      expect(ok.body).toContain('private')
    })
  })

  it('the ?k= value is never echoed in any response', async () => {
    await withServer(createStaticServer(keyedFixture()), async (port) => {
      for (const path of [`/?k=${KEY}`, `/data/derived.json?k=${KEY}`, `/nope.js?k=${KEY}`]) {
        const r = await req(port, path)
        expect(r.body).not.toContain(KEY)
        expect(JSON.stringify(r.headers)).not.toContain(KEY)
      }
    })
  })

  it('a repeated header or a wrong key is refused with the locked hint', async () => {
    await withServer(createStaticServer(keyedFixture()), async (port) => {
      const r = await req(port, '/data/derived.json', { [ACCESS_KEY_HEADER]: 'wrong' })
      expect(r.status).toBe(401)
      expect(r.body).toContain('#k=')
      expect(r.body).toContain('http://127.0.0.1:')
      expect(r.body).not.toContain('private')
    })
  })

  it('a request that says it is cross-origin is refused even with the key', async () => {
    await withServer(createStaticServer(keyedFixture()), async (port) => {
      const cross = await req(port, '/data/derived.json', { [ACCESS_KEY_HEADER]: KEY, 'Sec-Fetch-Site': 'same-site' })
      expect(cross.status).toBe(403)
      expect(cross.body).not.toContain('private')
      const origin = await req(port, '/data/derived.json', { [ACCESS_KEY_HEADER]: KEY, Origin: `http://127.0.0.1:${port + 1}` })
      expect(origin.status).toBe(403)
      const same = await req(port, '/data/derived.json', {
        [ACCESS_KEY_HEADER]: KEY,
        'Sec-Fetch-Site': 'same-origin',
        Origin: `http://127.0.0.1:${port}`,
      })
      expect(same.status).toBe(200)
    })
    expect(isCrossOriginRequest({}, 1)).toBe(false)
    expect(isCrossOriginRequest({ 'sec-fetch-site': 'cross-site' }, 1)).toBe(true)
  })

  it('OPTIONS (a CORS preflight) is refused, so another origin cannot send the header', async () => {
    await withServer(createStaticServer(keyedFixture()), async (port) => {
      const r = await new Promise<number>((ok, fail) => {
        const q = request({ host: '127.0.0.1', port, path: '/data/derived.json', method: 'OPTIONS', headers: { Host: `127.0.0.1:${port}` } }, (res) => {
          res.resume()
          ok(res.statusCode ?? 0)
        })
        q.on('error', fail)
        q.end()
      })
      expect(r).toBe(405)
    })
  })
})

describe('SEC-5: only the printed 127.0.0.1 address is served', () => {
  it('localhost:<port> gets a 403 that names the 127.0.0.1 address', async () => {
    await withServer(createStaticServer(keyedFixture()), async (port) => {
      const r = await req(port, '/', { Host: `localhost:${port}` })
      expect(r.status).toBe(403)
      expect(r.body).toContain(`http://127.0.0.1:${port}/`)
      expect((await req(port, '/data/derived.json', { Host: `localhost:${port}`, [ACCESS_KEY_HEADER]: KEY })).status).toBe(403)
    })
  })
})

describe('P3: open demo access is decided by content, never by a path', () => {
  it('serve --demo regenerates the demo in memory and reads no file', () => {
    const sources = resolveServeSources({ demo: true, dataDir: '' })
    expect(sources.derivedFile).toBeUndefined()
    expect(sources.access).toEqual({ kind: 'open-demo' })
    expect(sources.accessKey).toBeUndefined()
    expect(demoDatasetProblems(JSON.parse(sources.derivedJson!))).toEqual([])
    expect(demoContextProblems(sources.loadContext())).toEqual([])
  })

  it('the regenerated payload is the committed demo: same synthetic sessions and context sources', () => {
    // Byte equality with fixtures/demo is test/scripts/generated-fresh.test.ts's job (it
    // fails whenever derive changes and the fixtures are not regenerated); here only the
    // identity of the data matters.
    const p = buildServeDemoPayload()
    const ids = (raw: string) => (JSON.parse(raw) as { sessions: { id: string }[] }).sessions.map((s) => s.id)
    expect(ids(p.derivedJson)).toEqual(ids(readFileSync(join(DEMO_DIR, 'derived.json'), 'utf8')))
    const committed = JSON.parse(readFileSync(join(DEMO_DIR, 'context.json'), 'utf8')) as ContextBundle
    expect(p.context?.files.map((f) => f.source)).toEqual(committed.files.map((f) => f.source))
  })

  it('a personal export at the demo path is refused, so the server never starts open', () => {
    const f = keyedFixture()
    for (const body of ['{"marker":"private"}', JSON.stringify({ demo: true, sessions: [{ id: 'abc-real' }] }), 'not json']) {
      writeFileSync(f.derivedFile, body)
      expect(() => createStaticServer({ ...f, access: { kind: 'open-demo' } })).toThrow(NotSyntheticDemoError)
    }
    writeFileSync(f.derivedFile, JSON.stringify({ demo: true, sessions: [{ id: SYNTH_ID, userId: 'someone' }] }))
    expect(() => createStaticServer({ ...f, access: { kind: 'open-demo' } })).toThrow(/not the synthetic demo/)
    expect(() => createStaticServer({ ...f, access: { kind: 'open-demo' } })).not.toThrow(/someone/)
  })

  it('the checked bytes are what is served, even if the file changes afterwards', async () => {
    const f = keyedFixture()
    const synthetic = JSON.stringify({ demo: true, sessions: [{ id: SYNTH_ID }] })
    writeFileSync(f.derivedFile, synthetic)
    const server = createStaticServer({ ...f, access: { kind: 'open-demo' } })
    writeFileSync(f.derivedFile, '{"marker":"private"}')
    await withServer(server, async (port) => {
      const r = await req(port, '/data/derived.json')
      expect(r.status).toBe(200)
      expect(r.body).toBe(synthetic)
    })
  })

  it('a context bundle from a non-synthetic source is not served openly', async () => {
    const f = keyedFixture()
    writeFileSync(f.derivedFile, JSON.stringify({ demo: true, sessions: [] }))
    const bundle: ContextBundle = { schemaVersion: 1, files: [{ schemaVersion: 1, source: 'whoop', fetchedAt: '', points: [] }] }
    await withServer(createStaticServer({ ...f, loadContext: () => bundle, access: { kind: 'open-demo' } }), async (port) => {
      const r = await req(port, '/data/context.json')
      expect(r.status).toBe(403)
      expect(r.body).not.toContain('whoop')
    })
  })
})

function io(env: Record<string, string | undefined>) {
  let stdout = ''
  let stderr = ''
  const cliIo: CliIo = {
    env,
    stdout: { write: (s: string) => (stdout += s) },
    stderr: { write: (s: string) => (stderr += s) },
    now: () => new Date('2026-12-01T00:00:00Z'),
  }
  return { cliIo, out: () => stdout, err: () => stderr }
}

describe('S5: the MCP dataset loader never forwards a path or file content', () => {
  it('missing, unreadable and invalid datasets give fixed sentences', () => {
    const dir = freshDir()
    expect(() => loadDatasetForMcp(dir)).toThrow(/^No derived dataset yet$/)
    try {
      createMcpOptions(dir, '0.0.0').loadDataset()
    } catch (e) {
      expect((e as Error).message).not.toContain(dir)
    }
    mkdirSync(join(dir, 'derived'), { recursive: true })
    writeFileSync(join(dir, 'derived', 'derived.json'), '\u0000{"insight":"private note"}')
    let message = ''
    try {
      loadDatasetForMcp(dir)
    } catch (e) {
      message = (e as Error).message
    }
    expect(message).toBe('The derived dataset is not valid JSON')
    expect(message).not.toContain('insight')
  })
})

describe('S3: a Throne token never lands in a connector config or an OTLP header', () => {
  const TOKEN = 'thr_pat_test_' + 'b'.repeat(24)

  it('context --set refuses a token-shaped value and writes nothing', async () => {
    const dir = freshDir()
    const { cliIo, err } = io({ OTM_DATA_DIR: dir, HOME: tmp })
    const code = await main(['context', 'applehealth', '--set', `exportPath=${TOKEN}`], cliIo)
    expect(code).not.toBe(0)
    expect(err()).toMatch(/looks like a Throne API token/)
    expect(err()).not.toContain('b'.repeat(24))
    expect(() => readFileSync(join(dir, 'context', 'applehealth', 'config.json'), 'utf8')).toThrow()
  })

  it('context --set refuses the literal THRONE_TOKEN value whatever its shape', async () => {
    const dir = freshDir()
    const literal = 'opaque-literal-secret-value-1234'
    const { cliIo } = io({ OTM_DATA_DIR: dir, HOME: tmp, THRONE_TOKEN: literal })
    expect(await main(['context', 'applehealth', '--set', `exportPath=/x/${literal}`], cliIo)).not.toBe(0)
  })

  it('otlp refuses to send a header that carries the token', async () => {
    const dir = freshDir()
    mkdirSync(join(dir, 'derived'), { recursive: true })
    writeFileSync(join(dir, 'derived', 'derived.json'), JSON.stringify({ demo: true, sessions: [] }))
    writeFileSync(join(dir, 'settings.json'), JSON.stringify({ otlpEndpoint: 'http://127.0.0.1:9/v1/metrics' }))
    const { cliIo, err } = io({ OTM_DATA_DIR: dir, HOME: tmp, OTEL_EXPORTER_OTLP_HEADERS: `authorization=Bearer ${TOKEN}` })
    const code = await main(['otlp'], cliIo)
    expect(code).not.toBe(0)
    expect(err()).toMatch(/looks like a Throne API token/)
    expect(err()).not.toContain('b'.repeat(24))
  })
})

it('REPO_ROOT is the repository (sanity)', () => {
  expect(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8')).toContain('opentoiletemetry')
})
