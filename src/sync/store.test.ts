import { spawnSync } from 'node:child_process'
import fs, {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  truncateSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { bodyHash } from './canonical.ts'
import { RawStoreError, SyncLockedError } from './errors.ts'
import { ensurePrivateDir, writeFileAtomic } from './fs-util.ts'
import { InvalidSettingsError } from './errors.ts'
import {
  blobPath,
  blobsDir,
  describeStore,
  findTokenBearingBlobs,
  indexPath,
  loadCurrentSessions,
  loadRawIndex,
  openRawStore as openStore,
} from './store.ts'
import type { RawStore } from './store.ts'
import {
  TEST_TOKEN,
  TEST_USER,
  listDirs,
  listFiles,
  makeSession,
  makeTempDir,
  removeDir,
  summaryOf,
} from './test-support.ts'

/**
 * A store that holds the sync lock and already knows its owner, as it does in a real sync
 * after the /me check. (Nothing can be written without the lock, and an index that holds
 * sessions without an owner is refused, see 'index ownership'.) Released after each test.
 */
const opened: RawStore[] = []
function openRawStore(dataDir: string, opts: { now?: () => Date } = {}): RawStore {
  const store = openStore(dataDir, opts)
  store.acquireLock()
  store.setUserId(TEST_USER)
  opened.push(store)
  return store
}

const dirs: string[] = []
function tmp(): string {
  const d = makeTempDir()
  dirs.push(d)
  return d
}
afterEach(() => {
  vi.restoreAllMocks()
  for (const store of opened.splice(0)) store.releaseLock()
  while (dirs.length) removeDir(dirs.pop()!)
})

function clock(start = Date.UTC(2026, 11, 1)) {
  let t = start
  return () => new Date((t += 1000))
}

const A = makeSession(1, { updated: '2026-11-01T07:00:00.000Z' })
const B = makeSession(1, { updated: '2026-11-02T07:00:00.000Z', scores: { hydrationScore: 4 } })
const textA = JSON.stringify(A)
const textB = JSON.stringify(B)

describe('versions', () => {
  it('A, B, A yields three versions and two blobs', () => {
    const d = tmp()
    const store = openRawStore(d, { now: clock() })
    expect(store.putVersion(A.id, summaryOf(A), textA)).toBe('new')
    expect(store.putVersion(B.id, summaryOf(B), textB)).toBe('new')
    expect(store.putVersion(A.id, summaryOf(A), textA)).toBe('new')
    store.commit()
    const entry = loadRawIndex(d)!.sessions[A.id]!
    expect(entry.versions.map((v) => v.hash)).toEqual([bodyHash(A), bodyHash(B), bodyHash(A)])
    expect(entry.versions.map((v) => v.updated)).toEqual([A.updated, B.updated, A.updated])
    expect(new Set(entry.versions.map((v) => v.fetchedAt)).size).toBe(3)
    expect(readdirSync(blobsDir(d)).sort()).toEqual(
      [bodyHash(A) + '.json', bodyHash(B) + '.json'].sort(),
    )
  })

  it('an unchanged body (even reformatted) adds nothing but refreshes the summary', () => {
    const d = tmp()
    const store = openRawStore(d, { now: clock() })
    store.putVersion(A.id, { v: 1 }, textA)
    const reformatted = JSON.stringify(JSON.parse(textA), null, 2)
    expect(store.putVersion(A.id, { v: 2 }, reformatted)).toBe('unchanged')
    const entry = store.readIndex().sessions[A.id]!
    expect(entry.versions).toHaveLength(1)
    expect(entry.summary).toEqual({ v: 2 })
    expect(readdirSync(blobsDir(d))).toHaveLength(1)
  })

  it('keeps the first verbatim bytes seen for a digest', () => {
    const d = tmp()
    const store = openRawStore(d, { now: clock() })
    store.putVersion(A.id, summaryOf(A), textA)
    store.putVersion(B.id, summaryOf(B), textB)
    store.putVersion(A.id, summaryOf(A), JSON.stringify(A, null, 4))
    expect(readFileSync(blobPath(d, bodyHash(A)), 'utf8')).toBe(textA)
  })

  it('rejects a body that is not JSON without touching the index', () => {
    const store = openRawStore(tmp())
    expect(() => store.putVersion('x', {}, 'nope')).toThrow(RawStoreError)
    expect(store.readIndex().sessions['x']).toBeUndefined()
  })

  it('handles awkward ids such as __proto__ as plain keys', () => {
    const d = tmp()
    const store = openRawStore(d, { now: clock() })
    const s = makeSession(5, { id: '__proto__' })
    store.putVersion('__proto__', summaryOf(s), JSON.stringify(s))
    store.commit()
    const idx = loadRawIndex(d)!
    expect(Object.keys(idx.sessions)).toEqual(['__proto__'])
    expect(loadCurrentSessions(d).sessions.map((x) => x.id)).toEqual(['__proto__'])
  })
})

describe('deletions', () => {
  it('sets missingSince once and clears it on reappearance', () => {
    const d = tmp()
    const now = clock()
    const store = openRawStore(d, { now })
    const s2 = makeSession(2)
    store.putVersion(A.id, summaryOf(A), textA)
    store.putVersion(s2.id, summaryOf(s2), JSON.stringify(s2))

    expect(store.markMissing([s2.id])).toEqual({ newlyMissing: 1, reappeared: 0 })
    const first = store.readIndex().sessions[A.id]!.missingSince
    expect(first).toBeDefined()
    expect(store.markMissing([s2.id])).toEqual({ newlyMissing: 0, reappeared: 0 })
    expect(store.readIndex().sessions[A.id]!.missingSince).toBe(first)

    expect(store.markMissing([A.id, s2.id])).toEqual({ newlyMissing: 0, reappeared: 1 })
    expect(store.readIndex().sessions[A.id]!.missingSince).toBeUndefined()
    store.commit()
    expect(JSON.parse(readFileSync(indexPath(d), 'utf8')).sessions[A.id]).not.toHaveProperty('missingSince')
  })
})

describe('crash safety', () => {
  it('reuses an orphan blob left by a simulated crash', () => {
    const d = tmp()
    // Crash simulation: the blob was renamed into place, the index was never written.
    ensurePrivateDir(blobsDir(d))
    writeFileAtomic(blobPath(d, bodyHash(A)), textA)
    const before = statSync(blobPath(d, bodyHash(A))).mtimeMs
    expect(loadRawIndex(d)).toBeNull()

    const store = openRawStore(d, { now: clock() })
    expect(store.putVersion(A.id, summaryOf(A), JSON.stringify(A, null, 2))).toBe('new')
    store.commit()
    expect(readdirSync(blobsDir(d))).toEqual([bodyHash(A) + '.json'])
    expect(statSync(blobPath(d, bodyHash(A))).mtimeMs).toBe(before)
    expect(readFileSync(blobPath(d, bodyHash(A)), 'utf8')).toBe(textA)
    expect(loadCurrentSessions(d).sessions).toHaveLength(1)
  })

  it('leaves no temp files behind', () => {
    const d = tmp()
    const store = openRawStore(d, { now: clock() })
    store.putVersion(A.id, summaryOf(A), textA)
    store.commit()
    store.commit()
    expect(listFiles(d).filter((f) => f.endsWith('.tmp'))).toEqual([])
  })

  it('refuses a corrupt index instead of starting over', () => {
    const d = tmp()
    ensurePrivateDir(join(d, 'raw'))
    writeFileSync(indexPath(d), '{"schemaVersion":1,"userId":null')
    expect(() => loadRawIndex(d)).toThrow(RawStoreError)
    expect(() => openStore(d).readIndex()).toThrow(RawStoreError)
    writeFileSync(indexPath(d), JSON.stringify({ schemaVersion: 2, userId: null, syncedAt: null, sessions: {} }))
    expect(() => loadRawIndex(d)).toThrow(/schemaVersion/)
  })
})

describe('permissions', () => {
  it('creates directories 0700 and files 0600', () => {
    const d = join(tmp(), 'data')
    const store = openStore(d, { now: clock() })
    store.acquireLock()
    // The index is re-read under the lock, so the owner is set after taking it.
    store.setUserId(TEST_USER)
    store.putVersion(A.id, summaryOf(A), textA)
    store.commit()
    for (const f of listFiles(d)) expect(statSync(f).mode & 0o777, f).toBe(0o600)
    for (const dir of listDirs(d)) expect(statSync(dir).mode & 0o777, dir).toBe(0o700)
    store.releaseLock()
  })

  it('never uses session ids in file names', () => {
    const d = tmp()
    const store = openRawStore(d, { now: clock() })
    store.putVersion(A.id, summaryOf(A), textA)
    store.commit()
    for (const f of listFiles(d)) expect(f).not.toContain(A.id)
  })
})

describe('loadCurrentSessions', () => {
  it('returns the last version per id and skips missing ids', () => {
    const d = tmp()
    const store = openRawStore(d, { now: clock() })
    const gone = makeSession(9)
    const other = makeSession(0)
    store.putVersion(A.id, summaryOf(A), textA)
    store.putVersion(B.id, summaryOf(B), textB)
    store.putVersion(gone.id, summaryOf(gone), JSON.stringify(gone))
    store.putVersion(other.id, summaryOf(other), JSON.stringify(other))
    store.markMissing([A.id, other.id])
    store.commit()
    const { sessions, problems } = loadCurrentSessions(d)
    expect(problems).toEqual([])
    // Ordered by startTime: session 0 starts before session 1.
    expect(sessions.map((s) => s.id)).toEqual([other.id, A.id])
    expect(sessions[1]).toEqual(B)
  })

  it('returns nothing for a fresh directory', () => {
    expect(loadCurrentSessions(tmp())).toEqual({ sessions: [], problems: [] })
  })

  it('turns unreadable, tampered and mismatched blobs into problems, never throws', () => {
    const d = tmp()
    const store = openRawStore(d, { now: clock() })
    const s2 = makeSession(2)
    const s3 = makeSession(3)
    const s4 = makeSession(4)
    store.putVersion(A.id, summaryOf(A), textA)
    store.putVersion(s2.id, summaryOf(s2), JSON.stringify(s2))
    store.putVersion(s3.id, summaryOf(s3), JSON.stringify(s3))
    store.putVersion(s4.id, summaryOf(s4), JSON.stringify(s4))
    store.commit()
    writeFileSync(blobPath(d, bodyHash(s2)), '{broken')
    writeFileSync(blobPath(d, bodyHash(s3)), JSON.stringify({ ...s3, updated: 'tampered' }))
    removeDir(blobPath(d, bodyHash(s4)))
    const { sessions, problems } = loadCurrentSessions(d)
    expect(sessions.map((s) => s.id)).toEqual([A.id])
    expect(problems).toHaveLength(3)
    for (const p of problems) {
      expect(p).not.toContain(s2.id)
      expect(p).not.toContain(s3.id)
    }
  })

  it('reports a corrupt index as a problem', () => {
    const d = tmp()
    ensurePrivateDir(join(d, 'raw'))
    writeFileSync(indexPath(d), 'nope')
    const out = loadCurrentSessions(d)
    expect(out.sessions).toEqual([])
    expect(out.problems).toHaveLength(1)
  })
})

// ---------------------------------------------------------------------------
// Review findings
// ---------------------------------------------------------------------------

function eio(code = 'EIO'): NodeJS.ErrnoException {
  const e: NodeJS.ErrnoException = new Error(code + ': injected, fsync')
  e.code = code
  return e
}

/** Make fsync fail with `code` for directory descriptors only. Returns the injection counter. */
function failDirFsync(code: string): { count: number } {
  const state = { count: 0 }
  const real = fs.fsyncSync
  vi.spyOn(fs, 'fsyncSync').mockImplementation((fd: number) => {
    if (fs.fstatSync(fd).isDirectory()) {
      state.count++
      throw eio(code)
    }
    return real(fd)
  })
  return state
}

describe('durability (sync-07, sync-09, sync-sec-08)', () => {
  it('sync-07: a real I/O error from the directory fsync is thrown, not swallowed', () => {
    const d = tmp()
    const injected = failDirFsync('EIO')
    expect(() => writeFileAtomic(join(d, 'file.json'), '{}')).toThrow(/EIO/)
    expect(injected.count).toBe(1)
  })

  it('sync-07: only "directory fsync is not supported here" errors are ignored', () => {
    for (const code of ['EINVAL', 'ENOTSUP', 'EISDIR']) {
      const d = tmp()
      const injected = failDirFsync(code)
      writeFileAtomic(join(d, 'file.json'), '{"ok":true}')
      expect(injected.count, code).toBe(1)
      expect(readFileSync(join(d, 'file.json'), 'utf8')).toBe('{"ok":true}')
      vi.restoreAllMocks()
    }
  })

  it('sync-07: a failed blob directory fsync stops putVersion before the index changes', () => {
    const d = tmp()
    const store = openRawStore(d, { now: clock() })
    store.putVersion(A.id, summaryOf(A), textA)
    store.commit()
    const s2 = makeSession(2)
    failDirFsync('EIO')
    expect(() => store.putVersion(s2.id, summaryOf(s2), JSON.stringify(s2))).toThrow(/EIO/)
    expect(store.readIndex().sessions[s2.id]).toBeUndefined()
    expect(() => store.commit()).toThrow(/EIO/)
    vi.restoreAllMocks()
    expect(Object.keys(loadRawIndex(d)!.sessions)).toEqual([A.id])
  })

  it('sync-07: the parent of every newly created directory is fsynced', () => {
    const base = tmp()
    const synced: string[] = []
    const paths = new Map<number, string>()
    const realOpen = fs.openSync
    const realFsync = fs.fsyncSync
    vi.spyOn(fs, 'openSync').mockImplementation(((p: fs.PathLike, ...rest: unknown[]) => {
      const fd = (realOpen as (...a: unknown[]) => number)(p, ...rest)
      paths.set(fd, String(p))
      return fd
    }) as typeof fs.openSync)
    vi.spyOn(fs, 'fsyncSync').mockImplementation((fd: number) => {
      if (fs.fstatSync(fd).isDirectory()) synced.push(paths.get(fd) ?? '?')
      return realFsync(fd)
    })
    const target = join(base, 'a', 'b', 'c')
    ensurePrivateDir(target)
    expect(synced).toEqual([join(base, 'a', 'b'), join(base, 'a'), base])
    synced.length = 0
    ensurePrivateDir(target)
    expect(synced).toEqual([])
  })

  it('sync-09, sync-sec-08: a failed blob write leaves the in-memory and on-disk index untouched', () => {
    const d = tmp()
    const store = openRawStore(d, { now: clock() })
    store.putVersion(A.id, summaryOf(A), textA)
    store.commit()
    // The blob directory becomes unusable: a regular file sits where it should be.
    rmSync(blobsDir(d), { recursive: true })
    writeFileSync(blobsDir(d), 'not a directory')
    const s2 = makeSession(2)
    expect(() => store.putVersion(s2.id, summaryOf(s2), JSON.stringify(s2))).toThrow()
    expect(store.readIndex().sessions[s2.id]).toBeUndefined()
    // Also for a known id: its summary must not be replaced by one whose body was not stored.
    expect(() => store.putVersion(A.id, { changed: true }, textB)).toThrow()
    expect(store.readIndex().sessions[A.id]!.summary).toEqual(summaryOf(A))
    expect(store.readIndex().sessions[A.id]!.versions).toHaveLength(1)
    rmSync(blobsDir(d))
    store.commit()
    expect(Object.keys(loadRawIndex(d)!.sessions)).toEqual([A.id])
  })
})

describe('index ownership (sync-11)', () => {
  function writeIndex(d: string, index: unknown): void {
    ensurePrivateDir(join(d, 'raw'))
    writeFileSync(indexPath(d), JSON.stringify(index))
  }
  const version = { hash: bodyHash(A), updated: A.updated, fetchedAt: '2026-12-01T00:00:00.000Z' }

  it('refuses an index that holds sessions but no owner, instead of adopting it', () => {
    const d = tmp()
    writeIndex(d, {
      schemaVersion: 1,
      userId: null,
      syncedAt: '2026-12-01T00:00:00.000Z',
      sessions: { [A.id]: { summary: summaryOf(A), versions: [version] } },
    })
    expect(() => loadRawIndex(d)).toThrow(RawStoreError)
    expect(() => openStore(d).readIndex()).toThrow(/owning account/)
    const out = loadCurrentSessions(d)
    expect(out.sessions).toEqual([])
    expect(out.problems).toHaveLength(1)
  })

  it('refuses a null owner next to a completed sync, and an owner that is not a string', () => {
    const d = tmp()
    writeIndex(d, { schemaVersion: 1, userId: null, syncedAt: '2026-12-01T00:00:00.000Z', sessions: {} })
    expect(() => loadRawIndex(d)).toThrow(RawStoreError)
    for (const userId of [42, '', { id: 'x' }]) {
      writeIndex(d, { schemaVersion: 1, userId, syncedAt: null, sessions: {} })
      expect(() => loadRawIndex(d), JSON.stringify(userId)).toThrow(/userId/)
    }
  })

  it('still accepts a pristine index without an owner', () => {
    const d = tmp()
    writeIndex(d, { schemaVersion: 1, userId: null, syncedAt: null, sessions: {} })
    expect(loadRawIndex(d)).toMatchObject({ userId: null, syncedAt: null })
  })

  it('never writes such an index itself', () => {
    const d = tmp()
    const store = openStore(d, { now: clock() })
    store.acquireLock()
    opened.push(store)
    // No session without an owner: not in memory, not as a blob, not in the index.
    expect(() => store.putVersion(A.id, summaryOf(A), textA)).toThrow(/owning account/)
    expect(store.readIndex().sessions[A.id]).toBeUndefined()
    expect(existsSync(blobPath(d, bodyHash(A)))).toBe(false)
    // No completed sync without an owner either.
    store.setSyncedAt('2026-12-01T00:00:00.000Z')
    expect(() => store.commit()).toThrow(RawStoreError)
    expect(existsSync(indexPath(d))).toBe(false)
    store.setUserId(TEST_USER)
    store.putVersion(A.id, summaryOf(A), textA)
    store.commit()
    expect(loadRawIndex(d)!.userId).toBe(TEST_USER)
    // The owner of a store never changes.
    expect(() => store.setUserId('user-synthetic-other')).toThrow(RawStoreError)
  })
})

describe('blob repair (sync-12, sync-sec-05)', () => {
  it.each([
    ['replaced by other JSON', '{}'],
    ['truncated', textA.slice(0, 20)],
    ['emptied', ''],
  ])('a current blob that was %s is detected and rewritten by the next put', (_label, damage) => {
    const d = tmp()
    const store = openRawStore(d, { now: clock() })
    store.putVersion(A.id, summaryOf(A), textA)
    store.commit()
    expect(store.hasCurrentBlob(A.id)).toBe(true)

    writeFileSync(blobPath(d, bodyHash(A)), damage)
    expect(store.hasCurrentBlob(A.id)).toBe(false)
    expect(loadCurrentSessions(d).sessions).toHaveLength(0)

    // The same body again: no new version, but the blob is whole again.
    expect(store.putVersion(A.id, summaryOf(A), textA)).toBe('unchanged')
    expect(readFileSync(blobPath(d, bodyHash(A)), 'utf8')).toBe(textA)
    expect(store.hasCurrentBlob(A.id)).toBe(true)
    expect(store.readIndex().sessions[A.id]!.versions).toHaveLength(1)
    expect(loadCurrentSessions(d)).toMatchObject({ problems: [] })
    expect(loadCurrentSessions(d).sessions).toHaveLength(1)
  })

  it('a different body for a session with a damaged blob becomes a new version as usual', () => {
    const d = tmp()
    const store = openRawStore(d, { now: clock() })
    store.putVersion(A.id, summaryOf(A), textA)
    writeFileSync(blobPath(d, bodyHash(A)), '{}')
    expect(store.putVersion(B.id, summaryOf(B), textB)).toBe('new')
    expect(store.readIndex().sessions[A.id]!.versions.map((v) => v.hash)).toEqual([bodyHash(A), bodyHash(B)])
    expect(store.hasCurrentBlob(A.id)).toBe(true)
  })

  it('something that is not a regular file at the blob path is not "present"; the put fails loudly', () => {
    const d = tmp()
    const store = openRawStore(d, { now: clock() })
    store.putVersion(A.id, summaryOf(A), textA)
    rmSync(blobPath(d, bodyHash(A)))
    mkdirSync(blobPath(d, bodyHash(A)))
    writeFileSync(join(blobPath(d, bodyHash(A)), 'x'), 'squatter')
    expect(store.hasCurrentBlob(A.id)).toBe(false)
    expect(() => store.putVersion(A.id, summaryOf(A), textA)).toThrow()
  })
})

describe('ordering (sync-14)', () => {
  it('orders by the parsed instant, so a whole second sorts before its fractions', () => {
    const d = tmp()
    const store = openRawStore(d, { now: clock() })
    const whole = makeSession(1, { id: 'b-whole', startTime: '2026-01-01T00:00:00Z' })
    const half = makeSession(2, { id: 'a-half', startTime: '2026-01-01T00:00:00.500Z' })
    const offset = makeSession(3, { id: 'c-offset', startTime: '2026-01-01T01:00:00.250+01:00' })
    for (const s of [half, offset, whole]) store.putVersion(s.id, summaryOf(s), JSON.stringify(s))
    store.commit()
    expect(loadCurrentSessions(d).sessions.map((s) => s.id)).toEqual(['b-whole', 'c-offset', 'a-half'])
  })

  it('puts unparsable start times last, in a deterministic order', () => {
    const d = tmp()
    const store = openRawStore(d, { now: clock() })
    const good = makeSession(1, { id: 'z-good', startTime: '2026-01-01T00:00:00Z' })
    const bad1 = makeSession(2, { id: 'b-bad', startTime: 'not a time' })
    const bad2 = makeSession(3, { id: 'a-bad', startTime: 'not a time' })
    const none = { ...makeSession(4, { id: 'c-none' }), startTime: undefined } as unknown as typeof good
    for (const s of [bad1, none, bad2, good]) store.putVersion(s.id, summaryOf(s), JSON.stringify(s))
    store.commit()
    const order = loadCurrentSessions(d).sessions.map((s) => s.id)
    expect(order).toEqual(['z-good', 'c-none', 'a-bad', 'b-bad'])
  })
})

describe('hostile content (sync-03, sync-sec-02, sync-sec-09)', () => {
  const deep = '['.repeat(200_000) + ']'.repeat(200_000)

  it('sync-sec-09: a deeply nested blob becomes a problem; loadCurrentSessions does not throw', () => {
    const d = tmp()
    const store = openRawStore(d, { now: clock() })
    const s2 = makeSession(2)
    store.putVersion(A.id, summaryOf(A), textA)
    store.putVersion(s2.id, summaryOf(s2), JSON.stringify(s2))
    store.commit()
    writeFileSync(blobPath(d, bodyHash(A)), deep)
    const out = loadCurrentSessions(d)
    expect(out.sessions.map((s) => s.id)).toEqual([s2.id])
    expect(out.problems).toHaveLength(1)
    expect(out.problems[0]).toMatch(/nested too deeply/)
    expect(store.hasCurrentBlob(A.id)).toBe(false)
  })

  it('sync-sec-09: an oversized blob becomes a problem without being read', () => {
    const d = tmp()
    const store = openRawStore(d, { now: clock() })
    store.putVersion(A.id, summaryOf(A), textA)
    store.commit()
    // A sparse file: large on paper, free on disk.
    truncateSync(blobPath(d, bodyHash(A)), 65 * 1024 * 1024)
    const out = loadCurrentSessions(d)
    expect(out.sessions).toEqual([])
    expect(out.problems[0]).toMatch(/too large/)
  })

  it('sync-sec-09: a deeply nested body or summary is refused and the index stays committable', () => {
    const d = tmp()
    const store = openRawStore(d, { now: clock() })
    store.putVersion(A.id, summaryOf(A), textA)
    expect(() => store.putVersion('deep-body', { id: 'deep-body' }, deep)).toThrow(RawStoreError)
    expect(() => store.putVersion('deep-summary', { id: 'x', nested: JSON.parse(deep) }, textB)).toThrow(RawStoreError)
    expect(() => store.updateSummary(A.id, { nested: JSON.parse(deep) })).toThrow(RawStoreError)
    expect(Object.keys(store.readIndex().sessions)).toEqual([A.id])
    store.commit()
    expect(loadCurrentSessions(d).problems).toEqual([])
  })

  it('sync-03, sync-sec-02: a body or summary that carries a token is never written', () => {
    const d = tmp()
    const store = openRawStore(d, { now: clock() })
    const poisoned = makeSession(7, { insights: { title: 'echo Bearer ' + TEST_TOKEN } })
    expect(() => store.putVersion(poisoned.id, summaryOf(poisoned), JSON.stringify(poisoned))).toThrow(RawStoreError)
    const escaped = JSON.stringify(poisoned).replace('thr_pat_', '\\u0074hr_pat_')
    expect(JSON.parse(escaped)).toEqual(poisoned)
    expect(() => store.putVersion(poisoned.id, summaryOf(poisoned), escaped)).toThrow(RawStoreError)
    expect(() => store.putVersion(A.id, { ...summaryOf(A), note: TEST_TOKEN }, textA)).toThrow(RawStoreError)
    expect(store.readIndex().sessions).toEqual({})
    store.commit()
    for (const f of listFiles(d)) expect(readFileSync(f, 'utf8')).not.toContain('thr_pat_')
  })
})

describe('housekeeping on open (sync-sec-16)', () => {
  it('removes temp files left by dead writers and tightens loose file modes under the lock', () => {
    const d = tmp()
    const first = openRawStore(d, { now: clock() })
    first.putVersion(A.id, summaryOf(A), textA)
    first.commit()
    first.releaseLock()
    const blob = blobPath(d, bodyHash(A))
    const leftovers = [
      join(blobsDir(d), '.' + bodyHash(B) + '.json.abcdef123456.tmp'),
      join(d, 'raw', '.index.json.0123456789ab.tmp'),
    ]
    for (const f of leftovers) writeFileSync(f, '{"partial":')
    writeFileSync(join(d, 'settings.json'), '{}')
    for (const f of [blob, indexPath(d), join(d, 'settings.json')]) fs.chmodSync(f, 0o644)
    // A fresh temp file in the data directory may belong to a running "settings" command.
    const liveTemp = join(d, '.settings.json.aaaaaaaaaaaa.tmp')
    const deadTemp = join(d, '.settings.json.bbbbbbbbbbbb.tmp')
    writeFileSync(liveTemp, '{}')
    writeFileSync(deadTemp, '{}')
    const old = new Date(Date.now() - 3_600_000)
    utimesSync(deadTemp, old, old)

    const store = openStore(d)
    store.acquireLock()
    try {
      for (const f of leftovers) expect(existsSync(f), f).toBe(false)
      expect(existsSync(deadTemp)).toBe(false)
      expect(existsSync(liveTemp)).toBe(true)
      for (const f of [blob, indexPath(d), join(d, 'settings.json')]) {
        expect(statSync(f).mode & 0o777, f).toBe(0o600)
      }
      // Real files were left alone.
      expect(readFileSync(blob, 'utf8')).toBe(textA)
      expect(loadCurrentSessions(d).sessions).toHaveLength(1)
    } finally {
      store.releaseLock()
    }
  })
})

// ---------------------------------------------------------------------------
// Third review (gate2)
// ---------------------------------------------------------------------------

function errnoError(code: string): NodeJS.ErrnoException {
  const e: NodeJS.ErrnoException = new Error(code + ': injected')
  e.code = code
  return e
}

/** Append a version by hand, as an earlier build (or an editor) could have left it. */
function plantVersion(d: string, id: string, body: unknown, updated = '2026-11-01T07:00:00.000Z'): string {
  const text = JSON.stringify(body)
  const hash = bodyHash(JSON.parse(text))
  mkdirSync(blobsDir(d), { recursive: true })
  writeFileSync(blobPath(d, hash), text)
  const index = JSON.parse(readFileSync(indexPath(d), 'utf8')) as {
    sessions: Record<string, { summary: unknown; versions: unknown[] }>
  }
  const entry = (index.sessions[id] ??= { summary: {}, versions: [] })
  entry.versions.push({ hash, updated, fetchedAt: '2026-11-01T00:00:00Z' })
  writeFileSync(indexPath(d), JSON.stringify(index))
  return hash
}

function seeded(d: string, n = 2): void {
  const store = openRawStore(d, { now: clock() })
  for (let i = 1; i <= n; i++) {
    const s = makeSession(i)
    store.putVersion(s.id, summaryOf(s), JSON.stringify(s))
  }
  store.commit()
  store.releaseLock()
}

describe('I1: the store writes only behind the write gate (gate2-01, gate2-02)', () => {
  it('gate2-02: acquireLock refuses a checkout subdirectory and creates nothing', () => {
    const checkout = tmp()
    mkdirSync(join(checkout, '.git'))
    const d = join(checkout, 'data')
    const store = openStore(d)
    expect(() => store.acquireLock()).toThrow(InvalidSettingsError)
    expect(existsSync(d)).toBe(false)
    // Reading stays possible and harmless.
    expect(loadRawIndex(d)).toBeNull()
    expect(store.readIndex().sessions).toEqual({})
  })

  it('gate2-01: a raw/ that is a link into a checkout is refused before the lock exists', () => {
    const checkout = tmp()
    mkdirSync(join(checkout, '.git'))
    mkdirSync(join(checkout, 'x'))
    const d = tmp()
    symlinkSync(join(checkout, 'x'), join(d, 'raw'))
    expect(() => openStore(d).acquireLock()).toThrow(/symbolic link/)
    expect(readdirSync(join(checkout, 'x'))).toEqual([])
    expect(readdirSync(d)).toEqual(['raw'])
  })

  it('a managed directory swapped for a link WHILE the lock is held stops the next write', () => {
    const elsewhere = tmp()
    for (const swap of ['raw', 'raw/blobs'] as const) {
      const d = tmp()
      const store = openRawStore(d, { now: clock() })
      store.putVersion(A.id, summaryOf(A), textA)
      store.commit()
      const target = join(elsewhere, swap.replace('/', '-'))
      mkdirSync(target)
      renameSync(join(d, swap), join(d, swap + '.moved'))
      symlinkSync(target, join(d, swap))
      const s2 = makeSession(2)
      expect(() => store.putVersion(s2.id, summaryOf(s2), JSON.stringify(s2)), swap).toThrow(InvalidSettingsError)
      store.setSyncedAt('2026-12-01T00:00:00.000Z')
      expect(() => store.commit(), swap).toThrow(InvalidSettingsError)
      expect(readdirSync(target), swap).toEqual([])
    }
  })

  it('a blob path that is a symbolic link is neither read nor written through', () => {
    const d = tmp()
    const outside = join(tmp(), 'outside.json')
    writeFileSync(outside, textA)
    mkdirSync(blobsDir(d), { recursive: true })
    symlinkSync(outside, blobPath(d, bodyHash(A)))
    const store = openRawStore(d, { now: clock() })
    store.putVersion(A.id, summaryOf(A), textA)
    store.commit()
    // The link was replaced by a real file; the outside file was not touched.
    expect(fs.lstatSync(blobPath(d, bodyHash(A))).isFile()).toBe(true)
    expect(readFileSync(outside, 'utf8')).toBe(textA)
    // Planted again after the fact: derive does not follow it.
    rmSync(blobPath(d, bodyHash(A)))
    symlinkSync(outside, blobPath(d, bodyHash(A)))
    expect(loadCurrentSessions(d).sessions).toEqual([])
    expect(store.hasCurrentBlob(A.id)).toBe(false)
  })
})

describe('I2: only records with affirmative ownership and no token are current (gate2-04, gate2-18)', () => {
  const cases: [string, Record<string, unknown>][] = [
    ['another account', { userId: 'user-OTHER-B' }],
    ['no stated account', { userId: undefined }],
    ['an empty account', { userId: '' }],
    ['a token', { note: TEST_TOKEN }],
    ['another account and a token', { userId: 'user-OTHER-B', note: 'thr_pat_test_LEGACYSECRET123' }],
    ['another session id', { id: 'sess-9999' }],
  ]

  it('gate2-04: a legacy last version that fails the check is quarantined, reported and never served', () => {
    for (const [what, patch] of cases) {
      const d = tmp()
      seeded(d, 2)
      const hash = plantVersion(d, A.id, JSON.parse(JSON.stringify({ ...makeSession(1), ...patch })))
      const current = loadCurrentSessions(d)
      expect(current.sessions.map((s) => s.id), what).toEqual(['sess-0002'])
      expect(current.problems, what).toHaveLength(1)
      // The report names neither the session nor any value from the body.
      expect(current.problems[0], what).toContain(hash.slice(0, 12))
      expect(current.problems.join(' '), what).not.toMatch(/sess-0001|user-OTHER-B|thr_pat_/)
      expect(describeStore(d), what).toMatchObject({ sessions: 2, current: 1, quarantined: 1, missing: 0 })
      const store = openStore(d)
      expect(store.hasCurrentBlob(A.id), what).toBe(false)
      expect(store.hasCurrentBlob('sess-0002'), what).toBe(true)
      expect(store.countCurrent(), what).toBe(1)
    }
  })

  it('gate2-04: the good version under a quarantined one is NOT served in its place', () => {
    // Serving an older body would silently travel back in time; the entry waits for sync.
    const d = tmp()
    seeded(d, 1)
    plantVersion(d, A.id, { ...makeSession(1), userId: 'user-OTHER-B' })
    expect(loadCurrentSessions(d).sessions).toEqual([])
    // A fresh fetch repairs it: the new version is appended and is current.
    const store = openRawStore(d, { now: clock() })
    expect(store.putVersion(A.id, summaryOf(A), JSON.stringify(makeSession(1)))).toBe('new')
    store.commit()
    expect(loadCurrentSessions(d)).toMatchObject({ problems: [] })
    expect(loadCurrentSessions(d).sessions.map((s) => s.id)).toEqual([A.id])
    expect(describeStore(d)).toMatchObject({ current: 1, quarantined: 0, versions: 3 })
  })

  it('a store without a recorded owner serves nothing, whatever its blobs say', () => {
    const d = tmp()
    seeded(d, 2)
    const index = JSON.parse(readFileSync(indexPath(d), 'utf8')) as { userId: string | null }
    index.userId = null
    writeFileSync(indexPath(d), JSON.stringify(index))
    // An index with sessions and no owner is refused as a whole (sync-11).
    expect(() => loadRawIndex(d)).toThrow(RawStoreError)
    expect(loadCurrentSessions(d).sessions).toEqual([])
  })

  it('putVersion refuses every body the read side would quarantine, and writes nothing for it', () => {
    const d = tmp()
    const store = openRawStore(d, { now: clock() })
    for (const [what, patch] of cases) {
      const text = JSON.stringify({ ...makeSession(1), ...patch })
      expect(() => store.putVersion(A.id, summaryOf(A), text), what).toThrow(RawStoreError)
    }
    const dup = textA.slice(0, -1) + ',"note":"a","note":"b"}'
    expect(() => store.putVersion(A.id, summaryOf(A), dup)).toThrow(/repeats a member name/)
    expect(store.readIndex().sessions).toEqual({})
    expect(listFiles(d).filter((f) => f.includes('blobs'))).toEqual([])
  })

  it('status can list token-bearing blobs of ANY version, by hash prefix only', () => {
    const d = tmp()
    seeded(d, 2)
    expect(findTokenBearingBlobs(d)).toEqual([])
    const old = plantVersion(d, A.id, { ...makeSession(1), note: 'thr_pat_test_OLDVERSION1234' })
    // A newer clean version makes the entry current again; the old blob is still on disk.
    const store = openRawStore(d, { now: clock() })
    store.putVersion(A.id, summaryOf(B), textB)
    store.commit()
    expect(describeStore(d)).toMatchObject({ current: 2, quarantined: 0 })
    expect(findTokenBearingBlobs(d)).toEqual([old.slice(0, 12)])
    expect(findTokenBearingBlobs(join(d, 'nowhere'))).toEqual([])
  })
})

describe('I7 at the store: a handle writes only while it holds the lock (gate2-11)', () => {
  it('gate2-11: a released handle cannot commit its old copy over a later writer', () => {
    const d = tmp()
    const a = openStore(d)
    a.acquireLock()
    a.setUserId(TEST_USER)
    a.readIndex()
    a.commit()
    a.releaseLock()
    const b = openStore(d)
    b.acquireLock()
    b.putVersion(A.id, summaryOf(A), textA)
    b.commit()
    b.releaseLock()
    expect(() => a.commit()).toThrow(/does not hold the sync lock/)
    expect(Object.keys(loadRawIndex(d)!.sessions)).toEqual([A.id])
    // Taking the lock again starts from what is on disk, not from the old copy.
    a.acquireLock()
    opened.push(a)
    expect(Object.keys(a.readIndex().sessions)).toEqual([A.id])
    a.setSyncedAt('2026-12-01T00:00:00.000Z')
    a.commit()
    expect(Object.keys(loadRawIndex(d)!.sessions)).toEqual([A.id])
  })

  it('every mutation needs the lock, before and after holding it', () => {
    const d = tmp()
    const store = openStore(d)
    const mutations: [string, () => unknown][] = [
      ['putVersion', () => store.putVersion(A.id, summaryOf(A), textA)],
      ['updateSummary', () => store.updateSummary(A.id, summaryOf(A))],
      ['markMissing', () => store.markMissing([])],
      ['setUserId', () => store.setUserId(TEST_USER)],
      ['setSyncedAt', () => store.setSyncedAt('2026-12-01T00:00:00.000Z')],
      ['commit', () => store.commit()],
    ]
    for (const [name, run] of mutations) expect(run, name).toThrow(/does not hold the sync lock/)
    expect(readdirSync(d)).toEqual([])
    store.acquireLock()
    store.setUserId(TEST_USER)
    store.putVersion(A.id, summaryOf(A), textA)
    store.commit()
    store.releaseLock()
    for (const [name, run] of mutations) expect(run, name).toThrow(/does not hold the sync lock/)
    // An unlocked handle reads the disk, never a stale copy.
    const other = openRawStore(d, { now: clock() })
    other.putVersion(A.id, summaryOf(B), textB)
    other.commit()
    expect(store.readIndex().sessions[A.id]!.versions).toHaveLength(2)
  })

  it('a handle whose lock was replaced cannot write a blob or the index', () => {
    const d = tmp()
    const store = openRawStore(d, { now: clock() })
    store.putVersion(A.id, summaryOf(A), textA)
    store.commit()
    writeFileSync(join(d, 'sync.lock'), JSON.stringify({ pid: process.pid, nonce: 'f'.repeat(32), startedAt: new Date().toISOString() }) + '\n')
    const s2 = makeSession(2)
    expect(() => store.putVersion(s2.id, summaryOf(s2), JSON.stringify(s2))).toThrow(/lock was lost/)
    expect(() => store.commit()).toThrow(/lock was lost/)
    expect(existsSync(blobPath(d, bodyHash(s2)))).toBe(false)
    rmSync(join(d, 'sync.lock'))
  })
})

describe('gate2-12: housekeeping deletes only files this module created', () => {
  it('gate2-12: unrelated *.tmp dotfiles survive in every managed directory', () => {
    const d = tmp()
    seeded(d, 1)
    const old = new Date(Date.now() - 3_600_000)
    const unrelated = [
      join(d, '.notes.0123456789ab.tmp'),
      join(d, '.settings.json.0123456789ab.tmp.bak'),
      join(d, '.settings.yaml.0123456789ab.tmp'),
      join(d, '.settings.json.0123456789abc.tmp'),
      join(d, 'settings.json.0123456789ab.tmp'),
      join(d, 'raw', '.notes.0123456789ab.tmp'),
      join(d, 'raw', '.index.json.bak.0123456789ab.tmp'),
      join(blobsDir(d), '.notes.0123456789ab.tmp'),
      join(blobsDir(d), '.' + 'a'.repeat(63) + '.json.0123456789ab.tmp'),
      join(blobsDir(d), '.' + 'g'.repeat(64) + '.json.0123456789ab.tmp'),
    ]
    const own = [
      join(d, '.settings.json.0123456789ab.tmp'),
      join(d, '.settings.exclusions.json.0123456789ab.tmp'),
      join(d, 'raw', '.index.json.0123456789ab.tmp'),
      join(blobsDir(d), '.' + 'a'.repeat(64) + '.json.0123456789ab.tmp'),
    ]
    for (const f of [...unrelated, ...own]) {
      writeFileSync(f, 'x')
      utimesSync(f, old, old)
    }
    // A directory with one of our names is not a file we created either.
    mkdirSync(join(d, 'raw', '.index.json.ffffffffffff.tmp'))
    const store = openStore(d)
    store.acquireLock()
    store.releaseLock()
    for (const f of unrelated) expect(existsSync(f), f).toBe(true)
    for (const f of own) expect(existsSync(f), f).toBe(false)
    expect(existsSync(join(d, 'raw', '.index.json.ffffffffffff.tmp'))).toBe(true)
  })
})

describe('I8: a failed durability step is repeated, not remembered as done (gate2-16)', () => {
  /** Make fsync fail once for the given directory; count later successful fsyncs of it. */
  function failFirstFsyncOf(dir: string): { failed: number; succeeded: number } {
    const state = { failed: 0, succeeded: 0 }
    const paths = new Map<number, string>()
    const realOpen = fs.openSync
    const realFsync = fs.fsyncSync
    const realClose = fs.closeSync
    vi.spyOn(fs, 'openSync').mockImplementation(((p: fs.PathLike, ...rest: unknown[]) => {
      const fd = (realOpen as (...a: unknown[]) => number)(p, ...rest)
      paths.set(fd, String(p))
      return fd
    }) as never)
    vi.spyOn(fs, 'closeSync').mockImplementation((fd: number) => {
      paths.delete(fd)
      return realClose(fd)
    })
    vi.spyOn(fs, 'fsyncSync').mockImplementation((fd: number) => {
      if (paths.get(fd) === dir) {
        if (state.failed === 0) {
          state.failed++
          throw errnoError('EIO')
        }
        realFsync(fd)
        state.succeeded++
        return
      }
      return realFsync(fd)
    })
    return state
  }

  it('gate2-16: after EIO on the blobs/ fsync, the retry fsyncs blobs/ before the index may reference the blob', () => {
    const d = tmp()
    const first = openRawStore(d, { now: clock() })
    const state = failFirstFsyncOf(blobsDir(d))
    expect(() => first.putVersion(A.id, summaryOf(A), textA)).toThrow(/EIO/)
    expect(state.failed).toBe(1)
    expect(first.readIndex().sessions).toEqual({})
    // The blob file itself is complete and verifies: the fast path would love to reuse it.
    expect(readFileSync(blobPath(d, bodyHash(A)), 'utf8')).toBe(textA)
    // Same handle, same lock.
    first.putVersion(A.id, summaryOf(A), textA)
    expect(state.succeeded).toBeGreaterThan(0)
    first.commit()
    first.releaseLock()
  })

  it('gate2-16: the same holds for a new handle (a retry in a later run)', () => {
    const d = tmp()
    const first = openRawStore(d, { now: clock() })
    const state = failFirstFsyncOf(blobsDir(d))
    expect(() => first.putVersion(A.id, summaryOf(A), textA)).toThrow(/EIO/)
    first.releaseLock()
    const second = openRawStore(d, { now: clock() })
    const before = state.succeeded
    second.putVersion(A.id, summaryOf(A), textA)
    expect(state.succeeded).toBeGreaterThan(before)
    second.commit()
    expect(loadCurrentSessions(d).sessions).toHaveLength(1)
  })

  it('a blob the committed index already references is not fsynced again on every run', () => {
    const d = tmp()
    seeded(d, 1)
    const store = openRawStore(d, { now: clock() })
    const s1 = makeSession(1)
    // The first write under a lock makes the directory names durable once (two fsyncs:
    // the data directory and raw/). Nothing per blob after that.
    const fsyncs = vi.spyOn(fs, 'fsyncSync')
    expect(store.putVersion(s1.id, summaryOf(s1), JSON.stringify(s1))).toBe('unchanged')
    expect(fsyncs.mock.calls.length).toBeLessThanOrEqual(2)
    fsyncs.mockClear()
    expect(store.putVersion(s1.id, summaryOf(s1), JSON.stringify(s1))).toBe('unchanged')
    expect(fsyncs).not.toHaveBeenCalled()
  })

  it('a failed fsync of the blob FILE is thrown and the index is not changed', () => {
    const d = tmp()
    const store = openRawStore(d, { now: clock() })
    let calls = 0
    const realFsync = fs.fsyncSync
    vi.spyOn(fs, 'fsyncSync').mockImplementation((fd: number) => {
      calls++
      if (calls === 1) throw errnoError('EIO')
      return realFsync(fd)
    })
    // The first fsync of a first write is a directory name or the blob: either way fatal.
    expect(() => store.putVersion(A.id, summaryOf(A), textA)).toThrow(/EIO/)
    expect(store.readIndex().sessions).toEqual({})
  })
})

describe('I9: the store never writes an index its own reader refuses (gate2-17)', () => {
  it('gate2-17: commit refuses an index over the size the reader accepts, and the old index stays', () => {
    const d = tmp()
    const store = openStore(d, { now: clock(), maxIndexBytes: 1500 })
    store.acquireLock()
    opened.push(store)
    store.setUserId(TEST_USER)
    store.putVersion(A.id, summaryOf(A), textA)
    store.commit()
    const before = readFileSync(indexPath(d), 'utf8')
    expect(Buffer.byteLength(before)).toBeLessThanOrEqual(1500)
    for (let i = 2; i < 12; i++) {
      const s = makeSession(i)
      store.putVersion(s.id, summaryOf(s), JSON.stringify(s))
    }
    expect(() => store.commit()).toThrow(RawStoreError)
    expect(() => store.commit()).toThrow(/larger than/)
    expect(readFileSync(indexPath(d), 'utf8')).toBe(before)
    expect(loadCurrentSessions(d).sessions.map((s) => s.id)).toEqual([A.id])
    expect(listFiles(d).filter((f) => f.endsWith('.tmp'))).toEqual([])
  })

  it('what commit writes, loadRawIndex reads back identically (seeded round trips)', () => {
    let seed = 20261209
    const rnd = (): number => {
      seed = (seed * 1664525 + 1013904223) >>> 0
      return seed / 0x100000000
    }
    const d = tmp()
    const store = openRawStore(d, { now: clock() })
    for (let step = 0; step < 60; step++) {
      const n = 1 + Math.floor(rnd() * 8)
      const s = makeSession(n, { scores: { hydrationScore: Math.floor(rnd() * 5) } })
      store.putVersion(s.id, summaryOf(s), JSON.stringify(s, null, rnd() < 0.5 ? 0 : 2))
      if (rnd() < 0.3) store.markMissing(rnd() < 0.5 ? [s.id] : [])
      store.commit()
      expect(loadRawIndex(d)).toEqual(store.readIndex())
      const current = loadCurrentSessions(d)
      expect(current.problems).toEqual([])
    }
  })
})

describe('gate2-21: an entry without a stored version is not a stored session', () => {
  it('is reported, not counted as current, and never handed to derive', () => {
    const d = tmp()
    mkdirSync(join(d, 'raw'), { recursive: true })
    writeFileSync(
      indexPath(d),
      JSON.stringify({ schemaVersion: 1, userId: TEST_USER, syncedAt: null, sessions: { ghost: { summary: {}, versions: [] } } }),
    )
    const store = openStore(d)
    expect(store.hasCurrentBlob('ghost')).toBe(false)
    expect(store.countCurrent()).toBe(0)
    expect(loadCurrentSessions(d).sessions).toEqual([])
    expect(describeStore(d)).toMatchObject({ sessions: 1, current: 0, quarantined: 1 })
  })
})

describe('gate2-22: sessions are ordered by instant at full precision', () => {
  it('gate2-22: sub-millisecond start times come out in true order', () => {
    const d = tmp()
    const store = openRawStore(d, { now: clock() })
    const starts = [
      '2026-01-02T00:00:00.1234Z',
      '2026-01-01T00:00:00.0001Z',
      '2026-01-02T00:00:00.123Z',
      '2026-01-01T00:00:00Z',
      '2026-01-01T01:00:00.00005+01:00',
    ]
    starts.forEach((startTime, i) => {
      const s = makeSession(i + 1, { startTime })
      store.putVersion(s.id, summaryOf(s), JSON.stringify(s))
    })
    store.commit()
    expect(loadCurrentSessions(d).sessions.map((s) => s.startTime)).toEqual([
      '2026-01-01T00:00:00Z',
      '2026-01-01T01:00:00.00005+01:00',
      '2026-01-01T00:00:00.0001Z',
      '2026-01-02T00:00:00.123Z',
      '2026-01-02T00:00:00.1234Z',
    ])
  })

  it('the same instant written two ways falls back to the id, and unparsable values go last', () => {
    const d = tmp()
    const store = openRawStore(d, { now: clock() })
    const rows: [number, string][] = [
      [5, 'not a time'],
      [4, '2026-01-01T00:00:00.000Z'],
      [3, '2026-01-01T00:00:00Z'],
      [2, '2025-12-31T19:00:00-05:00'],
      [1, 'also not a time'],
    ]
    for (const [n, startTime] of rows) {
      const s = makeSession(n, { startTime })
      store.putVersion(s.id, summaryOf(s), JSON.stringify(s))
    }
    store.commit()
    expect(loadCurrentSessions(d).sessions.map((s) => s.id)).toEqual([
      'sess-0002',
      'sess-0003',
      'sess-0004',
      'sess-0001',
      'sess-0005',
    ])
  })
})
