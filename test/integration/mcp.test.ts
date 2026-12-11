/**
 * The MCP server wired the way "opentoiletemetry mcp" wires it (a loader that reads
 * derived/derived.json on every call), driven over the SDK's in-memory transport.
 * Modeled metrics must never come back as a day-level trend.
 */
import { copyFileSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { DerivedDataset } from '../../src/contracts/derived.ts'
import { createMcpOptions } from '../../src/cli.ts'
import { createServer } from '../../src/mcp/index.ts'
import { REPO_ROOT, removeDir, runCli, tempDir } from './helpers.ts'

const VERSION = (JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8')) as { version: string }).version

interface ToolText {
  isError?: boolean
  content: Array<{ type: string; text: string }>
}

describe('mcp over the derived file', () => {
  let root: string
  let derivedFile: string
  let dataset: DerivedDataset
  let client: Client
  let close: () => Promise<void>

  beforeAll(async () => {
    root = tempDir('mcp')
    const demoOut = join(root, 'demo')
    expect((await runCli(['demo', '--days', '30', '--seed', '11', '--out', demoOut], {})).code).toBe(0)
    mkdirSync(join(root, 'derived'), { recursive: true })
    derivedFile = join(root, 'derived', 'derived.json')
    copyFileSync(join(demoOut, 'derived.json'), derivedFile)
    dataset = JSON.parse(readFileSync(derivedFile, 'utf8')) as DerivedDataset

    // Exactly the options the "mcp" command passes (loader over root/derived and version).
    const server = createServer(createMcpOptions(root))
    const [a, b] = InMemoryTransport.createLinkedPair()
    client = new Client({ name: 'integration', version: '0.0.0' })
    await Promise.all([server.connect(a), client.connect(b)])
    close = async () => {
      await client.close()
      await server.close()
    }
  })

  afterAll(async () => {
    await close()
    removeDir(root)
  })

  const call = async (name: string, args: Record<string, unknown>): Promise<ToolText> =>
    (await client.callTool({ name, arguments: args })) as ToolText

  it('reports the package version to the client (the "mcp" command passes it)', () => {
    expect(createMcpOptions(root).version).toBe(VERSION)
    expect(client.getServerVersion()?.version).toBe(VERSION)
  })

  it('forwards the version it is given to the server (not a hardcoded string)', async () => {
    const server = createServer(createMcpOptions(root, '9.9.9-otm-test'))
    const [a, b] = InMemoryTransport.createLinkedPair()
    const probe = new Client({ name: 'integration-version', version: '0.0.0' })
    await Promise.all([server.connect(a), probe.connect(b)])
    try {
      expect(probe.getServerVersion()?.version).toBe('9.9.9-otm-test')
    } finally {
      await probe.close()
      await server.close()
    }
  })

  it('answers a tool call from the file', async () => {
    const res = await call('get_overview', {})
    expect(res.isError).toBeFalsy()
    const body = JSON.parse(res.content[0]!.text) as Record<string, unknown>
    expect(JSON.stringify(body)).toContain(dataset.coverage.lastDay!)
  })

  it('returns a daily trend for a measured day metric', async () => {
    const def = dataset.registry.find((d) => d.scope === 'day' && d.kind !== 'modeled' && d.valueType === 'number' && d.trendable)
    expect(def).toBeDefined()
    const res = await call('get_daily', { metricId: def!.id })
    expect(res.isError).toBeFalsy()
    const body = JSON.parse(res.content[0]!.text) as { days: Array<{ kind?: string; v: number | null }> }
    expect(body.days.length).toBeGreaterThan(0)
    for (const row of body.days) if (row.kind === 'modeled') expect(row.v).toBeNull()
  })

  it('refuses every modeled metric as a trend or comparison', async () => {
    const modeled = dataset.registry.filter((d) => d.kind === 'modeled')
    expect(modeled.length).toBeGreaterThan(0)
    for (const def of modeled) {
      const daily = await call('get_daily', { metricId: def.id })
      expect(daily.isError, def.id).toBe(true)
      expect(daily.content[0]!.text).toMatch(/modeled|daily series|class/)
      const cmp = await call('compare_periods', {
        metricId: def.id,
        aFrom: dataset.coverage.firstDay,
        aTo: dataset.coverage.firstDay,
        bFrom: dataset.coverage.lastDay,
        bTo: dataset.coverage.lastDay,
      })
      expect(cmp.isError, def.id).toBe(true)
    }
  })

  it('no day-level value marked modeled is ever trended, for any metric', async () => {
    const dayMetrics = dataset.registry.filter((d) => d.scope === 'day' && d.valueType === 'number' && d.kind !== 'modeled')
    for (const def of dayMetrics) {
      const res = await call('get_daily', { metricId: def.id })
      if (res.isError) continue
      const body = JSON.parse(res.content[0]!.text) as { days: Array<{ day: string; v: number | null }> }
      for (const row of body.days) {
        const own = dataset.days.find((d) => d.day === row.day)?.metrics[def.id]
        if (own?.kind === 'modeled') expect(row.v, `${def.id} ${row.day}`).toBeNull()
      }
    }
  })
})
