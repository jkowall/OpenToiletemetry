/**
 * The dependency graph a fresh clone installs. `npm ci` refuses a lockfile with an unsatisfied
 * peer requirement (ERESOLVE), so the README quick start, CI and Pages would all fail on one; and
 * every runtime dependency is attack surface, so each must be imported by shipped code.
 */
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const root = fileURLToPath(new URL('../..', import.meta.url))
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
  dependencies: Record<string, string>
  devDependencies: Record<string, string>
}

/** Shipped source files (tests excluded) under the given directories. */
function sources(dirs: readonly string[]): string[] {
  const out: string[] = []
  const visit = (dir: string): void => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name)
      if (e.isDirectory()) {
        if (e.name !== 'node_modules') visit(p)
      } else if (/\.(?:[cm]?[jt]s|svelte)$/.test(e.name) && !/\.test\.[jt]s$/.test(e.name)) out.push(p)
    }
  }
  for (const d of dirs) visit(join(root, d))
  return out
}

describe('package.json and package-lock.json', () => {
  it('resolve without an unsatisfied or invalid peer requirement (npm ls over the lockfile alone, offline)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'otm-deps-'))
    try {
      copyFileSync(join(root, 'package.json'), join(dir, 'package.json'))
      copyFileSync(join(root, 'package-lock.json'), join(dir, 'package-lock.json'))
      let output = ''
      let code = 0
      try {
        execFileSync('npm', ['ls', '--all', '--package-lock-only', '--offline', '--no-fund', '--no-audit'], {
          cwd: dir,
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
          env: { ...process.env, npm_config_update_notifier: 'false' },
        })
      } catch (e) {
        const err = e as { status?: number; stdout?: string; stderr?: string }
        code = err.status ?? 1
        output = `${err.stdout ?? ''}${err.stderr ?? ''}`
      }
      expect(output.split('\n').filter((l) => /invalid|ERESOLVE|ELSPROBLEMS|missing/.test(l)), output).toEqual([])
      expect(code).toBe(0)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }, 60_000)

  it('lists only runtime dependencies that shipped code imports', () => {
    const text = sources(['src', 'web', 'bin']).map((f) => readFileSync(f, 'utf8')).join('\n')
    const unused = Object.keys(pkg.dependencies).filter((name) => {
      const q = name.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')
      return !new RegExp(`(?:from\\s*|import\\s*\\(?\\s*|require\\(\\s*)['"]${q}(?:/[^'"]*)?['"]`).test(text)
    })
    expect(unused).toEqual([])
  })

  it('uses scripts/check-svelte.ts for compatibility with TypeScript 7', () => {
    expect(Object.keys({ ...pkg.dependencies, ...pkg.devDependencies })).not.toContain('svelte-check')
  })
})
