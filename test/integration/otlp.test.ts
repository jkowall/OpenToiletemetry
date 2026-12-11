/**
 * "otlp" against a local fake OTLP/HTTP collector: well-formed JSON, service.name and
 * service.version from package.json, auth headers from the standard OTel environment
 * variables (never printed), modeled values excluded by default, and the loopback guard.
 */
import { copyFileSync, mkdirSync, readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { IncomingHttpHeaders, Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { ATTR } from '../../src/otlp/index.ts'
import { REPO_ROOT, removeDir, runCli, tempDir } from './helpers.ts'
import type { Env } from './helpers.ts'

interface Received {
  path: string
  headers: IncomingHttpHeaders
  body: string
}

type Attr = { key: string; value: Record<string, unknown> }
interface OtlpBody {
  resourceMetrics: Array<{
    resource: { attributes: Attr[] }
    scopeMetrics: Array<{ metrics: Array<{ name: string; gauge: { dataPoints: Array<{ attributes: Attr[] }> } }> }>
  }>
}

const SECRET_HEADER = 'Bearer otlp-collector-secret-31337'
const VERSION = (JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8')) as { version: string }).version

describe('otlp export', () => {
  let root: string
  let dataDir: string
  let collector: Server
  let endpoint: string
  const received: Received[] = []
  let env: Env

  beforeAll(async () => {
    root = tempDir('otlp')
    dataDir = join(root, 'data')
    const demoOut = join(root, 'demo')
    expect((await runCli(['demo', '--days', '10', '--seed', '7', '--out', demoOut], {})).code).toBe(0)
    mkdirSync(join(dataDir, 'derived'), { recursive: true })
    copyFileSync(join(demoOut, 'derived.json'), join(dataDir, 'derived', 'derived.json'))

    collector = createServer((req, res) => {
      let body = ''
      req.setEncoding('utf8')
      req.on('data', (c: string) => (body += c))
      req.on('end', () => {
        received.push({ path: req.url ?? '', headers: req.headers, body })
        res.writeHead(200, { 'Content-Type': 'application/json' }).end('{}')
      })
    })
    await new Promise<void>((ok) => collector.listen(0, '127.0.0.1', ok))
    endpoint = `http://127.0.0.1:${(collector.address() as AddressInfo).port}/v1/metrics`
    env = {
      OTM_DATA_DIR: dataDir,
      OTEL_EXPORTER_OTLP_HEADERS: `Authorization=${encodeURIComponent(SECRET_HEADER)},x-tenant=home`,
    }
  })

  afterAll(async () => {
    await new Promise((r) => collector.close(r))
    removeDir(root)
  })

  afterEach(() => {
    received.length = 0
    vi.restoreAllMocks()
  })

  it('posts well-formed OTLP JSON with resource attributes and auth headers', async () => {
    expect((await runCli(['settings', 'otlpEndpoint', endpoint], env)).code).toBe(0)
    const run = await runCli(['otlp'], env)
    expect(run.stderr).not.toContain('error:')
    expect(run.code).toBe(0)
    expect(run.stdout).toMatch(/OTLP export: \d+ points in \d+ requests, 0 rejected\./)
    expect(received.length).toBeGreaterThan(0)

    for (const r of received) {
      expect(r.path).toBe('/v1/metrics')
      expect(r.headers['content-type']).toBe('application/json')
      expect(r.headers['authorization']).toBe(SECRET_HEADER)
      expect(r.headers['x-tenant']).toBe('home')
      const body = JSON.parse(r.body) as OtlpBody
      expect(Array.isArray(body.resourceMetrics)).toBe(true)
      const attrs = body.resourceMetrics[0]!.resource.attributes
      expect(attrs).toContainEqual({ key: 'service.name', value: { stringValue: 'opentoiletemetry' } })
      expect(attrs).toContainEqual({ key: 'service.version', value: { stringValue: VERSION } })
      expect(attrs).toContainEqual({ key: ATTR.demo, value: { boolValue: true } })
      const kinds = body.resourceMetrics
        .flatMap((rm) => rm.scopeMetrics)
        .flatMap((sm) => sm.metrics)
        .flatMap((m) => m.gauge.dataPoints)
        .map((p) => p.attributes.find((a) => a.key === ATTR.provenance)?.value['stringValue'])
      expect(kinds.length).toBeGreaterThan(0)
      expect(kinds).not.toContain('modeled')
    }
    expect(run.stdout + run.stderr).not.toContain('otlp-collector-secret-31337')
  })

  it('includes modeled values only with --include-modeled', async () => {
    const run = await runCli(['otlp', '--include-modeled'], env)
    expect(run.code).toBe(0)
    const kinds = new Set(
      received.flatMap((r) =>
        (JSON.parse(r.body) as OtlpBody).resourceMetrics
          .flatMap((rm) => rm.scopeMetrics)
          .flatMap((sm) => sm.metrics)
          .flatMap((m) => m.gauge.dataPoints)
          .map((p) => p.attributes.find((a) => a.key === ATTR.provenance)?.value['stringValue']),
      ),
    )
    expect(kinds.has('modeled')).toBe(true)
  })

  it('refuses a non-loopback endpoint without --allow-remote, before any request', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
    expect((await runCli(['settings', 'otlpEndpoint', 'https://collector.example.com/v1/metrics'], env)).code).toBe(0)
    const run = await runCli(['otlp'], env)
    expect(run.code).toBe(1)
    expect(run.stderr.trim()).toMatch(/^error: Refusing to send health data to non-loopback host collector\.example\.com/)
    expect(run.stderr.trim().split('\n')).toHaveLength(1)
    expect(fetchSpy).not.toHaveBeenCalled()

    const plain = await runCli(['settings', 'otlpEndpoint', 'http://collector.example.com/v1/metrics'], env)
    expect(plain.code).toBe(0)
    const insecure = await runCli(['otlp', '--allow-remote'], env)
    expect(insecure.code).toBe(1)
    expect(insecure.stderr).toContain('Remote OTLP endpoints require https')
    expect(fetchSpy).not.toHaveBeenCalled()
    expect(received).toHaveLength(0)
  })

  it('rejects an endpoint with embedded credentials at settings time', async () => {
    const run = await runCli(['settings', 'otlpEndpoint', 'http://user:pw-secret@127.0.0.1:4318/v1/metrics'], env)
    expect(run.code).toBe(1)
    expect(run.stderr).not.toContain('pw-secret')
  })
})
