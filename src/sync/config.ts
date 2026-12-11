/**
 * Local configuration: data directory, settings.json, the API token and the API base.
 *
 * THE WRITE GATE (invariant I1 in store.ts). openDataDirForWrite is the one way this
 * module starts writing below a data directory: it runs assertSafeDataDir, creates the
 * directory, resolves it to its REAL path, runs assertSafeDataDir again on that real path,
 * and returns it. Callers write only below the returned path. runSync and openRawStore
 * (through the store) and saveSettings all go through it, so no caller can skip the check
 * by handing in a path of its own.
 *
 * EXCLUSIONS FAIL CLOSED (invariant I6). Every successful save also writes the list of
 * excluded sessions to settings.exclusions.json. When settings.json cannot give the list
 * (missing, unreadable, or the field is not a list), the saved list is used instead and a
 * problem line says so. When there is no saved list either, the list is UNKNOWN and
 * loadCurrentSessions hands no session to derive until settings.json is repaired.
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  API_BASE_ENV,
  DATA_DIR_ENV,
  DEFAULT_DATA_DIR_NAME,
  DEFAULT_SETTINGS,
  KEYCHAIN_ACCOUNT,
  KEYCHAIN_SERVICE,
  TOKEN_ENV,
} from '../contracts/settings.ts'
import type { Settings } from '../contracts/settings.ts'
import { THRONE_API_ORIGIN } from '../contracts/throne.ts'
import { InvalidApiBaseError, InvalidSettingsError, TokenMissingError } from './errors.ts'
import { ensurePrivateDir, writeFileAtomic } from './fs-util.ts'
import { inspectJson } from './json-guard.ts'
import { MIN_CREDENTIAL_LENGTH, containsCredential, registerCredential } from './redact.ts'
import { waitForSettingsLockRelease, withSettingsLock } from './settings-lock.ts'

export type Env = Record<string, string | undefined>

export const SETTINGS_FILE = 'settings.json'
/** The last successfully saved list of excluded sessions (see EXCLUSIONS FAIL CLOSED above). */
export const EXCLUSIONS_FILE = 'settings.exclusions.json'

/**
 * Register THRONE_TOKEN from an environment as a literal credential (in memory only), so
 * it is scrubbed from messages and refused by every settings and storage sink even in a
 * command that never loads the token. Called by every function here that is handed an
 * environment; costs nothing and never consults the Keychain.
 */
function noteEnvCredential(env: Env): void {
  registerCredential(env[TOKEN_ENV])
}

// ---------------------------------------------------------------------------
// Data directory
// ---------------------------------------------------------------------------

/** Test seams for the data directory checks. Production callers pass nothing. */
export interface DataDirDeps {
  /** home directory used for "~" and for relative values; default os.homedir() */
  homedir?: string
  /** root of this package (the directory holding its package.json); default: found from this module */
  packageRoot?: string | null
}

function errnoOf(err: unknown): string | undefined {
  const code = (err as NodeJS.ErrnoException | null)?.code
  return typeof code === 'string' ? code : undefined
}

/**
 * The real path of `path`, resolving symlinks in every component that exists. The part
 * that does not exist yet is appended unchanged. A dangling symlink is followed by hand.
 */
function realpathOfExisting(path: string): string {
  let cur = path
  const tail: string[] = []
  for (let hops = 0; hops < 256; hops++) {
    try {
      return join(fs.realpathSync(cur), ...tail)
    } catch (err) {
      const code = errnoOf(err)
      if (code !== 'ENOENT' && code !== 'ENOTDIR') throw err
    }
    let target: string | null = null
    try {
      if (fs.lstatSync(cur).isSymbolicLink()) target = resolve(dirname(cur), fs.readlinkSync(cur))
    } catch {
      target = null
    }
    if (target !== null) {
      cur = target
      continue
    }
    const parent = dirname(cur)
    if (parent === cur) break
    tail.unshift(basename(cur))
    cur = parent
  }
  return path
}

let cachedPackageRoot: string | null | undefined

/** The directory that holds this package's package.json, or null when it cannot be found. */
function ownPackageRoot(): string | null {
  if (cachedPackageRoot !== undefined) return cachedPackageRoot
  cachedPackageRoot = null
  try {
    let cur = dirname(fileURLToPath(import.meta.url))
    for (;;) {
      if (fs.existsSync(join(cur, 'package.json'))) {
        cachedPackageRoot = fs.realpathSync(cur)
        break
      }
      const parent = dirname(cur)
      if (parent === cur) break
      cur = parent
    }
  } catch {
    cachedPackageRoot = null
  }
  return cachedPackageRoot
}

function pathExists(path: string): boolean {
  try {
    fs.lstatSync(path)
    return true
  } catch {
    return false
  }
}

/** Directories this program creates and fills below the data directory. */
const MANAGED_SUBDIRS: readonly string[] = ['raw', join('raw', 'blobs'), 'derived', 'context']

/**
 * A managed subdirectory that already exists must be a real directory. A symbolic link
 * there would send every file written below it somewhere else (into a checkout, for
 * example) although the data directory itself passed every check.
 */
function assertManagedTree(realRoot: string): void {
  for (const rel of MANAGED_SUBDIRS) {
    let st: fs.Stats
    try {
      st = fs.lstatSync(join(realRoot, rel))
    } catch (err) {
      const code = errnoOf(err)
      if (code === 'ENOENT' || code === 'ENOTDIR') continue
      throw new InvalidSettingsError('The data directory could not be inspected. Nothing was written.')
    }
    if (st.isSymbolicLink() || !st.isDirectory()) {
      throw new InvalidSettingsError(
        'The "' + rel + '" directory inside the data directory is a symbolic link or not a directory, ' +
          'so files written there could land outside the data directory. Nothing was written. ' +
          'Replace it with a real directory, or set ' + DATA_DIR_ENV + ' to another directory.',
      )
    }
  }
}

/**
 * Refuse a data directory that would put personal data where it can be committed or
 * published: inside this package's own directory tree, or inside any git work tree.
 * Symlinks are resolved first, then every ancestor is checked for `.git` and compared
 * with the package root. The directories this program manages below it (raw, raw/blobs,
 * derived, context) must not be symbolic links when they exist. Creates nothing. Returns
 * `dir`.
 *
 * Not detectable: a directory that some repository elsewhere names as its work tree
 * (core.worktree or GIT_WORK_TREE). It carries no marker of its own.
 *
 * Throws InvalidSettingsError with a value-free message.
 */
export function assertSafeDataDir(
  dir: string,
  opts: { packageRoot?: string | null; homedir?: string } = {},
): string {
  if (!isAbsolute(dir)) {
    throw new InvalidSettingsError('The data directory must be an absolute path.')
  }
  const real = realpathOfExisting(resolve(dir))
  // The data directory is made private (0700) and filled with our own files, so it has
  // to be a dedicated directory: never the home directory itself or anything above it.
  const home = realpathOfExisting(resolve(opts.homedir ?? homedir()))
  if (real === home || home.startsWith(real.endsWith(sep) ? real : real + sep)) {
    throw new InvalidSettingsError(
      'The data directory resolves to the home directory itself or a directory above it. Set ' +
        DATA_DIR_ENV + ' to a dedicated directory, for example ~/' + DEFAULT_DATA_DIR_NAME + '.',
    )
  }
  const pkgOpt = opts.packageRoot === undefined ? ownPackageRoot() : opts.packageRoot
  const pkg = pkgOpt === null ? null : realpathOfExisting(resolve(pkgOpt))
  let cur = real
  for (;;) {
    if (pkg !== null && cur === pkg) {
      throw new InvalidSettingsError(
        'The data directory is inside the opentoiletemetry program directory. Personal data is ' +
          'never stored there. Set ' + DATA_DIR_ENV + ' to a directory outside it.',
      )
    }
    if (pathExists(join(cur, '.git'))) {
      throw new InvalidSettingsError(
        'The data directory is inside a git work tree, where personal data could be committed ' +
          'by accident. Set ' + DATA_DIR_ENV + ' to a directory outside any repository.',
      )
    }
    const parent = dirname(cur)
    if (parent === cur) break
    cur = parent
  }
  assertManagedTree(real)
  return dir
}

/**
 * THE WRITE GATE (invariant I1). Check `dataDir`, create it (0700), resolve it to its real
 * path, check that real path again, and return it. Everything this module writes goes
 * below the returned path, so a symbolic link in `dataDir` or above it is resolved once,
 * after the directory exists, and the answer that was checked is the place that is
 * written. Throws InvalidSettingsError (unsafe location) or RawStoreError (the directory
 * could not be created as a real directory).
 */
export function openDataDirForWrite(dataDir: string, deps: DataDirDeps = {}): string {
  const opts = { packageRoot: deps.packageRoot, homedir: deps.homedir }
  assertSafeDataDir(dataDir, opts)
  ensurePrivateDir(realpathOfExisting(resolve(dataDir)))
  const real = fs.realpathSync(resolve(dataDir))
  assertSafeDataDir(real, opts)
  return real
}

/**
 * The cheap re-check for a writer that already went through the gate: `dataDir` still
 * resolves to `realRoot`, and nothing managed below it became a symbolic link. Throws
 * InvalidSettingsError otherwise.
 */
export function assertStillSameDataDir(dataDir: string, realRoot: string): void {
  let now: string
  try {
    now = fs.realpathSync(resolve(dataDir))
  } catch {
    now = ''
  }
  if (now !== realRoot) {
    throw new InvalidSettingsError(
      'The data directory now resolves to a different place than when this run started. ' +
        'Nothing more was written; run the command again.',
    )
  }
  assertManagedTree(realRoot)
}

/**
 * OTM_DATA_DIR if set, else ~/.opentoiletemetry. Creates nothing.
 *
 * The override may start with "~" (the home directory) and a relative value is resolved
 * against the home directory, never the current directory, so the result is always
 * absolute and never depends on where the command was started. A directory inside a git
 * work tree or inside this package's own tree is refused with InvalidSettingsError
 * (symlinks are resolved first), and so is the home directory itself or anything above
 * it. The same checks apply to the default location: when the home directory is itself a
 * git work tree, OTM_DATA_DIR has to name a directory outside it.
 */
export function resolveDataDir(env: Env = process.env, deps: DataDirDeps = {}): string {
  noteEnvCredential(env)
  const home = deps.homedir ?? homedir()
  const packageRoot = deps.packageRoot
  const override = env[DATA_DIR_ENV]?.trim()
  if (!override) {
    return assertSafeDataDir(join(home, DEFAULT_DATA_DIR_NAME), { packageRoot, homedir: home })
  }
  let expanded = override
  if (override === '~') expanded = home
  else if (override.startsWith('~/') || override.startsWith('~\\')) expanded = join(home, override.slice(2))
  const absolute = isAbsolute(expanded) ? resolve(expanded) : resolve(home, expanded)
  if (!isAbsolute(absolute)) {
    throw new InvalidSettingsError(DATA_DIR_ENV + ' could not be resolved to an absolute path.')
  }
  return assertSafeDataDir(absolute, { packageRoot, homedir: home })
}

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

const HHMM_RE = /^([01]\d|2[0-3]):[0-5]\d$/
/** settings.json is a handful of fields; anything this large is not a settings file. */
const MAX_SETTINGS_BYTES = 1024 * 1024

const KNOWN_SETTINGS_KEYS: ReadonlySet<string> = new Set<keyof Settings>([
  'timezone',
  'bodyMassKg',
  'posture',
  'dropHeightCm',
  'sleepWindow',
  'skin',
  'excludedSessionIds',
  'otlpEndpoint',
])

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

function isValidTimezone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz })
    return true
  } catch {
    return false
  }
}

function isPositiveFinite(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v > 0
}

function isHttpUrl(v: unknown): v is string {
  if (typeof v !== 'string') return false
  try {
    const u = new URL(v)
    return u.protocol === 'http:' || u.protocol === 'https:'
  } catch {
    return false
  }
}

/**
 * An OTLP endpoint as the CLI accepts it: an http(s) URL with no userinfo, query string or
 * fragment. Those parts are credentials in a URL (user:pass@, ?api_key=...), so a
 * hand-edited settings.json is held to the same rule as "settings otlpEndpoint".
 */
function isPlainEndpoint(v: unknown): v is string {
  if (!isHttpUrl(v)) return false
  const u = new URL(v)
  return !u.username && !u.password && !u.search && !u.hash && !v.includes('?') && !v.includes('#')
}

/**
 * A string setting must never carry an API token (settings.json is a plain file): neither
 * something shaped like one, nor a literal credential this process knows (THRONE_TOKEN,
 * whatever it looks like).
 */
function isCleanString(v: unknown): v is string {
  return typeof v === 'string' && !containsCredential(v)
}

/**
 * Keep only the fields of `raw` that are valid Settings values. Returns the valid partial
 * and a list of field names that were rejected (names only, never values).
 *
 * A string that contains something shaped like an API token, or a credential this process
 * knows, is rejected. For
 * `excludedSessionIds` the valid elements are kept even when others are not: the field
 * is then present in `valid` (without the bad elements) AND named in `rejected`.
 */
export function sanitizeSettings(raw: unknown): { valid: Partial<Settings>; rejected: string[] } {
  const valid: Partial<Settings> = {}
  const rejected: string[] = []
  if (!isRecord(raw)) return { valid, rejected: raw === undefined ? [] : ['(root)'] }

  const check = (key: keyof Settings, ok: boolean): boolean => {
    if (!(key in raw) || raw[key] === undefined) return false
    if (!ok) rejected.push(key)
    return ok
  }

  if (check('timezone', isCleanString(raw.timezone) && isValidTimezone(raw.timezone))) {
    valid.timezone = raw.timezone as string
  }
  if (check('bodyMassKg', isPositiveFinite(raw.bodyMassKg))) valid.bodyMassKg = raw.bodyMassKg as number
  if (
    check(
      'posture',
      raw.posture === 'auto' || raw.posture === 'standing' || raw.posture === 'seated',
    )
  ) {
    valid.posture = raw.posture as Settings['posture']
  }
  if (check('dropHeightCm', isPositiveFinite(raw.dropHeightCm))) {
    valid.dropHeightCm = raw.dropHeightCm as number
  }
  const sw = raw.sleepWindow
  if (
    check(
      'sleepWindow',
      isRecord(sw) &&
        typeof sw.start === 'string' &&
        HHMM_RE.test(sw.start) &&
        typeof sw.end === 'string' &&
        HHMM_RE.test(sw.end),
    )
  ) {
    const w = sw as { start: string; end: string }
    valid.sleepWindow = { start: w.start, end: w.end }
  }
  if (check('skin', isCleanString(raw.skin) && raw.skin.trim() !== '')) {
    valid.skin = raw.skin as string
  }
  if ('excludedSessionIds' in raw && raw.excludedSessionIds !== undefined) {
    const list = raw.excludedSessionIds
    if (Array.isArray(list)) {
      const good = (list as unknown[]).filter(isCleanString)
      valid.excludedSessionIds = [...new Set(good)]
      if (good.length !== list.length) rejected.push('excludedSessionIds')
    } else {
      rejected.push('excludedSessionIds')
    }
  }
  if (check('otlpEndpoint', isCleanString(raw.otlpEndpoint) && isPlainEndpoint(raw.otlpEndpoint))) {
    valid.otlpEndpoint = raw.otlpEndpoint as string
  }
  return { valid, rejected }
}

function mergeSettings(partial: Partial<Settings>): Settings {
  const merged: Settings = {
    ...DEFAULT_SETTINGS,
    sleepWindow: { ...DEFAULT_SETTINGS.sleepWindow },
    excludedSessionIds: [...DEFAULT_SETTINGS.excludedSessionIds],
  }
  return { ...merged, ...partial }
}

type SettingsFile =
  | { state: 'absent' }
  /** the file exists but could not be read as a JSON object; it must not be overwritten */
  | { state: 'unreadable' }
  | { state: 'ok'; raw: Record<string, unknown> }

function readSettingsFile(dataDir: string): SettingsFile {
  const path = join(dataDir, SETTINGS_FILE)
  let text: string
  try {
    if (fs.statSync(path).size > MAX_SETTINGS_BYTES) return { state: 'unreadable' }
    text = fs.readFileSync(path, 'utf8')
  } catch (err) {
    return errnoOf(err) === 'ENOENT' ? { state: 'absent' } : { state: 'unreadable' }
  }
  try {
    const parsed: unknown = JSON.parse(text)
    return isRecord(parsed) ? { state: 'ok', raw: parsed } : { state: 'unreadable' }
  } catch {
    return { state: 'unreadable' }
  }
}

const UNREADABLE_SETTINGS =
  SETTINGS_FILE +
  ' exists but is not a valid JSON object, so it was not used and will not be overwritten. ' +
  'Fix the file or remove it.'

type SavedExclusions = { state: 'absent' } | { state: 'unreadable' } | { state: 'ok'; ids: string[] }

function cleanIdList(list: readonly unknown[]): string[] {
  return [...new Set(list.filter(isCleanString))]
}

/** Read settings.exclusions.json, the list written by the last successful save. */
function readSavedExclusions(dataDir: string): SavedExclusions {
  const path = join(dataDir, EXCLUSIONS_FILE)
  let text: string
  try {
    if (fs.statSync(path).size > MAX_SETTINGS_BYTES) return { state: 'unreadable' }
    text = fs.readFileSync(path, 'utf8')
  } catch (err) {
    return errnoOf(err) === 'ENOENT' ? { state: 'absent' } : { state: 'unreadable' }
  }
  try {
    const parsed: unknown = JSON.parse(text)
    if (!isRecord(parsed) || parsed.schemaVersion !== 1 || !Array.isArray(parsed.excludedSessionIds)) {
      return { state: 'unreadable' }
    }
    return { state: 'ok', ids: cleanIdList(parsed.excludedSessionIds as unknown[]) }
  } catch {
    return { state: 'unreadable' }
  }
}

function serialiseSavedExclusions(ids: readonly string[]): string {
  return JSON.stringify({ schemaVersion: 1, excludedSessionIds: ids }) + '\n'
}

/**
 * Where the effective list of excluded sessions comes from:
 *  - 'file': settings.json is readable and holds a list.
 *  - 'default': nothing was ever excluded (no usable list in settings.json and none saved).
 *  - 'recovered': settings.json cannot give the list (missing, unreadable, or the field is
 *    not a list); the list written at the last successful save is used.
 *  - 'unknown': settings.json cannot give the list and no saved list can be read. The
 *    list is treated as unknown, never as empty: loadCurrentSessions withholds every
 *    session until this is repaired.
 */
export type ExclusionSource = 'file' | 'default' | 'recovered' | 'unknown'

function resolveExclusions(dataDir: string, file: SettingsFile): { ids: string[]; source: ExclusionSource } {
  if (file.state === 'ok') {
    const raw = file.raw.excludedSessionIds
    if (raw === undefined) return { ids: [], source: 'default' }
    if (Array.isArray(raw)) return { ids: cleanIdList(raw as unknown[]), source: 'file' }
  }
  const saved = readSavedExclusions(dataDir)
  if (saved.state === 'ok') {
    // A missing settings.json next to an empty saved list is simply "nothing excluded".
    if (file.state === 'absent' && saved.ids.length === 0) return { ids: [], source: 'default' }
    return { ids: saved.ids, source: 'recovered' }
  }
  if (saved.state === 'absent' && file.state === 'absent') return { ids: [], source: 'default' }
  return { ids: [], source: 'unknown' }
}

function sessionCount(n: number): string {
  return n + (n === 1 ? ' session' : ' sessions')
}

const EXCLUSIONS_UNKNOWN =
  'The list of excluded sessions cannot be recovered, so no stored session is handed to derive until '

/** What loadSettingsWithProblems found. */
export interface SettingsLoad {
  /**
   * effective settings: valid fields from the file over DEFAULT_SETTINGS. The exclusion
   * list is the saved one when `exclusions` is 'recovered', and empty when it is 'unknown'.
   */
  settings: Settings
  /** settings.json exists but is not a JSON object; defaults are in use and saving is refused */
  unreadable: boolean
  /** names of fields in the file whose value was invalid (names only, never values) */
  rejected: string[]
  /** value-free lines a caller can print as warnings; empty when the file is fine or absent */
  problems: string[]
  /** where settings.excludedSessionIds came from (see ExclusionSource) */
  exclusions: ExclusionSource
}

/** Options for the settings functions. Production callers may pass the environment in use. */
export interface SettingsOptions {
  /**
   * The environment of the running command. Its THRONE_TOKEN is registered as a literal
   * credential, so a setting can never hold it. (resolveDataDir, resolveApiBase and
   * loadToken register it as well, so a CLI command is covered without passing this.)
   */
  env?: Env
  /** test seams for the data directory checks */
  dataDirDeps?: DataDirDeps
}

/**
 * Like loadSettings, but also reports what was wrong with settings.json, so a caller can
 * warn instead of silently running on defaults. Never throws.
 *
 * The exclusion list fails closed (invariant I6): when settings.json cannot give it, the
 * list saved by the last successful save is used (`exclusions` is 'recovered'), and when
 * that is not available either the list is 'unknown' and loadCurrentSessions returns no
 * session at all, so excluded guest sessions can never come back through a damaged file.
 */
export function loadSettingsWithProblems(dataDir: string, opts: SettingsOptions = {}): SettingsLoad {
  if (opts.env !== undefined) noteEnvCredential(opts.env)
  const read = (): { file: SettingsFile; exclusion: { ids: string[]; source: ExclusionSource } } => {
    const f = readSettingsFile(dataDir)
    try {
      return { file: f, exclusion: resolveExclusions(dataDir, f) }
    } catch {
      return { file: f, exclusion: { ids: [], source: 'unknown' } }
    }
  }
  let { file, exclusion } = read()
  // A save writes the sidecar first and settings.json second, both under settings.lock.
  // A reader that lands between the two writes of a first save sees a sidecar without a
  // settings.json: wait for that save to finish and read again, so no spurious "missing"
  // warning (and no 'recovered' or 'unknown' source) comes from a save in progress.
  if (file.state === 'absent' && (exclusion.source === 'recovered' || exclusion.source === 'unknown')) {
    try {
      waitForSettingsLockRelease(dataDir)
    } catch {
      // Waiting is best effort; read again regardless.
    }
    ;({ file, exclusion } = read())
  }
  const withExclusions = (partial: Partial<Settings>): Settings => {
    const merged = mergeSettings(partial)
    merged.excludedSessionIds = [...exclusion.ids]
    return merged
  }
  const recoveredNote =
    'the ' + sessionCount(exclusion.ids.length) + ' excluded at the last successful save stay excluded'

  if (file.state === 'absent') {
    const problems: string[] = []
    if (exclusion.source === 'recovered') {
      problems.push(
        SETTINGS_FILE + ' is missing, but ' + recoveredNote + '. Saving any setting writes ' + SETTINGS_FILE + ' again.',
      )
    } else if (exclusion.source === 'unknown') {
      problems.push(
        SETTINGS_FILE + ' is missing and ' + EXCLUSIONS_FILE + ' cannot be read. ' + EXCLUSIONS_UNKNOWN +
          EXCLUSIONS_FILE + ' is removed (which means that no session is excluded).',
      )
    }
    return { settings: withExclusions({}), unreadable: false, rejected: [], problems, exclusions: exclusion.source }
  }
  if (file.state === 'unreadable') {
    return {
      settings: withExclusions({}),
      unreadable: true,
      rejected: [],
      problems: [
        UNREADABLE_SETTINGS + ' Defaults are in use until then.' +
          (exclusion.source === 'recovered'
            ? ' One exception: ' + recoveredNote + '.'
            : exclusion.source === 'unknown'
              ? ' ' + EXCLUSIONS_UNKNOWN + 'the file is fixed or removed.'
              : ''),
      ],
      exclusions: exclusion.source,
    }
  }
  const { valid, rejected } = sanitizeSettings(file.raw)
  const problems =
    rejected.length > 0
      ? [
          SETTINGS_FILE + ' has invalid value(s) for: ' + rejected.join(', ') +
            '. Those were ignored (defaults apply; valid list entries are kept).' +
            (rejected.includes('otlpEndpoint')
              ? ' otlpEndpoint must be an http(s) URL without credentials, query string or fragment; ' +
                'put auth in OTEL_EXPORTER_OTLP_HEADERS.'
              : ''),
        ]
      : []
  if (exclusion.source === 'recovered') {
    problems.push('excludedSessionIds in ' + SETTINGS_FILE + ' is not a list; ' + recoveredNote + '.')
  } else if (exclusion.source === 'unknown') {
    problems.push(
      'excludedSessionIds in ' + SETTINGS_FILE + ' is not a list. ' + EXCLUSIONS_UNKNOWN + 'that field is fixed or removed.',
    )
  }
  return { settings: withExclusions(valid), unreadable: false, rejected, problems, exclusions: exclusion.source }
}

/**
 * settings.json merged over DEFAULT_SETTINGS. A missing or unparsable file yields the
 * defaults; individual invalid fields fall back to their defaults. The exclusion list
 * fails closed as described at loadSettingsWithProblems; use that function to learn that
 * any of this happened.
 */
export function loadSettings(dataDir: string, opts: SettingsOptions = {}): Settings {
  return loadSettingsWithProblems(dataDir, opts).settings
}

function utf8Bytes(text: string): number {
  return Buffer.byteLength(text, 'utf8')
}

/**
 * Merge `patch` into settings.json (which stays a partial) and return the effective
 * settings. An explicit `undefined` in the patch removes that field.
 *
 * Throws InvalidSettingsError, and writes nothing, when
 *  - a patch value is invalid (the field is named), which includes a string that carries
 *    an API token or a credential this process knows,
 *  - settings.json exists but cannot be parsed: an unreadable file is never overwritten,
 *    the user has to fix or remove it first,
 *  - the data directory is not a safe place to write (the write gate, invariant I1),
 *  - the result would be larger than the 1 MiB limit the loader accepts (invariant I9; the
 *    file is written compactly when the indented form would be too large), or
 *  - the list of excluded sessions is unknown and the patch does not set it.
 *
 * Everything already in the file survives a save: valid fields, keys this version does
 * not know, and fields whose current value is invalid (unless the patch replaces them).
 * Two exceptions: a value that carries an API token is dropped, and an exclusion list
 * that settings.json no longer holds (the file is missing, or the field is not a list) is
 * restored from the last saved list.
 *
 * The list of excluded sessions is also written to settings.exclusions.json, BEFORE
 * settings.json, so a later load can fail closed (invariant I6).
 */
export function saveSettings(dataDir: string, patch: Partial<Settings>, opts: SettingsOptions = {}): Settings {
  if (opts.env !== undefined) noteEnvCredential(opts.env)
  const gateDeps = opts.dataDirDeps ?? {}
  const { valid: validPatch, rejected } = sanitizeSettings(patch)
  if (rejected.length > 0) {
    throw new InvalidSettingsError('Invalid value for setting(s): ' + rejected.join(', ') + '.')
  }
  // I1: the gate first, then the whole read-merge-write under settings.lock, so a save
  // never interleaves with another save or with the sidecar refresh sync does.
  const root = openDataDirForWrite(dataDir, gateDeps)
  return withSettingsLock(root, () => saveSettingsLocked(dataDir, root, patch, validPatch))
}

function saveSettingsLocked(
  dataDir: string,
  root: string,
  patch: Partial<Settings>,
  validPatch: Partial<Settings>,
): Settings {
  assertStillSameDataDir(dataDir, root)
  const file = readSettingsFile(root)
  if (file.state === 'unreadable') throw new InvalidSettingsError(UNREADABLE_SETTINGS)

  const next: Record<string, unknown> = Object.create(null)
  if (file.state === 'ok') {
    const current = sanitizeSettings(file.raw).valid as Record<string, unknown>
    for (const [key, value] of Object.entries(file.raw)) {
      if (containsCredential(key)) continue
      if (KNOWN_SETTINGS_KEYS.has(key) && key in current) {
        next[key] = current[key]
        continue
      }
      // Unknown keys (a newer version's settings) and invalid known fields are kept as
      // they are, so a save never destroys what the user wrote.
      const inspected = inspectJson(value)
      if (inspected.hasToken || inspected.tooDeep) continue
      next[key] = value
    }
  }
  // Exclusions fail closed: a list settings.json no longer holds comes back from the last
  // save, and an unknown list is never silently replaced by "nothing excluded".
  let exclusionsKnown = true
  if (!('excludedSessionIds' in patch)) {
    const exclusion = resolveExclusions(root, file)
    if (exclusion.source === 'recovered') {
      next.excludedSessionIds = exclusion.ids
    } else if (exclusion.source === 'unknown') {
      if (file.state === 'absent') {
        throw new InvalidSettingsError(
          'The list of excluded sessions is unknown (' + EXCLUSIONS_FILE + ' cannot be read). Remove that ' +
            'file to confirm that no session is excluded, then save again.',
        )
      }
      exclusionsKnown = false
    }
  }
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) delete next[key]
  }
  Object.assign(next, validPatch)
  const effective = sanitizeSettings(next).valid

  // Never write a file the loader would refuse (invariant I9).
  let text = JSON.stringify(next, null, 2) + '\n'
  if (utf8Bytes(text) > MAX_SETTINGS_BYTES) text = JSON.stringify(next) + '\n'
  if (utf8Bytes(text) > MAX_SETTINGS_BYTES) {
    throw new InvalidSettingsError(
      SETTINGS_FILE + ' would be larger than the 1 MiB limit, so nothing was written. ' +
        'The list of excluded sessions is probably too long.',
    )
  }

  assertStillSameDataDir(dataDir, root)
  if (exclusionsKnown) {
    writeFileAtomic(join(root, EXCLUSIONS_FILE), serialiseSavedExclusions(effective.excludedSessionIds ?? []))
  }
  writeFileAtomic(join(root, SETTINGS_FILE), text)
  return mergeSettings(effective)
}

/**
 * Bring settings.exclusions.json up to date with a readable settings.json (a hand edit is
 * not a save). Called by sync under its lock with the real data directory. Does nothing
 * when settings.json is missing, unreadable, or its exclusion field is not a list. A
 * write failure is thrown.
 */
export function refreshSavedExclusions(realRoot: string): void {
  // The same lock every save takes: a refresh never interleaves with a save's two writes.
  withSettingsLock(realRoot, () => refreshSavedExclusionsLocked(realRoot))
}

function refreshSavedExclusionsLocked(realRoot: string): void {
  const file = readSettingsFile(realRoot)
  if (file.state !== 'ok') return
  const raw = file.raw.excludedSessionIds
  if (raw !== undefined && !Array.isArray(raw)) return
  const ids = raw === undefined ? [] : cleanIdList(raw as unknown[])
  const saved = readSavedExclusions(realRoot)
  if (saved.state === 'ok' && saved.ids.length === ids.length && saved.ids.every((id, i) => id === ids[i])) return
  const text = serialiseSavedExclusions(ids)
  if (utf8Bytes(text) > MAX_SETTINGS_BYTES) return
  writeFileAtomic(join(realRoot, EXCLUSIONS_FILE), text)
}

// ---------------------------------------------------------------------------
// Token
// ---------------------------------------------------------------------------

/** Test seams for loadToken. Production callers pass nothing. */
export interface TokenDeps {
  platform?: NodeJS.Platform
  /**
   * Runs the Keychain lookup and returns its stdout. A failure is thrown as an error whose
   * `status` is the exit code, as child_process.execFileSync does.
   */
  execFileSync?: (file: string, args: readonly string[]) => string
}

/**
 * Absolute path: under `npm run` or `npx`, PATH starts with node_modules/.bin, so a bare
 * "security" could run a dependency's binary and let it choose the bearer value.
 */
export const SECURITY_BIN = '/usr/bin/security'
/** `security` exit status for errSecItemNotFound: there is no such Keychain item. */
const KEYCHAIN_ITEM_NOT_FOUND = 44

function defaultExec(file: string, args: readonly string[]): string {
  return execFileSync(file, args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
    timeout: 30_000,
  })
}

const TOKEN_HELP =
  'No Throne API token found. Create one in the Throne app under Settings > API access, ' +
  'then either set the ' +
  TOKEN_ENV +
  ' environment variable, or on macOS store it in the Keychain with: ' +
  'security add-generic-password -s ' +
  KEYCHAIN_SERVICE +
  ' -a ' +
  KEYCHAIN_ACCOUNT +
  ' -w'

const KEYCHAIN_UNREADABLE_HELP =
  'The macOS Keychain could not be read, so it is unknown whether a token is stored there. ' +
  'The Keychain may be locked, access may have been denied, or the lookup timed out. ' +
  'Unlock the Keychain and allow access, then run the command again, or set the ' +
  TOKEN_ENV +
  ' environment variable for this command.'

/** A header-safe token: visible ASCII only, no spaces or control characters. */
const TOKEN_SHAPE_RE = /^[\x21-\x7e]+$/

/** True when the token can be sent in an Authorization header as it is. */
export function isHeaderSafeToken(token: string): boolean {
  return TOKEN_SHAPE_RE.test(token)
}

function checkShape(token: string, source: string): string {
  if (!isHeaderSafeToken(token)) {
    throw new TokenMissingError(
      'The token from ' +
        source +
        ' contains spaces or unprintable characters, so it cannot be used. ' +
        TOKEN_HELP,
    )
  }
  if (token.length < MIN_CREDENTIAL_LENGTH) {
    // Too short to be a credential, and too short to be searched for and scrubbed
    // literally without mangling ordinary text: accepting it would leave it unprotected.
    throw new TokenMissingError(
      'The token from ' + source + ' is too short to be a Throne API token, so it was not used. ' + TOKEN_HELP,
    )
  }
  registerCredential(token)
  return token
}

/**
 * THRONE_TOKEN first, then (macOS only) the login Keychain, read with /usr/bin/security.
 * Never logs the token and never echoes the Keychain tool's output.
 *
 * Throws TokenMissingError: with both ways to provide a token when there is none (the
 * Keychain answered "item not found", exit status 44), or with a "Keychain could not be
 * read" explanation for every other failure (locked, denied, timed out), so a user with a
 * stored token is not sent off to create a new one.
 */
export function loadToken(env: Env = process.env, deps: TokenDeps = {}): string {
  noteEnvCredential(env)
  const fromEnv = env[TOKEN_ENV]?.trim()
  if (fromEnv) return checkShape(fromEnv, 'the ' + TOKEN_ENV + ' environment variable')

  const platform = deps.platform ?? process.platform
  if (platform === 'darwin') {
    const exec = deps.execFileSync ?? defaultExec
    let out = ''
    try {
      out = exec(SECURITY_BIN, [
        'find-generic-password',
        '-s',
        KEYCHAIN_SERVICE,
        '-a',
        KEYCHAIN_ACCOUNT,
        '-w',
      ])
    } catch (err) {
      const status = (err as { status?: unknown } | null)?.status
      // Never include the tool's output or the error text: it is not ours to print.
      if (status !== KEYCHAIN_ITEM_NOT_FOUND) throw new TokenMissingError(KEYCHAIN_UNREADABLE_HELP)
      out = ''
    }
    const fromKeychain = typeof out === 'string' ? out.trim() : ''
    if (fromKeychain) return checkShape(fromKeychain, 'the macOS Keychain')
  }
  throw new TokenMissingError(TOKEN_HELP)
}

// ---------------------------------------------------------------------------
// API base
// ---------------------------------------------------------------------------

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]'])

/** Synthetic tokens carry this prefix; only they may be sent to a loopback test server. */
export const TEST_TOKEN_PREFIX = 'thr_pat_test_'

/**
 * Validate a base URL the token may be sent to: exactly the real Throne origin (https, no
 * path), or a loopback host over plain http (tests; a path is allowed there). A base that
 * contains anything token-shaped is refused. Returns the normalised base without a
 * trailing slash. Which TOKEN may go to a loopback base is enforced by createThroneClient.
 */
export function assertAllowedApiBase(base: string): string {
  let url: URL
  try {
    url = new URL(base)
  } catch {
    throw new InvalidApiBaseError('The API base is not a valid URL.')
  }
  if (url.username || url.password) {
    throw new InvalidApiBaseError('The API base must not contain credentials.')
  }
  if (url.search || url.hash) {
    throw new InvalidApiBaseError('The API base must not contain a query or fragment.')
  }
  // A base is never a place for a credential: it is prepended to every request target,
  // which servers and proxies log. Checked on the raw text and on the decoded path; the
  // value is never echoed.
  let decodedPath = url.pathname
  try {
    decodedPath = decodeURIComponent(url.pathname)
  } catch {
    // Malformed escapes: the raw path is still checked.
  }
  if (containsCredential(base) || containsCredential(url.pathname) || containsCredential(decodedPath)) {
    throw new InvalidApiBaseError(
      'The API base contains something shaped like an API token. Refusing to use it; the token is ' +
        'sent only in the Authorization header.',
    )
  }
  const path = url.pathname.replace(/\/+$/, '')
  // The origin comparison includes the scheme, so the real host is https or nothing. The
  // real API lives at a fixed path under its origin (THRONE_API_PREFIX), so the base for it
  // is the bare origin: a path would only add a needless place for a stray value.
  if (url.origin === THRONE_API_ORIGIN) {
    if (path === '') return url.origin
    throw new InvalidApiBaseError(
      API_BASE_ENV + ' for the Throne API must be exactly ' + THRONE_API_ORIGIN + ', without a path.',
    )
  }
  if (LOOPBACK_HOSTS.has(url.hostname)) {
    if (url.protocol === 'http:') return url.origin + path
    throw new InvalidApiBaseError(
      'A loopback ' + API_BASE_ENV + ' is a test server and must use plain http.',
    )
  }
  throw new InvalidApiBaseError(
    'Refusing to send the token to ' +
      url.host +
      '. ' +
      API_BASE_ENV +
      ' may only point at 127.0.0.1, localhost or [::1] (for tests), or at ' +
      THRONE_API_ORIGIN +
      '.',
  )
}

/** True when `base` is the real Throne origin (anything else allowed is a loopback test server). */
export function isThroneOrigin(base: string): boolean {
  try {
    return new URL(base).origin === THRONE_API_ORIGIN
  } catch {
    return false
  }
}

/** THRONE_API_ORIGIN, unless THRONE_API_BASE names a loopback host. Anything else throws. */
export function resolveApiBase(env: Env = process.env): string {
  noteEnvCredential(env)
  const override = env[API_BASE_ENV]?.trim()
  if (!override) return THRONE_API_ORIGIN
  return assertAllowedApiBase(override)
}
