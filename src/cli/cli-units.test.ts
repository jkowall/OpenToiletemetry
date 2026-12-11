import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { parseContextBundle, parseContextFile } from './context-bundle.ts'
import { buildContextConfig, parseAssignments } from './context-config.ts'
import { EXIT_ACCOUNT_MISMATCH, EXIT_AUTH, EXIT_FAILURE, EXIT_LOCKED, errorLine, exitCodeFor } from './exit-codes.ts'
import { CliError, createOutput, writeFileAtomic } from './io.ts'
import type { CliIo } from './io.ts'
import { CONTENT_SECURITY_POLICY, isAllowedHost, safeRelativePath } from './serve.ts'
import { describeEndpoint, parseOtlpHeaders, settingsSummary } from './settings-summary.ts'
import { DEFAULT_SETTINGS } from '../contracts/settings.ts'
import { readPackageVersion } from './version.ts'
import { DEFAULT_REQUEST_INTERVAL_MS, describeSyncErrors, parseRequestInterval, syncSucceeded } from './sync-outcome.ts'
import { checkUiBuild, uiBuildWarning } from './ui-build.ts'

const tmp = mkdtempSync(join(tmpdir(), 'otm-cli-unit-'))
afterAll(() => rmSync(tmp, { recursive: true, force: true }))

function capture(): { io: CliIo; text: () => string } {
  let buf = ''
  const sink = { write: (s: string) => (buf += s) }
  return { io: { env: {}, stdout: sink, stderr: sink, now: () => new Date(0) }, text: () => buf }
}

class FakeSyncError extends Error {
  readonly code: string
  constructor(code: string, message: string) {
    super(message)
    this.code = code
  }
}

describe('output redaction', () => {
  it('redacts thr_pat_ tokens and registered secrets on every line', () => {
    const { io, text } = capture()
    const o = createOutput(io)
    o.addSecret('custom-secret-without-prefix')
    o.addSecret('abc') // too short to scrub literally
    o.out('token thr_pat_test_Leak_123 and custom-secret-without-prefix and abc')
    o.err('again thr_pat_test_Leak_123')
    expect(text()).not.toContain('thr_pat_test_Leak_123')
    expect(text()).not.toContain('custom-secret-without-prefix')
    expect(text()).toContain('abc')
    expect(o.redact('x custom-secret-without-prefix')).toBe('x [redacted]')
  })

  it('scrubs a registered literal secret before the thr_pat_ pattern (sync-sec-04, CLI half)', () => {
    const { io, text } = capture()
    const o = createOutput(io)
    // The pattern stops at a quote, so pattern-first would leave `"TailSecret9` behind and
    // the literal would no longer match.
    const secret = 'thr_pat_test_Front"TailSecret9'
    o.addSecret(secret)
    o.err(`request failed with ${secret} attached`)
    expect(text()).not.toContain('TailSecret9')
    expect(text()).toBe('request failed with [redacted] attached\n')
    // A secret that contains another registered secret is still scrubbed whole.
    o.addSecret('Front-0042')
    o.addSecret('xx-Front-0042-yy')
    expect(o.redact('a xx-Front-0042-yy b Front-0042')).toBe('a [redacted] b [redacted]')
    // Tokens with '.', '/', '+', '=' that were never registered: the contract pattern.
    expect(o.redact('t thr_pat_test_a.b/c+d=e end')).toBe('t thr_pat_[REDACTED] end')
  })
})

describe('writeFileAtomic', () => {
  it('writes 0600 inside a 0700 directory and leaves no temp file', () => {
    const path = join(tmp, 'nested', 'file.json')
    writeFileAtomic(path, '{"a":1}')
    writeFileAtomic(path, '{"a":2}')
    expect(readFileSync(path, 'utf8')).toBe('{"a":2}')
    expect(statSync(path).mode & 0o777).toBe(0o600)
    expect(statSync(join(tmp, 'nested')).mode & 0o777).toBe(0o700)
    expect(readdirSync(join(tmp, 'nested'))).toEqual(['file.json'])
  })
})

describe('exit codes', () => {
  it('maps sync error codes', () => {
    expect(exitCodeFor(new FakeSyncError('auth', 'x'))).toBe(EXIT_AUTH)
    expect(exitCodeFor(new FakeSyncError('locked', 'x'))).toBe(EXIT_LOCKED)
    expect(exitCodeFor(new FakeSyncError('account_mismatch', 'x'))).toBe(EXIT_ACCOUNT_MISMATCH)
    expect(exitCodeFor(new FakeSyncError('network', 'x'))).toBe(EXIT_FAILURE)
    expect(exitCodeFor(new Error('plain'))).toBe(EXIT_FAILURE)
    expect(exitCodeFor(new CliError('x', 7))).toBe(7)
    expect(exitCodeFor('string')).toBe(EXIT_FAILURE)
  })

  it('keeps messages on one line and adds the next step', () => {
    expect(errorLine(new FakeSyncError('auth', 'Rejected.'))).toContain('Settings > API access')
    expect(errorLine(new FakeSyncError('network', 'GET /me failed.'))).toContain('again later')
    expect(errorLine(new Error('a\n  b'))).toBe('a b')
  })

  it('never relays server text for API failures, only the code and the HTTP status', () => {
    const hostile = 'upstream said SE-0000feed volume=312 Authorization: Bearer x'
    for (const code of ['rate_limited', 'server_error', 'network', 'http_error', 'invalid_response', 'not_found']) {
      const e = Object.assign(new FakeSyncError(code, hostile), { status: 502 })
      const line = errorLine(e)
      expect(line, code).not.toMatch(/upstream|SE-0000feed|312|Bearer/)
      expect(line, code).toMatch(/Throne API/)
    }
    expect(errorLine(Object.assign(new FakeSyncError('http_error', hostile), { status: 400 }))).toContain('HTTP 400')
    // Locally written messages stay as they are.
    expect(errorLine(new FakeSyncError('locked', 'Another sync (pid 1) holds sync.lock.'))).toContain('pid 1')
  })
})

describe('serve helpers', () => {
  it.each([
    ['/', ''],
    ['/assets/app.js?v=1', 'assets/app.js'],
    ['/./a//b/', 'a/b'],
    ['/data/derived.json#x', 'data/derived.json'],
  ])('accepts %s', (target, rel) => expect(safeRelativePath(target)).toBe(rel))

  it.each(['/../x', '/%2e%2e/x', '/a/%2E%2E%2Fx', '/a%5cb', '/a%00b', '/%E0%A4%A', '//host/x', 'http://h/x', '*', 'x'])(
    'refuses %s',
    (target) => expect(safeRelativePath(target)).toBeNull(),
  )

  it('accepts only loopback Host headers with the bound port', () => {
    expect(isAllowedHost('127.0.0.1:8080', 8080)).toBe(true)
    // SEC-5: only the printed 127.0.0.1 address; the browser keeps the key per origin
    expect(isAllowedHost('localhost:8080', 8080)).toBe(false)
    expect(isAllowedHost('Localhost:8080', 8080)).toBe(false)
    expect(isAllowedHost('127.0.0.1', 8080)).toBe(false)
    expect(isAllowedHost('localhost:8081', 8080)).toBe(false)
    expect(isAllowedHost('attacker.test:8080', 8080)).toBe(false)
    expect(isAllowedHost(undefined, 8080)).toBe(false)
  })

  it('CSP names no remote origin', () => {
    expect(CONTENT_SECURITY_POLICY).not.toMatch(/https?:|\*/)
    expect(CONTENT_SECURITY_POLICY).not.toContain("'unsafe-eval'")
  })

  it('CSP is least privilege: deny by default, only the sources the build was shown to need', () => {
    const directives = new Map(
      CONTENT_SECURITY_POLICY.split(';').map((d) => {
        const [name, ...sources] = d.trim().split(/\s+/)
        return [name!, sources] as const
      }),
    )
    expect(directives.get('default-src')).toEqual(["'none'"])
    expect(directives.get('script-src')).toEqual(["'self'"])
    expect(directives.get('connect-src')).toEqual(["'self'"])
    expect(directives.get('img-src')).toEqual(["'self'", 'data:'])
    expect(directives.get('style-src')).toEqual(["'self'", "'unsafe-inline'"])
    // validated unnecessary in headless Chromium (replay with sound, PNG, GIF, MP4 export)
    expect(CONTENT_SECURITY_POLICY).not.toContain('blob:')
    expect(CONTENT_SECURITY_POLICY).not.toContain("'wasm-unsafe-eval'")
    for (const d of ['worker-src', 'media-src', 'font-src', 'object-src', 'base-uri', 'form-action', 'frame-ancestors']) {
      expect(directives.get(d), d).toEqual(["'none'"])
    }
  })
})

describe('context bundle parsing', () => {
  it('keeps valid points and drops malformed ones', () => {
    const f = parseContextFile({
      schemaVersion: 1,
      source: 's',
      fetchedAt: '2026-01-01T00:00:00Z',
      extra: true,
      points: [
        { t: '2026-01-01T00:00:00Z', metric: 'm', v: 1, unit: '1' },
        { t: '2026-01-01T00:00:00Z', tEnd: 'bad', metric: 'm', v: 1, unit: '1' },
        { t: '2026-01-01T00:00:00Z', metric: 'm', v: Number.NaN, unit: '1' },
        null,
      ],
    })
    expect(f?.points).toHaveLength(1)
    expect(parseContextFile({ schemaVersion: 2, source: 's', fetchedAt: 'x', points: [] })).toBeNull()
    expect(parseContextFile([])).toBeNull()
    expect(parseContextBundle({ schemaVersion: 1, files: [{ nope: 1 }] })).toEqual({ schemaVersion: 1, files: [] })
    expect(parseContextBundle({ schemaVersion: 1 })).toBeNull()
  })
})

describe('context config', () => {
  it('parses assignments with = in the value', () => {
    expect(parseAssignments(['exportPath=/a=b/export.zip'])).toEqual([['exportPath', '/a=b/export.zip']])
    expect(() => parseAssignments(['=x'])).toThrow(CliError)
  })

  it('drops keys the connector does not read from an old file', () => {
    expect(buildContextConfig('whoop', { startDate: '2026-01-01', junk: 1 }, [])).toEqual({ startDate: '2026-01-01' })
  })

  it('refuses credential-shaped keys for every connector', () => {
    for (const key of ['token', 'clientSecret', 'api_key', 'password', 'WHOOP_CLIENT_ID']) {
      expect(() => buildContextConfig('applehealth', {}, [`${key}=v`])).toThrow(/credential/)
    }
  })

  it('accepts applehealth with no keys (the path can be an argument)', () => {
    expect(buildContextConfig('applehealth', {}, ['since=2026-01-01'])).toEqual({ since: '2026-01-01' })
  })
})

describe('settings summary', () => {
  it('parses OTLP headers per the OTel env spec, metrics-specific first', () => {
    expect(parseOtlpHeaders({ OTEL_EXPORTER_OTLP_HEADERS: 'a=1, b=x%20y' })).toEqual({
      headers: { a: '1', b: 'x y' },
      from: 'OTEL_EXPORTER_OTLP_HEADERS',
    })
    expect(parseOtlpHeaders({ OTEL_EXPORTER_OTLP_HEADERS: 'a=1', OTEL_EXPORTER_OTLP_METRICS_HEADERS: 'c=3' }).headers).toEqual({
      c: '3',
    })
    expect(() => parseOtlpHeaders({ OTEL_EXPORTER_OTLP_HEADERS: 'novalue-secret' })).toThrow(/values are not shown/)
    try {
      parseOtlpHeaders({ OTEL_EXPORTER_OTLP_HEADERS: 'k=%zz-secret' })
    } catch (e) {
      expect((e as Error).message).not.toContain('secret')
    }
  })

  it('never prints endpoint credentials, query or header values', () => {
    expect(describeEndpoint('https://u:p@h.test/v1/metrics?key=s')).toBe('https://h.test/v1/metrics (credentials/query hidden)')
    const lines = settingsSummary(
      { ...DEFAULT_SETTINGS, otlpEndpoint: 'http://127.0.0.1:4318/v1/metrics?api_key=zzz', excludedSessionIds: ['sess-1'] },
      { OTEL_EXPORTER_OTLP_HEADERS: 'authorization=Bearer%20hidden-value', THRONE_TOKEN: 'thr_pat_test_x' },
    ).join('\n')
    expect(lines).not.toContain('zzz')
    expect(lines).not.toContain('hidden-value')
    expect(lines).not.toContain('thr_pat_test_x')
    expect(lines).not.toContain('sess-1')
    expect(lines).toContain('Excluded sessions: 1')
  })
})

describe('version', () => {
  it('reads package.json and falls back safely', () => {
    expect(readPackageVersion(join(import.meta.dirname, '..', '..'))).toMatch(/^\d+\.\d+\.\d+/)
    expect(readPackageVersion(tmp)).toBe('0.0.0')
  })
})

describe('OTM_REQUEST_INTERVAL_MS (sync-sec-14)', () => {
  it('treats unset, empty and blank as the default, never as 0', () => {
    for (const raw of [undefined, '', ' ', '\t\n']) {
      expect(parseRequestInterval(raw, true), JSON.stringify(raw)).toEqual({})
      expect(parseRequestInterval(raw, false), JSON.stringify(raw)).toEqual({})
    }
  })
  it('accepts only whole decimal milliseconds', () => {
    for (const raw of ['abc', '-1', '1e3', '0x10', '1.5', 'Infinity', '12 34']) {
      const r = parseRequestInterval(raw, true)
      expect(r.ms, raw).toBeUndefined()
      expect(r.warning, raw).toMatch(/whole number/)
    }
    expect(parseRequestInterval(' 1500 ', false)).toEqual({ ms: 1500 })
  })
  it('honours a value below the default only for a test origin', () => {
    expect(parseRequestInterval('0', true)).toEqual({ ms: 0 })
    expect(parseRequestInterval('250', true)).toEqual({ ms: 250 })
    const real = parseRequestInterval('0', false)
    expect(real.ms).toBeUndefined()
    expect(real.warning).toMatch(/test THRONE_API_BASE/)
    expect(parseRequestInterval(String(DEFAULT_REQUEST_INTERVAL_MS), false)).toEqual({ ms: DEFAULT_REQUEST_INTERVAL_MS })
  })
  it('ignores absurdly large values', () => {
    expect(parseRequestInterval('99999999', true).ms).toBeUndefined()
  })
})

describe('sync outcome', () => {
  it('uses SyncResult.ok when present', () => {
    expect(syncSucceeded({ ok: true, completed: true, errors: [{ code: 'not_found' }] })).toBe(true)
    expect(syncSucceeded({ ok: false, completed: true, errors: [] })).toBe(false)
  })
  it('falls back to completed with no errors when ok is absent', () => {
    expect(syncSucceeded({ completed: true, errors: [] })).toBe(true)
    expect(syncSucceeded({ completed: true, errors: [{ code: 'http_error' }] })).toBe(false)
    expect(syncSucceeded({ completed: false, errors: [] })).toBe(false)
    expect(syncSucceeded({ ok: 'yes', completed: false, errors: [] })).toBe(false)
  })
  it('summarises errors by code only, most frequent first', () => {
    const line = describeSyncErrors([
      { code: 'not_found' },
      { code: 'http_error' },
      { code: 'http_error' },
      { code: 'SE-1234 thr_pat_test_x' },
    ])
    expect(line).toBe('http_error 2, not_found 1, unknown 1')
  })
})

describe('stale UI build detection', () => {
  const repo = join(tmp, 'ui-repo')
  const ui = join(repo, 'dist', 'web')
  const src = join(repo, 'src', 'ui-core')
  const at = (p: string, s: number) => utimesSync(p, s, s)
  it('is stale only when a bundled source is newer than the newest built file', () => {
    mkdirSync(ui, { recursive: true })
    mkdirSync(join(src, 'lib'), { recursive: true })
    writeFileSync(join(ui, 'index.html'), '<!doctype html>')
    writeFileSync(join(src, 'lib', 'a.ts'), 'export {}')
    writeFileSync(join(src, 'lib', 'a.test.ts'), 'export {}')
    at(join(ui, 'index.html'), 2_000_000)
    at(join(src, 'lib', 'a.ts'), 1_000_000)
    at(join(src, 'lib', 'a.test.ts'), 3_000_000) // tests are not bundled
    expect(checkUiBuild(ui, repo).stale).toBe(false)
    expect(uiBuildWarning(ui, repo)).toBeNull()
    at(join(src, 'lib', 'a.ts'), 2_500_000)
    expect(checkUiBuild(ui, repo).stale).toBe(true)
    expect(uiBuildWarning(ui, repo)).toMatch(/npm run build:ui/)
    expect(uiBuildWarning(ui, repo)).not.toContain('\u2014')
  })
  it('never reports stale without sources or without a build', () => {
    expect(checkUiBuild(ui, join(tmp, 'no-such-repo')).stale).toBe(false)
    expect(checkUiBuild(join(tmp, 'no-build'), repo).stale).toBe(false)
  })
})
