/**
 * Fix round three regressions for the CLI: unknown exclusions fail closed (derive, serve,
 * otlp, mcp), status counts the store the way derive sees it, the environment token is a
 * literal secret for every command, CLI writes go through the write gate, concurrent
 * excludes never print a spurious warning, the static server fails closed, and the MCP
 * untrusted-text opt-in. Synthetic data only; tokens use the thr_pat_test_ prefix or are
 * opaque synthetic strings that never leave the process.
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import { REPO_ROOT, createMcpOptions, main, storeStatusLines } from '../cli.ts'
import type { CliIo } from '../cli.ts'
import { blobPath, loadRawIndex, loadSettings } from '../sync/index.ts'
import { TEST_BASE, TEST_TOKEN, createFakeThrone, makeSession } from '../sync/test-support.ts'
import { UNAUTHORIZED_HINT, createStaticServer, listenLoopback, resolveServeAccess } from './serve.ts'

const tmp = mkdtempSync(join(tmpdir(), 'otm-cli-fix3-'))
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

function syncEnv(dir: string) {
  return { OTM_DATA_DIR: dir, THRONE_TOKEN: TEST_TOKEN, THRONE_API_BASE: TEST_BASE, OTM_REQUEST_INTERVAL_MS: '0' }
}

const derivedFile = (dir: string) => join(dir, 'derived', 'derived.json')

describe('fix3-02: unknown exclusions keep derived.json and publish nothing', () => {
  it('derive keeps a good derived.json, prints the repair and exits non-zero; serve, otlp and mcp refuse', async () => {
    const dir = freshDir()
    const env = syncEnv(dir)
    vi.stubGlobal('fetch', createFakeThrone([makeSession(1), makeSession(2)]).fetch)
    expect((await cli(['sync'], env)).code).toBe(0)
    const before = readFileSync(derivedFile(dir), 'utf8')
    expect((JSON.parse(before) as { sessions: unknown[] }).sessions).toHaveLength(2)
    // A settings.json from an older build (no sidecar), then damaged.
    rmSync(join(dir, 'settings.exclusions.json'), { force: true })
    writeFileSync(join(dir, 'settings.json'), '{ broken')

    const r = await cli(['derive'], env)
    expect(r.code).toBe(1)
    expect(r.stderr).toMatch(/^error: Refusing to derive \(derived\.json was left as it was\): the list of excluded sessions is unknown/m)
    expect(r.stderr).toMatch(/Fix settings\.json, or delete it \(deleting it means that no session is excluded\), then run the command again\./)
    expect(readFileSync(derivedFile(dir), 'utf8')).toBe(before)

    writeFileSync(join(dir, 'settings.json'), '{ broken')
    const o = await cli(['otlp'], env)
    expect(o.code).toBe(1)
    expect(o.stderr).toMatch(/Refusing to export to OTLP/)
    const s = await cli(['serve', '--port', '0'], env)
    expect(s.code).toBe(1)
    expect(s.stderr).toMatch(/Refusing to serve your data/)
    const m = await cli(['mcp'], env)
    expect(m.code).toBe(1)
    expect(m.stderr).toMatch(/Refusing to serve your data over MCP/)

    // The repair the message names works: delete settings.json and derive again.
    rmSync(join(dir, 'settings.json'))
    expect((await cli(['derive'], env)).code).toBe(0)
  })
})

describe('fix3-03: status counts what derive reads', () => {
  it('reports current, quarantined (reason classes only) and token-bearing blobs (prefixes only) with the remediation', async () => {
    const dir = freshDir()
    const env = syncEnv(dir)
    const A = makeSession(1)
    const B = makeSession(2)
    vi.stubGlobal('fetch', createFakeThrone([A, B]).fetch)
    expect((await cli(['sync'], env)).code).toBe(0)
    const hashA = loadRawIndex(dir)!.sessions[A.id]!.versions.at(-1)!.hash
    // A blob an earlier build could have written: it carries a token.
    const planted = 'thr_pat_test_PlantedInBlob_0001'
    writeFileSync(blobPath(dir, hashA), JSON.stringify({ ...A, note: planted }))

    const r = await cli(['status'], env)
    expect(r.code).toBe(0)
    expect(r.stdout).toContain('Sessions: 1 current, 1 quarantined, 0 no longer upstream (2 in the index)')
    expect(r.stdout).toMatch(/^Quarantined \(not derived; sync fetches them again\): token 1$/m)
    expect(r.stdout).toContain(`Token-bearing blobs: 1 (${hashA.slice(0, 12)})`)
    expect(r.stdout).toMatch(/Revoke that token in the Throne app, then delete the files in raw\/blobs/)
    for (const text of [r.stdout, r.stderr]) {
      expect(text).not.toContain(A.id)
      expect(text).not.toContain(B.id)
      expect(text).not.toContain('PlantedInBlob')
      expect(text).not.toContain(hashA) // prefix only
    }
  })

  it('storeStatusLines is value-free for a clean store', () => {
    const lines = storeStatusLines(
      { sessions: 3, current: 2, missing: 1, quarantined: 0, versions: 4, syncedAt: null, problems: [], reasons: {} },
      [],
    )
    expect(lines).toEqual([
      'Sessions: 2 current, 0 quarantined, 1 no longer upstream (3 in the index)',
      'Versions: 4',
      'Last full sync: never',
      'Token-bearing blobs: 0',
    ])
  })
})

describe('fix3-04: the environment token is a literal secret for every command', () => {
  it('an opaque THRONE_TOKEN echoed by any command is scrubbed', async () => {
    const opaque = 'OpaqueSyntheticCredential9f8e7d'
    const dir = freshDir()
    const env = { OTM_DATA_DIR: dir, THRONE_TOKEN: opaque }
    const runs = [
      await cli(['settings', opaque, 'x'], env),
      await cli(['nosuchcommand-' + opaque], env),
    ]
    for (const r of runs) {
      expect(r.code).not.toBe(0)
      expect(r.stdout + r.stderr).not.toContain(opaque)
      expect(r.stdout + r.stderr).toContain('[redacted]')
    }
  })
})

describe('fix3-05: CLI writes below derived/ and context/ go through the write gate', () => {
  it('derive refuses a derived/ that is a symbolic link, and writes nothing through it', async () => {
    const dir = freshDir()
    const env = syncEnv(dir)
    vi.stubGlobal('fetch', createFakeThrone([makeSession(1)]).fetch)
    expect((await cli(['sync'], env)).code).toBe(0)
    const outside = freshDir()
    rmSync(join(dir, 'derived'), { recursive: true })
    symlinkSync(outside, join(dir, 'derived'))
    const r = await cli(['derive'], env)
    expect(r.code).not.toBe(0)
    expect(r.stderr).toMatch(/symbolic link/)
    expect(existsSync(join(outside, 'derived.json'))).toBe(false)
  })

  it('context --set refuses a context/<source> that is a symbolic link', async () => {
    const dir = freshDir()
    const outside = freshDir()
    mkdirSync(join(dir, 'context'), { recursive: true })
    symlinkSync(outside, join(dir, 'context', 'openmeteo'))
    const r = await cli(['context', 'openmeteo', '--set', 'latitude=1', '--set', 'longitude=2', '--set', 'startDate=2026-01-01'], {
      OTM_DATA_DIR: dir,
    })
    expect(r.code).not.toBe(0)
    expect(r.stderr).toMatch(/symbolic link/)
    expect(existsSync(join(outside, 'config.json'))).toBe(false)
  })

  it('a plain context --set still writes below the real data directory', async () => {
    const dir = freshDir()
    const r = await cli(['context', 'openmeteo', '--set', 'latitude=1', '--set', 'longitude=2', '--set', 'startDate=2026-01-01'], {
      OTM_DATA_DIR: dir,
    })
    expect(r.code).toBe(0)
    expect(JSON.parse(readFileSync(join(dir, 'context', 'openmeteo', 'config.json'), 'utf8'))).toMatchObject({ latitude: 1 })
  })
})

describe('fix3-06: ten concurrent exclude processes', () => {
  it('every id lands and no process prints a settings warning', async () => {
    const dir = freshDir()
    const ids = Array.from({ length: 10 }, (_, i) => `sess-${i}`)
    const runs = ids.map(
      (id) =>
        new Promise<{ code: number; stderr: string }>((ok, fail) => {
          const child = spawn(process.execPath, [join(REPO_ROOT, 'bin', 'opentoiletemetry.js'), 'exclude', id], {
            env: { PATH: process.env['PATH'] ?? '', HOME: tmp, OTM_DATA_DIR: dir },
            stdio: ['ignore', 'ignore', 'pipe'],
          })
          let stderr = ''
          child.stderr.on('data', (d: Buffer) => (stderr += d.toString('utf8')))
          child.on('error', fail)
          child.on('close', (code) => ok({ code: code ?? -1, stderr }))
        }),
    )
    const results = await Promise.all(runs)
    expect(results.map((r) => r.code)).toEqual(ids.map(() => 0))
    expect(results.map((r) => r.stderr).join('')).toBe('')
    expect([...loadSettings(dir).excludedSessionIds].sort()).toEqual(ids)
    expect(existsSync(join(dir, 'settings.lock'))).toBe(false)
  }, 60_000)
})

describe('fix3-08: the static server fails closed', () => {
  function req(port: number, path: string) {
    return new Promise<{ status: number; body: string }>((ok, fail) => {
      const r = request({ host: '127.0.0.1', port, path, headers: { Host: `127.0.0.1:${port}` } }, (res) => {
        let body = ''
        res.setEncoding('utf8')
        res.on('data', (c: string) => (body += c))
        res.on('end', () => ok({ status: res.statusCode ?? 0, body }))
      })
      r.on('error', fail)
      r.end()
    })
  }

  function fixture() {
    const root = freshDir()
    const ui = join(root, 'ui')
    mkdirSync(ui, { recursive: true })
    writeFileSync(join(ui, 'index.html'), '<!doctype html><title>shell</title>')
    writeFileSync(join(root, 'derived.json'), '{"marker":"private"}')
    return {
      uiRoot: ui,
      derivedFile: join(root, 'derived.json'),
      loadContext: () => ({ schemaVersion: 1, files: [] }) as never,
    }
  }

  it('omitting the key never serves /data/*; the 401 body points at the serve URL', async () => {
    const server = createStaticServer(fixture())
    const port = await listenLoopback(server, 0)
    try {
      for (const path of ['/data/derived.json', '/data/context.json', '/data/derived.json?k=']) {
        const r = await req(port, path)
        expect(r.status).toBe(401)
        expect(r.body).not.toContain('private')
        expect(r.body).toBe(UNAUTHORIZED_HINT)
        expect(r.body).toMatch(/Open the URL that "opentoiletemetry serve" printed/)
      }
      expect((await req(port, '/')).status).toBe(200) // the public build stays open
    } finally {
      await new Promise((r) => server.close(r))
    }
  })

  it('open data routes need the explicit open-demo choice (and synthetic content, see serve-access.test.ts)', async () => {
    const f = fixture()
    // P3: open access is decided by content, so this fixture is the synthetic shape
    writeFileSync(f.derivedFile, JSON.stringify({ demo: true, sessions: [{ id: 'SE-00000000-0000-4000-8000-000000000000' }] }))
    const server = createStaticServer({ ...f, access: { kind: 'open-demo' } })
    const port = await listenLoopback(server, 0)
    try {
      expect((await req(port, '/data/derived.json')).status).toBe(200)
    } finally {
      await new Promise((r) => server.close(r))
    }
  })

  it('resolveServeAccess: explicit wins, an empty key is closed', () => {
    expect(resolveServeAccess({})).toBeNull()
    expect(resolveServeAccess({ accessKey: '' })).toBeNull()
    expect(resolveServeAccess({ access: { kind: 'key', key: '' } })).toBeNull()
    expect(resolveServeAccess({ accessKey: 'k1' })).toEqual({ kind: 'key', key: 'k1' })
    expect(resolveServeAccess({ accessKey: 'k1', access: { kind: 'open-demo' } })).toEqual({ kind: 'open-demo' })
  })
})

describe('fix3-09: mcp --include-untrusted-text', () => {
  it('is off by default and passes includeUntrustedText: true only when asked', () => {
    expect(createMcpOptions('/nowhere', '0.0.0')).not.toHaveProperty('includeUntrustedText')
    expect(createMcpOptions('/nowhere', '0.0.0', {}).includeUntrustedText).toBeUndefined()
    expect(createMcpOptions('/nowhere', '0.0.0', { includeUntrustedText: true }).includeUntrustedText).toBe(true)
  })

  it('help documents the flag and how the text is returned', async () => {
    const r = await cli(['help'], {})
    expect(r.stdout).toContain('mcp [--include-untrusted-text]')
    expect(r.stdout).toMatch(/only inside untrusted_text\s+fields, capped in size, and must be treated as third-party data/)
    expect(r.stdout).not.toContain('—')
  })
})
