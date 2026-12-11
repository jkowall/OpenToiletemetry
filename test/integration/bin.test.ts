/**
 * The real launcher in a child process: version, help, usage errors, and (when the
 * dashboard has been built) "serve --demo" answering over loopback.
 */
import { spawn } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { BIN, REPO_ROOT, removeDir, runBin, tempDir } from './helpers.ts'

const VERSION = (JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8')) as { version: string }).version
const UI_BUILT = existsSync(join(REPO_ROOT, 'dist', 'web', 'index.html'))

describe('bin/opentoiletemetry.js', () => {
  it('prints the package version', async () => {
    const r = await runBin(['--version'], {})
    expect(r.code).toBe(0)
    expect(r.stdout.trim()).toBe(VERSION)
  })

  it('prints help with the exit codes and no em dashes', async () => {
    const r = await runBin(['help'], {})
    expect(r.code).toBe(0)
    expect(r.stdout).toContain('Usage: opentoiletemetry <command>')
    expect(r.stdout).toContain('2 token rejected')
    expect(r.stdout).not.toContain('\u2014')
  })

  it('help documents the serve options and the dashboard build command', async () => {
    const r = await runBin(['help'], {})
    expect(r.stdout).toMatch(/^  serve \[--port N\] \[--demo\]$/m)
    expect(r.stdout).toContain('npm run build:ui')
  })

  it.skipIf(UI_BUILT)('serve without a build names "npm run build:ui"', async () => {
    const r = await runBin(['serve', '--demo', '--port', '0'], {})
    expect(r.code).toBe(1)
    expect(r.stderr).toContain('Run "npm run build:ui" first')
    expect(r.stderr).toContain(join('dist', 'web'))
  })

  it('exits 1 with one error line for an unknown command or option', async () => {
    for (const argv of [['frobnicate'], ['sync', '--bogus'], ['serve', '--port', 'abc']]) {
      const r = await runBin(argv, { OTM_DATA_DIR: join(REPO_ROOT, 'does-not-exist-otm') })
      expect(r.code, argv.join(' ')).toBe(1)
      expect(r.stderr.trim().split('\n')).toHaveLength(1)
      expect(r.stderr).toMatch(/^error: /)
    }
  })

  it('a reader that closes the pipe early (status | head) does not crash the command', async () => {
    const dir = tempDir('bin-epipe')
    try {
      const child = spawn(process.execPath, [BIN, 'status'], {
        cwd: REPO_ROOT,
        env: { PATH: process.env['PATH'] ?? '', HOME: dir, OTM_DATA_DIR: join(dir, 'data') },
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      // Close our end before the CLI has written anything: every stdout write hits EPIPE.
      child.stdout.destroy()
      let stderr = ''
      child.stderr.on('data', (d: Buffer) => (stderr += d.toString('utf8')))
      const code = await new Promise<number | null>((ok) => child.on('close', ok))
      expect(stderr).not.toContain('EPIPE')
      expect(stderr).not.toContain('Unhandled')
      expect(code).toBe(0)
    } finally {
      removeDir(dir)
    }
  })

  it.skipIf(!UI_BUILT)('serve --demo answers on 127.0.0.1 with the CSP header and serves dist/web', async () => {
    const home = tempDir('bin-serve')
    const child = spawn(process.execPath, [BIN, 'serve', '--demo', '--port', '0'], {
      cwd: REPO_ROOT,
      env: { PATH: process.env['PATH'] ?? '', HOME: home },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    try {
      const url = await new Promise<string>((ok, fail) => {
        let out = ''
        const timer = setTimeout(() => fail(new Error(`no URL printed: ${out}`)), 15_000)
        child.stdout.on('data', (d: Buffer) => {
          out += d.toString('utf8')
          const m = /Dashboard: (http:\/\/127\.0\.0\.1:\d+\/)/.exec(out)
          if (m) {
            clearTimeout(timer)
            ok(m[1]!)
          }
        })
        child.on('exit', (code) => fail(new Error(`serve exited early (${code})`)))
      })
      const index = await fetch(url)
      expect(index.status).toBe(200)
      expect(index.headers.get('content-security-policy')).toContain("default-src 'none'")
      // The server returns the built dashboard index byte for byte.
      expect(await index.text()).toBe(readFileSync(join(REPO_ROOT, 'dist', 'web', 'index.html'), 'utf8'))
      const data = await fetch(new URL('data/derived.json', url))
      expect(((await data.json()) as { demo: boolean }).demo).toBe(true)
    } finally {
      child.kill('SIGTERM')
      removeDir(home)
    }
  })
})
