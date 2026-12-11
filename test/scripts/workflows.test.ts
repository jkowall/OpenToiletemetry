import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const root = fileURLToPath(new URL('../..', import.meta.url))
const read = (f: string): string => readFileSync(join(root, '.github/workflows', f), 'utf8')

describe.each(['ci.yml', 'pages.yml', 'codeql.yml'])('%s', (file) => {
  const text = read(file)

  it('pins every action to a full commit SHA', () => {
    const uses = [...text.matchAll(/^\s*(?:-\s*)?uses:\s*(\S+)/gm)].map((m) => m[1] ?? '')
    expect(uses.length).toBeGreaterThan(0)
    for (const u of uses) expect(u).toMatch(/@[0-9a-f]{40}$/)
  })

  it('keeps top-level permissions read-only', () => {
    expect(text).toMatch(/^permissions:\n {2}contents: read\n/m)
  })
})

describe('ci.yml', () => {
  const text = read('ci.yml')
  it('runs the Chromium web suite with a cached download and failure artifacts', () => {
    expect(text).toContain("CI: '1'")
    expect(text).toMatch(/^\s+- run: npx playwright install --with-deps chromium$/m)
    expect(text).toMatch(/^\s+run: npm run e2e$/m)
    expect(text).toContain('~/.cache/ms-playwright')
    expect(text).toContain('playwright-report/')
    expect(text).toContain('${{ runner.temp }}/otm-web-tests-*/')
  })
  it('checks the metrics doc and runs the svelte check unconditionally', () => {
    expect(text).toContain('node scripts/gen-metrics-doc.ts --check')
    expect(text).toContain('run: node scripts/check-svelte.ts')
    expect(text).not.toContain('not present, skipping')
  })
  it('uses the gitleaks CLI with a checksum check, not the licensed action', () => {
    expect(text).not.toMatch(/uses:\s*gitleaks\//)
    expect(text).toContain('sha256sum -c')
  })
  it('verifies gitleaks against a digest pinned in the workflow, never a checksum file from the same release', () => {
    expect(text).not.toContain('checksums.txt')
    expect(text).toMatch(/^\s+GITLEAKS_SHA256: \S+$/m)
    expect(text).toContain('echo "${GITLEAKS_SHA256}  ${tarball}" | sha256sum -c -')
    // The digest must be a real SHA-256 or the step refuses to run (a placeholder fails closed).
    expect(text).toContain("grep -Eq '^[0-9a-f]{64}$'")
    const pinned = /^\s+GITLEAKS_SHA256: (\S+)$/m.exec(text)?.[1] ?? ''
    expect(/^[0-9a-f]{64}$/.test(pinned) || pinned.startsWith('REQUIRED-')).toBe(true)
  })
  it('runs the generated-files freshness check by name', () => {
    expect(text).toContain('npx vitest run test/scripts/generated-fresh.test.ts')
  })
})

describe('pages.yml', () => {
  const text = read('pages.yml')
  it('deploys only after CI succeeds for a push to main, building the commit CI checked', () => {
    expect(text).not.toMatch(/^ {2}push:/m)
    expect(text).toMatch(/^ {2}workflow_run:\n {4}workflows: \[CI\]\n {4}types: \[completed\]\n {4}branches: \[main\]$/m)
    expect(text).toContain("github.event.workflow_run.conclusion == 'success'")
    expect(text).toContain("github.event.workflow_run.event == 'push'")
    expect(text).toContain('ref: ${{ github.event.workflow_run.head_sha || github.sha }}')
    expect(text).toMatch(/^ {4}needs: build$/m)
  })
  it('documents the Pages source and runs the privacy guard before the build', () => {
    expect(text).toContain('"GitHub Actions"')
    expect(text.indexOf('npm run check:fixtures')).toBeGreaterThan(-1)
    expect(text.indexOf('npm run check:fixtures')).toBeLessThan(text.indexOf('npm run build:demo'))
  })
})
