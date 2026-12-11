import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { ALL_METRIC_IDS } from '../../src/contracts/metric-ids.ts'
import { REGISTRY } from '../../src/derive/index.ts'
import { METRICS_DOC_PATH, renderMetricsDoc } from '../../scripts/gen-metrics-doc.ts'

describe('docs/METRICS.md', () => {
  const committed = readFileSync(METRICS_DOC_PATH, 'utf8')

  it('is up to date with the registry (run: node scripts/gen-metrics-doc.ts)', () => {
    expect(committed).toBe(renderMetricsDoc(REGISTRY))
  })

  it('is deterministic and carries no timestamp', () => {
    expect(renderMetricsDoc(REGISTRY)).toBe(renderMetricsDoc([...REGISTRY].reverse()))
    expect(committed).not.toMatch(/\d{4}-\d{2}-\d{2}T\d{2}:/)
  })

  it('lists every metric id exactly once, as a table row', () => {
    for (const id of ALL_METRIC_IDS) {
      const rows = committed.split('\n').filter((l) => l.startsWith(`| \`${id}\` |`))
      expect(rows, id).toHaveLength(1)
    }
    const rowCount = committed.split('\n').filter((l) => /^\| `[a-z_.0-9]+` \|/.test(l)).length
    expect(rowCount).toBe(ALL_METRIC_IDS.length)
  })

  it('has one table per scope in the documented order', () => {
    const headings = [...committed.matchAll(/^## (.+)$/gm)].map((m) => m[1])
    expect(headings).toEqual([
      'How to read this page',
      'Void scope',
      'Session scope',
      'Day scope',
      'Lifetime scope',
    ])
  })

  it('never marks a modeled metric as trendable, and every modeled row says so', () => {
    for (const line of committed.split('\n')) {
      if (/\| modeled \|/.test(line)) expect(line).toMatch(/\| modeled \| no \|/)
    }
  })

  it('contains no em dash', () => {
    expect(committed).not.toContain('\u2014')
  })
})
