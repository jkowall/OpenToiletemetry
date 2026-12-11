/**
 * settings.lock: the one lock every writer of settings.json and settings.exclusions.json
 * takes ("exclude", "settings <key> <value>", and the sidecar refresh sync does under its
 * own lock). Without it two commands that run at once both read the old file and the
 * later write silently drops the earlier change, and a sidecar refresh can interleave
 * with a save and leave the sidecar behind settings.json.
 *
 * A separate lock from sync.lock on purpose: a settings change must not fail or wait for
 * minutes because a sync is running. The lock is held only for a synchronous read, merge
 * and atomic write (milliseconds), so a waiter polls briefly.
 *
 * It uses the same protocol as sync.lock (lock.ts, tryAcquireLock), only under other file
 * names: the owner record is published complete with link(2), a lock is stale only when
 * its owner process is gone (dead pid, or a pid reused by another process), never because
 * of its age while the owner is alive, and a stale lock is removed only by the one
 * contender that holds the reclaim guard for that exact lock instance and has re-read it.
 * A writer that stalls while holding the lock therefore keeps it; others wait and then
 * time out with SettingsLockedError instead of overwriting its change. Like sync.lock, it
 * needs a filesystem with hard links (RawStoreError otherwise).
 *
 * Readers do not take the lock (reading must never create a file), but a reader that sees
 * the state between the two writes of a save (sidecar written, settings.json not yet)
 * waits for the lock to be released and reads again: waitForSettingsLockRelease.
 *
 * The caller must have passed the data directory through the write gate
 * (openDataDirForWrite); this module creates only the lock file and the short-lived temp
 * records and reclaim guards of the protocol (.settings.lock.*), which it removes again.
 */
import { realpathSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { SyncError } from './errors.ts'
import { isLockHeldByLiveOwner, sweepLockDebris, tryAcquireLock } from './lock.ts'
import type { LockDeps, LockFileNames, SyncLock } from './lock.ts'

export const SETTINGS_LOCK_FILE = 'settings.lock'
const SETTINGS_LOCK_NAMES: LockFileNames = {
  lockFile: SETTINGS_LOCK_FILE,
  tempPrefix: '.settings.lock.',
  reclaimPrefix: '.settings.lock.reclaim.',
}
const DEFAULT_TIMEOUT_MS = 10_000
/** How long a reader waits for a save in progress before reading what is there. */
const DEFAULT_READER_WAIT_MS = 2_000

/** Data directories (real paths) whose settings lock this process holds right now. */
const heldHere = new Set<string>()

function keyOf(dataDir: string): string {
  try {
    return realpathSync(resolve(dataDir))
  } catch {
    return resolve(dataDir)
  }
}

function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

/** True when a live process holds the lock at `path`. An unreadable lock counts as held. */
function heldByOther(path: string, deps: LockDeps): boolean {
  try {
    return isLockHeldByLiveOwner(path, Date.now(), deps)
  } catch {
    return true
  }
}

/** Thrown when another process holds settings.lock for longer than the timeout. */
export class SettingsLockedError extends SyncError {
  constructor(path: string) {
    super(
      'locked',
      'Another command is changing settings (' + path + ' is held). Try again in a moment; ' +
        'if no other opentoiletemetry command is running, delete that file.',
    )
    this.name = 'SettingsLockedError'
  }
}

export interface SettingsLockOptions {
  timeoutMs?: number
  /** Injectable clock for tests. */
  now?: () => number
  /** The error to throw on timeout; default SettingsLockedError. */
  timeoutError?: (lockPath: string) => Error
  /** Test seam for process identity (see lock.ts). */
  lockDeps?: LockDeps
}

/**
 * Run `fn` while holding <dataDir>/settings.lock. `fn` must be synchronous so the lock
 * covers exactly the read, merge and write. Re-entrant within one process for the same
 * directory (an inner call just runs `fn`). Throws on timeout (see SettingsLockOptions).
 */
export function withSettingsLock<T>(dataDir: string, fn: () => T, opts: SettingsLockOptions = {}): T {
  const key = keyOf(dataDir)
  if (heldHere.has(key)) return fn()
  const now = opts.now ?? Date.now
  const deadline = now() + (opts.timeoutMs ?? DEFAULT_TIMEOUT_MS)
  const path = join(dataDir, SETTINGS_LOCK_FILE)
  const deps = opts.lockDeps ?? {}
  let lock: SyncLock | null = null
  for (let attempt = 0; lock === null; attempt++) {
    const r = tryAcquireLock(dataDir, SETTINGS_LOCK_NAMES, deps)
    if ('held' in r) {
      lock = r.held
      break
    }
    if (now() >= deadline) throw (opts.timeoutError ?? ((p: string) => new SettingsLockedError(p)))(path)
    sleepSync(Math.min(5 + attempt * 5, 50))
  }
  // Housekeeping as the holder: guards of dead reclaimers and abandoned temp records.
  sweepLockDebris(dataDir, Date.now(), deps, SETTINGS_LOCK_NAMES)
  heldHere.add(key)
  try {
    return fn()
  } finally {
    heldHere.delete(key)
    try {
      // Removes the lock only if it is still ours.
      lock.release()
    } catch {
      // Already gone, or unreadable: a lock naming this pid goes stale when it exits.
    }
  }
}

/**
 * For a reader: wait (bounded) until no other process holds <dataDir>/settings.lock. Returns
 * at once when the lock is free or held by this process. Never creates or removes a file.
 * Returns true when the lock is free (or ours) on return, false on timeout.
 */
export function waitForSettingsLockRelease(dataDir: string, timeoutMs = DEFAULT_READER_WAIT_MS): boolean {
  if (heldHere.has(keyOf(dataDir))) return true
  const path = join(dataDir, SETTINGS_LOCK_FILE)
  const deadline = Date.now() + timeoutMs
  for (let attempt = 0; heldByOther(path, {}); attempt++) {
    if (Date.now() >= deadline) return false
    sleepSync(Math.min(2 + attempt * 2, 25))
  }
  return true
}
