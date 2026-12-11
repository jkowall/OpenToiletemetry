/**
 * OpenToiletemetry command line. Thin I/O wiring only: every command delegates to a
 * module entry point. Modules owned by other layers are imported lazily so an optional
 * module can never break an unrelated command.
 *
 * main(argv, io) never touches process.* directly: tests pass their own environment,
 * output sinks and clock, and read the exit code from the returned promise.
 */
import { randomBytes } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import type { Server } from 'node:http'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import type { DerivedDataset } from './contracts/derived.ts'
import { NON_AFFILIATION, WELLNESS_NOTE } from './contracts/legal.ts'
import type { RawIndex, Settings } from './contracts/settings.ts'
import type { SettingsLoad, StoreDescription } from './sync/index.ts'
import { KEYCHAIN_ACCOUNT, KEYCHAIN_SERVICE, TOKEN_ENV } from './contracts/settings.ts'
import { containsThroneToken } from './contracts/throne.ts'
import { loadContextBundle, parseContextBundle } from './cli/context-bundle.ts'
import {
  CONNECTOR_SPECS,
  CONTEXT_SOURCES,
  buildContextConfig,
  contextConfigPath,
  isContextSource,
  readContextConfig,
} from './cli/context-config.ts'
import type { ContextSource } from './cli/context-config.ts'
import {
  deriveInputFingerprint,
  derivedFreshness,
  freshnessWarning,
  DERIVE_STATE_FILE,
  readDeriveState,
  serializeDeriveState,
} from './cli/derive-state.ts'
import type { DerivedFreshness } from './cli/derive-state.ts'
import { exclusionRefusal, exclusionRevision } from './cli/exclusion-revision.ts'
import { EXIT_FAILURE, EXIT_OK, errorLine, exitCodeFor } from './cli/exit-codes.ts'
import { CliError, createOutput, processIo, writeFileAtomic as writeFileAtomicUngated } from './cli/io.ts'
import type { CliIo, Output } from './cli/io.ts'
import { LOOPBACK_HOST, createStaticServer, listenLoopback } from './cli/serve.ts'
import { buildServeDemoPayload } from './cli/serve-demo.ts'
import type { StaticServerOptions } from './cli/serve.ts'
import { describeEndpoint, parseOtlpHeaders, settingsSummary } from './cli/settings-summary.ts'
import { UI_BUILD_COMMAND, UI_OUT_DIR, uiBuildWarning } from './cli/ui-build.ts'
import { readPackageVersion } from './cli/version.ts'
import { describeSyncErrors, parseRequestInterval, syncSucceeded } from './cli/sync-outcome.ts'
import { DEMO_DAYS, DEMO_END_DATE, DEMO_SEED, DEMO_TIMEZONE, DEMO_USER_ID } from './synth/demo.ts'
import { PublicDatasetError } from './mcp/errors.ts'
// Static (not lazy): the exclusion checks of the running serve and MCP servers are
// synchronous and run on every request. src/sync/config.ts has no optional dependencies.
import { loadSettingsWithProblems as loadSettingsQuietly } from './sync/config.ts'

export type { CliIo } from './cli/io.ts'

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
export const DEMO_DIR = join(REPO_ROOT, 'fixtures', 'demo')
export { DEMO_SEED, DEMO_END_DATE, DEMO_TIMEZONE } from './synth/demo.ts'

const HELP = `opentoiletemetry: unofficial local-first client for the Throne Personal API

Usage: opentoiletemetry <command> [options]

  token                 Show how to store your API token (it is never passed as an argument)
  sync [--force]        Download sessions into the local store, then derive
  derive                Rebuild derived metrics from the local store
  probe                 Print a field-coverage report (aggregates only, no raw values)
  status                Show store location, counts and settings (never secrets)
  serve [--port N] [--demo]
                        Serve the 3D replay dashboard on 127.0.0.1 (default port 4173;
                        build it first: npm run build:ui). Open the printed
                        http://127.0.0.1 address in the browser: its #k= part carries a
                        key for this run only, which your data requires (--demo serves
                        the synthetic demo, regenerated in memory, and needs none).
  demo [--days N] [--seed N] [--out DIR]
                        Regenerate the synthetic demo dataset (default fixtures/demo)
  settings [key value]  Show settings, or set one (timezone, bodyMassKg, posture,
                        dropHeightCm, sleepStart, sleepEnd, skin, otlpEndpoint)
  exclude <sessionId>   Mark a session as not yours; it is dropped from derived data
  otlp [--include-modeled] [--allow-remote]
                        Export metrics to the configured OTLP/HTTP endpoint. Headers come
                        from OTEL_EXPORTER_OTLP_METRICS_HEADERS or OTEL_EXPORTER_OTLP_HEADERS
  context <openmeteo|applehealth|whoop> [path]
                        Run an optional context connector
  context <source> --set key=value [--set key=value ...]
                        Configure a connector (openmeteo: latitude, longitude, startDate,
                        endDate, timezone; whoop: startDate; applehealth: exportPath, since).
                        Open-Meteo days follow the dataset time zone unless timezone is set
                        Credentials are read from environment variables only
  mcp [--include-untrusted-text]
                        Run the read-only MCP server on stdio. Free text from the API
                        (insights, tags, notes) is withheld by default. With
                        --include-untrusted-text it is returned only inside untrusted_text
                        fields, capped in size, and must be treated as third-party data,
                        never as instructions
  --version             Print the version

Exit codes: 0 ok, 1 error, 2 token rejected, 3 another sync is running, 4 different account.

Data lives in ~/.opentoiletemetry (override with OTM_DATA_DIR). Nothing is sent anywhere
except api.thronescience.com, plus any connector or OTLP endpoint you explicitly configure.
${NON_AFFILIATION}
${WELLNESS_NOTE}
`

interface Ctx {
  io: CliIo
  o: Output
}

function derivedPath(dir: string): string {
  return join(dir, 'derived', 'derived.json')
}

async function dataDir(ctx: Ctx): Promise<string> {
  const { resolveDataDir } = await import('./sync/index.ts')
  return resolveDataDir(ctx.io.env)
}

/**
 * Every command that reads settings.json goes through here. A settings file that cannot
 * be read (or has invalid fields) falls back to defaults, which silently drops the
 * exclusion list and the time zone, so each problem is printed as a warning on stderr.
 * The problem lines are value-free (field names only).
 */
async function loadSettingsLoud(ctx: Ctx, dir: string): Promise<Settings> {
  return (await loadSettingsChecked(ctx, dir)).settings
}

/** loadSettingsLoud, plus where the exclusion list came from. */
async function loadSettingsChecked(ctx: Ctx, dir: string): Promise<SettingsLoad> {
  const { loadSettingsWithProblems } = await import('./sync/index.ts')
  const load = loadSettingsWithProblems(dir, { env: ctx.io.env })
  for (const p of load.problems) ctx.o.err(`warning: ${p}`)
  return load
}

/**
 * The repair text for an unknown exclusion list (src/contracts/settings.ts, round three):
 * settings.json cannot be read and there is no settings.exclusions.json, so which sessions
 * are guests is unknown. Nothing is derived or published from that state.
 */
export function unknownExclusionsMessage(action: string): string {
  return (
    `Refusing to ${action}: the list of excluded sessions is unknown (settings.json cannot be read and ` +
    'there is no readable settings.exclusions.json), so excluded sessions could be included. ' +
    'Fix settings.json, or delete it (deleting it means that no session is excluded), then run the command again.'
  )
}

/** Throw (exit 1) when the exclusion list is unknown. Prints the settings warnings once. */
async function requireKnownExclusions(ctx: Ctx, dir: string, action: string): Promise<Settings> {
  const load = await loadSettingsChecked(ctx, dir)
  if (load.exclusions === 'unknown') throw new CliError(unknownExclusionsMessage(action))
  return load.settings
}

/**
 * Write a file the CLI produces below the data directory (derived/, context/, the probe
 * report) through the sync layer's write gate: the directory is checked on its real path
 * (openDataDirForWrite), and checked again right before the write (assertStillSameDataDir),
 * so a symbolic link swapped in after the check cannot redirect the write. `rel` is the
 * path below the data directory.
 */
async function writeDataFile(dir: string, rel: string, data: string): Promise<string> {
  const { assertStillSameDataDir, openDataDirForWrite } = await import('./sync/index.ts')
  const root = openDataDirForWrite(dir)
  const parts = dirname(rel).split(/[\\/]/).filter((p) => p !== '' && p !== '.')
  if (parts.includes('..')) throw new CliError('Refusing to write outside the data directory.')
  // Every directory between the data directory and the file must be a real directory
  // (created 0700 when missing): a symbolic link there would send the write elsewhere.
  let cur = root
  for (const part of parts) {
    cur = join(cur, part)
    try {
      mkdirSync(cur, { mode: 0o700 })
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e
    }
    const st = lstatSync(cur)
    if (st.isSymbolicLink() || !st.isDirectory()) {
      throw new CliError(
        `Refusing to write below the data directory: "${relative(root, cur)}" is a symbolic link or not a directory. ` +
          'Replace it with a real directory.',
      )
    }
  }
  assertStillSameDataDir(dir, root)
  const target = join(root, rel)
  writeFileAtomicUngated(target, data)
  return target
}

async function runDerive(ctx: Ctx, dir: string): Promise<DerivedDataset> {
  const { EXCLUSIONS_UNKNOWN_PROBLEM, loadCurrentSessions, loadRawIndex } = await import('./sync/index.ts')
  const { derive } = await import('./derive/index.ts')
  // Fail closed BEFORE anything is written: an unknown exclusion list keeps the existing
  // derived.json as it is (it was built from a known list) and exits non-zero.
  const settings = await requireKnownExclusions(ctx, dir, 'derive (derived.json was left as it was)')
  const { sessions, problems } = loadCurrentSessions(dir)
  // The settings changed between the two reads: still never write from that state.
  if (problems.includes(EXCLUSIONS_UNKNOWN_PROBLEM)) {
    throw new CliError(unknownExclusionsMessage('derive (derived.json was left as it was)'))
  }
  for (const p of problems) ctx.o.err(`warning: ${p}`)
  const index = loadRawIndex(dir)
  const demo = index?.userId === DEMO_USER_ID
  const derived = derive(sessions, settings, { generatedAt: ctx.io.now().toISOString(), demo })
  // Bind the artifact to the exclusion list it was built from (release-S2): every
  // publication point compares this with the list in settings at that moment.
  const dataset: DerivedDataset = { ...derived, exclusionRevision: exclusionRevision(settings.excludedSessionIds) }
  await writeDataFile(dir, join('derived', 'derived.json'), JSON.stringify(dataset))
  await writeDataFile(
    dir,
    join('derived', DERIVE_STATE_FILE),
    serializeDeriveState(deriveInputFingerprint(sessions, settings, index?.userId ?? null)),
  )
  ctx.o.out(
    `Derived ${dataset.sessions.length} sessions over ${dataset.days.length} days ` +
      `(${dataset.registry.length} metrics) -> ${derivedPath(dir)}`,
  )
  return dataset
}

/**
 * Is derived.json current with the store and settings as they are now? Reads quietly (no
 * warnings); 'unknown' when there is no derived.json fingerprint or the store cannot be
 * read. See src/cli/derive-state.ts.
 */
async function derivedDataFreshness(ctx: Ctx, dir: string): Promise<DerivedFreshness> {
  try {
    const { loadCurrentSessions, loadRawIndex, loadSettingsWithProblems } = await import('./sync/index.ts')
    const recorded = readDeriveState(dir)
    if (recorded === null) return 'unknown'
    const { sessions } = loadCurrentSessions(dir)
    const { settings } = loadSettingsWithProblems(dir, { env: ctx.io.env })
    let userId: string | null = null
    try {
      userId = loadRawIndex(dir)?.userId ?? null
    } catch {
      return 'unknown'
    }
    return derivedFreshness(recorded, deriveInputFingerprint(sessions, settings, userId))
  } catch {
    return 'unknown'
  }
}

/**
 * The exclusion list in settings as it is right now, quietly (no warnings), or 'unknown'
 * when it cannot be read. Every publication point checks derived.json against it
 * (release-S2, src/cli/exclusion-revision.ts).
 */
export function currentExclusions(dir: string, env: CliIo['env'] = {}): readonly string[] | 'unknown' {
  try {
    const load = loadSettingsQuietly(dir, { env })
    return load.exclusions === 'unknown' ? 'unknown' : load.settings.excludedSessionIds
  } catch {
    return 'unknown'
  }
}

/**
 * Null when the derived bytes may be published under the exclusion list as it is now,
 * else the value-free refusal. Bytes that do not parse count as a dataset with no
 * revision, so they are refused as soon as any session is excluded.
 */
export function derivedBytesRefusal(bytes: Buffer | string, dir: string, env: CliIo['env'] = {}): string | null {
  let parsed: unknown = {}
  try {
    parsed = JSON.parse(typeof bytes === 'string' ? bytes : bytes.toString('utf8'))
  } catch {
    parsed = {}
  }
  return exclusionRefusal(parsed, currentExclusions(dir, env))
}

function loadDataset(dir: string): DerivedDataset {
  const p = derivedPath(dir)
  if (!existsSync(p)) {
    throw new CliError(`No derived data at ${p}. Run "opentoiletemetry sync" (or "derive") first.`)
  }
  return JSON.parse(readFileSync(p, 'utf8')) as DerivedDataset
}

function cmdToken(ctx: Ctx): number {
  ctx.o.out(`Create a token in the Throne app: Settings > API access. It is shown once.

Store it in the macOS Keychain (you are prompted for it, so it never lands in shell history):

  security add-generic-password -U -s ${KEYCHAIN_SERVICE} -a ${KEYCHAIN_ACCOUNT} -w

Or, for headless use, read it into ${TOKEN_ENV} without echo (paste it, then press Enter),
run the command, then remove it from the shell (bash or zsh):

  read -rs ${TOKEN_ENV} && export ${TOKEN_ENV}
  opentoiletemetry sync
  unset ${TOKEN_ENV}

Never type or paste the token itself into a command line: the shell saves command lines
in its history file. A secret manager or CI secret that sets ${TOKEN_ENV} works too.

The token is sent only to https://api.thronescience.com and is never written to disk or logs
by this tool. A token lasts for whatever period the Throne app shows when you create it;
revoke it there and create a new one if it is lost or leaked.`)
  return EXIT_OK
}

/**
 * What derive depends on in the raw index: every session's version count and missing
 * mark. Equal fingerprints before and after a run mean nothing new was committed. Null
 * when there is no readable index.
 */
function storeFingerprint(index: RawIndex | null): string | null {
  if (!index) return null
  return JSON.stringify(
    Object.keys(index.sessions)
      .sort()
      .map((id) => [id, index.sessions[id]?.versions.length ?? 0, index.sessions[id]?.missingSince ?? null]),
  )
}

const EMPTY_INDEX: RawIndex = { schemaVersion: 1, userId: null, syncedAt: null, sessions: {} }

async function cmdSync(ctx: Ctx, force: boolean): Promise<number> {
  const sync = await import('./sync/index.ts')
  const { env } = ctx.io
  const dir = sync.resolveDataDir(env)
  // The base is checked before the token is even loaded: a bad THRONE_API_BASE fails
  // without touching the Keychain, the data directory or the network.
  const base = sync.resolveApiBase(env)
  // One predicate decides "production": the sync layer's own (exact origin, any path
  // prefix), so the CLI and the client can never disagree about a base.
  const production = sync.isThroneOrigin(base)
  const token = sync.loadToken(env)
  ctx.o.addSecret(token)
  // A test origin gets only a test token, so a real token never reaches a local listener
  // (the sync layer enforces the same rule; this check keeps it true for the CLI anyway).
  if (!production && !token.startsWith(sync.TEST_TOKEN_PREFIX)) {
    // The hint is fixed text naming the documented test prefix; it is printed outside
    // the redactor, which would otherwise mask the prefix the message exists to show.
    throw new CliError(
      `Refusing to send a real token to ${new URL(base).host}.`,
      EXIT_FAILURE,
      `THRONE_API_BASE is for tests and only accepts tokens starting with ${sync.TEST_TOKEN_PREFIX}. ` +
        'Unset THRONE_API_BASE to sync with Throne.',
    )
  }
  const interval = parseRequestInterval(env['OTM_REQUEST_INTERVAL_MS'], !production)
  if (interval.warning) ctx.o.err(`warning: ${interval.warning}`)
  const client = sync.createThroneClient({
    token,
    base,
    log: ctx.o.err,
    ...(interval.ms !== undefined ? { minIntervalMs: interval.ms } : {}),
  })
  const fingerprint = (): string | null => {
    try {
      return storeFingerprint(sync.loadRawIndex(dir))
    } catch {
      return null
    }
  }
  const before = fingerprint()
  let result
  try {
    result = await sync.runSync({ dataDir: dir, client, log: ctx.o.err, force, now: ctx.io.now })
  } catch (e) {
    // A fatal failure after some details were committed: derive what is stored so the
    // dashboard matches the store, then report the failure (and its exit code).
    // Derive again when the run committed something, or when derived.json no longer
    // matches the store for any other reason (a blob repaired by this run keeps its hash,
    // so the index fingerprint alone does not see it).
    const after = fingerprint()
    const committed = after !== null && after !== before && after !== storeFingerprint(EMPTY_INDEX)
    const stale = existsSync(derivedPath(dir)) && (await derivedDataFreshness(ctx, dir)) === 'stale'
    if (committed || stale) {
      try {
        await runDerive(ctx, dir)
      } catch (d) {
        ctx.o.err(`warning: could not derive what was stored (${errorLine(d)})`)
      }
    }
    throw e
  }
  const ok = syncSucceeded(result)
  // Run-level warnings (empty list, large shrink): value-free lines from the sync layer.
  for (const w of result.warnings) ctx.o.err(`warning: ${w}`)
  ctx.o.out(
    `Sync ${ok ? 'complete' : 'INCOMPLETE'}: listed ${result.listed}, fetched ${result.fetched}, ` +
      `unchanged ${result.unchanged}, new versions ${result.newVersions}, missing ${result.missing}, ` +
      `reappeared ${result.reappeared}, errors ${result.errors.length}`,
  )
  // Derive whatever is stored, even after an incomplete run, so the dashboard is current.
  await runDerive(ctx, dir)
  if (result.errors.length > 0) ctx.o.err(`errors by code: ${describeSyncErrors(result.errors)}`)
  if (ok) return EXIT_OK
  ctx.o.err(
    !result.completed
      ? 'error: sync stopped early after repeated temporary failures. What was fetched is stored and derived; ' +
          'run "opentoiletemetry sync" again later.'
      : result.errors.length > 0
        ? 'error: some sessions could not be fetched. What was fetched is stored and derived; ' +
          'run "opentoiletemetry sync" again later to retry them.'
        : 'error: sync was not fully successful (see the warning above). Nothing was marked as removed; ' +
          'run "opentoiletemetry sync" again later.',
  )
  return EXIT_FAILURE
}

async function cmdProbe(ctx: Ctx): Promise<number> {
  const { loadCurrentSessions, loadRawIndex } = await import('./sync/index.ts')
  const { buildProbeReport } = await import('./probe/index.ts')
  const dir = await dataDir(ctx)
  const { sessions } = loadCurrentSessions(dir)
  const report = buildProbeReport({ sessions, index: loadRawIndex(dir), toolVersion: readPackageVersion(REPO_ROOT) })
  const path = await writeDataFile(dir, 'probe-report.md', ctx.o.redact(report))
  ctx.o.out(report)
  ctx.o.err(`\nSaved to ${path}`)
  return EXIT_OK
}

async function cmdStatus(ctx: Ctx): Promise<number> {
  const { describeStore, findTokenBearingBlobs } = await import('./sync/index.ts')
  const dir = await dataDir(ctx)
  const { o } = ctx
  o.out(`Data directory: ${dir}`)
  // Counted the way derive sees the store (current means owned and clean), never from raw
  // index entries.
  const store = describeStore(dir)
  if (!store) {
    o.out('No store yet. Run "opentoiletemetry token" then "opentoiletemetry sync".')
  } else {
    for (const line of storeStatusLines(store, findTokenBearingBlobs(dir))) o.out(line)
    if (existsSync(derivedPath(dir))) {
      const freshness = await derivedDataFreshness(ctx, dir)
      o.out(`Derived data: ${derivedPath(dir)} (${freshness === 'current' ? 'current' : freshness === 'stale' ? 'OUT OF DATE' : 'freshness unknown'})`)
      const warning = freshnessWarning(freshness)
      if (warning) o.out(`  ${warning}`)
    } else {
      o.out('Derived data: not built')
    }
  }
  const contexts = CONTEXT_SOURCES.filter((s) => existsSync(join(dir, 'context', s, 'data.json')))
  o.out(`Context data: ${contexts.length > 0 ? contexts.join(', ') : 'none'}`)
  o.out('')
  o.out('Settings:')
  for (const line of settingsSummary(await loadSettingsLoud(ctx, dir), ctx.io.env)) o.out(`  ${line}`)
  return EXIT_OK
}

/**
 * The store lines of "status": current, quarantined (count and reason classes only) and
 * token-bearing blobs (count and short hash prefixes only, with the remediation). Never
 * names a session id or prints a stored value.
 */
export function storeStatusLines(store: StoreDescription, tokenBlobs: readonly string[]): string[] {
  const lines = [
    `Sessions: ${store.current} current, ${store.quarantined} quarantined, ${store.missing} no longer upstream ` +
      `(${store.sessions} in the index)`,
    `Versions: ${store.versions}`,
    `Last full sync: ${store.syncedAt ?? 'never'}`,
  ]
  if (store.quarantined > 0) {
    const classes = Object.entries(store.reasons)
      .filter(([, n]) => (n ?? 0) > 0)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([reason, n]) => `${reason} ${n}`)
    lines.push(`Quarantined (not derived; sync fetches them again): ${classes.join(', ')}`)
  }
  if (tokenBlobs.length > 0) {
    lines.push(
      `Token-bearing blobs: ${tokenBlobs.length} (${tokenBlobs.join(', ')}). These were written by an earlier build ` +
        'and hold an API token. Revoke that token in the Throne app, then delete the files in raw/blobs whose ' +
        'names start with the prefixes listed.',
    )
  } else {
    lines.push('Token-bearing blobs: 0')
  }
  return lines
}

/** A fresh access key for one "serve" run: 256 random bits, base64url (URL and header safe). */
export function newServeAccessKey(): string {
  return randomBytes(32).toString('base64url')
}

/**
 * Where "serve" reads from. Demo mode reads no file at all: it regenerates the fixed-seed
 * synthetic demo in memory (src/cli/serve-demo.ts), so it works without any data
 * directory and needs no access key, and a file placed in fixtures/demo is never served
 * openly. Real data always gets an access key: `accessKey` when given, else a fresh
 * random one.
 */
export function resolveServeSources(opts: {
  demo: boolean
  dataDir: string
  uiRoot?: string
  accessKey?: string
  /** the environment of the running command, for the per-request settings read */
  env?: CliIo['env']
}): StaticServerOptions {
  const uiRoot = opts.uiRoot ?? join(REPO_ROOT, UI_OUT_DIR)
  if (opts.demo) {
    const payload = buildServeDemoPayload()
    return {
      uiRoot,
      derivedJson: payload.derivedJson,
      loadContext: () => payload.context,
      access: { kind: 'open-demo' },
    }
  }
  const accessKey = opts.accessKey ?? newServeAccessKey()
  return {
    uiRoot,
    derivedFile: derivedPath(opts.dataDir),
    loadContext: () => loadContextBundle(opts.dataDir),
    accessKey,
    access: { kind: 'key', key: accessKey },
    // Checked on every /data/derived.json request, so an exclusion saved while serve runs
    // stops the old dataset at once (release-S2).
    checkDerived: (bytes) => derivedBytesRefusal(bytes, opts.dataDir, opts.env),
  }
}

async function cmdServe(ctx: Ctx, port: number, demo: boolean): Promise<Server> {
  const dir = demo ? '' : await dataDir(ctx)
  // Settings are not served, but a broken settings.json means the data being served was
  // derived without its exclusions or time zone: say so.
  if (!demo) await requireKnownExclusions(ctx, dir, 'serve your data')
  const sources = resolveServeSources({ demo, dataDir: dir, env: ctx.io.env })
  if (!demo && sources.derivedFile !== undefined && existsSync(sources.derivedFile)) {
    // Fail closed at start as well; the running server checks again on every request.
    // Checked before the UI build, so the refusal does not depend on what is built.
    const refusal = derivedBytesRefusal(readFileSync(sources.derivedFile), dir, ctx.io.env)
    if (refusal) throw new CliError(`Refusing to serve your data: ${refusal}`)
  }
  if (!existsSync(join(sources.uiRoot, 'index.html'))) {
    throw new CliError(`Dashboard is not built. Run "${UI_BUILD_COMMAND}" first (expected ${sources.uiRoot}).`)
  }
  const stale = uiBuildWarning(sources.uiRoot, REPO_ROOT)
  if (stale) ctx.o.err(stale)
  if (sources.derivedJson === undefined && (sources.derivedFile === undefined || !existsSync(sources.derivedFile))) {
    throw new CliError('No derived data. Run "opentoiletemetry sync" first, or use --demo.')
  }
  if (!demo && sources.derivedFile !== undefined) {
    const warning = freshnessWarning(await derivedDataFreshness(ctx, dir))
    if (warning) ctx.o.err(`warning: ${warning}`)
  }
  const server = createStaticServer(sources)
  const bound = await listenLoopback(server, port)
  // The key is printed here and nowhere else (never logged, never written to disk). It is
  // in the fragment, which the browser never sends to any server.
  const url = `http://${LOOPBACK_HOST}:${bound}/${sources.accessKey !== undefined ? `#k=${sources.accessKey}` : ''}`
  ctx.o.out(
    `Dashboard: ${url}  (${
      demo
        ? 'DEMO data'
        : 'your data; the address carries a key for this run only, keep it private. ' +
          'The browser may keep the address in its history; the key stops working when serve stops'
    }; Ctrl+C to stop)`,
  )
  return server
}

export interface DemoOptions {
  seed: number
  days: number
  outDir: string
}

async function cmdDemo(ctx: Ctx, opts: DemoOptions): Promise<number> {
  const synth = await import('./synth/index.ts')
  const { derive } = await import('./derive/index.ts')
  const { DEFAULT_SETTINGS } = await import('./contracts/settings.ts')
  const { seed, days, outDir } = opts
  const sessions = synth.generateDemoSessions({ seed, days })
  const settings: Settings = { ...DEFAULT_SETTINGS, timezone: DEMO_TIMEZONE }
  // Fixed timestamp so the committed fixture is reproducible byte for byte.
  const dataset = derive(sessions, settings, { generatedAt: `${DEMO_END_DATE}T23:59:59Z`, demo: true })
  mkdirSync(outDir, { recursive: true })
  // Same serialisation the synth fixture-match test checks (trailing newline included).
  writeFileSync(join(outDir, 'sessions.json'), synth.serializeSessions(sessions))
  writeFileSync(join(outDir, 'derived.json'), JSON.stringify(dataset))
  ctx.o.out(`Demo: ${sessions.length} synthetic sessions over ${days} days -> ${outDir}`)

  // Synthetic context: the demo dashboard works without it, but it is always generated.
  const bundle = synth.generateDemoContext({ seed, days, endDate: DEMO_END_DATE, timezone: DEMO_TIMEZONE })
  const checked = parseContextBundle(bundle)
  if (!checked) {
    ctx.o.err('warning: the synthetic context generator returned something that is not a ContextBundle; skipped.')
    return EXIT_OK
  }
  writeFileSync(join(outDir, 'context.json'), JSON.stringify(bundle))
  const points = checked.files.reduce((n, f) => n + f.points.length, 0)
  ctx.o.out(`Demo context: ${checked.files.length} sources, ${points} points -> ${join(outDir, 'context.json')}`)
  return EXIT_OK
}

/**
 * Apply a settings change as one read-modify-write under settings.lock: the current file
 * is read inside the lock, so a change made by another command a moment earlier (another
 * exclusion, say) is merged with, never overwritten.
 */
async function updateSettings(ctx: Ctx, dir: string, change: (current: Settings) => Partial<Settings> | null): Promise<void> {
  const { loadSettingsWithProblems, saveSettings } = await import('./sync/index.ts')
  const { withSettingsLock } = await import('./cli/settings-lock.ts')
  const env = ctx.io.env
  // Read, warn, merge and write under the lock: a read outside it could land between the
  // two writes of another command's save and warn about a state that never settles.
  withSettingsLock(dir, () => {
    const load = loadSettingsWithProblems(dir, { env })
    for (const p of load.problems) ctx.o.err(`warning: ${p}`)
    const patch = change(load.settings)
    if (patch) saveSettings(dir, patch, { env })
  })
}

const OTLP_ENDPOINT_HELP =
  'otlpEndpoint must be a full http(s) URL without credentials, query string or fragment, ' +
  'e.g. http://localhost:4318/v1/metrics. Put auth in OTEL_EXPORTER_OTLP_HEADERS (or ' +
  'OTEL_EXPORTER_OTLP_METRICS_HEADERS); it is read from the environment and never stored.'

/**
 * Why an OTLP endpoint may not be saved, or null when it may. Userinfo and a query
 * string (an api_key=... parameter) are credentials in a URL: they would be written to
 * settings.json in plain text and end up in the collector's access logs.
 */
export function otlpEndpointProblem(value: string): string | null {
  let u: URL
  try {
    u = new URL(value)
  } catch {
    return OTLP_ENDPOINT_HELP
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return OTLP_ENDPOINT_HELP
  if (u.username || u.password || u.search || u.hash || value.includes('?') || value.includes('#')) {
    return OTLP_ENDPOINT_HELP
  }
  return null
}

async function cmdSettings(ctx: Ctx, key: string | undefined, value: string | undefined): Promise<number> {
  const dir = await dataDir(ctx)
  if (!key) {
    const current = await loadSettingsLoud(ctx, dir)
    // Endpoint shown without credentials or query; excluded ids as a count only.
    const { otlpEndpoint, excludedSessionIds, ...rest } = current
    ctx.o.out(JSON.stringify(rest, null, 2))
    ctx.o.out(`excludedSessionIds: ${excludedSessionIds.length}`)
    ctx.o.out(`otlpEndpoint: ${otlpEndpoint ? describeEndpoint(otlpEndpoint) : 'off'}`)
    return EXIT_OK
  }
  if (value === undefined) throw new CliError(`Missing value for "${key}".`)
  let change: (current: Settings) => Partial<Settings>
  switch (key) {
    case 'timezone':
      try {
        new Intl.DateTimeFormat('en-US', { timeZone: value })
      } catch {
        throw new CliError(`Unknown timezone "${value}". Use an IANA name such as America/New_York.`)
      }
      change = () => ({ timezone: value })
      break
    case 'bodyMassKg':
    case 'dropHeightCm': {
      const n = Number(value)
      if (!Number.isFinite(n) || n <= 0) throw new CliError(`${key} must be a positive number.`)
      change = () => ({ [key]: n })
      break
    }
    case 'posture':
      if (value !== 'auto' && value !== 'standing' && value !== 'seated') {
        throw new CliError('posture must be auto, standing or seated.')
      }
      change = () => ({ posture: value })
      break
    case 'sleepStart':
    case 'sleepEnd':
      if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(value)) throw new CliError(`${key} must be HH:MM.`)
      change = (current) => ({
        sleepWindow: { ...current.sleepWindow, [key === 'sleepStart' ? 'start' : 'end']: value },
      })
      break
    case 'skin':
      change = () => ({ skin: value })
      break
    case 'otlpEndpoint': {
      if (value === 'off') {
        await updateSettings(ctx, dir, () => ({ otlpEndpoint: undefined }))
        ctx.o.out('otlpEndpoint cleared.')
        return EXIT_OK
      }
      const problem = otlpEndpointProblem(value)
      if (problem) throw new CliError(problem)
      change = () => ({ otlpEndpoint: value })
      break
    }
    default:
      throw new CliError(`Unknown setting "${key}".`)
  }
  await updateSettings(ctx, dir, change)
  // The OTLP endpoint is read by "otlp" directly; everything else is a derive input.
  ctx.o.out(key === 'otlpEndpoint' ? 'otlpEndpoint saved.' : `${key} saved. Run "opentoiletemetry derive" to apply.`)
  return EXIT_OK
}

async function cmdExclude(ctx: Ctx, id: string | undefined): Promise<number> {
  if (!id) throw new CliError('Usage: opentoiletemetry exclude <sessionId>')
  const dir = await dataDir(ctx)
  // An add against the list as it is inside the lock, never a replacement computed from
  // an earlier read.
  await updateSettings(ctx, dir, (current) =>
    current.excludedSessionIds.includes(id) ? null : { excludedSessionIds: [...current.excludedSessionIds, id] },
  )
  ctx.o.out(
    'Session excluded. Run "opentoiletemetry derive" to apply. Until then serve, mcp and otlp refuse the ' +
      'derived data, which was built before this exclusion.',
  )
  return EXIT_OK
}

async function cmdOtlp(ctx: Ctx, includeModeled: boolean, allowRemote: boolean): Promise<number> {
  const { exportOtlp } = await import('./otlp/index.ts')
  const dir = await dataDir(ctx)
  const endpoint = (await requireKnownExclusions(ctx, dir, 'export to OTLP')).otlpEndpoint
  if (!endpoint) {
    throw new CliError(
      'No OTLP endpoint configured. Set one with: opentoiletemetry settings otlpEndpoint http://localhost:4318/v1/metrics',
    )
  }
  // A hand-edited settings.json can still hold a URL with credentials: never send it.
  const problem = otlpEndpointProblem(endpoint)
  if (problem) throw new CliError(`The configured ${problem}`)
  const { headers } = parseOtlpHeaders(ctx.io.env)
  for (const v of Object.values(headers)) ctx.o.addSecret(v)
  // The Throne token goes only to api.thronescience.com, never to an OTLP collector.
  if (Object.values(headers).some((v) => holdsThroneToken(v, ctx.io.env))) {
    throw new CliError(
      'An OTLP header value looks like a Throne API token. The token is sent only to ' +
        'https://api.thronescience.com; remove it from the OTLP headers. Nothing was sent.',
    )
  }
  const dataset = loadDataset(dir)
  // The settings are read again after the dataset: an exclusion saved since the last
  // derive (or a derive that failed) must never be exported (release-S2).
  const refusal = exclusionRefusal(dataset, currentExclusions(dir, ctx.io.env))
  if (refusal) throw new CliError(`Refusing to export to OTLP: ${refusal} Nothing was sent.`)
  const result = await exportOtlp(dataset, {
    endpoint,
    headers,
    includeModeled,
    allowRemote,
    version: readPackageVersion(REPO_ROOT),
    log: ctx.o.err,
  })
  ctx.o.out(`OTLP export: ${result.points} points in ${result.requests} requests, ${result.rejected} rejected.`)
  return EXIT_OK
}

/**
 * True when `text` holds a Throne token: the token shape, or the literal THRONE_TOKEN
 * value whatever its shape. The value itself is never echoed.
 */
function holdsThroneToken(text: string, env: CliIo['env']): boolean {
  const literal = env[TOKEN_ENV]
  return containsThroneToken(text) || (literal !== undefined && literal.length >= 8 && text.includes(literal))
}

async function writeContextConfig(ctx: Ctx, dir: string, source: ContextSource, pairs: string[]): Promise<number> {
  // The token and this connector's credentials from the environment are refused as values
  // too (not only Throne-token-shaped text), and dropped when an old file holds them.
  const knownSecrets = [ctx.io.env[TOKEN_ENV], ...CONNECTOR_SPECS[source].secretEnv.map((n) => ctx.io.env[n])]
  const next = buildContextConfig(source, readContextConfig(dir, source), pairs, knownSecrets)
  // A connector config is a plain file: a Throne token pasted into a value must never be
  // written to it (the key-name check in buildContextConfig cannot see values).
  if (holdsThroneToken(JSON.stringify(next), ctx.io.env)) {
    throw new CliError(
      'A value looks like a Throne API token. Connector settings never hold the token; nothing was saved.',
    )
  }
  if (source === 'openmeteo') {
    // Second opinion from the connector's own parser, when it loads.
    let parseConfig: ((raw: unknown) => unknown) | undefined
    try {
      parseConfig = (await import('./context/openmeteo/index.ts')).parseConfig
    } catch {
      parseConfig = undefined
    }
    if (parseConfig) {
      try {
        parseConfig(next)
      } catch (e) {
        throw new CliError((e as Error).message)
      }
    }
  }
  const path = await writeDataFile(dir, relative(dir, contextConfigPath(dir, source)), JSON.stringify(next, null, 2) + '\n')
  ctx.o.out(`Saved ${path}. Run "opentoiletemetry context ${source}" to fetch.`)
  const secrets = CONNECTOR_SPECS[source].secretEnv
  if (secrets.length > 0) ctx.o.out(`Credentials are read from the environment at run time: ${secrets.join(', ')}.`)
  return EXIT_OK
}

async function cmdContext(
  ctx: Ctx,
  source: string | undefined,
  path: string | undefined,
  set: string[],
): Promise<number> {
  if (!isContextSource(source)) {
    throw new CliError(
      'Usage: opentoiletemetry context <openmeteo|applehealth|whoop> [path] | context <source> --set key=value',
    )
  }
  const dir = await dataDir(ctx)
  if (set.length > 0) return writeContextConfig(ctx, dir, source, set)
  for (const name of CONNECTOR_SPECS[source].secretEnv) ctx.o.addSecret(ctx.io.env[name])
  // The connectors write below context/; the data directory root first passes the same
  // checks as every other write (not in a git work tree, not in this package, not a
  // managed tree), and the connector is handed its checked real path.
  const { openDataDirForWrite } = await import('./sync/index.ts')
  const root = openDataDirForWrite(dir)
  const common = { dataDir: root, env: ctx.io.env, log: ctx.o.err, now: ctx.io.now }
  const settings = await loadSettingsLoud(ctx, dir)
  let result
  switch (source) {
    case 'openmeteo': {
      // Daily weather follows the dataset's calendar days, unless the connector config
      // names its own time zone (an explicit choice wins).
      const omConfig = readContextConfig(dir, 'openmeteo')
      const configured = Object.hasOwn(omConfig, 'timezone') ? omConfig['timezone'] : undefined
      const timezone = typeof configured === 'string' ? undefined : datasetTimezone(dir, settings)
      result = await (await import('./context/openmeteo/index.ts')).run({
        ...common,
        ...(timezone !== undefined ? { timezone } : {}),
      })
      break
    }
    case 'applehealth':
      result = await (await import('./context/applehealth/index.ts')).run({
        ...common,
        ...(path ? { exportPath: path } : {}),
      })
      break
    case 'whoop':
      result = await (await import('./context/whoop/index.ts')).run(common)
      break
  }
  ctx.o.out(
    `${result.source}: ${result.points} points${result.range ? ` (${result.range[0]} to ${result.range[1]})` : ''}`,
  )
  for (const w of result.warnings) ctx.o.err(`warning: ${w}`)
  return EXIT_OK
}

/**
 * The time zone the dataset's days are cut in: derived.json's settings when it exists and
 * names a valid zone, else settings.json. Undefined when neither is a valid IANA name.
 */
export function datasetTimezone(dir: string, settings: Settings): string | undefined {
  const valid = (tz: unknown): tz is string => {
    if (typeof tz !== 'string' || tz === '') return false
    try {
      new Intl.DateTimeFormat('en-US', { timeZone: tz })
      return true
    } catch {
      return false
    }
  }
  try {
    const p = derivedPath(dir)
    if (existsSync(p)) {
      const tz = (JSON.parse(readFileSync(p, 'utf8')) as { settings?: { timezone?: unknown } }).settings?.timezone
      if (valid(tz)) return tz
    }
  } catch {
    // An unreadable derived.json falls through to settings.json.
  }
  return valid(settings.timezone) ? settings.timezone : undefined
}

/**
 * The dataset loader "mcp" hands to the MCP server. Its errors are fixed, value-free
 * sentences: the MCP client (often a remote model) never sees the local path, the user
 * name in it, or an excerpt of the file that a JSON parse error would quote.
 */
export function loadDatasetForMcp(dir: string, env: CliIo['env'] = {}): DerivedDataset {
  const p = derivedPath(dir)
  if (!existsSync(p)) throw new Error('No derived dataset yet')
  let text: string
  try {
    text = readFileSync(p, 'utf8')
  } catch {
    throw new Error('The derived dataset could not be read')
  }
  let dataset: DerivedDataset
  try {
    dataset = JSON.parse(text) as DerivedDataset
  } catch {
    throw new Error('The derived dataset is not valid JSON')
  }
  // Checked on every call, so an exclusion saved while the server runs takes effect at
  // once (release-S2). The refusal is value-free and reaches the client as it is.
  const refusal = exclusionRefusal(dataset, currentExclusions(dir, env))
  if (refusal) throw new PublicDatasetError(refusal)
  return dataset
}

/**
 * The options "mcp" hands to the MCP server: a loader that re-reads derived.json on every
 * call (loadDatasetForMcp), and the package version (McpOptions.version, reported to MCP
 * clients).
 */
export function createMcpOptions(
  dir: string,
  version: string = readPackageVersion(REPO_ROOT),
  opts: { includeUntrustedText?: boolean; env?: CliIo['env'] } = {},
): {
  loadDataset: () => DerivedDataset
  version: string
  includeUntrustedText?: boolean
  secrets: readonly (string | undefined)[]
} {
  const env = opts.env ?? {}
  return {
    loadDataset: () => loadDatasetForMcp(dir, env),
    version,
    // The same literal scrub as the CLI's output: the token value from the environment.
    secrets: [env[TOKEN_ENV]],
    ...(opts.includeUntrustedText === true ? { includeUntrustedText: true } : {}),
  }
}

async function cmdMcp(ctx: Ctx, includeUntrustedText: boolean): Promise<number> {
  const { runStdio } = await import('./mcp/index.ts')
  const dir = await dataDir(ctx)
  await requireKnownExclusions(ctx, dir, 'serve your data over MCP')
  // Every tool call checks the exclusions again; this only tells the operator early.
  const p = derivedPath(dir)
  if (existsSync(p)) {
    const refusal = derivedBytesRefusal(readFileSync(p), dir, ctx.io.env)
    if (refusal) ctx.o.err(`warning: every MCP tool call will be refused until derive runs. ${refusal}`)
  }
  await runStdio(createMcpOptions(dir, readPackageVersion(REPO_ROOT), { includeUntrustedText, env: ctx.io.env }))
  return EXIT_OK
}

function parseIntOption(name: string, raw: string, min: number, max: number): number {
  if (!/^\d+$/.test(raw.trim())) throw new CliError(`--${name} must be a whole number.`)
  const n = Number(raw)
  if (n < min || n > max) throw new CliError(`--${name} must be between ${min} and ${max}.`)
  return n
}

async function dispatch(ctx: Ctx, argv: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      force: { type: 'boolean', default: false },
      demo: { type: 'boolean', default: false },
      port: { type: 'string', default: '4173' },
      days: { type: 'string', default: String(DEMO_DAYS) },
      seed: { type: 'string', default: String(DEMO_SEED) },
      out: { type: 'string' },
      set: { type: 'string', multiple: true },
      'include-modeled': { type: 'boolean', default: false },
      'allow-remote': { type: 'boolean', default: false },
      'include-untrusted-text': { type: 'boolean', default: false },
      version: { type: 'boolean', short: 'v', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
  })
  const [command, a1, a2] = positionals
  if (values.version || command === 'version') {
    ctx.o.out(readPackageVersion(REPO_ROOT))
    return EXIT_OK
  }
  if (!command || values.help || command === 'help') {
    ctx.o.out(HELP)
    return EXIT_OK
  }
  switch (command) {
    case 'token':
      return cmdToken(ctx)
    case 'sync':
      return cmdSync(ctx, values.force)
    case 'derive':
      await runDerive(ctx, await dataDir(ctx))
      return EXIT_OK
    case 'probe':
      return cmdProbe(ctx)
    case 'status':
      return cmdStatus(ctx)
    case 'serve':
      await cmdServe(ctx, parseIntOption('port', values.port, 0, 65535), values.demo)
      return EXIT_OK
    case 'demo':
      return cmdDemo(ctx, {
        days: parseIntOption('days', values.days, 1, 3660),
        seed: parseIntOption('seed', values.seed, 0, 2 ** 31 - 1),
        outDir: values.out ? resolve(values.out) : DEMO_DIR,
      })
    case 'settings':
      return cmdSettings(ctx, a1, a2)
    case 'exclude':
      return cmdExclude(ctx, a1)
    case 'otlp':
      return cmdOtlp(ctx, values['include-modeled'], values['allow-remote'])
    case 'context':
      return cmdContext(ctx, a1, a2, values.set ?? [])
    case 'mcp':
      return cmdMcp(ctx, values['include-untrusted-text'])
    default:
      throw new CliError(`Unknown command "${command}". Run "opentoiletemetry help".`)
  }
}

/**
 * Run one command and resolve with its exit code. Failures are printed as a single
 * redacted "error: ..." line; nothing is thrown. "serve" resolves once listening and
 * leaves the server running; "mcp" resolves when the stdio session is connected.
 */
export async function main(argv: string[], io: CliIo = processIo()): Promise<number> {
  const ctx: Ctx = { io, o: createOutput(io) }
  // The environment token is a literal secret for every command, whatever its shape, so an
  // opaque token is scrubbed from all output even by commands that never load it.
  ctx.o.addSecret(io.env[TOKEN_ENV])
  try {
    return await dispatch(ctx, argv)
  } catch (e) {
    ctx.o.err(`error: ${errorLine(e)}`, e instanceof CliError ? e.hint : undefined)
    return exitCodeFor(e)
  }
}

const invokedDirectly =
  process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (invokedDirectly || process.env['OTM_CLI_ENTRY'] === '1') {
  // "opentoiletemetry status | head" closes the pipe early. Ignore EPIPE so the command
  // finishes what it is doing (a sync must still commit and release its lock) instead of
  // dying on an unhandled stream error; further output to the closed pipe is dropped.
  for (const stream of [process.stdout, process.stderr]) {
    stream.on('error', (err: NodeJS.ErrnoException) => {
      if (err.code !== 'EPIPE' && err.code !== 'ERR_STREAM_DESTROYED') throw err
    })
  }
  void main(process.argv.slice(2)).then((code) => {
    process.exitCode = code
  })
}
