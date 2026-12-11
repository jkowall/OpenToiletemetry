/**
 * sync.lock: one writer per data directory (src/contracts/settings.ts, COMMIT PROTOCOL 1).
 * This file is the single place that implements invariant I7 of store.ts.
 *
 * PUBLISHING. The owner record (pid, a random nonce, a start time, and the operating
 * system's identity of the owning process) is written in full to a private temp file, and
 * that file is then link(2)ed to sync.lock. link fails if the name exists, so the lock is
 * created exclusively AND already holds its owner: there is never an empty or half-written
 * lock for another process to misread, and the content of a published lock never changes.
 * A filesystem without hard links cannot do this. There is no fallback: an exclusive
 * create followed by a write leaves a window in which a reclaimer can remove a lock whose
 * owner is alive, so on such a filesystem acquiring the lock is REFUSED with a clear
 * message (RawStoreError) instead of risking two writers.
 *
 * STALENESS. A lock is stale when its owner is gone:
 *  - its pid does not exist, or
 *  - its pid exists but belongs to another process than the one that took the lock (the
 *    pid was reused). The record carries the owner's process identity as the operating
 *    system reports it (Linux: boot id and start tick from /proc; other POSIX systems: the
 *    start time printed by /bin/ps), and a contender compares it with the identity of the
 *    process that has the pid now. A record without an identity (an older build, or a
 *    bare pid) is stale when the process that has the pid now started AFTER the lock was
 *    written. Where the identity of a process cannot be read (Windows, or no /proc and no
 *    ps), a live pid always counts as the owner: the lock is then never stolen, and after
 *    a pid reuse it has to be deleted by hand, as the error message says.
 *  - A lock with THIS process's pid is live when its nonce belongs to a lock taken through
 *    this module in this process, stale when its identity, its file time or its recorded
 *    start time shows an earlier process that had the same pid (the normal case in a
 *    container), and otherwise treated as live.
 *  - A lock that does not parse (damage; this module never writes one) is live until it
 *    is older than UNREADABLE_LOCK_GRACE_MS.
 *
 * RECLAIMING A STALE LOCK. Removing a stale lock by path is the classic race: two
 * contenders both judge the old lock stale, the first replaces it, and the second then
 * removes the first one's fresh lock. Here the right to remove one particular lock
 * instance is itself taken exclusively: a contender links its owner record to
 * `.sync.lock.reclaim.<identity of the stale lock>`. Only the process that created that
 * guard may unlink sync.lock, and only after re-reading it and seeing the same identity
 * (the nonce is unique per lock and a published lock never changes, so a newer lock can
 * never be mistaken for the stale one). If a reclaimer dies while holding a guard, the
 * right passes the same way to whoever links the guard named after the dead guard's
 * nonce. The chain of dead reclaimers is followed to its end however long it is (a
 * repeated identity, which only tampering can produce, ends the walk), so crashed
 * reclaimers can never exhaust recovery. Guards are removed only by a process that has
 * seen the stale lock gone, at which point the right is moot.
 * After reclaiming, the contender competes for sync.lock with link(2) like anyone else,
 * and confirms it holds the lock by reading its own nonce back.
 *
 * CRASHES. A crash before the link leaves a temp record (swept later by name and age). A
 * crash after the link leaves a lock whose owner is dead (stale, reclaimed as above). A
 * crash while reclaiming leaves a guard whose owner is dead (the chain above). Nothing is
 * ever left that a later run cannot recover from by itself.
 *
 * settings.lock (settings-lock.ts) uses this same protocol under its own file names
 * (LockFileNames, tryAcquireLock); everything above applies to it unchanged.
 *
 * HOUSEKEEPING removes only files whose name is exactly one this module creates AND whose
 * content is a lock record (or nothing at all, for a temp file that was created and never
 * written). A file somebody else put in the data directory is never deleted.
 */
import { execFileSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import fs from 'node:fs'
import { join } from 'node:path'
import { RawStoreError, SyncLockedError } from './errors.ts'
import { FILE_MODE } from './fs-util.ts'

export const LOCK_FILE = 'sync.lock'
export const LOCK_TEMP_PREFIX = '.sync.lock.'
export const RECLAIM_PREFIX = '.sync.lock.reclaim.'
/** How long an unparsable lock is assumed to belong to a writer that is still starting. */
export const UNREADABLE_LOCK_GRACE_MS = 10_000

const NONCE_RE = /^[0-9a-f]{32}$/

/**
 * The file names one lock uses. sync.lock and settings.lock (settings-lock.ts) share this
 * whole protocol and differ only in their names.
 */
export interface LockFileNames {
  /** the lock itself, e.g. sync.lock */
  lockFile: string
  /** a contender's temp record is <tempPrefix><nonce>.tmp */
  tempPrefix: string
  /** a reclaim guard is <reclaimPrefix><identity of the stale lock> */
  reclaimPrefix: string
}

export const SYNC_LOCK_NAMES: LockFileNames = {
  lockFile: LOCK_FILE,
  tempPrefix: LOCK_TEMP_PREFIX,
  reclaimPrefix: RECLAIM_PREFIX,
}

function escapeRe(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** Exactly the temp record this module creates: <tempPrefix><nonce>.tmp */
function ownTempRe(names: LockFileNames): RegExp {
  return new RegExp('^' + escapeRe(names.tempPrefix) + '[0-9a-f]{32}\\.tmp$')
}

/** Exactly the guards this module creates: <reclaimPrefix><nonce | x + 40 hex> */
function ownGuardRe(names: LockFileNames): RegExp {
  return new RegExp('^' + escapeRe(names.reclaimPrefix) + '(?:[0-9a-f]{32}|x[0-9a-f]{40})$')
}
const MAX_LOCK_BYTES = 4096
const MAX_ATTEMPTS = 60
/** Upper bound on one walk along a chain of dead reclaimers (each hop is one small file). */
const MAX_GUARD_WALK = 100_000
const BUSY_WAIT_MS = 10
/** Tolerance when comparing a lock's recorded start time with a process start time. */
const START_SLACK_MS = 2000
/** A contender's temp record lives for microseconds; this old, it was abandoned. */
const ABANDONED_TEMP_MS = 60_000

/**
 * Wall-clock time this process started; a lock file older than this cannot be ours.
 * This module reads the real clock on purpose (not an injected one): the values are only
 * ever compared with file modification times, which come from the same system clock.
 */
const PROCESS_START_MS = Date.now() - process.uptime() * 1000

/** Nonces of locks (and acquisitions in progress) owned through this module instance. */
const liveNonces = new Set<string>()

/**
 * Nonces this module instance wrote for attempts that have ended. A record carrying one
 * names our own (live) pid but belongs to nobody, so it is stale at once instead of
 * looking live until this process exits. Bounded: the oldest entries are forgotten, and a
 * forgotten record falls back to the ordinary rules for our own pid.
 */
const retiredNonces = new Set<string>()
const MAX_RETIRED_NONCES = 10_000

function retire(nonce: string): void {
  liveNonces.delete(nonce)
  retiredNonces.add(nonce)
  if (retiredNonces.size > MAX_RETIRED_NONCES) {
    for (const oldest of retiredNonces) {
      retiredNonces.delete(oldest)
      break
    }
  }
}

/** True if a process with this pid exists (EPERM means it exists but is not ours). */
export function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM'
  }
}

// ---------------------------------------------------------------------------
// Process identity (pid reuse)
// ---------------------------------------------------------------------------

/** What the operating system says about the process that has a pid right now. */
export interface ProcessInfo {
  /** stable for the life of the process and different for a later process with the same pid */
  identity: string
  /** wall-clock start of the process in ms, when it can be told */
  startMs: number | null
}

/** Test seams. Production callers pass nothing. */
export interface LockDeps {
  /** identity of the process that has `pid` now; null when it cannot be read */
  describeProcess?: (pid: number) => ProcessInfo | null
}

let cachedBootId: string | null | undefined
let cachedBootTimeMs: number | null | undefined

function linuxProcessInfo(pid: number): ProcessInfo | null {
  let stat: string
  try {
    stat = fs.readFileSync('/proc/' + pid + '/stat', 'utf8')
  } catch {
    return null
  }
  // "pid (comm) state ppid ... starttime ...": comm may hold spaces and parentheses, so
  // count fields from the LAST ')'. starttime is field 22, the 20th after the comm.
  const fields = stat.slice(stat.lastIndexOf(')') + 1).trim().split(/\s+/)
  const ticks = fields[19]
  if (ticks === undefined || !/^\d+$/.test(ticks)) return null
  if (cachedBootId === undefined) {
    try {
      cachedBootId = fs.readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim() || null
    } catch {
      cachedBootId = null
    }
  }
  if (cachedBootTimeMs === undefined) {
    cachedBootTimeMs = null
    try {
      const m = /^btime\s+(\d+)$/m.exec(fs.readFileSync('/proc/stat', 'utf8'))
      if (m) cachedBootTimeMs = Number(m[1]) * 1000
    } catch {
      cachedBootTimeMs = null
    }
  }
  // USER_HZ is 100 on every Linux ABI Node runs on.
  const startMs = cachedBootTimeMs === null ? null : cachedBootTimeMs + Number(ticks) * 10
  return { identity: 'linux:' + (cachedBootId ?? 'unknown') + ':' + ticks, startMs }
}

/** Absolute paths: a `ps` found through PATH could be anything. */
const PS_BINARIES = ['/bin/ps', '/usr/bin/ps']

function psProcessInfo(pid: number): ProcessInfo | null {
  for (const bin of PS_BINARIES) {
    let out: string
    try {
      out = execFileSync(bin, ['-o', 'lstart=', '-p', String(pid)], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
        timeout: 5000,
        // A fixed zone and locale, so the same process prints the same text for everyone.
        env: { TZ: 'UTC', LC_ALL: 'C', PATH: '/usr/bin:/bin' },
      })
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') continue
      return null
    }
    const text = out.trim().replace(/\s+/g, ' ')
    if (!/^[A-Za-z]{3} [A-Za-z]{3} \d{1,2} \d{2}:\d{2}:\d{2} \d{4}$/.test(text)) return null
    const startMs = Date.parse(text + ' GMT')
    return { identity: 'ps:' + text, startMs: Number.isFinite(startMs) ? startMs : null }
  }
  return null
}

/**
 * The identity of the process that has `pid` now, or null when this platform cannot tell
 * (then a live pid is always taken to be the lock's owner).
 */
export function describeProcess(pid: number): ProcessInfo | null {
  if (!Number.isSafeInteger(pid) || pid <= 0) return null
  if (process.platform === 'win32') return null
  if (process.platform === 'linux') {
    const info = linuxProcessInfo(pid)
    if (info !== null) return info
  }
  return psProcessInfo(pid)
}

let ownInfo: ProcessInfo | null | undefined

function ownProcessInfo(deps: LockDeps): ProcessInfo | null {
  if (deps.describeProcess !== undefined) return deps.describeProcess(process.pid)
  if (ownInfo === undefined) ownInfo = describeProcess(process.pid)
  return ownInfo
}

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------

/** One observed lock (or guard) file. */
export interface LockSnapshot {
  /** names this file instance: its nonce, or a digest of content and inode for other formats */
  identity: string
  /** pid recorded in the file, or null when it does not name one */
  pid: number | null
  /** nonce recorded in the file (current format only) */
  nonce: string | null
  /** startedAt recorded in the file, in ms (current format only; null when absent or invalid) */
  startedAtMs: number | null
  /** the owner's process identity recorded in the file (null for older formats) */
  proc: string | null
  mtimeMs: number
  /** size of the file in bytes */
  size: number
}

function errno(err: unknown): string | undefined {
  const code = (err as NodeJS.ErrnoException | null)?.code
  return typeof code === 'string' ? code : undefined
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

/** Read a lock or guard file. Null when it does not exist. */
export function readLockSnapshot(path: string): LockSnapshot | null {
  let fd: number
  try {
    fd = fs.openSync(path, 'r')
  } catch (err) {
    if (errno(err) === 'ENOENT') return null
    throw err
  }
  try {
    const st = fs.fstatSync(fd)
    const buf = Buffer.alloc(MAX_LOCK_BYTES)
    const n = fs.readSync(fd, buf, 0, MAX_LOCK_BYTES, 0)
    const text = buf.subarray(0, n).toString('utf8')
    const trimmed = text.trim()
    let pid: number | null = null
    let nonce: string | null = null
    let startedAtMs: number | null = null
    let proc: string | null = null
    if (/^\d{1,10}$/.test(trimmed)) {
      // The original format: a bare pid.
      const p = Number.parseInt(trimmed, 10)
      pid = p > 0 ? p : null
    } else if (/^\d{1,10} [!-~]{1,64}$/.test(trimmed)) {
      // The format earlier builds wrote to settings.lock: "<pid> <token>". Judged by its
      // pid like a bare pid; its identity is the content digest below.
      const p = Number.parseInt(trimmed, 10)
      pid = p > 0 ? p : null
    } else {
      try {
        const parsed: unknown = JSON.parse(trimmed)
        if (
          isRecord(parsed) &&
          typeof parsed.pid === 'number' &&
          Number.isSafeInteger(parsed.pid) &&
          parsed.pid > 0 &&
          typeof parsed.nonce === 'string' &&
          NONCE_RE.test(parsed.nonce)
        ) {
          pid = parsed.pid
          nonce = parsed.nonce
          const started = typeof parsed.startedAt === 'string' ? Date.parse(parsed.startedAt) : Number.NaN
          startedAtMs = Number.isFinite(started) ? started : null
          proc = typeof parsed.proc === 'string' && parsed.proc !== '' ? parsed.proc : null
        }
      } catch {
        // Unparsable: neither format.
      }
    }
    const identity =
      nonce ??
      'x' +
        createHash('sha256')
          .update([st.dev, st.ino, st.size, st.mtimeMs, st.ctimeMs].join(':') + '\n' + text, 'utf8')
          .digest('hex')
          .slice(0, 40)
    return { identity, pid, nonce, startedAtMs, proc, mtimeMs: st.mtimeMs, size: st.size }
  } finally {
    fs.closeSync(fd)
  }
}

/** The part of an identity before the first ':' names how it was obtained. */
function identityScheme(identity: string): string {
  const colon = identity.indexOf(':')
  return colon < 0 ? identity : identity.slice(0, colon)
}

/** Is the owner of this lock or guard still able to act on it? */
function isLive(snap: LockSnapshot, nowMs: number, deps: LockDeps): boolean {
  if (snap.pid === null) {
    // No readable owner. Assume a writer that is still starting until the grace runs out.
    return nowMs - snap.mtimeMs < UNREADABLE_LOCK_GRACE_MS
  }
  if (snap.pid === process.pid) {
    if (snap.nonce !== null && liveNonces.has(snap.nonce)) return true
    // A record this very process wrote for an attempt that has ended (failed, or
    // released): nobody acts on it any more.
    if (snap.nonce !== null && retiredNonces.has(snap.nonce)) return false
    if (snap.proc !== null) {
      const own = ownProcessInfo(deps)
      // Recorded by an earlier process that had our pid: that process is gone.
      if (own !== null && identityScheme(own.identity) === identityScheme(snap.proc) && own.identity !== snap.proc) {
        return false
      }
    }
    // Written, or started, before this process existed: a dead run that happened to have
    // our pid. (A lock taken by any thread of this process records a start time after
    // PROCESS_START_MS; the slack absorbs the rounding of process.uptime().)
    if (snap.mtimeMs < PROCESS_START_MS) return false
    if (snap.startedAtMs !== null && snap.startedAtMs < PROCESS_START_MS - START_SLACK_MS) return false
    // Written during this process's lifetime by something this module instance does not
    // know (another thread, or a hand-written file): do not steal it.
    return true
  }
  if (!isPidAlive(snap.pid)) return false
  // The pid exists. Is it still the process that took the lock, or was the pid reused?
  const holder = (deps.describeProcess ?? describeProcess)(snap.pid)
  if (holder === null) return true // cannot tell on this platform: never steal
  if (snap.proc !== null) {
    if (identityScheme(snap.proc) !== identityScheme(holder.identity)) return true // not comparable
    return snap.proc === holder.identity
  }
  // No identity in the record (an older build, or a bare pid). A process that started
  // after the lock was written cannot be the one that wrote it. The later of the file
  // time and the recorded start time is used, which errs towards "live".
  if (holder.startMs === null) return true
  const writtenMs = Math.max(snap.mtimeMs, snap.startedAtMs ?? Number.NEGATIVE_INFINITY)
  return holder.startMs <= writtenMs + START_SLACK_MS
}

function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

function unlinkIfPresent(path: string): void {
  try {
    fs.unlinkSync(path)
  } catch (err) {
    if (errno(err) !== 'ENOENT') throw err
  }
}

/** Filesystems without hard links answer link(2) with one of these. */
const LINK_UNSUPPORTED = new Set(['ENOTSUP', 'EOPNOTSUPP', 'ENOSYS', 'EPERM', 'EMLINK', 'EXDEV'])

/**
 * The refusal for a filesystem that cannot publish a lock atomically. Lock-neutral: the
 * sync lock and settings.lock (src/sync/settings-lock.ts) share tryAcquireLock, so the
 * same text reaches `sync`, `exclude` and `settings <key> <value>`.
 */
export const NO_HARD_LINKS_MESSAGE =
  'The data directory is on a filesystem that cannot create hard links, which opentoiletemetry\'s locks ' +
  '(for syncing and for changing settings) need to keep two writers apart. Refusing to write there. ' +
  'Point OTM_DATA_DIR at a directory on a local disk.'

/**
 * Create `target` exclusively as a hard link to `source` (which already holds the full
 * record). True on success, false when `target` already exists. Throws RawStoreError when
 * the filesystem has no hard links: there is no safe way to publish the lock then.
 */
function publish(source: string, target: string): boolean {
  try {
    fs.linkSync(source, target)
    return true
  } catch (err) {
    const code = errno(err)
    if (code === 'EEXIST') return false
    if (code !== undefined && LINK_UNSUPPORTED.has(code)) throw new RawStoreError(NO_HARD_LINKS_MESSAGE)
    throw err
  }
}

type ReclaimOutcome = 'cleared' | 'busy'

/**
 * Take the exclusive right to remove the stale lock `stale`, remove it if it is still
 * there, and drop the guards. 'busy' means a live process holds that right just now.
 */
function reclaim(
  dataDir: string,
  lockPath: string,
  stale: LockSnapshot,
  source: string,
  deps: LockDeps,
  reclaimPrefix: string,
): ReclaimOutcome {
  const guards: string[] = []
  const seen = new Set<string>()
  let target = stale.identity
  for (let hop = 0; hop < MAX_GUARD_WALK; hop++) {
    // A chain of dead reclaimers never repeats an identity; a repeat means tampering.
    if (seen.has(target)) return 'busy'
    seen.add(target)
    const guard = join(dataDir, reclaimPrefix + target)
    if (publish(source, guard)) {
      // This process is now the only live holder of the right to remove `stale`.
      try {
        const current = readLockSnapshot(lockPath)
        if (current !== null && current.identity === stale.identity) unlinkIfPresent(lockPath)
      } catch (err) {
        // Give the right up without having acted on it: drop only our own guard, so the
        // next contender can claim it through the (still present) chain below it.
        unlinkIfPresent(guard)
        throw err
      }
      // The stale lock is gone for good, so the guards have nothing left to protect.
      // Removing them is tidying: a failure must not fail an acquisition that can go on
      // (a guard for a lock that no longer exists blocks nobody and is swept later).
      for (const g of [...guards, guard]) {
        try {
          unlinkIfPresent(g)
        } catch {
          // swept by the next lock holder
        }
      }
      return 'cleared'
    }
    const holder = readLockSnapshot(guard)
    if (holder === null) return 'busy' // finished in between; the caller looks again
    if (isLive(holder, Date.now(), deps)) return 'busy'
    // A reclaimer died holding the guard: the right passes to whoever claims its guard.
    guards.push(guard)
    target = holder.identity
  }
  return 'busy'
}

export interface SyncLock {
  readonly nonce: string
  /** True while sync.lock still carries this lock's nonce. */
  isHeld(): boolean
  /** Remove sync.lock if it is still ours. Safe to call more than once. */
  release(): void
}

/** The outcome of one attempt to take a lock: held, or a live owner has it. */
export type LockAttempt = { held: SyncLock } | { busyPid: number }

/**
 * Take sync.lock in `dataDir` (which must exist). Throws SyncLockedError when a live
 * writer holds it, and RawStoreError when the filesystem cannot publish a lock atomically.
 */
export function acquireSyncLock(dataDir: string, deps: LockDeps = {}): SyncLock {
  const attempt = tryAcquireLock(dataDir, SYNC_LOCK_NAMES, deps)
  if ('busyPid' in attempt) throw new SyncLockedError(attempt.busyPid)
  return attempt.held
}

/**
 * One attempt to take the lock named by `names` in `dataDir` (which must exist), with the
 * whole protocol above: atomic publication, staleness by owner identity (never by age
 * alone while the owner is alive) and guarded reclamation. Returns { busyPid } when a live
 * owner holds it; throws RawStoreError when the filesystem cannot publish a lock atomically.
 */
export function tryAcquireLock(dataDir: string, names: LockFileNames, deps: LockDeps = {}): LockAttempt {
  const lockPath = join(dataDir, names.lockFile)
  const nonce = randomBytes(16).toString('hex')
  const own = ownProcessInfo(deps)
  const record =
    JSON.stringify({
      pid: process.pid,
      nonce,
      startedAt: new Date().toISOString(),
      ...(own !== null ? { proc: own.identity } : {}),
    }) + '\n'
  const temp = join(dataDir, names.tempPrefix + nonce + '.tmp')

  liveNonces.add(nonce)
  let acquired = false
  let published = false
  let lastPid = 0
  try {
    const fd = fs.openSync(temp, 'wx', FILE_MODE)
    try {
      fs.writeSync(fd, record)
    } finally {
      fs.closeSync(fd)
    }

    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
      if (publish(temp, lockPath)) {
        published = true
        // Confirm by reading our own nonce back before relying on the lock.
        if (readLockSnapshot(lockPath)?.nonce === nonce) {
          acquired = true
          break
        }
        continue
      }
      const holder = readLockSnapshot(lockPath)
      if (holder === null) continue // released between the link and the read
      lastPid = holder.pid ?? 0
      if (isLive(holder, Date.now(), deps)) return { busyPid: lastPid }
      if (reclaim(dataDir, lockPath, holder, temp, deps, names.reclaimPrefix) === 'busy') sleepSync(BUSY_WAIT_MS)
    }
    if (!acquired) return { busyPid: lastPid }
  } finally {
    try {
      unlinkIfPresent(temp)
    } catch {
      // A leftover temp file is swept by the next run.
    }
    if (!acquired) {
      if (published) {
        // An error after our record was published (the read-back failed, say). This
        // process goes on living, so a lock naming it would look live to every later
        // attempt: take it back, but only if it verifiably is still ours.
        try {
          if (readLockSnapshot(lockPath)?.nonce === nonce) unlinkIfPresent(lockPath)
        } catch {
          // Could not verify: leave it. It names this pid and goes stale when we exit.
        }
      }
      retire(nonce)
    }
  }

  let held = true
  const lock: SyncLock = {
    nonce,
    isHeld: () => {
      if (!held) return false
      try {
        return readLockSnapshot(lockPath)?.nonce === nonce
      } catch {
        return false
      }
    },
    release: () => {
      if (!held) return
      held = false
      try {
        if (readLockSnapshot(lockPath)?.nonce === nonce) unlinkIfPresent(lockPath)
      } finally {
        retire(nonce)
      }
    },
  }
  return { held: lock }
}

/**
 * For a reader that must not create files: is the lock at `path` held by a live owner
 * right now? False when there is no lock or its owner is gone. Never writes or removes.
 */
export function isLockHeldByLiveOwner(path: string, nowMs: number = Date.now(), deps: LockDeps = {}): boolean {
  const snap = readLockSnapshot(path)
  return snap !== null && isLive(snap, nowMs, deps)
}

/**
 * Housekeeping for the holder of a lock (sync.lock by default; `names` picks another lock
 * that uses this protocol, such as settings.lock): remove reclaim guards whose owner is dead and
 * lock temp records that were abandoned. Safe because every right-holder re-reads
 * sync.lock (now ours) before removing anything. Only files this module created are
 * candidates: the name must be exactly one of ours and the content a lock record (a temp
 * file may also be empty: created, then the writer died before writing). Best effort,
 * never throws.
 */
export function sweepLockDebris(
  dataDir: string,
  nowMs: number = Date.now(),
  deps: LockDeps = {},
  names: LockFileNames = SYNC_LOCK_NAMES,
): number {
  const ownGuard = ownGuardRe(names)
  const ownTemp = ownTempRe(names)
  let entries: string[]
  try {
    entries = fs.readdirSync(dataDir)
  } catch {
    return 0
  }
  let removed = 0
  for (const name of entries) {
    const isGuard = ownGuard.test(name)
    if (!isGuard && !ownTemp.test(name)) continue
    const path = join(dataDir, name)
    try {
      if (!fs.lstatSync(path).isFile()) continue
      const snap = readLockSnapshot(path)
      if (snap === null) continue
      if (isGuard) {
        // A guard is a link to a full record. Anything else under that name is not ours.
        if (snap.nonce === null || isLive(snap, nowMs, deps)) continue
      } else {
        if (snap.nonce === null && snap.size > 0) continue
        if (nowMs - snap.mtimeMs < ABANDONED_TEMP_MS) continue
      }
      fs.unlinkSync(path)
      removed++
    } catch {
      // Gone already, or not ours to remove.
    }
  }
  return removed
}
