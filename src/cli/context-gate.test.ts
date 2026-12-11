/**
 * "context <source>" runs the data directory root through the sync write gate
 * (openDataDirForWrite) before a connector writes below it, and hands the connector the
 * checked real path. The connector is replaced by a spy: no network.
 */
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { main } from '../cli.ts'
import type { CliIo } from '../cli.ts'

const runSpy = vi.hoisted(() =>
  vi.fn(async (_opts: Record<string, unknown>) => ({ source: 'whoop', points: 0, warnings: [] as string[] })),
)
vi.mock('../context/whoop/index.ts', () => ({ run: runSpy }))

const tmp = mkdtempSync(join(tmpdir(), 'otm-context-gate-'))
afterAll(() => rmSync(tmp, { recursive: true, force: true }))
beforeEach(() => runSpy.mockClear())

async function cli(argv: string[], env: Record<string, string | undefined>) {
  let stderr = ''
  const io: CliIo = {
    env,
    stdout: { write: () => undefined },
    stderr: { write: (s: string) => (stderr += s) },
    now: () => new Date('2026-12-09T12:00:00Z'),
  }
  return { code: await main(argv, io), stderr }
}

describe('context: the data directory root passes the write gate', () => {
  it('a data directory inside a git work tree is refused before the connector runs', async () => {
    const repo = join(tmp, 'repo')
    mkdirSync(join(repo, '.git'), { recursive: true })
    const r = await cli(['context', 'whoop'], { OTM_DATA_DIR: join(repo, 'data') })
    expect(r.code).not.toBe(0)
    expect(runSpy).not.toHaveBeenCalled()
  })

  it('an ordinary data directory runs the connector with its real path', async () => {
    const dir = join(tmp, 'plain')
    mkdirSync(dir, { recursive: true })
    const r = await cli(['context', 'whoop'], { OTM_DATA_DIR: dir })
    expect(r.code).toBe(0)
    expect(runSpy.mock.calls[0]![0]).toMatchObject({ dataDir: realpathSync(dir) })
  })
})
