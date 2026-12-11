/**
 * Generated files must match their generators. Stale generated files have shipped three times
 * (zero totals on observed-gap days, stale medians and labels), so every committed artefact that a
 * script produces is rebuilt here and compared. Each failure names the command that regenerates it.
 */
import { readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { beforeAll, describe, expect, it } from 'vitest'
import { REGISTRY } from '../../src/derive/index.ts'
import { makeSampleDataset } from '#source/ui-core/dev/make-sample.ts'
import { renderMetricsDoc } from '../../scripts/gen-metrics-doc.ts'
import { buildDemoPayload, DEMO_GENERATED_AT, REGENERATE_DEMO_COMMAND, type DemoPayload } from '../../scripts/demo-data.ts'

const root = fileURLToPath(new URL('../..', import.meta.url))
const read = (rel: string): string => readFileSync(join(root, rel), 'utf8')

/** First differing JSON path between two values, for a readable failure. */
function firstDiff(a: unknown, b: unknown, path = ''): string | null {
  if (JSON.stringify(a) === JSON.stringify(b)) return null
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null || Array.isArray(a) !== Array.isArray(b)) {
    return `${path || '(root)'}: committed ${JSON.stringify(a)?.slice(0, 120)} vs generated ${JSON.stringify(b)?.slice(0, 120)}`
  }
  const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])]
  for (const k of keys) {
    const d = firstDiff((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k], `${path}.${k}`)
    if (d) return d
  }
  return `${path || '(root)'}: key order differs`
}

function stale(file: string, command: string, detail: string | null): string {
  return `${file} is stale. Regenerate it with: ${command}${detail ? `\n  first difference ${detail}` : ''}`
}

describe('generated files are fresh', () => {
  let payload: DemoPayload
  beforeAll(() => {
    payload = buildDemoPayload()
  })

  it('fixtures/demo/sessions.json matches the synthetic generator', () => {
    const committed = read('fixtures/demo/sessions.json')
    if (committed !== payload.sessionsJson) {
      expect.fail(stale('fixtures/demo/sessions.json', REGENERATE_DEMO_COMMAND, firstDiff(JSON.parse(committed), JSON.parse(payload.sessionsJson))))
    }
  })

  it('fixtures/demo/derived.json matches what the engine derives from sessions.json (generation timestamp ignored)', () => {
    const committed = JSON.parse(read('fixtures/demo/derived.json')) as Record<string, unknown>
    const fresh = JSON.parse(payload.derivedJson) as Record<string, unknown>
    // The timestamp is fixed by the demo command, but a hand-run derive may differ only in it.
    const normalise = (d: Record<string, unknown>): Record<string, unknown> => ({ ...d, generatedAt: DEMO_GENERATED_AT })
    const a = normalise(committed)
    const b = normalise(fresh)
    if (JSON.stringify(a) !== JSON.stringify(b)) {
      expect.fail(stale('fixtures/demo/derived.json', REGENERATE_DEMO_COMMAND, firstDiff(a, b)))
    }
  })

  it('fixtures/demo/derived.json is derived from the committed sessions.json, not some other input', () => {
    const committedSessions = JSON.parse(read('fixtures/demo/sessions.json')) as { id: string }[]
    const committedDerived = JSON.parse(read('fixtures/demo/derived.json')) as { sessions: { id: string }[] }
    const ids = new Set(committedSessions.map((s) => s.id))
    const foreign = committedDerived.sessions.filter((s) => !ids.has(s.id)).length
    if (foreign > 0) expect.fail(stale('fixtures/demo/derived.json', REGENERATE_DEMO_COMMAND, `${foreign} derived sessions are not in sessions.json`))
  })

  it('fixtures/demo/context.json matches the synthetic context generator', () => {
    const committed = read('fixtures/demo/context.json')
    if (committed !== payload.contextJson) {
      expect.fail(stale('fixtures/demo/context.json', REGENERATE_DEMO_COMMAND, firstDiff(JSON.parse(committed), JSON.parse(payload.contextJson))))
    }
  })

  it('docs/METRICS.md matches the registry', () => {
    const committed = read('docs/METRICS.md')
    if (committed !== renderMetricsDoc(REGISTRY)) {
      expect.fail(stale('docs/METRICS.md', 'npm run docs:metrics (node scripts/gen-metrics-doc.ts)', null))
    }
  })

  it('the bundled dashboard sample matches its generator', () => {
    const sample = relative(root, fileURLToPath(import.meta.resolve('#source/ui-core/dev/derived.sample.json')))
    const generator = relative(root, fileURLToPath(import.meta.resolve('#source/ui-core/dev/make-sample.ts')))
    const committed = read(sample)
    const fresh = `${JSON.stringify(makeSampleDataset())}\n`
    if (committed !== fresh) {
      expect.fail(stale(sample, `node ${generator}`, firstDiff(JSON.parse(committed), JSON.parse(fresh))))
    }
  })
})
