/**
 * The dev server's data routes (vite.web.config.ts) must answer like the CLI's `serve`: the
 * context bundle comes from src/cli/context-bundle.ts, and the synthetic demo context is
 * never served beside a non-demo derived file.
 */
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, describe, expect, it } from 'vitest'
import { derivedCandidates, devContextBundle } from '../../vite.web.config.ts'

const dir = mkdtempSync(join(tmpdir(), 'otm-vite-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

const file = (source: string): object => ({
  schemaVersion: 1,
  source,
  fetchedAt: '2026-01-01T00:00:00Z',
  points: [{ t: '2026-01-01T00:00:00Z', metric: 'steps', v: 1, unit: '{count}' }, { bad: true }],
})

describe('dev context route', () => {
  it('serves the demo context only for the demo', () => {
    expect(devContextBundle({})?.files.length).toBeGreaterThan(0)
    // real derived data and no context path: 404, never the synthetic demo context
    expect(devContextBundle({ OTM_DERIVED_PATH: join(dir, 'derived.json') })).toBeNull()
  })

  it('reads a data directory the way serve does, dropping malformed points', () => {
    mkdirSync(join(dir, 'context', 'demo-wearable'), { recursive: true })
    writeFileSync(join(dir, 'context', 'demo-wearable', 'data.json'), JSON.stringify(file('demo-wearable')))
    const b = devContextBundle({ OTM_DERIVED_PATH: join(dir, 'derived.json'), OTM_CONTEXT_PATH: dir })
    expect(b?.files.map((f) => [f.source, f.points.length])).toEqual([['demo-wearable', 1]])
  })

  it('reads a prebuilt bundle file, and answers 404 for a missing path', () => {
    const p = join(dir, 'bundle.json')
    writeFileSync(p, JSON.stringify({ schemaVersion: 1, files: [file('a')] }))
    expect(devContextBundle({ OTM_CONTEXT_PATH: p })?.files[0]?.source).toBe('a')
    expect(devContextBundle({ OTM_CONTEXT_PATH: join(dir, 'nope.json') })).toBeNull()
  })
})

describe('dev derived route', () => {
  it('uses only OTM_DERIVED_PATH when set, so a missing real file is a 404 and not the demo', () => {
    expect(derivedCandidates({ OTM_DERIVED_PATH: '/x/derived.json' })).toEqual(['/x/derived.json'])
  })

  it('tries the demo fixture before the bundled synthetic sample by default', () => {
    const paths = derivedCandidates({})
    expect(paths).toEqual([
      fileURLToPath(new URL('../../fixtures/demo/derived.json', import.meta.url)),
      fileURLToPath(import.meta.resolve('#source/ui-core/dev/derived.sample.json')),
    ])
    expect(paths.every(path => existsSync(path))).toBe(true)
  })
})
