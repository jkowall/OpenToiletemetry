/**
 * release-S2: an exclusion saved after the last derive must stop every publication of the
 * old derived.json (OTLP, MCP, serve, including a server that is already running), until
 * derive runs again. Synthetic data only; tokens use the thr_pat_test_ prefix.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { request } from 'node:http'
import type { Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import { createMcpOptions, derivedBytesRefusal, main } from '../cli.ts'
import type { CliIo } from '../cli.ts'
import { createServer as createMcpServer } from '../mcp/index.ts'
import { TEST_BASE, TEST_TOKEN, createFakeThrone, makeSession } from '../sync/test-support.ts'
import {
  STALE_EXCLUSIONS_MESSAGE,
  datasetExclusionRevision,
  exclusionRevision,
  exclusionsMatch,
} from './exclusion-revision.ts'
import { ACCESS_KEY_HEADER, createStaticServer, listenLoopback } from './serve.ts'
import { resolveServeSources } from '../cli.ts'

const tmp = mkdtempSync(join(tmpdir(), 'otm-exclusion-guard-'))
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

const A = makeSession(1)
const B = makeSession(2)

/** A data directory synced with sessions A and B and derived, plus the fetch stub log. */
async function syncedDir() {
  const dir = freshDir()
  const api = createFakeThrone([A, B])
  const otlpCalls: string[] = []
  vi.stubGlobal('fetch', async (input: URL | string, init?: RequestInit) => {
    const u = new URL(String(input))
    if (u.pathname === '/v1/metrics') {
      otlpCalls.push(String(init?.body ?? ''))
      return new Response('{}', { status: 200 })
    }
    return api.fetch(input as never, init)
  })
  const env = { OTM_DATA_DIR: dir, THRONE_TOKEN: TEST_TOKEN, THRONE_API_BASE: TEST_BASE, OTM_REQUEST_INTERVAL_MS: '0' }
  expect((await cli(['sync'], env)).code).toBe(0)
  const ids = () =>
    (JSON.parse(readFileSync(join(dir, 'derived', 'derived.json'), 'utf8')) as { sessions: Array<{ id: string }> }).sessions.map(
      (s) => s.id,
    )
  expect(ids().sort()).toEqual([A.id, B.id].sort())
  return { dir, env, otlpCalls, ids }
}

describe('exclusion revision helpers', () => {
  it('is order and duplicate independent, and differs when the list differs', () => {
    expect(exclusionRevision(['b', 'a', 'a'])).toBe(exclusionRevision(['a', 'b']))
    expect(exclusionRevision(['a'])).not.toBe(exclusionRevision([]))
    expect(exclusionRevision([])).toMatch(/^[0-9a-f]{64}$/)
  })

  it('a dataset without a revision counts as built with no exclusions; a malformed one matches nothing', () => {
    expect(datasetExclusionRevision({})).toBe(exclusionRevision([]))
    expect(exclusionsMatch({}, [])).toBe(true)
    expect(exclusionsMatch({}, ['a'])).toBe(false)
    expect(exclusionsMatch({ exclusionRevision: 'nope' }, [])).toBe(false)
    expect(exclusionsMatch({ exclusionRevision: exclusionRevision(['a']) }, ['a'])).toBe(true)
    expect(exclusionsMatch({ exclusionRevision: exclusionRevision(['a']) }, 'unknown')).toBe(false)
    expect(exclusionsMatch(null, [])).toBe(false)
  })

  it('the refusal names derive and holds no em dash', () => {
    expect(STALE_EXCLUSIONS_MESSAGE).toMatch(/opentoiletemetry derive/)
    expect(STALE_EXCLUSIONS_MESSAGE).not.toContain('\u2014')
  })
})

describe('release-S2: derive records the exclusion revision in derived.json', () => {
  it('the artifact carries the revision of the list it was built from', async () => {
    const { dir, env } = await syncedDir()
    const ds = () => JSON.parse(readFileSync(join(dir, 'derived', 'derived.json'), 'utf8')) as { exclusionRevision?: string }
    expect(ds().exclusionRevision).toBe(exclusionRevision([]))
    expect((await cli(['exclude', A.id], env)).code).toBe(0)
    expect((await cli(['derive'], env)).code).toBe(0)
    expect(ds().exclusionRevision).toBe(exclusionRevision([A.id]))
    // The revision is a hash: the excluded id itself is never written into derived.json.
    expect(readFileSync(join(dir, 'derived', 'derived.json'), 'utf8')).not.toContain(A.id)
  })
})

describe('release-S2: OTLP refuses a dataset built before the current exclusions', () => {
  it('exclude then otlp sends nothing and says to derive; after derive it exports', async () => {
    const { dir, env, otlpCalls, ids } = await syncedDir()
    expect((await cli(['settings', 'otlpEndpoint', 'http://127.0.0.1:4318/v1/metrics'], env)).code).toBe(0)
    expect((await cli(['exclude', A.id], env)).code).toBe(0)

    const refused = await cli(['otlp'], env)
    expect(refused.code).toBe(1)
    expect(refused.stderr).toMatch(/opentoiletemetry derive/)
    expect(refused.stderr).toMatch(/Nothing was sent/)
    expect(otlpCalls).toHaveLength(0)

    expect((await cli(['derive'], env)).code).toBe(0)
    expect(ids()).toEqual([B.id])
    const ok = await cli(['otlp'], env)
    expect(ok.code).toBe(0)
    expect(otlpCalls.length).toBeGreaterThan(0)
    void dir
  })

  it('a derive that fails leaves the old dataset refused', async () => {
    const { dir, env, otlpCalls } = await syncedDir()
    expect((await cli(['settings', 'otlpEndpoint', 'http://127.0.0.1:4318/v1/metrics'], env)).code).toBe(0)
    expect((await cli(['exclude', A.id], env)).code).toBe(0)
    // Make derive fail: derived/derived.json's directory is replaced by a file.
    const derivedJson = readFileSync(join(dir, 'derived', 'derived.json'), 'utf8')
    rmSync(join(dir, 'derived'), { recursive: true })
    writeFileSync(join(dir, 'derived'), 'not a directory')
    expect((await cli(['derive'], env)).code).not.toBe(0)
    rmSync(join(dir, 'derived'))
    mkdirSync(join(dir, 'derived'), { mode: 0o700 })
    writeFileSync(join(dir, 'derived', 'derived.json'), derivedJson)
    expect((await cli(['otlp'], env)).code).toBe(1)
    expect(otlpCalls).toHaveLength(0)
  })
})

describe('release-S2: MCP checks the exclusions on every call', () => {
  it('a running MCP server stops answering after an exclusion, and answers again after derive', async () => {
    const { dir, env } = await syncedDir()
    expect(createMcpOptions(dir, '0.0.0').loadDataset().sessions.length).toBe(2)

    const server = createMcpServer(createMcpOptions(dir, '0.0.0'))
    const [a, b] = InMemoryTransport.createLinkedPair()
    const client = new Client({ name: 'exclusion-guard', version: '0.0.0' })
    await Promise.all([server.connect(a), client.connect(b)])
    type ToolText = { isError?: boolean; content: Array<{ type: string; text: string }> }
    const call = async () => (await client.callTool({ name: 'get_sessions', arguments: {} })) as ToolText
    try {
      const before = await call()
      expect(before.isError).toBeFalsy()
      expect(before.content[0]!.text).toContain(A.id)

      expect((await cli(['exclude', A.id], env)).code).toBe(0)
      expect(() => createMcpOptions(dir, '0.0.0').loadDataset()).toThrow(/opentoiletemetry derive/)
      const stale = await call()
      expect(stale.isError).toBe(true)
      expect(stale.content[0]!.text).toMatch(/opentoiletemetry derive/)
      expect(stale.content[0]!.text).not.toContain(A.id)
      expect(stale.content[0]!.text).not.toContain(dir)

      expect((await cli(['derive'], env)).code).toBe(0)
      const after = await call()
      expect(after.isError).toBeFalsy()
      expect(after.content[0]!.text).not.toContain(A.id)
      expect(after.content[0]!.text).toContain(B.id)
    } finally {
      await client.close()
      await server.close()
    }
  })

  it('an unreadable settings file makes the loader refuse (exclusions unknown)', async () => {
    const { dir } = await syncedDir()
    writeFileSync(join(dir, 'settings.json'), '{not json')
    expect(() => createMcpOptions(dir, '0.0.0').loadDataset()).toThrow(/excluded sessions/)
  })
})

describe('release-S2: a running serve checks the exclusions on every data request', () => {
  function get(port: number, path: string, key: string, method: 'GET' | 'HEAD' = 'GET') {
    return new Promise<{ status: number; body: string }>((ok, fail) => {
      const r = request(
        { host: '127.0.0.1', port, path, method, headers: { Host: `127.0.0.1:${port}`, [ACCESS_KEY_HEADER]: key } },
        (res) => {
          let body = ''
          res.setEncoding('utf8')
          res.on('data', (c: string) => (body += c))
          res.on('end', () => ok({ status: res.statusCode ?? 0, body }))
        },
      )
      r.on('error', fail)
      r.end()
    })
  }

  it('exclude while serving: derived.json answers 409 until derive runs', async () => {
    const { dir, env } = await syncedDir()
    const ui = join(freshDir(), 'ui')
    mkdirSync(ui, { recursive: true })
    writeFileSync(join(ui, 'index.html'), '<!doctype html><title>shell</title>')
    const sources = resolveServeSources({ demo: false, dataDir: dir, uiRoot: ui })
    const key = sources.accessKey!
    const server: Server = createStaticServer(sources)
    const port = await listenLoopback(server, 0)
    try {
      const first = await get(port, '/data/derived.json', key)
      expect(first.status).toBe(200)
      expect(first.body).toContain(A.id)

      expect((await cli(['exclude', A.id], env)).code).toBe(0)
      const stale = await get(port, '/data/derived.json', key)
      expect(stale.status).toBe(409)
      expect(stale.body).toMatch(/opentoiletemetry derive/)
      expect(stale.body).not.toContain(A.id)
      // The in-page export guard (datasetExportRefusal) asks with HEAD.
      const staleHead = await get(port, '/data/derived.json', key, 'HEAD')
      expect(staleHead.status).toBe(409)
      expect(staleHead.body).toBe('')

      // settings.json broken while serving: the list is unknown, so nothing is served.
      const settings = readFileSync(join(dir, 'settings.json'), 'utf8')
      writeFileSync(join(dir, 'settings.json'), '{not json')
      rmSync(join(dir, 'settings.exclusions.json'), { force: true })
      expect((await get(port, '/data/derived.json', key)).status).toBe(409)
      writeFileSync(join(dir, 'settings.json'), settings)

      expect((await cli(['derive'], env)).code).toBe(0)
      const fresh = await get(port, '/data/derived.json', key)
      expect(fresh.status).toBe(200)
      expect((await get(port, '/data/derived.json', key, 'HEAD')).status).toBe(200)
      expect(fresh.body).not.toContain(A.id)
      expect(fresh.body).toContain(B.id)
    } finally {
      await new Promise((r) => server.close(r))
    }
  })
})

describe('release-S2: serve refuses to start on a stale exclusion revision', () => {
  it('serve after exclude exits 1 and names the fix, without listening', async () => {
    const { dir, env } = await syncedDir()
    expect((await cli(['exclude', A.id], env)).code).toBe(0)
    const r = await cli(['serve', '--port', '0'], env)
    expect(r.code).toBe(1)
    expect(r.stderr).toMatch(/Refusing to serve your data: .*opentoiletemetry derive/)
    expect(r.stderr).toContain(STALE_EXCLUSIONS_MESSAGE)
    expect(r.stdout).not.toMatch(/Dashboard:/)
    expect(r.stdout + r.stderr).not.toContain(A.id)
    // The start check itself refuses the stale file (the same call cmdServe makes before the UI build check).
    const derivedFile = join(dir, 'derived', 'derived.json')
    expect(derivedBytesRefusal(readFileSync(derivedFile), dir, env)).toBe(STALE_EXCLUSIONS_MESSAGE)
    // After derive the start check passes (the UI build is then the only thing that can stop it).
    expect((await cli(['derive'], env)).code).toBe(0)
    expect(readFileSync(derivedFile, 'utf8')).not.toContain(A.id)
    expect(derivedBytesRefusal(readFileSync(derivedFile), dir, env)).toBeNull()
    // The serve sources for this directory (stub UI build, so nothing depends on dist/) accept
    // the fresh file too: the per-request check that would answer 409 now lets it through.
    const ui = join(freshDir(), 'ui')
    mkdirSync(ui, { recursive: true })
    writeFileSync(join(ui, 'index.html'), '<!doctype html><title>shell</title>')
    const sources = resolveServeSources({ demo: false, dataDir: dir, uiRoot: ui, env })
    expect(sources.checkDerived).toBeTypeOf('function')
    expect(sources.checkDerived!(readFileSync(derivedFile))).toBeNull()
  })
})
