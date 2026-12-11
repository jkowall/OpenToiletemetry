/**
 * Regression tests for the final review gates (gate2-10, gate2-19, gate2-25, cli-01 to
 * cli-04, serve-01, APP-4, WORD-01, MARK-01). Synthetic data only; tokens use the
 * thr_pat_test_ prefix, except one real-SHAPED synthetic token that never leaves the
 * process (fetch is stubbed).
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { request } from 'node:http'
import type { Server } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import { NON_AFFILIATION, WELLNESS_NOTE } from '../contracts/legal.ts'
import { REPO_ROOT, main, otlpEndpointProblem, resolveServeSources } from '../cli.ts'
import type { CliIo } from '../cli.ts'
import { blobPath, loadRawIndex, loadSettings, saveSettings } from '../sync/index.ts'
import { TEST_BASE, TEST_TOKEN, createFakeThrone, makeSession } from '../sync/test-support.ts'
import { buildContextConfig } from './context-config.ts'
import { createOutput, sanitizeTerminalText } from './io.ts'
import { ACCESS_KEY_HEADER, createStaticServer, listenLoopback } from './serve.ts'
import { withSettingsLock } from './settings-lock.ts'
import { UI_BUILD_FILES, UI_SOURCE_DIRS, checkUiBuild } from './ui-build.ts'
import { exportOtlp } from '../otlp/index.ts'
import { makeDataset } from '../otlp/test-fixture.ts'

const tmp = mkdtempSync(join(tmpdir(), 'otm-cli-gates-'))
afterAll(() => rmSync(tmp, { recursive: true, force: true }))
afterEach(() => vi.unstubAllGlobals())

let n = 0
function freshDir(): string {
  const d = join(tmp, `d${n++}`)
  mkdirSync(d, { recursive: true, mode: 0o700 })
  return d
}

async function cli(argv: string[], env: Record<string, string | undefined>) {
  let stdout = ''
  let stderr = ''
  const io: CliIo = {
    env,
    stdout: { write: (s: string) => (stdout += s) },
    stderr: { write: (s: string) => (stderr += s) },
    now: () => new Date('2026-12-09T12:00:00Z'),
  }
  const code = await main(argv, io)
  return { code, stdout, stderr }
}

const CONTROL_RE = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f‪-‮⁦-⁩]/

describe('MARK-01 and WORD-01: shared legal wording, no stated token lifetime', () => {
  it('help states the four-party disclaimer and the wellness note from src/contracts/legal.ts', async () => {
    const r = await cli(['help'], {})
    expect(r.stdout).toContain(NON_AFFILIATION)
    expect(r.stdout).toContain(WELLNESS_NOTE)
    expect(r.stdout).toContain('Linux Foundation')
    expect(r.stdout).not.toContain('\u2014')
  })
  it('token help does not state a token lifetime as fact', async () => {
    const r = await cli(['token'], {})
    expect(r.stdout).not.toMatch(/one year|1 year|12 months/i)
    expect(r.stdout).toMatch(/whatever period the Throne app shows/)
    expect(r.stdout).toMatch(/revoke/i)
  })
  it('S4: token help never shows the token typed into a command line', async () => {
    const r = await cli(['token'], {})
    // no "THRONE_TOKEN=<value> command" pattern: that value would be saved in shell history
    expect(r.stdout).not.toMatch(/THRONE_TOKEN=/)
    expect(r.stdout).toContain('read -rs THRONE_TOKEN && export THRONE_TOKEN')
    expect(r.stdout).toContain('unset THRONE_TOKEN')
    expect(r.stdout).toMatch(/Never type or paste the token itself into a command line/)
  })
})

describe('cli-01: output is sanitised at the boundary', () => {
  it('strips ANSI escapes, C0, C1 and bidi controls but keeps tabs and newlines', () => {
    expect(sanitizeTerminalText('\u001b]0;PWNED\u0007\u001b[2J\u001b[31merror: x')).toBe('error: x')
    expect(sanitizeTerminalText('a\u009b2J‮EVIL\r')).toBe('aEVIL')
    expect(sanitizeTerminalText('col\tcol\nline')).toBe('col\tcol\nline')
  })
  it('a hostile collector message reaches stderr without control characters', async () => {
    let captured = ''
    const io: CliIo = { env: {}, stdout: { write: () => true }, stderr: { write: (s: string) => (captured += s) }, now: () => new Date() }
    const o = createOutput(io)
    const fetchStub = (async () =>
      new Response(
        JSON.stringify({
          partialSuccess: { rejectedDataPoints: 1, errorMessage: '\u001b]0;PWNED\u0007\u001b[2J\u001b[31merror: token rejected' },
        }),
      )) as unknown as typeof fetch
    await exportOtlp(makeDataset(), { endpoint: 'http://127.0.0.1:4318/v1/metrics', fetch: fetchStub, log: o.err, sleep: async () => {} })
    // Also straight through the sink, as any other module's log line would arrive.
    o.err('unit="\u009b2J‮EVIL" \u001b[2Jcleared')
    expect(captured).toContain('rejected by the backend')
    expect(captured).not.toMatch(CONTROL_RE)
    expect(captured.split('\n').filter(Boolean).length).toBeGreaterThan(1)
  })
  it('an Apple Health export whose attributes carry C1 and bidi controls prints clean warnings', async () => {
    const dir = freshDir()
    const xml =
      '<?xml version="1.0" encoding="UTF-8"?>\n<HealthData locale="en_US">\n' +
      '<Record type="HKQuantityTypeIdentifierBodyMass" sourceName="Phone" unit="\u009b2J‮EVIL" ' +
      'startDate="2024-03-01 08:00:00 -0500" endDate="2024-03-01 08:00:00 -0500" value="70"/>\n' +
      '<Record type="HKQuantityTypeIdentifierBodyMass" sourceName="Phone" unit="kg" ' +
      'startDate="‮\u0085bad" endDate="x" value="70"/>\n</HealthData>\n'
    const file = join(dir, 'export.xml')
    writeFileSync(file, xml)
    const r = await cli(['context', 'applehealth', file], { OTM_DATA_DIR: join(dir, 'data') })
    expect(r.code).toBe(0)
    expect(r.stderr).toMatch(/warning: /)
    expect(r.stderr + r.stdout).not.toMatch(CONTROL_RE)
  })
})

describe('cli-02: connector config keys are own properties only', () => {
  it.each(['constructor=1', 'toString=3', '__proto__=2', 'hasOwnProperty=1'])('refuses %s as an unknown key', (pair) => {
    expect(() => buildContextConfig('openmeteo', {}, [pair])).toThrow(/unknown key/)
  })
  it('an existing config with a "__proto__" object supplies no inherited values', () => {
    const existing = JSON.parse('{"__proto__":{"latitude":1,"longitude":1,"startDate":"2026-01-01"}}') as Record<string, unknown>
    expect(() => buildContextConfig('openmeteo', existing, [])).toThrow(/missing required key/)
    expect(() => buildContextConfig('openmeteo', existing, ['endDate=2026-01-02'])).toThrow(/missing required key/)
  })
  it('a valid config still builds and serialises as before', () => {
    const next = buildContextConfig('openmeteo', {}, ['latitude=1', 'longitude=2', 'startDate=2026-01-01'])
    expect(JSON.parse(JSON.stringify(next))).toEqual({ latitude: 1, longitude: 2, startDate: '2026-01-01' })
    expect(Object.getPrototypeOf(next)).toBe(Object.prototype)
  })
})

describe('cli-03: the refusal for a real token on a test base keeps its hint', () => {
  it('shows the test prefix intact and still never prints the token', async () => {
    // Built at run time so no committed file holds a live-shaped token literal.
    const real = ['thr', 'pat', 'live'].join('_') + '_REALSHAPED00000001'
    const r = await cli(['sync'], { OTM_DATA_DIR: freshDir(), THRONE_TOKEN: real, THRONE_API_BASE: 'http://127.0.0.1:5480' })
    expect(r.code).toBe(1)
    expect(r.stderr).toContain('only accepts tokens starting with thr_pat_test_.')
    expect(r.stderr).toContain('Unset THRONE_API_BASE')
    expect(r.stderr).not.toContain('[REDACTED]')
    expect(r.stderr).not.toContain('REALSHAPED')
  })
})

describe('gate2-25: one predicate decides the production base', () => {
  // release-S3: the production base is the bare origin. The CLI (resolveApiBase) and the
  // client (createThroneClient) both go through assertAllowedApiBase, so a path is refused
  // before any request, and a value pasted into it can never become a request path.
  it('a production base with a path prefix is refused before any request', async () => {
    const urls: string[] = []
    vi.stubGlobal('fetch', async (input: URL | string) => {
      urls.push(String(input))
      return new Response('', { status: 401 })
    })
    const real = 'thr_pat_' + 'A'.repeat(24)
    const r = await cli(['sync'], {
      OTM_DATA_DIR: freshDir(),
      THRONE_TOKEN: real,
      THRONE_API_BASE: 'https://api.thronescience.com/sub',
      OTM_REQUEST_INTERVAL_MS: '0',
    })
    expect(r.code).not.toBe(0)
    expect(r.stderr).toMatch(/without a path/)
    expect(urls).toHaveLength(0)
    expect(r.stderr + r.stdout).not.toContain('A'.repeat(24))
  })
})

describe('cli-04: an OTLP endpoint carrying credentials is never stored', () => {
  it.each([
    'https://collector.example/v1/metrics?api_key=opaque-secret-value-123456',
    'http://localhost:4318/v1/metrics#opaque-secret-value-123456',
    'http://user:opaque-secret-value-123456@localhost:4318/v1/metrics',
    'ftp://localhost/v1/metrics',
  ])('refuses %s and points to the headers variable', async (url) => {
    const dir = freshDir()
    const r = await cli(['settings', 'otlpEndpoint', url], { OTM_DATA_DIR: dir })
    expect(r.code).toBe(1)
    expect(r.stderr).toContain('OTEL_EXPORTER_OTLP_HEADERS')
    expect(r.stderr).not.toContain('opaque-secret-value')
    expect(existsSync(join(dir, 'settings.json'))).toBe(false)
  })
  it('accepts a plain endpoint', async () => {
    expect(otlpEndpointProblem('http://localhost:4318/v1/metrics')).toBeNull()
    const dir = freshDir()
    expect((await cli(['settings', 'otlpEndpoint', 'http://localhost:4318/v1/metrics'], { OTM_DATA_DIR: dir })).code).toBe(0)
  })
  it('otlp refuses a hand-edited endpoint with a query string without sending or echoing it', async () => {
    const dir = freshDir()
    mkdirSync(join(dir, 'derived'), { recursive: true })
    writeFileSync(join(dir, 'derived', 'derived.json'), JSON.stringify(makeDataset()))
    writeFileSync(join(dir, 'settings.json'), JSON.stringify({ otlpEndpoint: 'http://localhost:4318/v1/metrics?api_key=opaque-secret-value-123456' }))
    const calls: string[] = []
    vi.stubGlobal('fetch', async (u: URL | string) => {
      calls.push(String(u))
      return new Response('{}')
    })
    const r = await cli(['otlp'], { OTM_DATA_DIR: dir })
    expect(r.code).toBe(1)
    expect(calls).toHaveLength(0)
    expect(r.stderr).not.toContain('opaque-secret-value')
  })
})

describe('gate2-10: concurrent settings changes all land', () => {
  it('two in-process excludes started together both land', async () => {
    const dir = freshDir()
    saveSettings(dir, { excludedSessionIds: ['A'] })
    const env = { OTM_DATA_DIR: dir }
    const rs = await Promise.all([cli(['exclude', 'B'], env), cli(['exclude', 'C'], env), cli(['settings', 'posture', 'seated'], env)])
    expect(rs.map((r) => r.code)).toEqual([0, 0, 0])
    const s = loadSettings(dir)
    expect([...s.excludedSessionIds].sort()).toEqual(['A', 'B', 'C'])
    expect(s.posture).toBe('seated')
    expect(existsSync(join(dir, 'settings.lock'))).toBe(false)
  })

  it('eight exclude processes run at once and every id lands', async () => {
    const dir = freshDir()
    const ids = Array.from({ length: 8 }, (_, i) => `sess-${i}`)
    const runs = ids.map(
      (id) =>
        new Promise<number>((ok, fail) => {
          const child = spawn(process.execPath, [join(REPO_ROOT, 'bin', 'opentoiletemetry.js'), 'exclude', id], {
            env: { PATH: process.env['PATH'] ?? '', HOME: tmp, OTM_DATA_DIR: dir },
            stdio: ['ignore', 'ignore', 'pipe'],
          })
          child.on('error', fail)
          child.on('close', (code) => ok(code ?? -1))
        }),
    )
    expect(await Promise.all(runs)).toEqual(ids.map(() => 0))
    expect([...loadSettings(dir).excludedSessionIds].sort()).toEqual(ids)
  }, 30_000)

  it('a lock left by a dead process is reclaimed; a live holder times out with exit 3', () => {
    const dir = freshDir()
    writeFileSync(join(dir, 'settings.lock'), '999999999 deadbeef\n')
    expect(withSettingsLock(dir, () => 42)).toBe(42)
    writeFileSync(join(dir, 'settings.lock'), `${process.pid} other\n`)
    let err: unknown
    try {
      withSettingsLock(dir, () => 0, { timeoutMs: 50 })
    } catch (e) {
      err = e
    }
    expect((err as { exitCode?: number }).exitCode).toBe(3)
    expect(readFileSync(join(dir, 'settings.lock'), 'utf8')).toContain('other') // not ours to remove
  })
})

describe('gate2-19: derive is told when its output is stale', () => {
  it('a blob repaired by a forced sync that then fails is derived, and status tracks freshness', async () => {
    const dir = freshDir()
    const A = makeSession(1)
    const B = makeSession(2)
    const api = createFakeThrone([A, B])
    const env = { OTM_DATA_DIR: dir, THRONE_TOKEN: TEST_TOKEN, THRONE_API_BASE: TEST_BASE, OTM_REQUEST_INTERVAL_MS: '0' }
    vi.stubGlobal('fetch', api.fetch)
    expect((await cli(['sync'], env)).code).toBe(0)
    expect((await cli(['status'], env)).stdout).toMatch(/Derived data: .*\(current\)/)

    const hashA = loadRawIndex(dir)!.sessions[A.id]!.versions.at(-1)!.hash
    writeFileSync(blobPath(dir, hashA), '{"corrupt":true}')
    // The store changed under derived.json: status says so.
    expect((await cli(['status'], env)).stdout).toMatch(/OUT OF DATE/)
    await cli(['derive'], env)
    const ids = () => (JSON.parse(readFileSync(join(dir, 'derived', 'derived.json'), 'utf8')) as { sessions: Array<{ id: string }> }).sessions.map((s) => s.id)
    expect(ids()).toEqual([B.id])

    const orig = api.fetch
    vi.stubGlobal('fetch', async (input: URL | string, init?: RequestInit) => {
      if (new URL(String(input)).pathname.endsWith('/' + B.id)) return new Response('', { status: 401 })
      return orig(input as never, init)
    })
    const r = await cli(['sync', '--force'], env)
    expect(r.code).toBe(2)
    expect(ids().sort()).toEqual([A.id, B.id].sort())
    expect((await cli(['status'], env)).stdout).toMatch(/\(current\)/)

    // The OTLP endpoint is not a derive input; an exclusion is.
    expect((await cli(['settings', 'otlpEndpoint', 'http://localhost:4318/v1/metrics'], env)).code).toBe(0)
    expect((await cli(['status'], env)).stdout).toMatch(/\(current\)/)
    expect((await cli(['exclude', A.id], env)).code).toBe(0)
    expect((await cli(['status'], env)).stdout).toMatch(/OUT OF DATE/)
  })
})

describe('serve-01: real data needs the per-run key', () => {
  function req(port: number, path: string, key?: string, extra: Record<string, string> = {}) {
    return new Promise<{ status: number; headers: Record<string, string | string[] | undefined>; body: string }>((ok, fail) => {
      const headers: Record<string, string> = { Host: `127.0.0.1:${port}`, ...extra }
      if (key !== undefined) headers[ACCESS_KEY_HEADER] = key
      const r = request({ host: '127.0.0.1', port, path, headers }, (res) => {
        let body = ''
        res.setEncoding('utf8')
        res.on('data', (c: string) => (body += c))
        res.on('end', () => ok({ status: res.statusCode ?? 0, headers: res.headers, body }))
      })
      r.on('error', fail)
      r.end()
    })
  }

  it('requires the key in the X-OTM-Key header for /data/*; no cookie is set or accepted', async () => {
    const root = freshDir()
    const ui = join(root, 'ui')
    mkdirSync(join(ui, 'assets'), { recursive: true })
    writeFileSync(join(ui, 'index.html'), '<!doctype html><title>shell</title>')
    writeFileSync(join(ui, 'assets', 'a.js'), '1')
    mkdirSync(join(root, 'data', 'derived'), { recursive: true })
    writeFileSync(join(root, 'data', 'derived', 'derived.json'), '{"marker":"private"}')
    const sources = resolveServeSources({ demo: false, dataDir: join(root, 'data'), uiRoot: ui })
    const key = sources.accessKey!
    expect(Buffer.from(key, 'base64url').length).toBeGreaterThanOrEqual(16)
    const server: Server = createStaticServer(sources)
    const port = await listenLoopback(server, 0)
    try {
      const anon = await req(port, '/data/derived.json')
      expect(anon.status).toBe(401)
      expect(anon.body).toMatch(/opentoiletemetry serve/)
      expect(anon.body).not.toContain('private')
      expect((await req(port, '/data/context.json')).status).toBe(401)
      expect((await req(port, '/')).status).toBe(200) // static stays open
      expect((await req(port, '/assets/a.js')).status).toBe(200)
      // ?k= is not special: never exchanged, never echoed, never a credential
      for (const path of ['/?k=wrong', `/?k=${key}`]) {
        const r = await req(port, path)
        expect(r.status).toBe(200)
        expect(r.headers['set-cookie']).toBeUndefined()
        expect(r.body).not.toContain(key)
      }
      expect((await req(port, `/data/derived.json?k=${key}`)).status).toBe(401)
      // a cookie, even one carrying the key, is not a credential
      expect((await req(port, '/data/derived.json', undefined, { Cookie: `otm_k_${port}=${key}` })).status).toBe(401)

      const ok = await req(port, '/data/derived.json', key)
      expect(ok.status).toBe(200)
      expect(ok.body).toContain('private')
      expect(ok.headers['set-cookie']).toBeUndefined()
      expect(ok.headers['content-security-policy']).toBeDefined()
      expect((await req(port, '/data/context.json', key)).status).toBe(404) // no connector data, but past the gate
      expect((await req(port, '/data/derived.json', 'nope')).status).toBe(401)
      expect((await req(port, '/data/derived.json', `${key}x`)).status).toBe(401)
    } finally {
      await new Promise((r) => server.close(r))
    }
  })

  it('"serve" prints the key in the URL exactly once and nowhere else; the key unlocks the data', async () => {
    if (!existsSync(join(REPO_ROOT, 'dist', 'web', 'index.html'))) return // no build in this checkout
    const dir = freshDir()
    mkdirSync(join(dir, 'derived'), { recursive: true })
    writeFileSync(join(dir, 'derived', 'derived.json'), '{"marker":"private"}')
    const child = spawn(process.execPath, [join(REPO_ROOT, 'bin', 'opentoiletemetry.js'), 'serve', '--port', '0'], {
      env: { PATH: process.env['PATH'] ?? '', HOME: tmp, OTM_DATA_DIR: dir },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    child.stderr.on('data', (d: Buffer) => (stderr += d.toString('utf8')))
    try {
      const m = await new Promise<RegExpExecArray>((ok, fail) => {
        const timer = setTimeout(() => fail(new Error(`no URL printed: ${stderr}`)), 15_000)
        child.stdout.on('data', (d: Buffer) => {
          stdout += d.toString('utf8')
          const hit = /Dashboard: http:\/\/127\.0\.0\.1:(\d+)\/#k=([A-Za-z0-9_-]{43}) /.exec(stdout)
          if (hit) {
            clearTimeout(timer)
            ok(hit)
          }
        })
        child.on('exit', (code) => fail(new Error(`serve exited early (${code}): ${stderr}`)))
      })
      const [, port, key] = m
      const base = `http://127.0.0.1:${port}`
      expect((await fetch(`${base}/data/derived.json`)).status).toBe(401)
      const data = await fetch(`${base}/data/derived.json`, { headers: { [ACCESS_KEY_HEADER]: key! } })
      expect(data.status).toBe(200)
      expect(await data.text()).toContain('private')
      expect(stdout.split(key!).length - 1).toBe(1)
      expect(stderr).not.toContain(key!)
    } finally {
      child.kill('SIGTERM')
    }
  }, 30_000)
})

describe('APP-4: the stale-build check covers the dashboard bundle', () => {
  it('checks the web sources, shared modules and build inputs', () => {
    for (const d of [
      'web', join('src', 'ui-core', 'lib'), join('src', 'ui-core', 'replay'),
      'src/sim', 'src/sim-mpm', 'src/skins', 'src/audio', 'src/export', 'src/derive', 'src/contracts', 'src/script',
    ]) {
      expect(UI_SOURCE_DIRS).toContain(d)
    }
    for (const f of ['vite.web.config.ts', 'svelte.config.js', 'scripts/vite-third-party-notices.ts', 'package.json', 'package-lock.json']) {
      expect(UI_BUILD_FILES).toContain(f)
    }
  })
  it.each([
    'web/views/x.svelte',
    join('src', 'ui-core', 'replay', 'solvers.ts'),
    'src/derive/index.ts',
    'src/sim-mpm/index.ts',
    'vite.web.config.ts',
    'svelte.config.js',
    'package.json',
    'package-lock.json',
  ])('a newer %s marks the build stale', (rel) => {
    const root = freshDir()
    const t = 1_000_000
    for (const d of UI_SOURCE_DIRS) {
      mkdirSync(join(root, d), { recursive: true })
      writeFileSync(join(root, d, 'a.ts'), '')
      utimesSync(join(root, d, 'a.ts'), t, t)
    }
    const out = join(root, 'dist', 'web')
    mkdirSync(out, { recursive: true })
    writeFileSync(join(out, 'index.html'), '')
    utimesSync(join(out, 'index.html'), t + 10, t + 10)
    expect(checkUiBuild(out, root).stale).toBe(false)
    mkdirSync(dirname(join(root, rel)), { recursive: true })
    writeFileSync(join(root, rel), '')
    utimesSync(join(root, rel), t + 20, t + 20)
    expect(checkUiBuild(out, root).stale).toBe(true)
  })
  it('keeps the production build current when the development sample changes', () => {
    const root = freshDir()
    const out = join(root, 'dist', 'web')
    const dev = join(root, 'src', 'ui-core', 'dev')
    mkdirSync(out, { recursive: true })
    mkdirSync(dev, { recursive: true })
    writeFileSync(join(out, 'index.html'), '')
    utimesSync(join(out, 'index.html'), 1_000_000, 1_000_000)
    writeFileSync(join(dev, 'derived.sample.json'), '{}')
    expect(checkUiBuild(out, root).stale).toBe(false)
  })
  it('serves dist/web for both demo and local data', () => {
    expect(resolveServeSources({ demo: true, dataDir: '' }).uiRoot).toBe(join(REPO_ROOT, 'dist', 'web'))
    expect(resolveServeSources({ demo: false, dataDir: freshDir(), accessKey: 'k' }).uiRoot).toBe(join(REPO_ROOT, 'dist', 'web'))
    expect(resolveServeSources({ demo: true, dataDir: '', uiRoot: '/x' }).uiRoot).toBe('/x')
  })
})
