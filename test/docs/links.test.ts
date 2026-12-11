import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { dirname, join, normalize } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const root = fileURLToPath(new URL('../..', import.meta.url))
const EM_DASH = String.fromCharCode(0x2014)
const TOP = ['README.md', 'CONTRIBUTING.md', 'SECURITY.md', 'CODE_OF_CONDUCT.md', 'NOTICE', 'AGENTS.md', 'ROADMAP.md', 'CHANGELOG.md']
// Binding or generated documents owned elsewhere are still checked for links, but only mine for dashes.
const docs = [
  ...readdirSync(join(root, 'docs'))
    .filter((f) => f.endsWith('.md'))
    .map((f) => `docs/${f}`),
  ...readdirSync(join(root, 'docs/adr'))
    .filter((f) => f.endsWith('.md'))
    .map((f) => `docs/adr/${f}`),
]
const files = [...TOP, ...docs].filter((f) => existsSync(join(root, f)))

describe('documentation', () => {
  it('has every expected document', () => {
    for (const f of ['README.md', 'AGENTS.md', 'ROADMAP.md', 'CHANGELOG.md', 'docs/PRIVACY.md', 'docs/RELEASING.md', 'docs/FAQ.md', 'docs/METRICS.md', 'docs/adr/0005-no-human-body.md']) {
      expect(files).toContain(f)
    }
  })

  it.each(files)('%s has no em dash and every relative link resolves', (f) => {
    const text = readFileSync(join(root, f), 'utf8')
    expect(text).not.toContain(EM_DASH)
    const missing: string[] = []
    for (const m of text.matchAll(/\]\(([^)#\s]+)(?:#[^)]*)?\)/g)) {
      const target = m[1] ?? ''
      if (/^[a-z][a-z0-9+.-]*:/i.test(target)) continue
      if (!existsSync(normalize(join(root, dirname(f), target)))) missing.push(target)
    }
    expect(missing).toEqual([])
  })

  it('documents the hardening decisions in PRIVACY.md', () => {
    const t = readFileSync(join(root, 'docs/PRIVACY.md'), 'utf8')
    for (const needle of [
      'thr_pat_test_',
      'git work tree',
      'never shown',
      'discarded as a unit and not stored',
      'n < 5: not shown',
      'at least 5 sessions',
      'at least 8 values',
      'OTEL_EXPORTER_OTLP_METRICS_HEADERS',
      'home directory itself',
      'thr_pat_[REDACTED]',
      '`otm.<metric id>.lo`',
      'otm.provenance',
      'Content-Security-Policy',
      'Last full sync',
      'zero sessions',
      'loopback host',
    ]) {
      expect(t).toContain(needle)
    }
  })

  it('README documents the browser suite, its port override and CLI options', () => {
    const t = readFileSync(join(root, 'README.md'), 'utf8')
    for (const needle of ['npx playwright install chromium', 'npm run e2e', 'OTM_E2E_PORT', 'build:demo', '--set key=value', 'OTEL_EXPORTER_OTLP_HEADERS']) {
      expect(t).toContain(needle)
    }
  })
})
