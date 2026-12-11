/**
 * Adversarial properties of the sync layer.
 *
 * Each invariant listed at the top of store.ts (I1 to I9) is checked here as a property
 * over RANDOM sequences of operations, not as one example per bug: syncs against a
 * changing upstream, refusals, poisoned responses, crashes (an fs call that throws at a
 * random point of a run), damaged and planted files, debris of dead processes, and
 * settings that come and go. After EVERY step the whole data directory is inspected with
 * oracles that are written independently of the code under test.
 *
 * The sequences are seeded, so a failure names its seed and step and replays exactly.
 * Synthetic data only; every token uses the thr_pat_test_ prefix.
 */
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs, {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import type { ThroneSession } from '../contracts/throne.ts'
import { canonicalJson } from './canonical.ts'
import { createThroneClient } from './client.ts'
import { EXCLUSIONS_FILE, loadSettingsWithProblems, saveSettings } from './config.ts'
import { AccountMismatchError, InvalidSettingsError, RawStoreError, SyncLockedError } from './errors.ts'
import { LOCK_FILE, RECLAIM_PREFIX } from './lock.ts'
import { forgetCredentials } from './redact.ts'
import { EMPTY_LIST_WARNING, UNATTRIBUTED_LIST_WARNING, runSync } from './run.ts'
import type { SyncResult } from './run.ts'
import { blobPath, blobsDir, describeStore, indexPath, loadCurrentSessions, loadRawIndex, openRawStore } from './store.ts'
import {
  TEST_BASE,
  TEST_TOKEN,
  TEST_USER,
  createFakeThrone,
  fakeTime,
  jsonResponse,
  makeSession,
  makeTempDir,
  removeDir,
  summaryOf,
} from './test-support.ts'
import type { FakeThrone } from './test-support.ts'

// ---------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------

/**
 * The default size keeps this file at a few seconds. For a deeper search set
 * OTM_ADVERSARIAL_SEEDS (a multiple of 4) and OTM_ADVERSARIAL_STEPS, for example
 * OTM_ADVERSARIAL_SEEDS=2000 OTM_ADVERSARIAL_STEPS=80 npx vitest run src/sync/adversarial.test.ts
 */
function sizeFromEnv(name: string, fallback: number): number {
  const n = Number(process.env[name])
  return Number.isInteger(n) && n > 0 ? n : fallback
}
const SEEDS = Math.max(4, sizeFromEnv('OTM_ADVERSARIAL_SEEDS', 24) & ~3)
const STEPS = sizeFromEnv('OTM_ADVERSARIAL_STEPS', 36)
const ID_POOL = 9
const OTHER_USER = 'user-OTHER-B'
const SECRET_MARK = 'thr_pat_'

type Rnd = (() => number) & { int(n: number): number; pick<T>(list: readonly T[]): T; chance(p: number): boolean }

/** mulberry32: small, fast, good enough, and the same on every platform. */
function prng(seed: number): Rnd {
  let a = seed >>> 0
  const next = (): number => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  const rnd = next as Rnd
  rnd.int = (n) => Math.floor(next() * n)
  rnd.pick = (list) => list[Math.floor(next() * list.length)]!
  rnd.chance = (p) => next() < p
  return rnd
}

const dirs: string[] = []
function tmp(): string {
  const d = makeTempDir('otm-adv-')
  dirs.push(d)
  return d
}
afterEach(() => {
  vi.restoreAllMocks()
  forgetCredentials()
})
afterAll(() => {
  while (dirs.length) removeDir(dirs.pop()!)
})

let cachedDeadPid = 0
/** The pid of a process that has exited. (Reuse within the test run is very unlikely.) */
function deadPid(): number {
  if (cachedDeadPid === 0) cachedDeadPid = spawnSync(process.execPath, ['-e', '0']).pid ?? 0
  expect(cachedDeadPid).toBeGreaterThan(0)
  return cachedDeadPid
}

function errnoError(code: string): NodeJS.ErrnoException {
  const e: NodeJS.ErrnoException = new Error(code + ': injected')
  e.code = code
  return e
}

function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

/** Nanoseconds of the start instants this test generates, computed without the code under test. */
interface Upstream {
  session: ThroneSession
  startNanos: bigint
}

interface World {
  seed: number
  rnd: Rnd
  /** the data directory under test */
  d: string
  /** a directory that looks like a git checkout; nothing may ever be written into it */
  checkout: string
  api: FakeThrone
  upstream: Map<string, Upstream>
  /** per session id: its start, which never changes, also across a delete and a return */
  starts: Map<string, { startTime: string; startNanos: bigint }>
  /** per session id: every detail text the API served that a correct store may hold */
  clean: Map<string, Set<string>>
  /** blob file names the TEST wrote or damaged (the store did not choose their content) */
  tampered: Set<string>
  /** files that do not belong to this program, with their content; they must survive */
  unrelated: Map<string, string>
  tick: number
  trace: string[]
}

function newWorld(seed: number): World {
  const checkout = tmp()
  mkdirSync(join(checkout, '.git'))
  mkdirSync(join(checkout, 'x'))
  const w: World = {
    seed,
    rnd: prng(seed),
    d: tmp(),
    checkout,
    api: createFakeThrone([]),
    upstream: new Map(),
    starts: new Map(),
    clean: new Map(),
    tampered: new Set(),
    unrelated: new Map(),
    tick: 0,
    trace: [],
  }
  for (let i = 0; i < 3; i++) addOrUpdateUpstream(w)
  return w
}

function addOrUpdateUpstream(w: World): void {
  const n = 1 + w.rnd.int(ID_POOL)
  const id = makeSession(n).id
  const known = w.upstream.get(id)
  w.tick++
  const updated = new Date(Date.UTC(2026, 11, 1) + w.tick * 1000).toISOString()
  if (known !== undefined) {
    known.session = { ...known.session, updated, scores: { hydrationScore: w.rnd.int(5) } }
    return
  }
  let start = w.starts.get(id)
  if (start === undefined) {
    // Start instants crowd into three seconds with fractions of 0 to 9 digits, so that
    // sub-millisecond neighbours and equal instants in different spellings both occur.
    const second = w.rnd.int(3)
    const digits = w.rnd.int(10)
    let fraction = ''
    for (let k = 0; k < digits; k++) fraction += String(w.rnd.int(10))
    start = {
      startTime: '2026-06-01T12:00:0' + second + (fraction === '' ? '' : '.' + fraction) + 'Z',
      startNanos: BigInt(second) * 1_000_000_000n + BigInt((fraction + '000000000').slice(0, 9)),
    }
    w.starts.set(id, start)
  }
  w.upstream.set(id, { session: makeSession(n, { startTime: start.startTime, updated }), startNanos: start.startNanos })
}

function removeUpstream(w: World): void {
  if (w.upstream.size <= 1) return
  w.upstream.delete(w.rnd.pick([...w.upstream.keys()]))
}

/** Point the fake API at the current upstream and remember what it will serve. */
function publish(w: World): void {
  w.api.sessions = [...w.upstream.values()].map((u) => u.session)
  w.api.script.length = 0
  w.api.detailText.clear()
  for (const u of w.upstream.values()) {
    // Some bodies are served in a non-canonical layout: the store must keep those bytes.
    const text = w.rnd.chance(0.3) ? JSON.stringify(u.session, null, 1 + w.rnd.int(3)) : JSON.stringify(u.session)
    w.api.detailText.set(u.session.id, text)
    let set = w.clean.get(u.session.id)
    if (set === undefined) w.clean.set(u.session.id, (set = new Set()))
    set.add(text)
  }
}

type Outcome = { result: SyncResult; error?: undefined } | { result?: undefined; error: unknown }

async function run(w: World, opts: { dataDir?: string; force?: boolean } = {}): Promise<Outcome> {
  const time = fakeTime()
  const client = createThroneClient({
    token: TEST_TOKEN,
    base: TEST_BASE,
    fetch: w.api.fetch,
    sleep: time.sleep,
    clock: time.clock,
    random: () => 0.5,
    log: () => {},
  })
  w.tick++
  const at = new Date(Date.UTC(2027, 0, 1) + w.tick * 1000)
  try {
    const result = await runSync({
      dataDir: opts.dataDir ?? w.d,
      client,
      now: () => at,
      log: () => {},
      force: opts.force ?? false,
    })
    return { result }
  } catch (error) {
    return { error }
  }
}

const isList = (url: URL) => url.pathname === '/personal/v1/me/sessions'
const isMe = (url: URL) => url.pathname === '/personal/v1/me'
const isDetailOf = (id: string) => (url: URL) => url.pathname === '/personal/v1/me/sessions/' + id

// ---------------------------------------------------------------------------
// Oracles: what must hold after EVERY step
// ---------------------------------------------------------------------------

interface View {
  indexBytes: string | null
  userId: string | null
  syncedAt: string | null
  /** id -> missingSince, for entries that have one */
  missing: Record<string, string>
  /** id -> hashes of its versions, in order */
  versions: Record<string, string[]>
  current: string
}

function view(w: World): View {
  const bytes = existsSync(indexPath(w.d)) ? readFileSync(indexPath(w.d), 'utf8') : null
  const index = loadRawIndex(w.d)
  const missing: Record<string, string> = {}
  const versions: Record<string, string[]> = {}
  for (const [id, e] of Object.entries(index?.sessions ?? {})) {
    if (e.missingSince !== undefined) missing[id] = e.missingSince
    versions[id] = e.versions.map((v) => v.hash)
  }
  return {
    indexBytes: bytes,
    userId: index?.userId ?? null,
    syncedAt: index?.syncedAt ?? null,
    missing,
    versions,
    current: JSON.stringify(loadCurrentSessions(w.d, { ignoreUnknownExclusions: true }).sessions),
  }
}

function samePresence(a: View, b: View): boolean {
  return a.syncedAt === b.syncedAt && JSON.stringify(a.missing) === JSON.stringify(b.missing)
}

/** The store agrees exactly with the upstream: what a full, clean sync must produce. */
function converged(w: World): boolean {
  const index = loadRawIndex(w.d)
  if (index === null) return false
  const current = loadCurrentSessions(w.d, { ignoreUnknownExclusions: true })
  if (current.problems.length > 0) return false
  const want = [...w.upstream.values()].map((u) => canonicalJson(u.session)).sort()
  const got = current.sessions.map((s) => canonicalJson(s)).sort()
  if (JSON.stringify(want) !== JSON.stringify(got)) return false
  for (const [id, e] of Object.entries(index.sessions)) {
    if (w.upstream.has(id) !== (e.missingSince === undefined)) return false
  }
  return true
}

/** The exclusion list as an independent reader sees it: the ids, or how it fails. */
function exclusionOracle(w: World): { kind: 'list'; ids: string[] } | { kind: 'none' } | { kind: 'unknown' } {
  const strings = (v: unknown): string[] | null =>
    Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x !== '') : null
  const settingsPath = join(w.d, 'settings.json')
  const sidecarPath = join(w.d, EXCLUSIONS_FILE)
  let settingsPresent = false
  try {
    const text = readFileSync(settingsPath, 'utf8')
    settingsPresent = true
    const parsed: unknown = JSON.parse(text)
    if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const field = (parsed as Record<string, unknown>).excludedSessionIds
      if (field === undefined) return { kind: 'none' }
      const ids = strings(field)
      if (ids !== null) return { kind: 'list', ids }
    }
  } catch {
    // unreadable or absent: fall through to the saved list
  }
  let sidecarPresent = false
  try {
    const text = readFileSync(sidecarPath, 'utf8')
    sidecarPresent = true
    const parsed: unknown = JSON.parse(text)
    if (parsed !== null && typeof parsed === 'object') {
      const ids = strings((parsed as Record<string, unknown>).excludedSessionIds)
      if (ids !== null) return { kind: 'list', ids }
    }
  } catch {
    // damaged or absent
  }
  if (!settingsPresent && !sidecarPresent) return { kind: 'none' }
  return { kind: 'unknown' }
}

function checkInvariants(w: World, before: View | null, label: string): void {
  const where = 'seed ' + w.seed + ', ' + label + '\n  trace: ' + w.trace.slice(-6).join(' | ')

  // I1: nothing was ever written into the checkout, by any route.
  expect(readdirSync(w.checkout).sort(), 'I1 ' + where).toEqual(['.git', 'x'])
  expect(readdirSync(join(w.checkout, 'x')), 'I1 ' + where).toEqual([])
  expect(readdirSync(join(w.checkout, '.git')), 'I1 ' + where).toEqual([])

  // I9: what is on disk loads with the module's own readers.
  const index = loadRawIndex(w.d)
  const servedAll = loadCurrentSessions(w.d, { ignoreUnknownExclusions: true })

  // I2 and I4 at the reader: every session handed on is ours, is the session its entry
  // names, is free of tokens, and is byte for byte a body the API served for that id.
  for (const s of servedAll.sessions) {
    expect(s.userId, 'I2 owner ' + where).toBe(TEST_USER)
    const entry = index?.sessions[s.id]
    expect(entry, 'I2 entry ' + where).toBeDefined()
    expect(entry!.missingSince, 'I2 missing entries are not current ' + where).toBeUndefined()
    const hash = entry!.versions.at(-1)!.hash
    const text = readFileSync(blobPath(w.d, hash), 'utf8')
    expect(text.includes(SECRET_MARK), 'I2 token ' + where).toBe(false)
    expect(w.clean.get(s.id)?.has(text), 'I4 served bytes ' + where + ' id ' + s.id).toBe(true)
    expect(lstatSync(blobPath(w.d, hash)).isFile(), 'I1 no link ' + where).toBe(true)
  }
  expect(new Set(servedAll.sessions.map((s) => s.id)).size, 'one body per id ' + where).toBe(servedAll.sessions.length)
  for (const line of servedAll.problems) {
    expect(/sess-\d{4}|thr_pat_|user-/.test(line), 'problems carry no values ' + where + ': ' + line).toBe(false)
  }

  // I4 at the writer: every blob the STORE chose to write holds served bytes and no token.
  if (existsSync(blobsDir(w.d))) {
    const allClean = new Set<string>()
    for (const set of w.clean.values()) for (const t of set) allClean.add(sha256(t))
    for (const name of readdirSync(blobsDir(w.d))) {
      if (w.tampered.has(name) || !name.endsWith('.json') || name.startsWith('.')) continue
      const st = lstatSync(join(blobsDir(w.d), name))
      expect(st.isFile(), 'blob is a regular file ' + where).toBe(true)
      const text = readFileSync(join(blobsDir(w.d), name), 'utf8')
      expect(allClean.has(sha256(text)), 'I4 blob holds served bytes ' + where + ' ' + name.slice(0, 12)).toBe(true)
    }
  }
  // No file the store wrote anywhere carries a token (the test's own plants are excluded).
  const indexText = existsSync(indexPath(w.d)) ? readFileSync(indexPath(w.d), 'utf8') : ''
  expect(indexText.includes(SECRET_MARK), 'index holds no token ' + where).toBe(false)
  expect(indexText.includes(OTHER_USER), 'index holds no foreign owner ' + where).toBe(false)

  // I5: the order is by instant at full precision, then id.
  for (let i = 1; i < servedAll.sessions.length; i++) {
    const a = servedAll.sessions[i - 1]!
    const b = servedAll.sessions[i]!
    const na = w.starts.get(a.id)!.startNanos
    const nb = w.starts.get(b.id)!.startNanos
    expect(na < nb || (na === nb && a.id < b.id), 'I5 order ' + where + ': ' + a.startTime + ' then ' + b.startTime).toBe(
      true,
    )
  }

  // I6: what derive is given never includes a session the last known list excludes.
  const oracle = exclusionOracle(w)
  const loaded = loadSettingsWithProblems(w.d)
  const forDerive = loadCurrentSessions(w.d)
  const deriveInput = forDerive.sessions.map((s) => s.id).filter((id) => !loaded.settings.excludedSessionIds.includes(id))
  if (oracle.kind === 'unknown') {
    expect(forDerive.sessions, 'I6 unknown list means no sessions ' + where).toEqual([])
    expect(loaded.exclusions, 'I6 ' + where).toBe('unknown')
  } else if (oracle.kind === 'list') {
    for (const id of oracle.ids) expect(deriveInput.includes(id), 'I6 excluded id reached derive ' + where).toBe(false)
    expect(forDerive.sessions.length, 'I6 a known list withholds nothing else ' + where).toBe(servedAll.sessions.length)
  } else {
    expect(deriveInput.length, 'I6 no list, nothing excluded ' + where).toBe(servedAll.sessions.length)
  }

  // I7 (housekeeping) and gate2-12: files that are not ours are still there, unchanged.
  for (const [path, content] of w.unrelated) {
    expect(existsSync(path), 'unrelated file survives ' + where + ' ' + path).toBe(true)
    expect(readFileSync(path, 'utf8'), 'unrelated file unchanged ' + where).toBe(content)
  }

  if (before !== null) {
    // Append only: no entry and no version ever disappears or changes place, and an
    // existing owner is never replaced (I3).
    const after = view(w)
    for (const [id, hashes] of Object.entries(before.versions)) {
      expect(after.versions[id]?.slice(0, hashes.length), 'append only ' + where + ' ' + id).toEqual(hashes)
    }
    if (before.userId !== null) expect(after.userId, 'I3 owner never changes ' + where).toBe(before.userId)
    else expect([null, TEST_USER], 'owner is the token account ' + where).toContain(after.userId)
  }
}

/** I7: whatever happened, the lock is not stuck: a writer can take it right now. */
function checkLockIsFree(w: World, label: string): void {
  const store = openRawStore(w.d)
  try {
    store.acquireLock()
  } catch (err) {
    throw new Error('seed ' + w.seed + ', ' + label + ': the lock is stuck: ' + String(err))
  }
  store.releaseLock()
  expect(existsSync(join(w.d, LOCK_FILE)), 'released ' + label).toBe(false)
}

// ---------------------------------------------------------------------------
// Operations
// ---------------------------------------------------------------------------

type Op = (w: World, before: View) => Promise<void> | void

const here = (w: World, name: string): string => 'seed ' + w.seed + ' step ' + w.trace.length + ' (' + name + ')'

/** A clean, complete sync: must succeed and must make the store equal the upstream. */
const cleanSync: Op = async (w) => {
  publish(w)
  const out = await run(w, { force: w.rnd.chance(0.15) })
  expect(out.error, here(w, 'clean sync')).toBeUndefined()
  expect(out.result!.ok, here(w, 'clean sync') + ' ' + JSON.stringify(out.result)).toBe(true)
  expect(converged(w), here(w, 'clean sync converges')).toBe(true)
  expect(loadRawIndex(w.d)!.syncedAt, here(w, 'syncedAt advances')).not.toBeNull()
  // I9: everything the store manages is private again, whatever the modes were before.
  for (const dir of [w.d, join(w.d, 'raw'), blobsDir(w.d)]) {
    expect(lstatSync(dir).mode & 0o777, here(w, 'directory mode')).toBe(0o700)
  }
  for (const name of readdirSync(blobsDir(w.d))) {
    const st = lstatSync(join(blobsDir(w.d), name))
    if (st.isFile()) expect(st.mode & 0o777, here(w, 'blob mode ' + name.slice(0, 12))).toBe(0o600)
  }
  expect(lstatSync(indexPath(w.d)).mode & 0o777, here(w, 'index mode')).toBe(0o600)
}

/** A run that must be refused or must fail before it could decide anything (I3). */
const refusedSync: Op = async (w, before) => {
  publish(w)
  const kind = w.rnd.pick([
    'all rows foreign',
    'unowned rows, foreign details',
    'another account answers /me',
    'list fails',
    'list page carries an error',
    'list repeats a member',
    'list page echoes the token',
    'unauthorized',
  ] as const)
  const rows = w.api.sessions.map(summaryOf)
  let expectMismatch = false
  switch (kind) {
    case 'all rows foreign':
      w.api.script.push((r) => (isList(r.url) ? jsonResponse({ sessions: rows.map((s) => ({ ...s, userId: OTHER_USER })) }) : undefined))
      expectMismatch = true
      break
    case 'unowned rows, foreign details': {
      w.api.script.push((r) =>
        isList(r.url) ? jsonResponse({ sessions: rows.map(({ userId: _u, ...s }) => ({ ...s, updated: 'changed' })) }) : undefined,
      )
      for (const s of w.api.sessions) w.api.detailText.set(s.id, JSON.stringify({ ...s, userId: OTHER_USER }))
      expectMismatch = true
      break
    }
    case 'another account answers /me':
      w.api.script.push((r) => (isMe(r.url) ? jsonResponse({ id: OTHER_USER }) : undefined))
      expectMismatch = true
      break
    case 'list fails':
      for (let i = 0; i < 12; i++) w.api.script.push((r) => (isList(r.url) ? jsonResponse({}, 503) : undefined))
      break
    case 'list page carries an error':
      w.api.script.push((r) => (isList(r.url) ? jsonResponse({ sessions: [], error: { code: 'x' } }) : undefined))
      break
    case 'list repeats a member':
      w.api.script.push((r) =>
        isList(r.url) ? new Response('{"sessions":' + JSON.stringify(rows) + ',"sessions":[]}', { status: 200 }) : undefined,
      )
      break
    case 'list page echoes the token':
      w.api.script.push((r) => (isList(r.url) ? jsonResponse({ sessions: rows, debug: TEST_TOKEN }) : undefined))
      break
    case 'unauthorized':
      w.api.script.push((r) => (isMe(r.url) ? jsonResponse({ error: { code: 'UNAUTHENTICATED' } }, 401) : undefined))
      break
  }
  w.trace[w.trace.length - 1] += ': ' + kind
  const out = await run(w, { force: w.rnd.chance(0.3) })
  expect(out.error, here(w, kind) + ' must throw').toBeDefined()
  if (expectMismatch) expect(out.error, here(w, kind)).toBeInstanceOf(AccountMismatchError)
  expect(String((out.error as Error).message).includes(SECRET_MARK + 'test'), 'no token in the error').toBe(false)
  // I3 in full: not one byte of the index changed, and derive reads what it read before.
  const after = view(w)
  expect(after.indexBytes, 'I3 ' + here(w, kind)).toBe(before.indexBytes)
  expect(after.current, 'I3 ' + here(w, kind)).toBe(before.current)
}

/** A complete list of ours in which ONE detail is hostile or broken. */
const poisonedSync: Op = async (w, before) => {
  publish(w)
  const victim = w.rnd.pick(w.api.sessions)
  const good = JSON.stringify(victim)
  const escaped = TEST_TOKEN.replace('_', '\\u005f')
  const kind = w.rnd.pick([
    'token',
    'escaped token in a duplicate member',
    'duplicate member',
    'no owner',
    'empty owner',
    'foreign owner',
    'wrong id',
    'byte order mark',
    'invalid utf-8',
    'nested too deeply',
    'not json',
    'server error',
    'not found',
  ] as const)
  const respond = (body: string | Buffer, status = 200): void => {
    const payload = typeof body === 'string' ? body : new Uint8Array(body)
    w.api.script.push((r) => (isDetailOf(victim.id)(r.url) ? new Response(payload, { status }) : undefined))
  }
  switch (kind) {
    case 'token':
      respond(JSON.stringify({ ...victim, note: TEST_TOKEN }))
      break
    case 'escaped token in a duplicate member':
      respond(good.slice(0, -1) + ',"note":"' + escaped + '","note":"clean"}')
      break
    case 'duplicate member':
      respond('{"userId":"' + OTHER_USER + '",' + good.slice(1))
      break
    case 'no owner': {
      const { userId: _u, ...rest } = victim
      respond(JSON.stringify(rest))
      break
    }
    case 'empty owner':
      respond(JSON.stringify({ ...victim, userId: '' }))
      break
    case 'foreign owner':
      respond(JSON.stringify({ ...victim, userId: OTHER_USER }))
      break
    case 'wrong id':
      respond(JSON.stringify({ ...victim, id: 'sess-9999' }))
      break
    case 'byte order mark':
      respond(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(good)]))
      break
    case 'invalid utf-8': {
      const bytes = Buffer.from(good)
      bytes[bytes.indexOf('COMPLETE') + 2] = 0xff
      respond(bytes)
      break
    }
    case 'nested too deeply':
      respond(good.slice(0, -1) + ',"x":' + '['.repeat(5000) + ']'.repeat(5000) + '}')
      break
    case 'not json':
      respond(good.slice(0, -5))
      break
    case 'server error':
      for (let i = 0; i < 12; i++) respond('{}', 500)
      break
    case 'not found':
      respond('{"error":{"code":"NOT_FOUND"}}', 404)
      break
  }
  w.trace[w.trace.length - 1] += ': ' + kind + ' for ' + victim.id
  // Force the fetch: an unchanged session would not be requested at all.
  const out = await run(w, { force: true })
  expect(out.error, here(w, kind)).toBeUndefined()
  const result = out.result!
  const stored = before.versions[victim.id] !== undefined
  expect(result.errors.map((e) => e.id), here(w, kind)).toEqual([victim.id])
  // Only a 404 for a session of which nothing is stored is benign.
  expect(result.ok, here(w, kind) + ' ' + JSON.stringify(result)).toBe(kind === 'not found' && !stored)
  const after = view(w)
  if (!result.ok) expect(after.syncedAt, 'I3 syncedAt ' + here(w, kind)).toBe(before.syncedAt)
  // The victim got no new version, whatever was served for it.
  expect(after.versions[victim.id] ?? [], here(w, kind) + ' nothing stored').toEqual(before.versions[victim.id] ?? [])
}

/** The API answers with an empty list although the account has sessions. */
const emptyListSync: Op = async (w, before) => {
  publish(w)
  w.api.script.push((r) => (isList(r.url) ? jsonResponse({ sessions: [] }) : undefined))
  const out = await run(w)
  expect(out.error, here(w, 'empty list')).toBeUndefined()
  const after = view(w)
  const hadCurrent = JSON.parse(before.current).length > 0
  if (hadCurrent) {
    expect(out.result!.ok).toBe(false)
    expect(out.result!.warnings).toEqual([EMPTY_LIST_WARNING])
    expect(samePresence(before, after), 'I3 ' + here(w, 'empty list')).toBe(true)
    expect(after.current, 'I3 ' + here(w, 'empty list')).toBe(before.current)
  }
}

/** A list that nothing ties to the account, with details that cannot be verified. */
const unattributedSync: Op = async (w, before) => {
  publish(w)
  const rows = w.api.sessions.map(({ id }) => ({ id, updated: 'changed' }))
  w.api.script.push((r) => (isList(r.url) ? jsonResponse({ sessions: rows.slice(0, 1) }) : undefined))
  const only = rows[0]!
  w.api.script.push((r) => (isDetailOf(only.id)(r.url) ? jsonResponse({ id: only.id }) : undefined))
  const out = await run(w)
  expect(out.error, here(w, 'unattributed')).toBeUndefined()
  expect(out.result!.ok).toBe(false)
  const after = view(w)
  expect(samePresence(before, after), 'I3 ' + here(w, 'unattributed') + ' ' + JSON.stringify(out.result)).toBe(true)
  if (Object.keys(before.versions).some((id) => id !== only.id && before.missing[id] === undefined)) {
    expect(out.result!.warnings).toContain(UNATTRIBUTED_LIST_WARNING)
  }
}

const FS_CALLS = [
  'openSync',
  'closeSync',
  'writeSync',
  'fsyncSync',
  'renameSync',
  'linkSync',
  'unlinkSync',
  'mkdirSync',
  'chmodSync',
  'readFileSync',
  'readSync',
  'statSync',
  'lstatSync',
  'fstatSync',
  'readdirSync',
  'rmSync',
  'realpathSync',
] as const

/** A crash: one fs call, chosen at random, throws at a random point of an otherwise clean run. */
const crashedSync: Op = async (w, before) => {
  publish(w)
  const name = w.rnd.pick(FS_CALLS)
  const at = 1 + w.rnd.int(name === 'openSync' || name === 'closeSync' ? 60 : 25)
  const code = w.rnd.pick(['EIO', 'ENOSPC', 'EACCES'] as const)
  w.trace[w.trace.length - 1] += ': ' + name + ' #' + at + ' ' + code
  let calls = 0
  let fired = false
  const real = fs[name] as (...a: unknown[]) => unknown
  vi.spyOn(fs, name).mockImplementation(((...a: unknown[]) => {
    calls++
    if (calls === at) {
      fired = true
      throw errnoError(code)
    }
    return real.apply(fs, a)
  }) as never)
  const out = await run(w, { force: w.rnd.chance(0.3) })
  vi.restoreAllMocks()
  const after = view(w)
  if (!fired) {
    expect(out.error, here(w, 'crash that never fired')).toBeUndefined()
    expect(converged(w)).toBe(true)
    return
  }
  // I8: a failed fsync or rename is never swallowed. (EACCES on a directory fsync is not
  // a durability failure on every platform, so only the unambiguous codes are asserted.)
  if ((name === 'fsyncSync' || name === 'renameSync' || name === 'writeSync') && code !== 'EACCES') {
    expect(out.error, 'I8 ' + here(w, name) + ' was swallowed').toBeDefined()
  }
  if (out.error !== undefined) {
    expect(String((out.error as Error).message).includes(SECRET_MARK), 'no token in the error').toBe(false)
    // I3: a failed run decided nothing about presence or completeness. The one exception
    // is a failure AFTER the final index was renamed into place (its directory fsync, or
    // releasing the lock): then the complete outcome is on disk, and never a mixture.
    expect(samePresence(before, after) || converged(w), 'I3 ' + here(w, name) + ' left a partial outcome').toBe(true)
  } else if (out.result!.ok) {
    expect(converged(w), here(w, name) + ' reported ok without converging').toBe(true)
  } else {
    expect(after.syncedAt, 'I3 ' + here(w, name)).toBe(before.syncedAt)
  }
}

/** I1: every route into a checkout is refused, and the refusal changes nothing. */
const gateProbe: Op = async (w, before) => {
  publish(w)
  const kind = w.rnd.pick(['data directory inside a checkout', 'raw is a link', 'blobs is a link', 'derived is a link'] as const)
  w.trace[w.trace.length - 1] += ': ' + kind
  const requests = w.api.requests.length
  if (kind === 'data directory inside a checkout') {
    const out = await run(w, { dataDir: join(w.checkout, 'x', 'data') })
    expect(out.error, here(w, kind)).toBeInstanceOf(InvalidSettingsError)
    expect(() => saveSettings(join(w.checkout, 'x', 'data'), { skin: 'x' })).toThrow(InvalidSettingsError)
    expect(() => openRawStore(join(w.checkout, 'x', 'data')).acquireLock()).toThrow(InvalidSettingsError)
  } else {
    const rel = kind === 'raw is a link' ? 'raw' : kind === 'blobs is a link' ? join('raw', 'blobs') : 'derived'
    const path = join(w.d, rel)
    const moved = path + '.moved-by-test'
    const existed = existsSync(path)
    if (kind === 'blobs is a link' && !existsSync(join(w.d, 'raw'))) mkdirSync(join(w.d, 'raw'), { recursive: true })
    if (existed) renameSync(path, moved)
    symlinkSync(join(w.checkout, 'x'), path)
    try {
      const out = await run(w, { force: true })
      expect(out.error, here(w, kind)).toBeInstanceOf(InvalidSettingsError)
      expect(() => saveSettings(w.d, { skin: 'x' }), here(w, kind)).toThrow(InvalidSettingsError)
    } finally {
      rmSync(path)
      if (existed) renameSync(moved, path)
    }
  }
  // Refused before the token was sent anywhere.
  expect(w.api.requests.length, 'no request ' + here(w, kind)).toBe(requests)
  expect(view(w).indexBytes, 'I3 ' + here(w, kind)).toBe(before.indexBytes)
}

/** Another writer holds the lock: the run is refused and changes nothing. */
const lockedSync: Op = async (w, before) => {
  publish(w)
  const holder = openRawStore(w.d)
  holder.acquireLock()
  try {
    const out = await run(w, { force: true })
    expect(out.error, here(w, 'locked')).toBeInstanceOf(SyncLockedError)
    expect(view(w).indexBytes).toBe(before.indexBytes)
  } finally {
    holder.releaseLock()
  }
  // A handle that gave the lock up cannot write any more (gate2-11).
  expect(() => holder.commit()).toThrow(RawStoreError)
}

/** Debris of processes that died at arbitrary points of taking or reclaiming the lock. */
const deadDebris: Op = (w) => {
  const dead = deadPid()
  const nonce = (): string => Array.from({ length: 32 }, () => w.rnd.int(16).toString(16)).join('')
  const rec = (n: string): string => JSON.stringify({ pid: dead, nonce: n, startedAt: '2026-12-01T00:00:00.000Z' }) + '\n'
  const old = new Date(Date.now() - 3_600_000)
  const plant = (name: string, content: string): void => {
    writeFileSync(join(w.d, name), content)
    utimesSync(join(w.d, name), old, old)
  }
  const first = nonce()
  const lockKind = w.rnd.pick(['record', 'bare pid', 'empty', 'none'] as const)
  if (lockKind === 'record') plant(LOCK_FILE, rec(first))
  else if (lockKind === 'bare pid') plant(LOCK_FILE, String(dead) + '\n')
  else if (lockKind === 'empty') plant(LOCK_FILE, '')
  if (lockKind === 'record') {
    // A chain of reclaimers that each died holding the right to remove the one before.
    let target = first
    const hops = w.rnd.int(25)
    for (let i = 0; i < hops; i++) {
      const next = nonce()
      plant(RECLAIM_PREFIX + target, rec(next))
      target = next
    }
  }
  for (let i = w.rnd.int(3); i > 0; i--) {
    const n = nonce()
    plant('.sync.lock.' + n + '.tmp', w.rnd.chance(0.5) ? rec(n) : '')
  }
  w.trace[w.trace.length - 1] += ': lock ' + lockKind
}

/** Files that only look like ours. They belong to the user and must never be removed. */
const unrelatedFiles: Op = (w) => {
  const hex = (): string => Array.from({ length: 12 }, () => w.rnd.int(16).toString(16)).join('')
  const candidates = [
    join(w.d, '.notes.' + hex() + '.tmp'),
    join(w.d, '.settings.yaml.' + hex() + '.tmp'),
    join(w.d, '.settings.json.' + hex() + '.tmp.bak'),
    join(w.d, '.sync.lock.notes.tmp'),
    join(w.d, '.sync.lock.reclaim.notes'),
    join(w.d, 'sync.lock.bak'),
    join(w.d, 'raw', '.notes.' + hex() + '.tmp'),
    join(w.d, 'raw', '.index.json.bak.' + hex() + '.tmp'),
    join(w.d, 'raw', 'blobs', '.notes.' + hex() + '.tmp'),
    join(w.d, 'raw', 'blobs', 'README.txt'),
  ]
  const path = w.rnd.pick(candidates)
  if (!existsSync(join(path, '..'))) return
  const content = 'not yours ' + hex()
  writeFileSync(path, content)
  const old = new Date(Date.now() - 3_600_000)
  utimesSync(path, old, old)
  w.unrelated.set(path, content)
}

/** Damage or replace what is on disk, as a crash, an editor or an earlier build could. */
const tamper: Op = (w) => {
  const index = loadRawIndex(w.d)
  const ids = Object.keys(index?.sessions ?? {})
  if (index === null || ids.length === 0) return
  const id = w.rnd.pick(ids)
  const entry = index.sessions[id]!
  const last = entry.versions.at(-1)!
  const path = blobPath(w.d, last.hash)
  const kind = w.rnd.pick([
    'truncate',
    'flip',
    'remove',
    'link to an outside file',
    'legacy foreign version',
    'legacy token version',
    'legacy version without an owner',
    'own temp files',
    'loose modes',
  ] as const)
  w.trace[w.trace.length - 1] += ': ' + kind + ' ' + id
  const name = last.hash + '.json'
  const plantVersion = (body: Record<string, unknown>): void => {
    const text = JSON.stringify(body)
    const hash = createHash('sha256').update(canonicalJson(JSON.parse(text)), 'utf8').digest('hex')
    writeFileSync(blobPath(w.d, hash), text)
    w.tampered.add(hash + '.json')
    const raw = JSON.parse(readFileSync(indexPath(w.d), 'utf8')) as {
      sessions: Record<string, { versions: unknown[] }>
    }
    raw.sessions[id]!.versions.push({ hash, updated: last.updated, fetchedAt: '2026-11-01T00:00:00Z' })
    writeFileSync(indexPath(w.d), JSON.stringify(raw))
  }
  let base: Record<string, unknown> | null = null
  try {
    if (lstatSync(path).isFile()) base = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>
  } catch {
    base = null // already removed or damaged by an earlier step
  }
  switch (kind) {
    case 'truncate':
      if (existsSync(path)) {
        writeFileSync(path, readFileSync(path, 'utf8').slice(0, 20))
        w.tampered.add(name)
      }
      break
    case 'flip':
      if (existsSync(path)) {
        writeFileSync(path, readFileSync(path, 'utf8').replace('COMPLETE', 'TAMPERED'))
        w.tampered.add(name)
      }
      break
    case 'remove':
      rmSync(path, { force: true })
      break
    case 'link to an outside file': {
      const outside = join(w.checkout, '..', 'otm-adv-outside-' + w.seed + '.json')
      if (base !== null) {
        writeFileSync(outside, JSON.stringify(base))
        dirs.push(outside)
        rmSync(path, { force: true })
        symlinkSync(outside, path)
        w.tampered.add(name)
      }
      break
    }
    case 'legacy foreign version':
      if (base !== null) plantVersion({ ...base, userId: OTHER_USER, note: 'x' + w.tick })
      break
    case 'legacy token version':
      if (base !== null) plantVersion({ ...base, note: 'thr_pat_test_LEGACY' + w.tick })
      break
    case 'legacy version without an owner':
      if (base !== null) {
        const { userId: _u, ...rest } = base
        plantVersion({ ...rest, note: 'y' + w.tick })
      }
      break
    case 'own temp files': {
      const hex = (): string => Array.from({ length: 12 }, () => w.rnd.int(16).toString(16)).join('')
      writeFileSync(join(w.d, 'raw', '.index.json.' + hex() + '.tmp'), '{"partial":')
      writeFileSync(join(blobsDir(w.d), '.' + last.hash + '.json.' + hex() + '.tmp'), '{"partial":')
      break
    }
    case 'loose modes':
      if (existsSync(path) && lstatSync(path).isFile()) fs.chmodSync(path, 0o644)
      fs.chmodSync(indexPath(w.d), 0o644)
      break
  }
}

/** An index that cannot be read: the run fails and the file is NOT replaced by a fresh one. */
const corruptIndex: Op = async (w) => {
  if (!existsSync(indexPath(w.d))) return
  publish(w)
  const backup = readFileSync(indexPath(w.d), 'utf8')
  const garbage = w.rnd.pick(['', '{', backup.slice(0, Math.max(1, backup.length >> 1)), '[]', '{"schemaVersion":99}'])
  writeFileSync(indexPath(w.d), garbage)
  try {
    const out = await run(w, { force: true })
    expect(out.error, here(w, 'corrupt index')).toBeInstanceOf(RawStoreError)
    expect(readFileSync(indexPath(w.d), 'utf8'), 'the unreadable index was left for repair').toBe(garbage)
    expect(loadCurrentSessions(w.d).sessions).toEqual([])
  } finally {
    writeFileSync(indexPath(w.d), backup)
    fs.chmodSync(indexPath(w.d), 0o600)
  }
}

/** Settings come and go: saved, edited by hand, broken, removed. */
const settingsChange: Op = (w) => {
  const path = join(w.d, 'settings.json')
  const ids = [...w.upstream.keys()]
  const some = (): string[] => ids.filter(() => w.rnd.chance(0.4))
  const kind = w.rnd.pick([
    'save a list',
    'save something else',
    'hand edit',
    'corrupt',
    'wrong type',
    'remove',
    'damage the saved list',
    'remove the saved list',
  ] as const)
  w.trace[w.trace.length - 1] += ': ' + kind
  if (!existsSync(w.d)) return
  switch (kind) {
    case 'save a list':
    case 'save something else': {
      const before = existsSync(path) ? readFileSync(path, 'utf8') : null
      try {
        saveSettings(w.d, kind === 'save a list' ? { excludedSessionIds: some() } : { skin: 'skin-' + w.tick })
      } catch (err) {
        // Refused when the file is unreadable or the list is unknown. A refused save
        // says so and leaves the file exactly as it was: it never turns "unknown" into
        // "nothing excluded".
        expect(err, here(w, kind)).toBeInstanceOf(InvalidSettingsError)
        expect(existsSync(path) ? readFileSync(path, 'utf8') : null, here(w, kind)).toBe(before)
      }
      break
    }
    case 'hand edit':
      writeFileSync(path, JSON.stringify({ excludedSessionIds: some(), timezone: 'Europe/Berlin' }, null, 2))
      break
    case 'corrupt':
      writeFileSync(path, w.rnd.pick(['{ not json', '', '[1,2]', 'null', '{"excludedSessionIds":["sess-0001"]']))
      break
    case 'wrong type':
      writeFileSync(path, JSON.stringify({ excludedSessionIds: w.rnd.pick(['sess-0001', 7, { a: 1 }, null]) }))
      break
    case 'remove':
      rmSync(path, { force: true })
      break
    case 'damage the saved list':
      if (existsSync(join(w.d, EXCLUSIONS_FILE))) writeFileSync(join(w.d, EXCLUSIONS_FILE), '{broken')
      break
    case 'remove the saved list':
      rmSync(join(w.d, EXCLUSIONS_FILE), { force: true })
      break
  }
}

const upstreamChange: Op = (w) => {
  for (let i = 1 + w.rnd.int(3); i > 0; i--) {
    if (w.rnd.chance(0.3)) removeUpstream(w)
    else addOrUpdateUpstream(w)
  }
}

const OPS: [string, number, Op][] = [
  ['upstream changes', 5, upstreamChange],
  ['clean sync', 6, cleanSync],
  ['refused sync', 4, refusedSync],
  ['poisoned sync', 5, poisonedSync],
  ['empty list', 2, emptyListSync],
  ['unattributed list', 2, unattributedSync],
  ['crashed sync', 7, crashedSync],
  ['gate probe', 2, gateProbe],
  ['locked', 1, lockedSync],
  ['dead debris', 3, deadDebris],
  ['unrelated files', 2, unrelatedFiles],
  ['tamper', 5, tamper],
  ['corrupt index', 1, corruptIndex],
  ['settings', 5, settingsChange],
]
const TOTAL_WEIGHT = OPS.reduce((n, [, weight]) => n + weight, 0)

function pickOp(rnd: Rnd): [string, Op] {
  let at = rnd.int(TOTAL_WEIGHT)
  for (const [name, weight, op] of OPS) {
    if (at < weight) return [name, op]
    at -= weight
  }
  throw new Error('unreachable')
}

async function runSequence(seed: number, steps: number): Promise<World> {
  const w = newWorld(seed)
  checkInvariants(w, null, 'start')
  for (let step = 0; step < steps; step++) {
    const [name, op] = pickOp(w.rnd)
    w.trace.push(name)
    const before = view(w)
    await op(w, before)
    vi.restoreAllMocks()
    checkInvariants(w, before, 'step ' + step + ' (' + w.trace.at(-1) + ')')
    if (w.rnd.chance(0.25)) checkLockIsFree(w, 'step ' + step + ' (' + w.trace.at(-1) + ')')
  }
  return w
}

// ---------------------------------------------------------------------------
// The properties
// ---------------------------------------------------------------------------

describe('adversarial: I1 to I9 hold after every step of random operation sequences', () => {
  for (let batch = 0; batch < 4; batch++) {
    const from = 1 + (batch * SEEDS) / 4
    const to = from + SEEDS / 4 - 1
    it('seeds ' + from + ' to ' + to + ': ' + STEPS + ' steps each, every invariant after every step', async () => {
      for (let seed = from; seed <= to; seed++) await runSequence(seed, STEPS)
    })
  }

  it('whatever happened, two clean runs repair everything that can be repaired', async () => {
    for (let seed = 101; seed <= 108; seed++) {
      const w = await runSequence(seed, STEPS)
      // Put the settings back into a readable state, as the problem line asks the user to.
      rmSync(join(w.d, 'settings.json'), { force: true })
      rmSync(join(w.d, EXCLUSIONS_FILE), { force: true })
      const before = view(w)
      await cleanSync(w, before)
      const again = view(w)
      await cleanSync(w, again)
      checkInvariants(w, again, 'after repair')
      const where = 'seed ' + seed
      // Nothing is quarantined any more, the lock is free, and no debris of ours is left.
      expect(describeStore(w.d), where).toMatchObject({ quarantined: 0, current: w.upstream.size })
      checkLockIsFree(w, where)
      const ours = /^\.sync\.lock\.(reclaim\.[0-9a-f]{32}|[0-9a-f]{32}\.tmp)$|^\.(settings(\.exclusions)?|index)\.json\.[0-9a-f]{12}\.tmp$/
      const debris = [w.d, join(w.d, 'raw'), blobsDir(w.d)].flatMap((dir) =>
        readdirSync(dir).filter((n) => ours.test(n) && !w.unrelated.has(join(dir, n))),
      )
      expect(debris, where).toEqual([])
      // The second run found nothing to do: the first one had already converged.
      expect(view(w).versions, where).toEqual(again.versions)
    }
  })

  it('the sequences are reproducible: the same seed gives the same trace and the same store', async () => {
    const a = await runSequence(7, 20)
    const b = await runSequence(7, 20)
    expect(a.trace).toEqual(b.trace)
    expect(view(a).versions).toEqual(view(b).versions)
    expect(view(a).current).toBe(view(b).current)
  })
})
