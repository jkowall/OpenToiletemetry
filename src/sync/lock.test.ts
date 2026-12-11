/**
 * sync.lock: atomic publication, staleness, race-free reclamation.
 * Covers sync-01, sync-sec-01 and sync-sec-07.
 */
import { spawn, spawnSync } from 'node:child_process'
import fs, { existsSync, readdirSync, readFileSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { RawStoreError, SyncLockedError } from './errors.ts'
import { ensurePrivateDir } from './fs-util.ts'
import {
  LOCK_FILE,
  NO_HARD_LINKS_MESSAGE,
  RECLAIM_PREFIX,
  acquireSyncLock,
  describeProcess,
  readLockSnapshot,
  sweepLockDebris,
} from './lock.ts'
import type { ProcessInfo } from './lock.ts'
import { bodyHash } from './canonical.ts'
import { withSettingsLock } from './settings-lock.ts'
import { blobPath, openRawStore } from './store.ts'
import { TEST_USER, makeSession, makeTempDir, removeDir, summaryOf } from './test-support.ts'

const dirs: string[] = []
function tmp(): string {
  const d = makeTempDir('otm-lock-')
  dirs.push(d)
  ensurePrivateDir(d)
  return d
}
afterEach(() => {
  vi.restoreAllMocks()
  while (dirs.length) removeDir(dirs.pop()!)
})

function deadPid(): number {
  const pid = spawnSync(process.execPath, ['-e', '0']).pid
  expect(pid).toBeGreaterThan(0)
  return pid!
}

function record(pid: number, nonce: string): string {
  return JSON.stringify({ pid, nonce, startedAt: '2026-12-01T00:00:00.000Z' }) + '\n'
}

/** Make a file look as if it was written long before this test process started. */
function age(path: string, ms = 24 * 3_600_000): void {
  const then = new Date(Date.now() - ms)
  utimesSync(path, then, then)
}

function lockError(dir: string): unknown {
  try {
    openRawStore(dir).acquireLock()
  } catch (e) {
    return e
  }
  return undefined
}

const NONCE_A = 'a'.repeat(32)
const NONCE_B = 'b'.repeat(32)

describe('publishing', () => {
  it('sync-01: the lock appears complete, with pid, nonce and start time, mode 0600', () => {
    const d = tmp()
    const store = openRawStore(d)
    store.acquireLock()
    const lock = JSON.parse(readFileSync(join(d, LOCK_FILE), 'utf8')) as Record<string, unknown>
    expect(lock.pid).toBe(process.pid)
    expect(lock.nonce).toMatch(/^[0-9a-f]{32}$/)
    expect(Number.isFinite(Date.parse(String(lock.startedAt)))).toBe(true)
    expect(statSync(join(d, LOCK_FILE)).mode & 0o777).toBe(0o600)
    // The private record it was linked from is gone; nothing else is left behind.
    expect(readdirSync(d)).toEqual([LOCK_FILE])
    store.releaseLock()
    expect(readdirSync(d)).toEqual([])
  })

  it('refuses a second live writer in the same process and lets it in after release', () => {
    const d = tmp()
    const one = openRawStore(d)
    const two = openRawStore(d)
    one.acquireLock()
    expect(() => two.acquireLock()).toThrow(SyncLockedError)
    one.releaseLock()
    two.acquireLock()
    two.releaseLock()
    expect(existsSync(join(d, LOCK_FILE))).toBe(false)
  })

  it('refuses when another live process holds the lock (either format)', () => {
    for (const content of [String(process.ppid) + '\n', record(process.ppid, NONCE_A)]) {
      const d = tmp()
      // The parent of this test process is alive for the duration of the test.
      writeFileSync(join(d, LOCK_FILE), content)
      const err = lockError(d)
      expect(err).toBeInstanceOf(SyncLockedError)
      expect((err as SyncLockedError).pid).toBe(process.ppid)
      expect(readFileSync(join(d, LOCK_FILE), 'utf8')).toBe(content)
    }
  })

  it('release does not remove a lock owned by someone else', () => {
    const d = tmp()
    const store = openRawStore(d)
    store.acquireLock()
    writeFileSync(join(d, LOCK_FILE), '999999\n')
    store.releaseLock()
    expect(existsSync(join(d, LOCK_FILE))).toBe(true)
  })
})

describe('staleness', () => {
  it('sync-01, sync-sec-01: an empty lock (a writer between create and write) is NOT taken over', () => {
    const d = tmp()
    writeFileSync(join(d, LOCK_FILE), '')
    const err = lockError(d)
    expect(err).toBeInstanceOf(SyncLockedError)
    expect((err as Error).message).toContain('sync.lock')
    expect(readFileSync(join(d, LOCK_FILE), 'utf8')).toBe('')
  })

  it('an unreadable lock is taken over only once it is old', () => {
    const d = tmp()
    writeFileSync(join(d, LOCK_FILE), 'garbage')
    expect(lockError(d)).toBeInstanceOf(SyncLockedError)
    age(join(d, LOCK_FILE), 60_000)
    const store = openRawStore(d)
    store.acquireLock()
    expect(readLockSnapshot(join(d, LOCK_FILE))?.pid).toBe(process.pid)
    store.releaseLock()
  })

  it('takes over a lock left by a dead pid (either format)', () => {
    const dead = deadPid()
    for (const content of [String(dead) + '\n', record(dead, NONCE_A)]) {
      const d = tmp()
      writeFileSync(join(d, LOCK_FILE), content)
      const store = openRawStore(d)
      store.acquireLock()
      const snap = readLockSnapshot(join(d, LOCK_FILE))!
      expect(snap.pid).toBe(process.pid)
      expect(snap.nonce).not.toBe(NONCE_A)
      expect(statSync(join(d, LOCK_FILE)).mode & 0o777).toBe(0o600)
      store.releaseLock()
      expect(readdirSync(d)).toEqual([])
    }
  })

  it('sync-sec-07: a lock with our own pid from a dead run (another nonce, older than this process) is reclaimed', () => {
    for (const content of [record(process.pid, NONCE_B), String(process.pid) + '\n']) {
      const d = tmp()
      writeFileSync(join(d, LOCK_FILE), content)
      age(join(d, LOCK_FILE))
      const store = openRawStore(d)
      store.acquireLock()
      const snap = readLockSnapshot(join(d, LOCK_FILE))!
      expect(snap.pid).toBe(process.pid)
      expect(snap.nonce).not.toBe(NONCE_B)
      store.releaseLock()
      expect(existsSync(join(d, LOCK_FILE))).toBe(false)
    }
  })

  it('a lock with our own pid written while this process runs is not stolen', () => {
    const d = tmp()
    // Could be another thread of this process: an unknown nonce, but neither the file nor
    // its recorded start time is older than us. (This test used record(), whose fixed
    // startedAt predates the process; a start time before the process now marks a dead run.)
    const fresh = JSON.stringify({ pid: process.pid, nonce: NONCE_B, startedAt: new Date().toISOString() }) + '\n'
    writeFileSync(join(d, LOCK_FILE), fresh)
    expect(lockError(d)).toBeInstanceOf(SyncLockedError)
    // Bare-pid format: no start time, so a fresh file stays live too.
    const d2 = tmp()
    writeFileSync(join(d2, LOCK_FILE), String(process.pid) + '\n')
    expect(lockError(d2)).toBeInstanceOf(SyncLockedError)
  })

  it('sync-sec-07: a fresh file with our pid but a start time before this process is reclaimed', () => {
    const d = tmp()
    const old = new Date(Date.now() - process.uptime() * 1000 - 60_000).toISOString()
    writeFileSync(join(d, LOCK_FILE), JSON.stringify({ pid: process.pid, nonce: NONCE_B, startedAt: old }) + '\n')
    const store = openRawStore(d)
    store.acquireLock()
    expect(readLockSnapshot(join(d, LOCK_FILE))!.nonce).not.toBe(NONCE_B)
    store.releaseLock()
    expect(existsSync(join(d, LOCK_FILE))).toBe(false)
  })
})

describe('reclaiming', () => {
  it('finishes a reclamation that a dead process started, and removes the guards', () => {
    const d = tmp()
    const dead = deadPid()
    writeFileSync(join(d, LOCK_FILE), record(dead, NONCE_A))
    // A reclaimer claimed the right to remove that lock and died before doing it.
    writeFileSync(join(d, RECLAIM_PREFIX + NONCE_A), record(dead, NONCE_B))
    const store = openRawStore(d)
    store.acquireLock()
    expect(readLockSnapshot(join(d, LOCK_FILE))?.pid).toBe(process.pid)
    expect(readdirSync(d)).toEqual([LOCK_FILE])
    store.releaseLock()
  })

  it('waits for, and then defers to, a live process that holds the reclaim right', () => {
    const d = tmp()
    writeFileSync(join(d, LOCK_FILE), record(deadPid(), NONCE_A))
    writeFileSync(join(d, RECLAIM_PREFIX + NONCE_A), record(process.ppid, NONCE_B))
    expect(lockError(d)).toBeInstanceOf(SyncLockedError)
    // Neither the stale lock nor the live guard was touched.
    expect(readdirSync(d).sort()).toEqual([RECLAIM_PREFIX + NONCE_A, LOCK_FILE].sort())
  })

  it('the lock holder sweeps guards of dead reclaimers and abandoned lock records', () => {
    const d = tmp()
    const dead = deadPid()
    writeFileSync(join(d, RECLAIM_PREFIX + NONCE_A), record(dead, NONCE_B))
    writeFileSync(join(d, '.sync.lock.' + NONCE_B + '.tmp'), record(dead, NONCE_B))
    age(join(d, '.sync.lock.' + NONCE_B + '.tmp'))
    const store = openRawStore(d)
    store.acquireLock()
    expect(readdirSync(d)).toEqual([LOCK_FILE])
    store.releaseLock()
  })

  it('sync-01, sync-sec-01: racing processes on a stale lock never hold it together', async () => {
    const storeModule = fileURLToPath(new URL('./store.ts', import.meta.url))
    // Each child waits for a shared start instant, tries once, and logs acquire/release.
    const child = `
      import { appendFileSync } from 'node:fs'
      const [storeModule, dir, log, start] = process.argv.slice(1)
      const { openRawStore } = await import(storeModule)
      while (Date.now() < Number(start)) {}
      const store = openRawStore(dir)
      try {
        store.acquireLock()
      } catch (e) {
        process.exit(e && e.name === 'SyncLockedError' ? 3 : 4)
      }
      appendFileSync(log, 'A ' + process.pid + '\\n')
      await new Promise((r) => setTimeout(r, 250))
      appendFileSync(log, 'R ' + process.pid + '\\n')
      store.releaseLock()
    `
    const dead = deadPid()
    const stale = [String(dead) + '\n', record(dead, NONCE_A), String(dead) + '\n', record(dead, NONCE_B)]
    for (const [round, content] of stale.entries()) {
      const d = tmp()
      const log = join(d, 'holders.log')
      writeFileSync(join(d, LOCK_FILE), content)
      writeFileSync(log, '')
      const start = Date.now() + 1200
      const codes = await Promise.all(
        Array.from({ length: 8 }, () =>
          new Promise<number | null>((resolve) => {
            const p = spawn(process.execPath, ['--input-type=module', '-e', child, storeModule, d, log, String(start)], {
              stdio: 'ignore',
            })
            p.on('close', (code) => resolve(code))
          }),
        ),
      )
      // Every child either held the lock (0) or was refused (3); nothing crashed.
      expect(codes.filter((c) => c !== 0 && c !== 3), 'round ' + round).toEqual([])
      const events = readFileSync(log, 'utf8').trim().split('\n').filter(Boolean)
      let holders = 0
      let maxHolders = 0
      for (const e of events) {
        holders += e.startsWith('A ') ? 1 : -1
        maxHolders = Math.max(maxHolders, holders)
      }
      expect(maxHolders, 'round ' + round + ': ' + events.join(', ')).toBe(1)
      expect(codes.filter((c) => c === 0).length, 'round ' + round).toBeGreaterThanOrEqual(1)
      // The stale lock was replaced, then released: nothing of the protocol is left.
      expect(readdirSync(d).filter((n) => n !== 'holders.log')).toEqual([])
    }
  }, 60_000)
})

describe('losing the lock', () => {
  it('commit refuses to write once sync.lock is no longer ours', () => {
    const d = tmp()
    const s = makeSession(1)
    const store = openRawStore(d)
    store.acquireLock()
    store.setUserId(TEST_USER)
    store.putVersion(s.id, summaryOf(s), JSON.stringify(s))
    store.commit()
    // Someone followed the "delete sync.lock" advice while this sync was still running,
    // and another sync then took the lock.
    removeDir(join(d, LOCK_FILE))
    const other = acquireSyncLock(d)
    const s2 = makeSession(2)
    // Every write is refused from here on: the blob as well as the index.
    expect(() => store.putVersion(s2.id, summaryOf(s2), JSON.stringify(s2))).toThrow(/lock was lost/)
    expect(() => store.commit()).toThrow(RawStoreError)
    expect(() => store.commit()).toThrow(/lock was lost/)
    expect(existsSync(blobPath(d, bodyHash(s2)))).toBe(false)
    store.releaseLock()
    // The other holder's lock is untouched by our release.
    expect(other.isHeld()).toBe(true)
    other.release()
  })
})

// ---------------------------------------------------------------------------
// Third review (gate2): I7
// ---------------------------------------------------------------------------

function errnoError(code: string): NodeJS.ErrnoException {
  const e: NodeJS.ErrnoException = new Error(code + ': injected')
  e.code = code
  return e
}

const NONCE = (n: number): string => n.toString(16).padStart(32, '0')

describe('gate2-13: no hard links, no lock', () => {
  it('refuses with a clear message instead of publishing the lock in two steps', () => {
    for (const code of ['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS', 'EXDEV', 'EMLINK']) {
      const d = tmp()
      vi.spyOn(fs, 'linkSync').mockImplementation(() => {
        throw errnoError(code)
      })
      let err: unknown
      try {
        acquireSyncLock(d)
      } catch (e) {
        err = e
      }
      vi.restoreAllMocks()
      expect(err, code).toBeInstanceOf(RawStoreError)
      expect((err as Error).message).toBe(NO_HARD_LINKS_MESSAGE)
      // Nothing was published, nothing is left behind.
      expect(readdirSync(d)).toEqual([])
    }
  })

  it('reverify-sync-1: settings.lock gives the same lock-neutral refusal, which never names the sync lock', () => {
    const d = tmp()
    vi.spyOn(fs, 'linkSync').mockImplementation(() => {
      throw errnoError('ENOTSUP')
    })
    let err: unknown
    try {
      withSettingsLock(d, () => 'ran', { timeoutMs: 0 })
    } catch (e) {
      err = e
    }
    vi.restoreAllMocks()
    expect(err).toBeInstanceOf(RawStoreError)
    expect((err as Error).message).toBe(NO_HARD_LINKS_MESSAGE)
    expect(NO_HARD_LINKS_MESSAGE).not.toMatch(/sync lock/i)
    expect(NO_HARD_LINKS_MESSAGE).toMatch(/settings/)
  })

  it('gate2-13: an empty lock is never completed by a writer between the reclaimer check and its unlink', () => {
    // The reviewer's race needs a writer that creates the lock empty and fills it later.
    // This module has no such path any more: with link() unavailable it does not write.
    const d = tmp()
    const lockPath = join(d, LOCK_FILE)
    writeFileSync(lockPath, '')
    age(lockPath, 20_000)
    vi.spyOn(fs, 'linkSync').mockImplementation(() => {
      throw errnoError('EPERM')
    })
    expect(() => acquireSyncLock(d)).toThrow(RawStoreError)
    vi.restoreAllMocks()
    // The empty lock is untouched: nobody removed it on the strength of a guess.
    expect(readFileSync(lockPath, 'utf8')).toBe('')
    // Through the store, the refusal happens before anything is written.
    const d2 = tmp()
    vi.spyOn(fs, 'linkSync').mockImplementation(() => {
      throw errnoError('ENOTSUP')
    })
    expect(() => openRawStore(d2).acquireLock()).toThrow(/cannot create hard links/)
    vi.restoreAllMocks()
    expect(readdirSync(d2)).toEqual([])
  })

  it('an unexpected link error is thrown as it is, and leaves no temp record', () => {
    const d = tmp()
    vi.spyOn(fs, 'linkSync').mockImplementation(() => {
      throw errnoError('EIO')
    })
    expect(() => acquireSyncLock(d)).toThrow(/EIO/)
    vi.restoreAllMocks()
    expect(readdirSync(d)).toEqual([])
  })
})

describe('gate2-14: a reused pid does not keep a dead lock alive', () => {
  const info = (identity: string, startMs: number | null = null): ProcessInfo => ({ identity, startMs })

  it('the lock records the identity of the owning process', () => {
    const d = tmp()
    const lock = acquireSyncLock(d)
    const record = JSON.parse(readFileSync(join(d, LOCK_FILE), 'utf8')) as Record<string, unknown>
    const own = describeProcess(process.pid)
    if (own !== null) expect(record.proc).toBe(own.identity)
    else expect(record.proc).toBeUndefined()
    expect(readLockSnapshot(join(d, LOCK_FILE))?.proc ?? null).toBe(own?.identity ?? null)
    lock.release()
  })

  it('same pid, another process identity: stale, reclaimed', () => {
    const d = tmp()
    const pid = process.ppid
    writeFileSync(
      join(d, LOCK_FILE),
      JSON.stringify({ pid, nonce: NONCE_A, startedAt: new Date().toISOString(), proc: 'test:the-dead-owner' }) + '\n',
    )
    // The pid is alive, but the process that has it now is not the one that took the lock.
    const reused = { describeProcess: (p: number) => (p === pid ? info('test:someone-else') : info('test:me')) }
    const lock = acquireSyncLock(d, reused)
    expect(readLockSnapshot(join(d, LOCK_FILE))?.pid).toBe(process.pid)
    lock.release()
    expect(readdirSync(d)).toEqual([])
  })

  it('same pid, same process identity: live, refused', () => {
    const d = tmp()
    const pid = process.ppid
    writeFileSync(
      join(d, LOCK_FILE),
      JSON.stringify({ pid, nonce: NONCE_A, startedAt: '2026-01-01T00:00:00.000Z', proc: 'test:still-running' }) + '\n',
    )
    age(join(d, LOCK_FILE))
    const same = { describeProcess: (p: number) => (p === pid ? info('test:still-running') : info('test:me')) }
    // However old the lock is: the process that took it is still there.
    expect(() => acquireSyncLock(d, same)).toThrow(SyncLockedError)
    expect(readLockSnapshot(join(d, LOCK_FILE))?.nonce).toBe(NONCE_A)
  })

  it('where a process cannot be identified, a live pid is never stolen', () => {
    const d = tmp()
    writeFileSync(
      join(d, LOCK_FILE),
      JSON.stringify({ pid: process.ppid, nonce: NONCE_A, startedAt: '2026-01-01T00:00:00.000Z', proc: 'test:x' }) + '\n',
    )
    age(join(d, LOCK_FILE))
    expect(() => acquireSyncLock(d, { describeProcess: () => null })).toThrow(SyncLockedError)
    // Identities obtained in different ways cannot be compared: also never stolen.
    expect(() => acquireSyncLock(d, { describeProcess: () => info('other-scheme:x') })).toThrow(SyncLockedError)
  })

  it('a record without an identity is stale when the process that has the pid started after it was written', () => {
    const pid = process.ppid
    const written = Date.parse('2026-01-01T00:00:00.000Z')
    const startedLater = { describeProcess: (p: number) => (p === pid ? info('test:p', written + 3_600_000) : info('test:me')) }
    const startedBefore = { describeProcess: (p: number) => (p === pid ? info('test:p', written - 3_600_000) : info('test:me')) }
    const unknownStart = { describeProcess: (p: number) => (p === pid ? info('test:p', null) : info('test:me')) }
    for (const content of [String(pid) + '\n', JSON.stringify({ pid, nonce: NONCE_A, startedAt: '2026-01-01T00:00:00.000Z' }) + '\n']) {
      const d = tmp()
      const lockPath = join(d, LOCK_FILE)
      writeFileSync(lockPath, content)
      utimesSync(lockPath, new Date(written), new Date(written))
      expect(() => acquireSyncLock(d, startedBefore)).toThrow(SyncLockedError)
      expect(() => acquireSyncLock(d, unknownStart)).toThrow(SyncLockedError)
      const lock = acquireSyncLock(d, startedLater)
      expect(lock.isHeld()).toBe(true)
      lock.release()
    }
    // A file that was touched recently counts as recent, whatever its content claims.
    const d = tmp()
    writeFileSync(join(d, LOCK_FILE), JSON.stringify({ pid, nonce: NONCE_A, startedAt: '2026-01-01T00:00:00.000Z' }) + '\n')
    const afterContentBeforeFile = { describeProcess: (p: number) => (p === pid ? info('test:p', Date.now() - 60_000) : info('test:me')) }
    expect(() => acquireSyncLock(d, afterContentBeforeFile)).toThrow(SyncLockedError)
  })

  it.skipIf(describeProcess(process.pid) === null)(
    'gate2-14 for real: an old lock naming the live parent process is reclaimed',
    () => {
      const d = tmp()
      const lockPath = join(d, LOCK_FILE)
      writeFileSync(
        lockPath,
        JSON.stringify({ pid: process.ppid, nonce: NONCE_A, startedAt: '2026-01-01T00:00:00Z' }) + '\n',
      )
      const old = new Date('2026-01-01T00:00:00Z')
      utimesSync(lockPath, old, old)
      const lock = acquireSyncLock(d)
      expect(lock.isHeld()).toBe(true)
      lock.release()
      // And a lock the parent could really have taken (written now) is respected.
      writeFileSync(lockPath, JSON.stringify({ pid: process.ppid, nonce: NONCE_B, startedAt: new Date().toISOString() }) + '\n')
      expect(() => acquireSyncLock(d)).toThrow(SyncLockedError)
    },
  )

  it.skipIf(describeProcess(process.pid) === null)('describeProcess is stable for a process and null for a dead pid', () => {
    const a = describeProcess(process.pid)!
    const b = describeProcess(process.pid)!
    expect(a).toEqual(b)
    expect(a.identity).toMatch(/^(linux|ps):/)
    expect(a.startMs === null || Math.abs(a.startMs - (Date.now() - process.uptime() * 1000)) < 5 * 60_000).toBe(true)
    expect(describeProcess(deadPid())).toBeNull()
    for (const bad of [0, -1, 1.5, Number.NaN]) expect(describeProcess(bad)).toBeNull()
  })
})

describe('gate2-15: crashed reclaimers never exhaust recovery', () => {
  /** A stale lock and a chain of `n` guards, each left by a reclaimer that died. */
  function deadChain(d: string, n: number, dead: number): void {
    writeFileSync(join(d, LOCK_FILE), record(dead, NONCE(0)))
    for (let i = 0; i < n; i++) writeFileSync(join(d, RECLAIM_PREFIX + NONCE(i)), record(dead, NONCE(i + 1)))
  }

  it('gate2-15: chains of 15, 16, 17 and 200 dead reclaimers are all recovered and cleaned up', () => {
    const dead = deadPid()
    for (const n of [1, 15, 16, 17, 200]) {
      const d = tmp()
      deadChain(d, n, dead)
      const lock = acquireSyncLock(d)
      expect(lock.isHeld(), 'chain ' + n).toBe(true)
      expect(readdirSync(d), 'chain ' + n).toEqual([LOCK_FILE])
      lock.release()
    }
  })

  it('a chain that ends at a live reclaimer is left alone', () => {
    const d = tmp()
    const dead = deadPid()
    deadChain(d, 20, dead)
    writeFileSync(join(d, RECLAIM_PREFIX + NONCE(20)), record(process.ppid, NONCE(999)))
    const before = readdirSync(d).sort()
    expect(() => acquireSyncLock(d)).toThrow(SyncLockedError)
    expect(readdirSync(d).sort()).toEqual(before)
  })

  it('a chain that loops (only tampering can do that) ends in a refusal, not in a hang', () => {
    const d = tmp()
    const dead = deadPid()
    writeFileSync(join(d, LOCK_FILE), record(dead, NONCE(0)))
    writeFileSync(join(d, RECLAIM_PREFIX + NONCE(0)), record(dead, NONCE(1)))
    writeFileSync(join(d, RECLAIM_PREFIX + NONCE(1)), record(dead, NONCE(0)))
    expect(() => acquireSyncLock(d)).toThrow(SyncLockedError)
  })

  it('reclaimers that crash one after another, at every step, are each recovered by the next', () => {
    const d = tmp()
    const dead = deadPid()
    writeFileSync(join(d, LOCK_FILE), record(dead, NONCE(0)))
    // 40 contenders in a row die right after taking the reclaim right (their guard stays).
    for (let i = 0; i < 40; i++) {
      const realUnlink = fs.unlinkSync
      vi.spyOn(fs, 'unlinkSync').mockImplementation((p) => {
        if (String(p) === join(d, LOCK_FILE)) throw errnoError('EIO')
        return realUnlink(p)
      })
      expect(() => acquireSyncLock(d)).toThrow(/EIO/)
      vi.restoreAllMocks()
    }
    // Nothing accumulated that blocks the next one.
    const lock = acquireSyncLock(d)
    expect(lock.isHeld()).toBe(true)
    sweepLockDebris(d)
    expect(readdirSync(d)).toEqual([LOCK_FILE])
    lock.release()
  })
})

describe('I7: a crash at every step of taking the lock is recoverable', () => {
  it('fails at each fs call in turn; the next attempt always succeeds and cleans up', () => {
    const dead = deadPid()
    for (const start of ['empty', 'stale'] as const) {
      // Count the fs calls of one clean acquisition, then fail the k-th for every k.
      const calls = ['openSync', 'writeSync', 'linkSync', 'unlinkSync'] as const
      for (const name of calls) {
        for (let k = 1; k <= 6; k++) {
          const d = tmp()
          if (start === 'stale') writeFileSync(join(d, LOCK_FILE), record(dead, NONCE_A))
          let seen = 0
          const real = fs[name] as (...a: unknown[]) => unknown
          vi.spyOn(fs, name).mockImplementation(((...a: unknown[]) => {
            seen++
            if (seen === k) throw errnoError('EIO')
            return real(...a)
          }) as never)
          let first: ReturnType<typeof acquireSyncLock> | undefined
          try {
            first = acquireSyncLock(d)
          } catch {
            first = undefined
          }
          vi.restoreAllMocks()
          const label = start + ' ' + name + ' #' + k
          if (first !== undefined) {
            // The failure hit after the lock was ours (the temp cleanup): still one holder.
            expect(first.isHeld(), label).toBe(true)
            first.release()
          }
          const second = acquireSyncLock(d)
          expect(second.isHeld(), label).toBe(true)
          sweepLockDebris(d, Date.now() + 120_000)
          expect(readdirSync(d), label).toEqual([LOCK_FILE])
          second.release()
          expect(readdirSync(d), label).toEqual([])
        }
      }
    }
  })
})

describe('gate2-12: lock housekeeping deletes only what this module created', () => {
  it('leaves look-alike files alone and removes its own debris', () => {
    const d = tmp()
    const dead = deadPid()
    const old = (name: string, content: string): string => {
      writeFileSync(join(d, name), content)
      age(join(d, name))
      return name
    }
    const keep = [
      old('.sync.lock.notes.tmp', 'mine'),
      old('.sync.lock.' + 'z'.repeat(32) + '.tmp', 'not hex'),
      old('.sync.lock.' + NONCE(1) + '.tmp.bak', record(dead, NONCE(1))),
      old('.sync.lock.' + NONCE(2) + '.tmp', 'somebody else wrote text here'),
      old('.sync.lock.reclaim.notes', record(dead, NONCE(3))),
      old('.sync.lock.reclaim.' + NONCE(4), 'not a lock record'),
      old('.sync.lock.reclaim.' + NONCE(5), String(dead) + '\n'),
      old('.sync.lockfile', 'x'),
      old('sync.lock.bak', record(dead, NONCE(6))),
    ]
    const remove = [
      old('.sync.lock.' + NONCE(7) + '.tmp', record(dead, NONCE(7))),
      old('.sync.lock.' + NONCE(8) + '.tmp', ''),
      old('.sync.lock.reclaim.' + NONCE(9), record(dead, NONCE(10))),
      old('.sync.lock.reclaim.x' + 'a'.repeat(40), record(dead, NONCE(11))),
    ]
    // Fresh temp records may belong to a contender that is running right now.
    writeFileSync(join(d, '.sync.lock.' + NONCE(12) + '.tmp'), record(dead, NONCE(12)))
    keep.push('.sync.lock.' + NONCE(12) + '.tmp')
    expect(sweepLockDebris(d)).toBe(remove.length)
    expect(readdirSync(d).sort()).toEqual([...keep].sort())
  })
})
