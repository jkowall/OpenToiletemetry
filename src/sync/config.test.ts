import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS } from '../contracts/settings.ts'
import {
  EXCLUSIONS_FILE,
  SECURITY_BIN,
  assertSafeDataDir,
  assertAllowedApiBase,
  assertStillSameDataDir,
  openDataDirForWrite,
  refreshSavedExclusions,
  loadSettings,
  loadSettingsWithProblems,
  loadToken,
  resolveApiBase,
  resolveDataDir,
  sanitizeSettings,
  saveSettings,
} from './config.ts'
import { InvalidApiBaseError, InvalidSettingsError, TokenMissingError } from './errors.ts'
import { forgetCredentials } from './redact.ts'
import { loadCurrentSessions, openRawStore } from './store.ts'
import { TEST_TOKEN, TEST_USER, listFiles, makeSession, makeTempDir, removeDir, summaryOf } from './test-support.ts'

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')

const dirs: string[] = []
function tmp(): string {
  const d = makeTempDir()
  dirs.push(d)
  return d
}
afterEach(() => {
  forgetCredentials()
  while (dirs.length) removeDir(dirs.pop()!)
})

describe('resolveDataDir', () => {
  it('uses OTM_DATA_DIR when set and creates nothing', () => {
    const base = tmp()
    const target = join(base, 'nested', 'data')
    expect(resolveDataDir({ OTM_DATA_DIR: target })).toBe(target)
    expect(existsSync(target)).toBe(false)
  })
  it('defaults to ~/.opentoiletemetry', () => {
    expect(resolveDataDir({})).toBe(join(homedir(), '.opentoiletemetry'))
    expect(resolveDataDir({ OTM_DATA_DIR: '  ' })).toBe(join(homedir(), '.opentoiletemetry'))
  })
})

describe('settings', () => {
  it('returns defaults for a missing or unparsable file', () => {
    const d = tmp()
    expect(loadSettings(d)).toEqual(DEFAULT_SETTINGS)
    writeFileSync(join(d, 'settings.json'), '{not json')
    expect(loadSettings(d)).toEqual(DEFAULT_SETTINGS)
    writeFileSync(join(d, 'settings.json'), '[1,2]')
    expect(loadSettings(d)).toEqual(DEFAULT_SETTINGS)
  })

  it('merges valid fields and drops invalid ones', () => {
    const d = tmp()
    writeFileSync(
      join(d, 'settings.json'),
      JSON.stringify({
        timezone: 'America/New_York',
        bodyMassKg: -4,
        posture: 'sideways',
        sleepWindow: { start: '22:30', end: '06:15' },
        unknownKey: 1,
      }),
    )
    const s = loadSettings(d)
    expect(s.timezone).toBe('America/New_York')
    expect(s.bodyMassKg).toBe(DEFAULT_SETTINGS.bodyMassKg)
    expect(s.posture).toBe('auto')
    expect(s.sleepWindow).toEqual({ start: '22:30', end: '06:15' })
    expect(s).not.toHaveProperty('unknownKey')
  })

  it('does not let callers mutate DEFAULT_SETTINGS through the result', () => {
    const s = loadSettings(tmp())
    s.sleepWindow.start = '01:00'
    s.excludedSessionIds.push('x')
    expect(DEFAULT_SETTINGS.sleepWindow.start).toBe('23:00')
    expect(DEFAULT_SETTINGS.excludedSessionIds).toEqual([])
  })

  it('saves a partial file with private permissions and round-trips', () => {
    const d = join(tmp(), 'data')
    const s1 = saveSettings(d, { bodyMassKg: 72, skin: 'blueprint' })
    expect(s1.bodyMassKg).toBe(72)
    const s2 = saveSettings(d, { timezone: 'Europe/Berlin' })
    expect(s2).toEqual({ ...DEFAULT_SETTINGS, bodyMassKg: 72, skin: 'blueprint', timezone: 'Europe/Berlin' })
    expect(loadSettings(d)).toEqual(s2)
    const onDisk = JSON.parse(readFileSync(join(d, 'settings.json'), 'utf8'))
    expect(onDisk).toEqual({ bodyMassKg: 72, skin: 'blueprint', timezone: 'Europe/Berlin' })
    expect(statSync(join(d, 'settings.json')).mode & 0o777).toBe(0o600)
    expect(statSync(d).mode & 0o777).toBe(0o700)
  })

  it('removes a field when the patch sets it to undefined', () => {
    const d = tmp()
    saveSettings(d, { otlpEndpoint: 'http://localhost:4318/v1/metrics' })
    expect(loadSettings(d).otlpEndpoint).toBe('http://localhost:4318/v1/metrics')
    const s = saveSettings(d, { otlpEndpoint: undefined })
    expect(s.otlpEndpoint).toBeUndefined()
  })

  it('rejects an invalid patch value and names the field', () => {
    const d = tmp()
    expect(() => saveSettings(d, { timezone: 'Mars/Olympus' })).toThrow(InvalidSettingsError)
    expect(() => saveSettings(d, { sleepWindow: { start: '25:00', end: '07:00' } })).toThrow(
      /sleepWindow/,
    )
    expect(existsSync(join(d, 'settings.json'))).toBe(false)
  })
})

describe('loadToken', () => {
  const noKeychain = { platform: 'linux' as NodeJS.Platform }

  it('prefers THRONE_TOKEN and trims it', () => {
    let called = false
    const token = loadToken(
      { THRONE_TOKEN: '  ' + TEST_TOKEN + '\n' },
      { platform: 'darwin', execFileSync: () => ((called = true), 'other') },
    )
    expect(token).toBe(TEST_TOKEN)
    expect(called).toBe(false)
  })

  it('reads the macOS Keychain with the exact security arguments', () => {
    const calls: { file: string; args: readonly string[] }[] = []
    const token = loadToken(
      {},
      {
        platform: 'darwin',
        execFileSync: (file, args) => {
          calls.push({ file, args })
          return TEST_TOKEN + '\n'
        },
      },
    )
    expect(token).toBe(TEST_TOKEN)
    expect(calls).toEqual([
      {
        // sync-sec-17: the absolute path, never a PATH lookup.
        file: '/usr/bin/security',
        args: ['find-generic-password', '-s', 'opentoiletemetry', '-a', 'throne-pat', '-w'],
      },
    ])
  })

  it('throws TokenMissingError that explains both ways to provide a token', () => {
    // `security` reports a missing item with exit status 44 (changed with sync-sec-17:
    // the old fake threw an error without a status, which a real lookup never does).
    const failingKeychain = {
      platform: 'darwin' as NodeJS.Platform,
      execFileSync: (): string => {
        throw Object.assign(new Error('The specified item could not be found in the keychain.'), { status: 44 })
      },
    }
    for (const deps of [noKeychain, failingKeychain]) {
      let err: unknown
      try {
        loadToken({}, deps)
      } catch (e) {
        err = e
      }
      expect(err).toBeInstanceOf(TokenMissingError)
      const msg = (err as Error).message
      expect(msg).toContain('THRONE_TOKEN')
      expect(msg).toContain('security add-generic-password -s opentoiletemetry -a throne-pat')
      expect(msg).toContain('Settings > API access')
    }
  })

  it('rejects a token with whitespace inside without echoing it', () => {
    const bad = 'thr_pat_test_abc def'
    try {
      loadToken({ THRONE_TOKEN: bad }, noKeychain)
      expect.unreachable()
    } catch (e) {
      expect(e).toBeInstanceOf(TokenMissingError)
      expect((e as Error).message).not.toContain('thr_pat_test_abc')
    }
  })
})

describe('resolveApiBase', () => {
  it('defaults to the real origin', () => {
    expect(resolveApiBase({})).toBe('https://api.thronescience.com')
  })
  it('allows loopback overrides only', () => {
    expect(resolveApiBase({ THRONE_API_BASE: 'http://127.0.0.1:8787/' })).toBe('http://127.0.0.1:8787')
    expect(resolveApiBase({ THRONE_API_BASE: 'http://localhost:9000' })).toBe('http://localhost:9000')
    expect(resolveApiBase({ THRONE_API_BASE: 'http://[::1]:9000' })).toBe('http://[::1]:9000')
    expect(resolveApiBase({ THRONE_API_BASE: 'https://api.thronescience.com' })).toBe(
      'https://api.thronescience.com',
    )
  })
  it('refuses any other host', () => {
    for (const bad of [
      'https://evil.example.com',
      'http://127.0.0.1.evil.example.com',
      'http://localhost.example.com',
      'https://api.thronescience.com.example.com',
      'http://api.thronescience.com',
      'http://user:pw@localhost:1',
      'ftp://localhost',
      'not a url',
      'http://10.0.0.1',
    ]) {
      expect(() => resolveApiBase({ THRONE_API_BASE: bad }), bad).toThrow(InvalidApiBaseError)
    }
  })
})

// ---------------------------------------------------------------------------
// Review findings
// ---------------------------------------------------------------------------

describe('data directory location (sync-05, sync-sec-13)', () => {
  it('expands a leading tilde to the home directory', () => {
    const home = tmp()
    expect(resolveDataDir({ OTM_DATA_DIR: '~/otm' }, { homedir: home })).toBe(join(home, 'otm'))
    expect(resolveDataDir({ OTM_DATA_DIR: '~/x' })).toBe(join(homedir(), 'x'))
  })

  it('refuses the home directory itself and anything above it (it would be chmodded to 0700)', () => {
    const home = join(tmp(), 'home', 'me')
    mkdirSync(home, { recursive: true })
    for (const value of ['~', '~/', '.', home, dirname(home), '/', '~/..', '~/otm/..']) {
      expect(() => resolveDataDir({ OTM_DATA_DIR: value }, { homedir: home }), value).toThrow(/home directory/)
    }
    expect(resolveDataDir({ OTM_DATA_DIR: '~/otm' }, { homedir: home })).toBe(join(home, 'otm'))
  })

  it('resolves a relative value against the home directory, never the current directory', () => {
    const home = tmp()
    for (const rel of ['rel/dir', './rel/dir', 'rel//dir/']) {
      const out = resolveDataDir({ OTM_DATA_DIR: rel }, { homedir: home })
      expect(out, rel).toBe(join(home, 'rel', 'dir'))
      expect(out.startsWith(process.cwd() + '/'), rel).toBe(false)
    }
    expect(resolveDataDir({ OTM_DATA_DIR: '~user/x' }, { homedir: home })).toBe(join(home, '~user', 'x'))
  })

  it('refuses this repository and anything under it', () => {
    for (const inside of [REPO_ROOT, join(REPO_ROOT, 'data'), join(REPO_ROOT, 'does', 'not', 'exist')]) {
      const err = (() => {
        try {
          resolveDataDir({ OTM_DATA_DIR: inside })
        } catch (e) {
          return e
        }
        return undefined
      })()
      expect(err, inside).toBeInstanceOf(InvalidSettingsError)
      expect((err as Error).message).toContain('OTM_DATA_DIR')
      // Value-free: the message does not repeat the path.
      expect((err as Error).message).not.toContain(REPO_ROOT)
    }
    expect(existsSync(join(REPO_ROOT, 'does'))).toBe(false)
  })

  it('refuses a directory inside any git work tree, also when .git is a file', () => {
    const base = tmp()
    const repo = join(base, 'project')
    mkdirSync(join(repo, '.git'), { recursive: true })
    expect(() => resolveDataDir({ OTM_DATA_DIR: join(repo, 'data', 'deep') })).toThrow(/git work tree/)
    expect(() => resolveDataDir({ OTM_DATA_DIR: repo })).toThrow(InvalidSettingsError)
    const worktree = join(base, 'worktree')
    mkdirSync(worktree)
    writeFileSync(join(worktree, '.git'), 'gitdir: /somewhere/else\n')
    expect(() => resolveDataDir({ OTM_DATA_DIR: join(worktree, 'data') })).toThrow(/git work tree/)
    // A sibling outside the work trees is fine, and nothing was created on the way.
    expect(resolveDataDir({ OTM_DATA_DIR: join(base, 'outside') })).toBe(join(base, 'outside'))
    expect(existsSync(join(base, 'outside'))).toBe(false)
    expect(existsSync(join(repo, 'data'))).toBe(false)
  })

  it('resolves symlinks before deciding, including a symlinked ancestor', () => {
    const base = tmp()
    const repo = join(base, 'project')
    mkdirSync(join(repo, '.git'), { recursive: true })
    mkdirSync(join(repo, 'sub'))
    symlinkSync(join(repo, 'sub'), join(base, 'innocent'))
    symlinkSync(join(repo, 'not-there-yet'), join(base, 'dangling'))
    expect(() => resolveDataDir({ OTM_DATA_DIR: join(base, 'innocent') })).toThrow(/git work tree/)
    expect(() => resolveDataDir({ OTM_DATA_DIR: join(base, 'innocent', 'data') })).toThrow(/git work tree/)
    expect(() => resolveDataDir({ OTM_DATA_DIR: join(base, 'dangling', 'data') })).toThrow(/git work tree/)
    symlinkSync(REPO_ROOT, join(base, 'to-repo'))
    expect(() => resolveDataDir({ OTM_DATA_DIR: join(base, 'to-repo', 'data') })).toThrow(InvalidSettingsError)
  })

  it('refuses the package directory even without a .git (an installed copy)', () => {
    const base = tmp()
    const pkg = join(base, 'node_modules', 'opentoiletemetry')
    mkdirSync(pkg, { recursive: true })
    expect(() => assertSafeDataDir(join(pkg, 'data'), { packageRoot: pkg })).toThrow(/program directory/)
    expect(assertSafeDataDir(join(base, 'data'), { packageRoot: pkg })).toBe(join(base, 'data'))
  })

  it('keeps temp directories and the default location usable', () => {
    const d = tmp()
    expect(resolveDataDir({ OTM_DATA_DIR: d })).toBe(d)
    const home = tmp()
    expect(resolveDataDir({}, { homedir: home })).toBe(join(home, '.opentoiletemetry'))
    expect(resolveDataDir({})).toBe(join(homedir(), '.opentoiletemetry'))
  })

  it('applies the same checks to the default location', () => {
    // A home directory that is itself a git work tree: the default would be committable.
    const home = tmp()
    mkdirSync(join(home, '.git'))
    expect(() => resolveDataDir({}, { homedir: home })).toThrow(/git work tree/)
    expect(() => resolveDataDir({ OTM_DATA_DIR: join(home, 'otm') }, { homedir: home })).toThrow(/git work tree/)
    // The way out that the message names works.
    const outside = tmp()
    expect(resolveDataDir({ OTM_DATA_DIR: outside }, { homedir: home })).toBe(outside)
    // A home directory inside the package itself.
    expect(() => resolveDataDir({}, { homedir: join(REPO_ROOT, 'fake-home') })).toThrow(InvalidSettingsError)
  })
})

describe('settings.json problems (sync-sec-03)', () => {
  const TRAILING_COMMA = '{"timezone":"Europe/Berlin","excludedSessionIds":["guest-1"],}'

  it('an unparsable file is reported, loads as defaults and is never overwritten', () => {
    const d = tmp()
    const path = join(d, 'settings.json')
    for (const corrupt of [TRAILING_COMMA, '{"timezone": "UTC", "bodyMassKg": 7', '[1,2]', '"text"', '']) {
      writeFileSync(path, corrupt)
      expect(loadSettings(d)).toEqual(DEFAULT_SETTINGS)
      const loaded = loadSettingsWithProblems(d)
      expect(loaded.unreadable).toBe(true)
      expect(loaded.settings).toEqual(DEFAULT_SETTINGS)
      expect(loaded.problems).toHaveLength(1)
      expect(loaded.problems[0]).toContain('settings.json')
      // Value-free: nothing from the file is quoted.
      expect(loaded.problems[0]).not.toContain('guest-1')
      expect(() => saveSettings(d, { skin: 'y' })).toThrow(InvalidSettingsError)
      expect(() => saveSettings(d, { skin: 'y' })).toThrow(/will not be overwritten/)
      expect(readFileSync(path, 'utf8')).toBe(corrupt)
    }
  })

  it('a missing file is not a problem', () => {
    expect(loadSettingsWithProblems(tmp())).toEqual({
      settings: DEFAULT_SETTINGS,
      unreadable: false,
      rejected: [],
      problems: [],
      exclusions: 'default',
    })
  })

  it('one bad element does not drop the whole exclusion list', () => {
    const d = tmp()
    writeFileSync(join(d, 'settings.json'), JSON.stringify({ excludedSessionIds: ['a', 1, 'b', null, 'a'] }))
    const loaded = loadSettingsWithProblems(d)
    expect(loaded.settings.excludedSessionIds).toEqual(['a', 'b'])
    expect(loaded.rejected).toEqual(['excludedSessionIds'])
    expect(loaded.problems[0]).toContain('excludedSessionIds')
    expect(loadSettings(d).excludedSessionIds).toEqual(['a', 'b'])
    // Saving something else keeps the valid exclusions on disk.
    saveSettings(d, { skin: 'blueprint' })
    const onDisk = JSON.parse(readFileSync(join(d, 'settings.json'), 'utf8'))
    expect(onDisk).toEqual({ excludedSessionIds: ['a', 'b'], skin: 'blueprint' })
  })

  it('a partly invalid file keeps its valid fields and reports the rest by name', () => {
    const d = tmp()
    writeFileSync(
      join(d, 'settings.json'),
      JSON.stringify({ timezone: 'Europe/Berlin', bodyMassKg: 'heavy', posture: 'sideways' }),
    )
    const loaded = loadSettingsWithProblems(d)
    expect(loaded.unreadable).toBe(false)
    expect(loaded.settings.timezone).toBe('Europe/Berlin')
    expect(loaded.settings.bodyMassKg).toBe(DEFAULT_SETTINGS.bodyMassKg)
    expect(loaded.rejected.sort()).toEqual(['bodyMassKg', 'posture'])
    expect(loaded.problems[0]).not.toContain('heavy')
  })

  it('a save preserves unknown keys and fields it could not validate', () => {
    const d = tmp()
    const path = join(d, 'settings.json')
    writeFileSync(
      path,
      JSON.stringify({
        timezone: 'Europe/Berlin',
        futureSetting: { nested: [1, 2, 3] },
        bodyMassKg: 'heavy',
        excludedSessionIds: ['guest-1'],
      }),
    )
    const effective = saveSettings(d, { skin: 'blueprint' })
    expect(effective).toEqual({
      ...DEFAULT_SETTINGS,
      timezone: 'Europe/Berlin',
      excludedSessionIds: ['guest-1'],
      skin: 'blueprint',
    })
    expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual({
      timezone: 'Europe/Berlin',
      futureSetting: { nested: [1, 2, 3] },
      bodyMassKg: 'heavy',
      excludedSessionIds: ['guest-1'],
      skin: 'blueprint',
    })
    // A patch replaces an invalid field, and undefined removes an unknown one.
    saveSettings(d, { bodyMassKg: 70, ...({ futureSetting: undefined } as object) })
    expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual({
      timezone: 'Europe/Berlin',
      bodyMassKg: 70,
      excludedSessionIds: ['guest-1'],
      skin: 'blueprint',
    })
  })
})

describe('tokens never reach settings.json (sync-03)', () => {
  it('rejects string fields that contain a token, in a patch and in a file', () => {
    const d = tmp()
    expect(() => saveSettings(d, { skin: TEST_TOKEN })).toThrow(/skin/)
    expect(() => saveSettings(d, { skin: 'x ' + TEST_TOKEN + ' y' })).toThrow(InvalidSettingsError)
    expect(() => saveSettings(d, { excludedSessionIds: ['ok', TEST_TOKEN] })).toThrow(/excludedSessionIds/)
    expect(() => saveSettings(d, { otlpEndpoint: 'http://localhost:4318/v1/metrics?k=' + TEST_TOKEN })).toThrow(
      /otlpEndpoint/,
    )
    expect(existsSync(join(d, 'settings.json'))).toBe(false)
    try {
      saveSettings(d, { skin: TEST_TOKEN })
    } catch (e) {
      expect((e as Error).message).not.toContain('thr_pat_')
    }
    const { valid, rejected } = sanitizeSettings({ skin: TEST_TOKEN, excludedSessionIds: ['ok', TEST_TOKEN] })
    expect(valid).toEqual({ excludedSessionIds: ['ok'] })
    expect(rejected.sort()).toEqual(['excludedSessionIds', 'skin'])
  })

  it('a save drops token-bearing values that were already in the file', () => {
    const d = tmp()
    const path = join(d, 'settings.json')
    writeFileSync(
      path,
      JSON.stringify({ skin: TEST_TOKEN, note: { deep: ['Bearer ' + TEST_TOKEN] }, keep: 1, [TEST_TOKEN]: 2 }),
    )
    saveSettings(d, { bodyMassKg: 70 })
    const text = readFileSync(path, 'utf8')
    expect(text).not.toContain('thr_pat_')
    expect(JSON.parse(text)).toEqual({ keep: 1, bodyMassKg: 70 })
  })
})

describe('Keychain lookup (sync-sec-17)', () => {
  it('calls /usr/bin/security by absolute path', () => {
    expect(SECURITY_BIN).toBe('/usr/bin/security')
    let seen = ''
    loadToken({}, { platform: 'darwin', execFileSync: (file) => ((seen = file), TEST_TOKEN) })
    expect(seen).toBe('/usr/bin/security')
  })

  it('tells "the Keychain could not be read" apart from "no token stored", echoing nothing', () => {
    const failures: unknown[] = [
      new Error('User interaction is not allowed. secret-output ' + TEST_TOKEN),
      Object.assign(new Error('Command failed secret-output'), { status: 36 }),
      Object.assign(new Error('spawnSync /usr/bin/security ETIMEDOUT'), { status: null, code: 'ETIMEDOUT' }),
      Object.assign(new Error('spawnSync /usr/bin/security ENOENT'), { code: 'ENOENT' }),
    ]
    for (const failure of failures) {
      let err: unknown
      try {
        loadToken({}, {
          platform: 'darwin',
          execFileSync: () => {
            throw failure
          },
        })
      } catch (e) {
        err = e
      }
      expect(err).toBeInstanceOf(TokenMissingError)
      const msg = (err as Error).message
      expect(msg).toContain('Keychain could not be read')
      expect(msg).toContain('THRONE_TOKEN')
      expect(msg).not.toContain('No Throne API token found')
      expect(msg).not.toContain('secret-output')
      expect(msg).not.toContain('thr_pat_')
    }
  })

  it('exit status 44 (item not found) still gives the "create a token" help', () => {
    expect(() =>
      loadToken({}, {
        platform: 'darwin',
        execFileSync: () => {
          throw Object.assign(new Error('not found'), { status: 44 })
        },
      }),
    ).toThrow(/No Throne API token found/)
  })
})

describe('release-S3: the production base is the bare origin, and no base carries a token', () => {
  it('refuses a path on the Throne origin, without echoing it', () => {
    // Negative control: a token without the test prefix, built at run time with a marker (CONVENTIONS).
    const realShaped = ['thr', 'pat', 'REALSHAPEDABCDEFGHIJKLMNOPQRSTUVWXYZ012345'].join('_')
    for (const bad of [
      'https://api.thronescience.com/sub',
      'https://api.thronescience.com/personal/v1',
      `https://api.thronescience.com/${realShaped}`,
    ]) {
      let err: unknown
      try {
        assertAllowedApiBase(bad)
      } catch (e) {
        err = e
      }
      expect(err, bad).toBeInstanceOf(InvalidApiBaseError)
      expect((err as Error).message).not.toContain('ABCDEFGHIJ')
      expect((err as Error).message).not.toContain('REALSHAPED')
      expect((err as Error).message).not.toContain('/sub')
    }
    expect(assertAllowedApiBase('https://api.thronescience.com')).toBe('https://api.thronescience.com')
    expect(assertAllowedApiBase('https://api.thronescience.com/')).toBe('https://api.thronescience.com')
  })

  it('refuses a token-shaped value in a loopback path too, plain or percent-encoded', () => {
    for (const bad of [
      'http://127.0.0.1:8787/thr_pat_test_ABCDEFGHIJKLMNOPQRSTUV',
      'http://127.0.0.1:8787/thr%5Fpat%5Ftest%5FABCDEFGHIJKLMNOPQRSTUV',
    ]) {
      expect(() => assertAllowedApiBase(bad), bad).toThrow(InvalidApiBaseError)
    }
    expect(assertAllowedApiBase('http://127.0.0.1:8787/mock/')).toBe('http://127.0.0.1:8787/mock')
  })
})

describe('API base scheme (sync-02, sync-sec-15)', () => {
  it('allows plain http only for loopback and requires https for the real origin', () => {
    for (const bad of ['https://127.0.0.1:8787', 'https://localhost:9000', 'https://[::1]:9000', 'http://api.thronescience.com']) {
      expect(() => resolveApiBase({ THRONE_API_BASE: bad }), bad).toThrow(InvalidApiBaseError)
    }
    expect(resolveApiBase({ THRONE_API_BASE: 'http://127.0.0.1:8787' })).toBe('http://127.0.0.1:8787')
    expect(resolveApiBase({ THRONE_API_BASE: 'https://api.thronescience.com/' })).toBe('https://api.thronescience.com')
  })
})

// ---------------------------------------------------------------------------
// Third review (gate2)
// ---------------------------------------------------------------------------

/** A directory that looks like a git checkout, outside this repository. */
function fakeCheckout(): string {
  const checkout = tmp()
  mkdirSync(join(checkout, '.git'))
  return checkout
}

describe('I1: the write gate (gate2-01, gate2-02)', () => {
  it('gate2-02: saveSettings refuses a checkout subdirectory and creates nothing', () => {
    const checkout = fakeCheckout()
    const d = join(checkout, 'data')
    expect(() => saveSettings(d, { skin: 'x' })).toThrow(InvalidSettingsError)
    expect(() => saveSettings(d, { skin: 'x' })).toThrow(/git work tree/)
    expect(existsSync(d)).toBe(false)
    expect(readdirSync(checkout)).toEqual(['.git'])
  })

  it('gate2-02: saveSettings refuses this package and a relative path', () => {
    expect(() => saveSettings(join(REPO_ROOT, '.otm-test-data-never-created'), { skin: 'x' })).toThrow(
      /program directory/,
    )
    expect(existsSync(join(REPO_ROOT, '.otm-test-data-never-created'))).toBe(false)
    expect(() => saveSettings('relative/data', { skin: 'x' })).toThrow(/absolute path/)
  })

  it('gate2-01: a managed subdirectory that is a symbolic link is refused by the check itself', () => {
    for (const managed of ['raw', 'derived', 'context']) {
      const checkout = fakeCheckout()
      mkdirSync(join(checkout, 'x'))
      const root = tmp()
      symlinkSync(join(checkout, 'x'), join(root, managed))
      expect(() => assertSafeDataDir(root), managed).toThrow(InvalidSettingsError)
      expect(() => assertSafeDataDir(root), managed).toThrow(/symbolic link/)
      expect(() => openDataDirForWrite(root), managed).toThrow(/symbolic link/)
      expect(readdirSync(join(checkout, 'x'))).toEqual([])
    }
    // raw/blobs one level down, a link to a harmless place, and a file where a directory belongs.
    const root = tmp()
    const elsewhere = tmp()
    mkdirSync(join(root, 'raw'))
    symlinkSync(elsewhere, join(root, 'raw', 'blobs'))
    expect(() => assertSafeDataDir(root)).toThrow(/symbolic link/)
    const root2 = tmp()
    writeFileSync(join(root2, 'raw'), 'not a directory')
    expect(() => assertSafeDataDir(root2)).toThrow(InvalidSettingsError)
    // Real directories are fine.
    const root3 = tmp()
    mkdirSync(join(root3, 'raw', 'blobs'), { recursive: true })
    mkdirSync(join(root3, 'derived'))
    expect(assertSafeDataDir(root3)).toBe(root3)
  })

  it('gate2-01: a data directory that is itself a link into a checkout is refused on its real path', () => {
    const checkout = fakeCheckout()
    mkdirSync(join(checkout, 'x'))
    const link = join(tmp(), 'data')
    symlinkSync(join(checkout, 'x'), link)
    expect(() => openDataDirForWrite(link)).toThrow(/git work tree/)
    expect(() => saveSettings(link, { skin: 'x' })).toThrow(/git work tree/)
    // A dangling link: the place it WOULD create is checked.
    const dangling = join(tmp(), 'data')
    symlinkSync(join(checkout, 'not-there-yet'), dangling)
    expect(() => openDataDirForWrite(dangling)).toThrow(/git work tree/)
    expect(readdirSync(join(checkout, 'x'))).toEqual([])
    expect(existsSync(join(checkout, 'not-there-yet'))).toBe(false)
  })

  it('returns the REAL path, creates the directory 0700, and a link to a safe place keeps working', () => {
    const target = join(tmp(), 'real-data')
    const link = join(tmp(), 'data')
    symlinkSync(target, link)
    const real = openDataDirForWrite(link)
    expect(real).toBe(realpathSync(target))
    expect(statSync(target).mode & 0o777).toBe(0o700)
    saveSettings(link, { skin: 'through-link' })
    expect(JSON.parse(readFileSync(join(target, 'settings.json'), 'utf8'))).toEqual({ skin: 'through-link' })
    expect(loadSettings(link).skin).toBe('through-link')
  })

  it('retargeting after the gate is noticed before the next write', () => {
    const checkout = fakeCheckout()
    mkdirSync(join(checkout, 'x'))
    const base = tmp()
    const target = join(base, 'real-data')
    const link = join(base, 'data')
    symlinkSync(target, link)
    const real = openDataDirForWrite(link)
    expect(() => assertStillSameDataDir(link, real)).not.toThrow()
    rmSync(link)
    symlinkSync(join(checkout, 'x'), link)
    expect(() => assertStillSameDataDir(link, real)).toThrow(/different place/)
    // A managed subdirectory swapped for a link is noticed too.
    const d = tmp()
    const realD = openDataDirForWrite(d)
    mkdirSync(join(d, 'raw'))
    expect(() => assertStillSameDataDir(d, realD)).not.toThrow()
    renameSync(join(d, 'raw'), join(d, 'raw.moved'))
    symlinkSync(join(checkout, 'x'), join(d, 'raw'))
    expect(() => assertStillSameDataDir(d, realD)).toThrow(/symbolic link/)
  })

  it('a symbolic link at settings.json is replaced, not followed', () => {
    const d = tmp()
    const outside = join(tmp(), 'outside.json')
    writeFileSync(outside, '{"skin":"outside"}')
    symlinkSync(outside, join(d, 'settings.json'))
    saveSettings(d, { timezone: 'Europe/Berlin' })
    expect(readFileSync(outside, 'utf8')).toBe('{"skin":"outside"}')
    expect(loadSettings(d)).toMatchObject({ skin: 'outside', timezone: 'Europe/Berlin' })
  })
})

describe('gate2-06: a credential never becomes a setting', () => {
  const opaque = 'OpaqueTok123'

  it('an opaque THRONE_TOKEN is refused as a setting once any command saw the environment', () => {
    const d = tmp()
    // Nothing registered yet: an arbitrary string is a legal skin id.
    expect(sanitizeSettings({ skin: opaque }).rejected).toEqual([])
    resolveDataDir({ OTM_DATA_DIR: d, THRONE_TOKEN: opaque })
    expect(() => saveSettings(d, { skin: opaque })).toThrow(InvalidSettingsError)
    expect(() => saveSettings(d, { skin: 'x-' + opaque + '-y' })).toThrow(/skin/)
    expect(() => saveSettings(d, { excludedSessionIds: [opaque] })).toThrow(/excludedSessionIds/)
    expect(() => saveSettings(d, { otlpEndpoint: 'http://localhost:4318/v1/metrics?k=' + opaque })).toThrow(
      /otlpEndpoint/,
    )
    expect(existsSync(join(d, 'settings.json'))).toBe(false)
  })

  it('the environment can also be passed to the settings functions directly', () => {
    const d = tmp()
    expect(() => saveSettings(d, { skin: opaque }, { env: { THRONE_TOKEN: opaque } })).toThrow(/skin/)
    expect(existsSync(join(d, 'settings.json'))).toBe(false)
  })

  it('a value already in the file is not loaded, and a save drops it', () => {
    const d = tmp()
    writeFileSync(join(d, 'settings.json'), JSON.stringify({ skin: opaque, future: { note: opaque }, timezone: 'Europe/Berlin' }))
    const loaded = loadSettingsWithProblems(d, { env: { THRONE_TOKEN: opaque } })
    expect(loaded.settings.skin).toBe(DEFAULT_SETTINGS.skin)
    expect(loaded.rejected).toEqual(['skin'])
    expect(JSON.stringify(loaded)).not.toContain(opaque)
    saveSettings(d, { bodyMassKg: 70 })
    expect(readFileSync(join(d, 'settings.json'), 'utf8')).not.toContain(opaque)
    expect(loadSettings(d)).toMatchObject({ timezone: 'Europe/Berlin', bodyMassKg: 70 })
  })

  it('loadToken refuses a token too short to be scrubbed, and registers the one it returns', () => {
    for (const short of ['a', 'abc1234']) {
      expect(() => loadToken({ THRONE_TOKEN: short }, { platform: 'linux' }), short).toThrow(TokenMissingError)
      expect(() => loadToken({ THRONE_TOKEN: short }, { platform: 'linux' }), short).toThrow(/too short/)
    }
    const fromKeychain = 'KeychainOpaque42'
    expect(sanitizeSettings({ skin: fromKeychain }).rejected).toEqual([])
    expect(loadToken({}, { platform: 'darwin', execFileSync: () => fromKeychain + '\n' })).toBe(fromKeychain)
    expect(sanitizeSettings({ skin: fromKeychain }).rejected).toEqual(['skin'])
  })
})

describe('I6: exclusions fail closed (gate2-09)', () => {
  function seedStore(d: string): void {
    const store = openRawStore(d)
    store.acquireLock()
    store.setUserId(TEST_USER)
    for (const n of [1, 2, 3]) {
      const s = makeSession(n)
      store.putVersion(s.id, summaryOf(s), JSON.stringify(s))
    }
    store.commit()
    store.releaseLock()
  }
  /** What derive would be given: current sessions minus the effective exclusions. */
  function deriveInput(d: string): string[] {
    const excluded = new Set(loadSettings(d).excludedSessionIds)
    return loadCurrentSessions(d)
      .sessions.map((s) => s.id)
      .filter((id) => !excluded.has(id))
  }

  it('every save writes the exclusion list next to settings.json, before it', () => {
    const d = tmp()
    saveSettings(d, { skin: 'x' })
    expect(JSON.parse(readFileSync(join(d, EXCLUSIONS_FILE), 'utf8'))).toEqual({ schemaVersion: 1, excludedSessionIds: [] })
    saveSettings(d, { excludedSessionIds: ['sess-0002'] })
    expect(JSON.parse(readFileSync(join(d, EXCLUSIONS_FILE), 'utf8')).excludedSessionIds).toEqual(['sess-0002'])
    expect(statSync(join(d, EXCLUSIONS_FILE)).mode & 0o777).toBe(0o600)
    expect(listFiles(d).filter((f) => f.endsWith('.tmp'))).toEqual([])
  })

  it('gate2-09: a corrupt settings.json keeps the excluded sessions out of derive', () => {
    const d = tmp()
    seedStore(d)
    saveSettings(d, { excludedSessionIds: ['sess-0002'], timezone: 'Europe/Berlin' })
    expect(deriveInput(d)).toEqual(['sess-0001', 'sess-0003'])
    for (const corrupt of ['{ not json', '', '[1,2]', 'null', '{"excludedSessionIds":["sess-0002"]', 'x'.repeat(1024 * 1024 + 1)]) {
      writeFileSync(join(d, 'settings.json'), corrupt)
      const loaded = loadSettingsWithProblems(d)
      expect(loaded.unreadable).toBe(true)
      expect(loaded.exclusions).toBe('recovered')
      expect(loaded.settings.excludedSessionIds).toEqual(['sess-0002'])
      expect(loaded.settings.timezone).toBe(DEFAULT_SETTINGS.timezone)
      expect(loaded.problems.join(' ')).toMatch(/1 session excluded at the last successful save stay excluded/)
      expect(loaded.problems.join(' ')).not.toContain('sess-0002')
      expect(deriveInput(d)).toEqual(['sess-0001', 'sess-0003'])
    }
  })

  it('gate2-09: following the advice "remove it" does not bring the guests back either', () => {
    const d = tmp()
    seedStore(d)
    saveSettings(d, { excludedSessionIds: ['sess-0002', 'sess-0003'] })
    rmSync(join(d, 'settings.json'))
    const loaded = loadSettingsWithProblems(d)
    expect(loaded).toMatchObject({ unreadable: false, exclusions: 'recovered' })
    expect(loaded.problems.join(' ')).toMatch(/is missing, but the 2 sessions excluded/)
    expect(deriveInput(d)).toEqual(['sess-0001'])
    // The next save of anything writes the list back into settings.json.
    saveSettings(d, { skin: 'x' })
    expect(JSON.parse(readFileSync(join(d, 'settings.json'), 'utf8'))).toEqual({
      excludedSessionIds: ['sess-0002', 'sess-0003'],
      skin: 'x',
    })
    expect(loadSettingsWithProblems(d)).toMatchObject({ exclusions: 'file', problems: [] })
  })

  it('an exclusion field that is not a list is treated like an unreadable file, not like "none"', () => {
    const d = tmp()
    seedStore(d)
    saveSettings(d, { excludedSessionIds: ['sess-0001'] })
    writeFileSync(join(d, 'settings.json'), JSON.stringify({ excludedSessionIds: 'sess-0001', skin: 'kept' }))
    const loaded = loadSettingsWithProblems(d)
    expect(loaded).toMatchObject({ unreadable: false, exclusions: 'recovered', rejected: ['excludedSessionIds'] })
    expect(loaded.settings).toMatchObject({ skin: 'kept', excludedSessionIds: ['sess-0001'] })
    expect(deriveInput(d)).toEqual(['sess-0002', 'sess-0003'])
    // A save of something else repairs the field from the saved list.
    saveSettings(d, { timezone: 'Europe/Berlin' })
    expect(JSON.parse(readFileSync(join(d, 'settings.json'), 'utf8')).excludedSessionIds).toEqual(['sess-0001'])
  })

  it('no saved list and no readable settings: the list is UNKNOWN and no session reaches derive', () => {
    const d = tmp()
    seedStore(d)
    // Written by hand, never saved through this program, then broken.
    writeFileSync(join(d, 'settings.json'), '{"excludedSessionIds":["sess-0002"]')
    const loaded = loadSettingsWithProblems(d)
    expect(loaded).toMatchObject({ unreadable: true, exclusions: 'unknown' })
    expect(loaded.settings.excludedSessionIds).toEqual([])
    expect(loaded.problems.join(' ')).toMatch(/cannot be recovered/)
    const current = loadCurrentSessions(d)
    expect(current.sessions).toEqual([])
    expect(current.problems).toHaveLength(1)
    expect(current.problems[0]).toMatch(/list of excluded sessions is unknown/)
    expect(deriveInput(d)).toEqual([])
    // A caller that does not feed derive can still read the store.
    expect(loadCurrentSessions(d, { ignoreUnknownExclusions: true }).sessions).toHaveLength(3)
    // Repair 1: fix the file.
    writeFileSync(join(d, 'settings.json'), '{"excludedSessionIds":["sess-0002"]}')
    expect(deriveInput(d)).toEqual(['sess-0001', 'sess-0003'])
    // Repair 2: remove it, which states that nothing is excluded.
    writeFileSync(join(d, 'settings.json'), '{{{')
    expect(deriveInput(d)).toEqual([])
    rmSync(join(d, 'settings.json'))
    expect(loadSettingsWithProblems(d)).toMatchObject({ exclusions: 'default', problems: [] })
    expect(deriveInput(d)).toEqual(['sess-0001', 'sess-0002', 'sess-0003'])
  })

  it('a damaged saved list never counts as "nothing excluded"', () => {
    const d = tmp()
    seedStore(d)
    saveSettings(d, { excludedSessionIds: ['sess-0002'] })
    writeFileSync(join(d, EXCLUSIONS_FILE), '{broken')
    // settings.json is fine: it is the authority and the damaged copy does not matter.
    expect(loadSettingsWithProblems(d)).toMatchObject({ exclusions: 'file', problems: [] })
    expect(deriveInput(d)).toEqual(['sess-0001', 'sess-0003'])
    // Both gone bad: unknown.
    rmSync(join(d, 'settings.json'))
    expect(loadSettingsWithProblems(d).exclusions).toBe('unknown')
    expect(deriveInput(d)).toEqual([])
    // A save that does not state the list is refused rather than turning unknown into empty.
    expect(() => saveSettings(d, { skin: 'x' })).toThrow(/list of excluded sessions is unknown/)
    expect(existsSync(join(d, 'settings.json'))).toBe(false)
    // Stating the list is an explicit decision and is accepted.
    saveSettings(d, { excludedSessionIds: ['sess-0003'] })
    expect(deriveInput(d)).toEqual(['sess-0001', 'sess-0002'])
  })

  it('sync (the lock holder) brings the saved list up to date with a hand-edited settings.json', () => {
    const d = tmp()
    seedStore(d)
    writeFileSync(join(d, 'settings.json'), JSON.stringify({ excludedSessionIds: ['sess-0003', 'sess-0003', 7] }))
    expect(existsSync(join(d, EXCLUSIONS_FILE))).toBe(false)
    const store = openRawStore(d)
    store.acquireLock()
    store.releaseLock()
    expect(JSON.parse(readFileSync(join(d, EXCLUSIONS_FILE), 'utf8')).excludedSessionIds).toEqual(['sess-0003'])
    writeFileSync(join(d, 'settings.json'), 'broken by a later hand edit')
    expect(deriveInput(d)).toEqual(['sess-0001', 'sess-0002'])
    // An unreadable or missing settings.json never overwrites the saved list.
    refreshSavedExclusions(d)
    rmSync(join(d, 'settings.json'))
    refreshSavedExclusions(d)
    expect(JSON.parse(readFileSync(join(d, EXCLUSIONS_FILE), 'utf8')).excludedSessionIds).toEqual(['sess-0003'])
  })
})

describe('I9: saveSettings never writes a file loadSettings refuses (gate2-17)', () => {
  it('gate2-17: a compact file near the limit stays loadable after an unrelated save', () => {
    const d = tmp()
    const ids = Array.from({ length: 28_000 }, (_, i) => 'sess-' + String(i).padStart(27, '0'))
    writeFileSync(join(d, 'settings.json'), JSON.stringify({ excludedSessionIds: ids }))
    expect(statSync(join(d, 'settings.json')).size).toBeLessThan(1024 * 1024)
    // Indented, this list is larger than the limit.
    expect(Buffer.byteLength(JSON.stringify({ excludedSessionIds: ids }, null, 2))).toBeGreaterThan(1024 * 1024)
    saveSettings(d, { skin: 'unrelated' })
    expect(statSync(join(d, 'settings.json')).size).toBeLessThanOrEqual(1024 * 1024)
    const loaded = loadSettingsWithProblems(d)
    expect(loaded).toMatchObject({ unreadable: false, exclusions: 'file', problems: [] })
    expect(loaded.settings.excludedSessionIds).toHaveLength(28_000)
    expect(loaded.settings.skin).toBe('unrelated')
    // And it can be saved again.
    expect(() => saveSettings(d, { skin: 'again' })).not.toThrow()
  })

  it('a result that cannot fit even compactly is refused, and the readable file is untouched', () => {
    const d = tmp()
    saveSettings(d, { excludedSessionIds: ['sess-0001'], skin: 'before' })
    const before = readFileSync(join(d, 'settings.json'), 'utf8')
    const sidecar = readFileSync(join(d, EXCLUSIONS_FILE), 'utf8')
    const tooMany = Array.from({ length: 40_000 }, (_, i) => 'sess-' + String(i).padStart(24, '0'))
    expect(() => saveSettings(d, { excludedSessionIds: tooMany })).toThrow(/larger than the 1 MiB limit/)
    expect(readFileSync(join(d, 'settings.json'), 'utf8')).toBe(before)
    expect(readFileSync(join(d, EXCLUSIONS_FILE), 'utf8')).toBe(sidecar)
    expect(loadSettings(d)).toMatchObject({ skin: 'before', excludedSessionIds: ['sess-0001'] })
  })
})

describe('fix3-07: a hand-edited otlpEndpoint is held to the CLI rule', () => {
  it('sanitizeSettings rejects userinfo, a query string or a fragment', () => {
    for (const bad of [
      'http://user:pw@localhost:4318/v1/metrics',
      'http://user@localhost:4318/v1/metrics',
      'http://localhost:4318/v1/metrics?api_key=abc',
      'http://localhost:4318/v1/metrics?',
      'http://localhost:4318/v1/metrics#frag',
      'http://localhost:4318/v1/metrics#',
    ]) {
      expect(sanitizeSettings({ otlpEndpoint: bad }), bad).toEqual({ valid: {}, rejected: ['otlpEndpoint'] })
    }
    expect(sanitizeSettings({ otlpEndpoint: 'https://collector.example:4318/v1/metrics' }).rejected).toEqual([])
  })

  it('loadSettingsWithProblems names the field and drops the value', () => {
    const d = tmp()
    writeFileSync(join(d, 'settings.json'), JSON.stringify({ otlpEndpoint: 'http://u:p@localhost:4318/v1/metrics' }))
    const r = loadSettingsWithProblems(d)
    expect(r.settings.otlpEndpoint).toBeUndefined()
    expect(r.rejected).toEqual(['otlpEndpoint'])
    expect(r.problems.join(' ')).toMatch(/otlpEndpoint/)
    expect(r.problems.join(' ')).not.toContain('u:p')
  })
})

describe('fix3-06: a reader never reports a save in progress as a missing settings.json', () => {
  it('waits for settings.lock and reads again when the sidecar is there but settings.json is not yet', async () => {
    const { spawn } = await import('node:child_process')
    const d = tmp()
    // The state between the two writes of a first save, with the saver holding the lock.
    writeFileSync(join(d, EXCLUSIONS_FILE), JSON.stringify({ schemaVersion: 1, excludedSessionIds: ['sess-a'] }) + '\n')
    const script =
      'const fs=require("node:fs");const p=require("node:path");const d=process.argv[1];' +
      'fs.writeFileSync(p.join(d,"settings.lock"),process.pid+" child\\n");' +
      'process.stdout.write("held\\n");' +
      'setTimeout(()=>{fs.writeFileSync(p.join(d,"settings.json"),JSON.stringify({excludedSessionIds:["sess-a"]}));' +
      'fs.unlinkSync(p.join(d,"settings.lock"));process.exit(0)},300)'
    const child = spawn(process.execPath, ['-e', script, d], { stdio: ['ignore', 'pipe', 'inherit'] })
    await new Promise<void>((ok) => child.stdout.once('data', () => ok()))
    const r = loadSettingsWithProblems(d)
    expect(r.problems).toEqual([])
    expect(r.exclusions).toBe('file')
    expect(r.settings.excludedSessionIds).toEqual(['sess-a'])
    await new Promise((ok) => child.on('close', ok))
  })

  it('saveSettings and refreshSavedExclusions take settings.lock (a live holder makes them wait)', async () => {
    const { spawn } = await import('node:child_process')
    const d = tmp()
    saveSettings(d, { excludedSessionIds: ['sess-a'] })
    const script =
      'const fs=require("node:fs");const p=require("node:path");const d=process.argv[1];' +
      'fs.writeFileSync(p.join(d,"settings.lock"),process.pid+" child\\n");process.stdout.write("held\\n");' +
      'setTimeout(()=>{fs.writeFileSync(p.join(d,"settings.json"),JSON.stringify({excludedSessionIds:["sess-a","sess-b"]}));' +
      'fs.unlinkSync(p.join(d,"settings.lock"));process.exit(0)},300)'
    const child = spawn(process.execPath, ['-e', script, d], { stdio: ['ignore', 'pipe', 'inherit'] })
    await new Promise<void>((ok) => child.stdout.once('data', () => ok()))
    // Runs only after the holder's write: the refresh sees sess-b, not the older file.
    refreshSavedExclusions(d)
    expect(JSON.parse(readFileSync(join(d, EXCLUSIONS_FILE), 'utf8')).excludedSessionIds).toEqual(['sess-a', 'sess-b'])
    await new Promise((ok) => child.on('close', ok))
  })
})
