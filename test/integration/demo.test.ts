/**
 * "demo" regenerates the synthetic dataset. Same seed, same bytes: the committed
 * fixtures must be reproducible, so the generator and derive may not read a clock or
 * an unseeded random source.
 */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import type { ContextBundle } from '../../src/contracts/context.ts'
import type { DerivedDataset } from '../../src/contracts/derived.ts'
import { removeDir, runCli, tempDir } from './helpers.ts'

const root = tempDir('demo')
afterAll(() => removeDir(root))

async function generate(name: string, seed: number, nowIso: string) {
  const out = join(root, name)
  const run = await runCli(['demo', '--days', '10', '--seed', String(seed), '--out', out], {}, () => new Date(nowIso))
  expect(run.code).toBe(0)
  return { out, run }
}

const read = (dir: string, file: string): Buffer => readFileSync(join(dir, file))

describe('demo', () => {
  it('is byte-identical for the same seed, whatever the wall clock says', async () => {
    const a = await generate('a', 99, '2026-12-09T08:00:00Z')
    const b = await generate('b', 99, '2031-01-01T00:00:00Z')
    expect(a.run.stdout).toMatch(/Demo: \d+ synthetic sessions over 10 days/)
    expect(read(a.out, 'sessions.json').equals(read(b.out, 'sessions.json'))).toBe(true)
    expect(read(a.out, 'derived.json').equals(read(b.out, 'derived.json'))).toBe(true)

    const derived = JSON.parse(read(a.out, 'derived.json').toString('utf8')) as DerivedDataset
    expect(derived.demo).toBe(true)
    expect(derived.generatedAt).toBe('2026-12-08T23:59:59Z')
    expect(derived.coverage.lastDay).toBe('2026-12-08')

    // Synthetic context is optional (another module); when present it must be deterministic too.
    if (existsSync(join(a.out, 'context.json'))) {
      expect(read(a.out, 'context.json').equals(read(b.out, 'context.json'))).toBe(true)
      const bundle = JSON.parse(read(a.out, 'context.json').toString('utf8')) as ContextBundle
      expect(bundle.schemaVersion).toBe(1)
      expect(Array.isArray(bundle.files)).toBe(true)
    } else {
      expect(a.run.stderr).toContain('context.json was not written')
    }
  })

  it('a different seed gives different data', async () => {
    const a = await generate('c', 99, '2026-12-09T08:00:00Z')
    const b = await generate('d', 100, '2026-12-09T08:00:00Z')
    expect(read(a.out, 'sessions.json').equals(read(b.out, 'sessions.json'))).toBe(false)
  })

  it('rejects nonsense options without writing anything', async () => {
    const out = join(root, 'bad')
    const run = await runCli(['demo', '--days', 'ten', '--out', out], {})
    expect(run.code).toBe(1)
    expect(run.stderr).toContain('--days must be a whole number')
    expect(existsSync(out)).toBe(false)
  })
})
