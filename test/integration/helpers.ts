/**
 * Shared plumbing for the end-to-end tests: temp data directories, an in-process CLI
 * runner with captured output, a subprocess runner for the real launcher, and file
 * scanning. Synthetic data only; the token uses the thr_pat_test_ prefix. Hostile and
 * broken upstream behaviour comes from the mock server's own faults (src/synth), not
 * from a proxy in front of it.
 */
import { spawn } from 'node:child_process'
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { ThroneSession } from '../../src/contracts/throne.ts'
import { main } from '../../src/cli.ts'
import type { CliIo } from '../../src/cli.ts'
import { generateSessions } from '../../src/synth/index.ts'

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
export const BIN = join(REPO_ROOT, 'bin', 'opentoiletemetry.js')

export const TEST_TOKEN = 'thr_pat_test_Integration_9f3c2a71bd'
/** The mock server's fixed user id (src/synth/mock-server.ts). */
export const MOCK_USER_ID = 'demo-user'
export const FIXED_NOW = new Date('2026-12-09T12:00:00Z')

export type Env = Record<string, string | undefined>

export interface CliRun {
  code: number
  stdout: string
  stderr: string
}

export function tempDir(label: string): string {
  return mkdtempSync(join(tmpdir(), `otm-it-${label}-`))
}

export function removeDir(dir: string): void {
  rmSync(dir, { recursive: true, force: true })
}

/** A small, deterministic account: about seven sessions a day. */
export function smallAccount(days = 8, seed = 4242): ThroneSession[] {
  return generateSessions({ seed, days, endDate: '2026-11-30', timezone: 'America/New_York' })
}

export function baseEnv(dataDir: string, apiBase: string, extra: Env = {}): Env {
  return {
    OTM_DATA_DIR: dataDir,
    THRONE_API_BASE: apiBase,
    THRONE_TOKEN: TEST_TOKEN,
    OTM_REQUEST_INTERVAL_MS: '0',
    ...extra,
  }
}

/** Run main() in-process with a private environment and captured output. */
export async function runCli(argv: string[], env: Env, now: () => Date = () => FIXED_NOW): Promise<CliRun> {
  let stdout = ''
  let stderr = ''
  const io: CliIo = {
    env,
    stdout: { write: (s: string) => (stdout += s) },
    stderr: { write: (s: string) => (stderr += s) },
    now,
  }
  const code = await main(argv, io)
  return { code, stdout, stderr }
}

/** Run the real launcher (bin/opentoiletemetry.js) in a child process. */
export function runBin(argv: string[], env: Env, timeoutMs = 30_000): Promise<CliRun> {
  return new Promise((ok, fail) => {
    const child = spawn(process.execPath, [BIN, ...argv], {
      cwd: REPO_ROOT,
      // Only what the CLI needs: no inherited token, no inherited data dir.
      env: { PATH: process.env['PATH'] ?? '', HOME: env['HOME'] ?? tmpdir(), ...env } as NodeJS.ProcessEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (d: Buffer) => (stdout += d.toString('utf8')))
    child.stderr.on('data', (d: Buffer) => (stderr += d.toString('utf8')))
    const timer = setTimeout(() => {
      child.kill('SIGKILL')
      fail(new Error(`CLI timed out: ${argv.join(' ')}`))
    }, timeoutMs)
    child.on('error', fail)
    child.on('close', (code) => {
      clearTimeout(timer)
      ok({ code: code ?? -1, stdout, stderr })
    })
  })
}

/** Every regular file under `dir`, recursively. */
export function listFiles(dir: string): string[] {
  const out: string[] = []
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) out.push(...listFiles(p))
    else out.push(p)
  }
  return out
}

/** Files under `dir` whose bytes contain `needle`. */
export function filesContaining(dir: string, needle: string): string[] {
  return listFiles(dir).filter((p) => readFileSync(p).includes(Buffer.from(needle)))
}

export function readJson<T>(path: string): T {
  return JSON.parse(readFileSync(path, 'utf8')) as T
}
