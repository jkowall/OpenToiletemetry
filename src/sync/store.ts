/**
 * The append-only raw store, implementing the on-disk protocol in src/contracts/settings.ts:
 *
 *   <dataDir>/sync.lock               single writer; published atomically with its owner (lock.ts)
 *   <dataDir>/raw/index.json          RawIndex, the commit point
 *   <dataDir>/raw/blobs/<sha256>.json verbatim detail bodies, content addressed
 *   <dataDir>/settings.json           user settings (config.ts)
 *   <dataDir>/settings.exclusions.json the excluded sessions as of the last successful save (config.ts)
 *
 * ============================================================================
 * INVARIANTS OF THE SYNC LAYER, and the ONE place that enforces each
 * ============================================================================
 *
 * I1  WRITE GATE. Nothing is written below a data directory unless it passed
 *     assertSafeDataDir on its REAL path at write time.
 *     Choke point: openDataDirForWrite (config.ts). Every public writer reaches the disk
 *     only through it: runSync and openRawStore via acquireLock below (no lock, no write;
 *     see requireWriter), saveSettings directly. Before every blob write and every index
 *     commit the store re-checks that the directory still resolves to the same real path
 *     and that raw/ and raw/blobs/ are real directories (assertStillSameDataDir). Files
 *     are created with O_EXCL and published by rename, and blobs are read with
 *     O_NOFOLLOW, so a symbolic link in the final path component is never followed.
 *     Limit: Node has no openat(2), so a process that can rename directories ABOVE the
 *     data directory between the check and the write is not defended against.
 *
 * I2  CURRENT MEANS OWNED AND CLEAN. A record is current only when its stored body says,
 *     as a string, that it belongs to the account that owns the store (a missing or
 *     non-string userId is an invalid response, never a session of unknown ownership), is
 *     the session its index entry names, and carries no token-shaped string or known
 *     credential.
 *     Choke point: checkSessionBody (record-guard.ts), applied through readCurrentRecord
 *     below by every reader and through putVersion by every writer. An entry written by
 *     an earlier build that fails the check is QUARANTINED: it is not current, it is
 *     never handed to derive, sync fetches it again, and describeStore and the problems
 *     of loadCurrentSessions report it. Nothing has to be rewritten on disk for this,
 *     because the same check runs on every read.
 *
 * I3  A REFUSED OR FAILED RUN CHANGES NOTHING DERIVE READS about presence, ownership or
 *     completeness: no missingSince is set or cleared, an existing owner never changes,
 *     syncedAt does not advance.
 *     Choke point: runSync (run.ts) stages those changes in memory outside the index and
 *     applies them in one place (applyOutcome) that is reached only when the list was
 *     complete, error free and attributable to the account. A refusal (account mismatch)
 *     commits nothing at all. Any other failure commits only what resumability needs:
 *     bodies that were fetched and verified as the account's own before the failure and,
 *     on a first run, the owner they were verified against.
 *
 * I4  VERBATIM BODIES, FULL INSPECTION. A blob holds exactly the bytes that were accepted.
 *     Choke point: the client decodes strictly (invalid UTF-8 and a byte order mark are
 *     refused, so text and bytes are interchangeable), and checkSessionBody inspects the
 *     raw text, every string of the parsed value, and every string literal of the text
 *     itself (so an earlier duplicate member or an escaped spelling cannot hide a token).
 *     A body with duplicate member names is refused as ambiguous.
 *
 * I5  INSTANTS, NOT STRINGS. Ordering compares RFC 3339 instants at full precision
 *     (fractions normalised to one width), then ids.
 *     Choke point: parseInstant and compareInstants (instant.ts), used by compareSessions
 *     below.
 *
 * I6  EXCLUSIONS FAIL CLOSED. When settings.json cannot give the list of excluded
 *     sessions, derive input never silently includes them.
 *     Choke point: loadSettingsWithProblems (config.ts) falls back to the list written by
 *     the last successful save, and when that is not available either,
 *     loadCurrentSessions below returns NO session (with a problem line that says how to
 *     repair it) instead of every session.
 *
 * I7  ONE WRITER. Publication, staleness, reclamation and release of sync.lock are
 *     correct under a crash at every step and under pid reuse; a filesystem without hard
 *     links is refused; housekeeping deletes only files this module created; crashed
 *     reclaimers cannot exhaust recovery.
 *     Choke point: lock.ts (its header describes the protocol). Every mutating method of
 *     the store goes through requireWriter, which demands a lock that is held NOW, and
 *     releasing the lock discards the handle's cached index.
 *
 * I8  DURABILITY ERRORS ARE NOT SWALLOWED. A failed fsync fails its step, and the retry
 *     repeats the whole step.
 *     Choke point: fs-util.ts (writeFileAtomic, fsyncDir, ensurePrivateDir, which undoes a
 *     directory creation whose fsync failed), and writeBlob below: an existing blob is
 *     trusted only after its file and directory were fsynced by this handle or it was
 *     already referenced by the committed index.
 *
 * I9  WRITERS NEVER PRODUCE WHAT READERS REFUSE. Sizes, modes and formats are shared:
 *     MAX_INDEX_BYTES and MAX_BLOB_BYTES bound both sides here, saveSettings checks the
 *     serialised size against the loader's limit, files are 0600 and directories 0700.
 * ============================================================================
 *
 * Blobs are written (temp, fsync, rename, directory fsync) before the index that
 * references them, and the in-memory index is touched only after the blob is durable. A
 * crash leaves a readable index and at most some orphan blobs, which a later run reuses.
 * Any failure to write is thrown: a storage failure is never a per-session API error.
 */
import fs from 'node:fs'
import { join } from 'node:path'
import type { RawIndex, RawIndexEntry, RawVersion } from '../contracts/settings.ts'
import type { ThroneSession } from '../contracts/throne.ts'
import { bodyHash } from './canonical.ts'
import {
  assertStillSameDataDir,
  loadSettingsWithProblems,
  openDataDirForWrite,
  refreshSavedExclusions,
} from './config.ts'
import type { DataDirDeps } from './config.ts'
import { RawStoreError } from './errors.ts'
import {
  OWN_TEMP_NAMES,
  ensurePrivateDir,
  fsyncDir,
  fsyncFile,
  removeStaleTempFiles,
  tightenFileMode,
  tightenFileModes,
  writeFileAtomic,
} from './fs-util.ts'
import { compareInstants, parseInstant } from './instant.ts'
import { inspectJson } from './json-guard.ts'
import { LOCK_FILE, acquireSyncLock, sweepLockDebris } from './lock.ts'
import type { LockDeps, SyncLock } from './lock.ts'
import { MAX_BLOB_BYTES, checkSessionBody, decodeUtf8Strict, describeBodyProblem, inspectJsonText } from './record-guard.ts'
import type { BodyProblem } from './record-guard.ts'

export { LOCK_FILE, isPidAlive } from './lock.ts'
export const RAW_DIR = 'raw'
export const INDEX_FILE = 'index.json'
export const BLOBS_DIR = 'blobs'
const SETTINGS_FILE = 'settings.json'
const EXCLUSIONS_FILE = 'settings.exclusions.json'

const HASH_RE = /^[0-9a-f]{64}$/
/**
 * Far beyond any real index (a session entry is well under 2 kB). The writer refuses to
 * commit an index larger than this, because the reader refuses to load one (I9).
 */
export const MAX_INDEX_BYTES = 256 * 1024 * 1024
/** Temp files in the data directory itself may belong to a live `settings` command. */
const ROOT_TEMP_MIN_AGE_MS = 60_000
/** Do not follow a symbolic link at the blob path (0 where the platform has no such flag). */
const O_NOFOLLOW: number = fs.constants.O_NOFOLLOW ?? 0

export function rawDir(dataDir: string): string {
  return join(dataDir, RAW_DIR)
}
export function indexPath(dataDir: string): string {
  return join(dataDir, RAW_DIR, INDEX_FILE)
}
export function blobsDir(dataDir: string): string {
  return join(dataDir, RAW_DIR, BLOBS_DIR)
}
export function blobPath(dataDir: string, hash: string): string {
  if (!HASH_RE.test(hash)) throw new RawStoreError('Refusing a malformed blob hash.')
  return join(blobsDir(dataDir), hash + '.json')
}

export function emptyIndex(): RawIndex {
  return { schemaVersion: 1, userId: null, syncedAt: null, sessions: Object.create(null) }
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

/** Validate a parsed index. Sessions go into a null-prototype object so any id is a safe key. */
function validateIndex(parsed: unknown): RawIndex {
  const bad = (why: string): never => {
    throw new RawStoreError('raw/index.json is not a valid raw index: ' + why + '.')
  }
  if (!isRecord(parsed)) return bad('not an object')
  if (parsed.schemaVersion !== 1) return bad('unsupported schemaVersion')
  if (parsed.userId !== null && (typeof parsed.userId !== 'string' || parsed.userId === '')) {
    return bad('bad userId')
  }
  if (parsed.syncedAt !== null && typeof parsed.syncedAt !== 'string') return bad('bad syncedAt')
  if (!isRecord(parsed.sessions)) return bad('sessions is not an object')
  const sessions: Record<string, RawIndexEntry> = Object.create(null)
  for (const [id, entry] of Object.entries(parsed.sessions)) {
    if (!isRecord(entry) || !Array.isArray(entry.versions)) return bad('an entry has no versions')
    const versions: RawVersion[] = []
    for (const v of entry.versions as unknown[]) {
      if (
        !isRecord(v) ||
        typeof v.hash !== 'string' ||
        !HASH_RE.test(v.hash) ||
        typeof v.updated !== 'string' ||
        typeof v.fetchedAt !== 'string'
      ) {
        return bad('a version is malformed')
      }
      versions.push({ hash: v.hash, updated: v.updated, fetchedAt: v.fetchedAt })
    }
    const out: RawIndexEntry = { summary: entry.summary, versions }
    if (typeof entry.missingSince === 'string') out.missingSince = entry.missingSince
    sessions[id] = out
  }
  // The owner is null only before the first successful /me. An index that holds sessions
  // or a completed sync but names no owner is damaged: adopting it for whichever account
  // syncs next would defeat the account check and mark every stored session missing.
  if (parsed.userId === null && (Object.keys(sessions).length > 0 || parsed.syncedAt !== null)) {
    return bad('sessions are stored but the owning account is not recorded')
  }
  return {
    schemaVersion: 1,
    userId: parsed.userId as string | null,
    syncedAt: parsed.syncedAt as string | null,
    sessions,
  }
}

/**
 * Read raw/index.json. Returns null when there is no index yet. Throws RawStoreError
 * when the file exists but cannot be parsed or validated (never silently starts over,
 * which would lose version history on the next commit).
 */
export function loadRawIndex(dataDir: string): RawIndex | null {
  const path = indexPath(dataDir)
  let size: number
  try {
    size = fs.statSync(path).size
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw new RawStoreError('raw/index.json could not be read or is not JSON.')
  }
  if (size > MAX_INDEX_BYTES) {
    throw new RawStoreError('raw/index.json is implausibly large and was not read.')
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(fs.readFileSync(path, 'utf8'))
  } catch {
    throw new RawStoreError('raw/index.json could not be read or is not JSON.')
  }
  return validateIndex(parsed)
}

// ---------------------------------------------------------------------------
// Reading one record: THE read-side choke point of I2
// ---------------------------------------------------------------------------

type BlobRead = { ok: true; text: string } | { ok: false; why: 'missing' | 'too_large' | 'not_text' }

/** Read a blob as strict UTF-8 text. A symbolic link or a non-file at the path is "missing". */
function readBlobText(dataDir: string, hash: string): BlobRead {
  let fd: number
  try {
    fd = fs.openSync(blobPath(dataDir, hash), fs.constants.O_RDONLY | O_NOFOLLOW)
  } catch {
    return { ok: false, why: 'missing' }
  }
  try {
    const st = fs.fstatSync(fd)
    if (!st.isFile()) return { ok: false, why: 'missing' }
    if (st.size > MAX_BLOB_BYTES) return { ok: false, why: 'too_large' }
    const bytes = fs.readFileSync(fd)
    const text = decodeUtf8Strict(bytes)
    return text === null ? { ok: false, why: 'not_text' } : { ok: true, text }
  } catch {
    return { ok: false, why: 'missing' }
  } finally {
    fs.closeSync(fd)
  }
}

/** Why an entry is not current although it is not marked missing. */
export type QuarantineReason =
  | 'no_version'
  | 'blob_missing'
  | 'hash_mismatch'
  | BodyProblem

type RecordRead =
  | { ok: true; body: Record<string, unknown> }
  | { ok: false; reason: QuarantineReason; hash: string | null }

/**
 * Read the current record of one index entry, applying I2 in full. Used by
 * loadCurrentSessions, by describeStore and by the store's own cache checks, so "current"
 * means the same thing everywhere.
 */
function readCurrentRecord(dataDir: string, owner: string | null, id: string, entry: RawIndexEntry): RecordRead {
  const last = entry.versions[entry.versions.length - 1]
  if (last === undefined) return { ok: false, reason: 'no_version', hash: null }
  const blob = readBlobText(dataDir, last.hash)
  if (!blob.ok) {
    return { ok: false, reason: blob.why === 'missing' ? 'blob_missing' : blob.why, hash: last.hash }
  }
  const check = checkSessionBody(blob.text, { id, owner })
  if (!check.ok) return { ok: false, reason: check.problem, hash: last.hash }
  if (check.hash !== last.hash) return { ok: false, reason: 'hash_mismatch', hash: last.hash }
  return { ok: true, body: check.body }
}

/** A value-free problem line. Cites a short blob hash prefix, never a session id. */
function describeQuarantine(reason: QuarantineReason, hash: string | null): string {
  if (reason === 'no_version' || hash === null) return 'A session entry has no stored version.'
  const blob = 'Blob ' + hash.slice(0, 12) + ' '
  switch (reason) {
    case 'blob_missing':
      return blob + 'is missing or unreadable.'
    case 'hash_mismatch':
      return blob + 'does not match its hash.'
    case 'token':
      return (
        blob + 'contains an API token and is not used. If that token is still valid, revoke it in the ' +
        'Throne app, then delete the file in raw/blobs whose name starts with ' + hash.slice(0, 12) + '.'
      )
    case 'no_owner':
    case 'foreign_owner':
      return blob + describeBodyProblem(reason) + ' and is not used. Run sync to fetch the session again.'
    default:
      return blob + describeBodyProblem(reason) + '.'
  }
}

// ---------------------------------------------------------------------------
// Store
// ---------------------------------------------------------------------------

export type PutResult = 'new' | 'unchanged'

export interface MarkMissingResult {
  /** ids that got missingSince in this call */
  newlyMissing: number
  /** ids that had missingSince and were listed again */
  reappeared: number
}

export interface MarkMissingOptions {
  /**
   * The ids whose missingSince may be cleared: those for which the caller has trusted
   * evidence that the account owns them again. Default: every present id.
   */
  clear?: Iterable<string>
}

export interface RawStore {
  readonly dataDir: string
  /**
   * Pass the write gate (I1), then take sync.lock (published atomically with pid, nonce,
   * start time and process identity). Throws InvalidSettingsError for an unsafe data
   * directory, SyncLockedError if a live process holds the lock, RawStoreError on a
   * filesystem without hard links. Then removes temp files left by dead writers of this
   * module, tightens existing files to 0600 and brings the saved exclusion list up to
   * date with a readable settings.json.
   */
  acquireLock(): void
  /**
   * Remove sync.lock if this store holds it, and discard the cached index: after this
   * the handle cannot write until it takes the lock again. Safe to call more than once.
   */
  releaseLock(): void
  /**
   * The index: the working copy while the lock is held, otherwise a fresh read from
   * disk. Mutations go through the methods.
   */
  readIndex(): RawIndex
  /**
   * Record a fetched detail body. Requires the lock and an owner (setUserId). The body
   * must pass checkSessionBody for this id and owner (I2, I4). Makes the blob durable
   * first (writing it when it is missing, damaged or itself unacceptable), and only then
   * appends a version (unless the hash equals the last version's hash) and stores
   * `summary` as the latest summary. Throws RawStoreError, leaving the index untouched,
   * if the body is refused; throws the I/O error if the blob cannot be written. Does not
   * persist the index.
   */
  putVersion(id: string, summary: unknown, bodyText: string): PutResult
  /** Replace the stored summary of a known id (no-op for an unknown id). Requires the lock. */
  updateSummary(id: string, summary: unknown): void
  /**
   * Call ONLY after a complete, unfiltered list that is attributable to the account.
   * Sets missingSince on absent ids and clears it on present ones (see
   * MarkMissingOptions.clear). Requires the lock.
   */
  markMissing(presentIds: Iterable<string>, opts?: MarkMissingOptions): MarkMissingResult
  /**
   * Record the owning account. Requires the lock. An owner that is already recorded
   * cannot be replaced by a different one (RawStoreError).
   */
  setUserId(userId: string): void
  setSyncedAt(iso: string): void
  /**
   * True when the id's last version is a current record in the sense of I2: its blob is
   * a regular file whose content still matches its hash, names this session and this
   * store's owner, and is free of tokens. False otherwise (sync then fetches it again).
   */
  hasCurrentBlob(id: string): boolean
  /**
   * How many entries are current in the sense of I2 (not missing, and hasCurrentBlob).
   * Reads every current blob.
   */
  countCurrent(): number
  /**
   * Persist the index atomically (temp, fsync, rename, directory fsync). Throws
   * RawStoreError if this store does not hold the lock right now, if the index holds
   * sessions without an owning account, or if it would be larger than the reader accepts.
   */
  commit(): void
}

export interface OpenRawStoreOptions {
  now?: () => Date
  /** test seams for the data directory checks */
  dataDirDeps?: DataDirDeps
  /** test seams for the lock */
  lockDeps?: LockDeps
  /** largest index the writer commits, in bytes; default MAX_INDEX_BYTES (tests lower it) */
  maxIndexBytes?: number
}

const NOT_LOCKED =
  'This store handle does not hold the sync lock, so it cannot write. Take the lock (acquireLock) first.'
const LOCK_LOST =
  'The sync lock was lost (sync.lock was removed or taken over while this sync was running). ' +
  'Nothing more was written; run sync again.'

export function openRawStore(dataDir: string, opts: OpenRawStoreOptions = {}): RawStore {
  const now = opts.now ?? (() => new Date())
  const maxIndexBytes = Math.min(opts.maxIndexBytes ?? MAX_INDEX_BYTES, MAX_INDEX_BYTES)
  /** the working copy; exists only while the lock is held */
  let index: RawIndex | null = null
  let lock: SyncLock | null = null
  /** the real path the gate approved for this lock */
  let realRoot: string | null = null
  /** blob hashes known to be durable: referenced by the committed index, or fsynced by this handle */
  let durable = new Set<string>()
  /** raw/ and raw/blobs/ were created and made durable under the current lock */
  let dirsReady = false

  /** THE write-side choke point of I7: every mutating method starts here. */
  function requireWriter(verify: boolean): SyncLock {
    if (lock === null) throw new RawStoreError(NOT_LOCKED)
    if (verify && !lock.isHeld()) throw new RawStoreError(LOCK_LOST)
    return lock
  }

  /** I1 at write time: still the directory the gate approved, with real managed directories. */
  function verifyRoot(): void {
    if (realRoot === null) throw new RawStoreError(NOT_LOCKED)
    assertStillSameDataDir(dataDir, realRoot)
  }

  function idx(): RawIndex {
    if (lock === null) return loadRawIndex(dataDir) ?? emptyIndex()
    if (index === null) {
      index = loadRawIndex(dataDir) ?? emptyIndex()
      durable = new Set()
      for (const entry of Object.values(index.sessions)) for (const v of entry.versions) durable.add(v.hash)
    }
    return index
  }

  /** Under the lock: no other writer exists, so leftovers in raw/ belong to dead ones. */
  function tidy(): void {
    removeStaleTempFiles(rawDir(dataDir), OWN_TEMP_NAMES.raw)
    removeStaleTempFiles(blobsDir(dataDir), OWN_TEMP_NAMES.blobs)
    removeStaleTempFiles(dataDir, OWN_TEMP_NAMES.root, ROOT_TEMP_MIN_AGE_MS)
    sweepLockDebris(dataDir, Date.now(), opts.lockDeps ?? {})
    tightenFileModes(rawDir(dataDir))
    tightenFileModes(blobsDir(dataDir))
    tightenFileMode(join(dataDir, SETTINGS_FILE))
    tightenFileMode(join(dataDir, EXCLUSIONS_FILE))
  }

  function acquireLock(): void {
    if (lock !== null) return
    // I1: nothing below is reached for a directory that fails the gate.
    const root = openDataDirForWrite(dataDir, opts.dataDirDeps ?? {})
    const taken = acquireSyncLock(dataDir, opts.lockDeps ?? {})
    try {
      assertStillSameDataDir(dataDir, root)
      tidy()
      refreshSavedExclusions(root)
    } catch (err) {
      taken.release()
      throw err
    }
    lock = taken
    realRoot = root
    dirsReady = false
    // Re-read the index under the lock so we never commit over another writer's work.
    index = null
  }

  /**
   * raw/ and raw/blobs/ exist as real directories and their names are durable. The names
   * are fsynced on the first write of every lock, whether or not this call created them:
   * an earlier attempt may have created them and then failed before its fsync (I8).
   */
  function ensureDirs(): void {
    verifyRoot()
    if (dirsReady) return
    ensurePrivateDir(rawDir(dataDir))
    ensurePrivateDir(blobsDir(dataDir))
    verifyRoot()
    fsyncDir(dataDir)
    fsyncDir(rawDir(dataDir))
    dirsReady = true
  }

  function releaseLock(): void {
    if (lock === null) return
    const held = lock
    lock = null
    realRoot = null
    dirsReady = false
    // The working copy dies with the lock: a released handle can never write it back.
    index = null
    durable = new Set()
    held.release()
  }

  /**
   * The blob exists as a regular file, its content hashes to its name, and the text
   * itself is storable (well-formed, no token, no duplicate member, bounded depth).
   */
  function blobIsReusable(hash: string): boolean {
    const blob = readBlobText(dataDir, hash)
    if (!blob.ok) return false
    try {
      const parsed: unknown = JSON.parse(blob.text)
      const inspected = inspectJsonText(blob.text, parsed)
      if (inspected.tooDeep || inspected.hasToken || inspected.duplicateKey || inspected.lossyNumber) return false
      return bodyHash(parsed) === hash
    } catch {
      return false
    }
  }

  function writeBlob(hash: string, bodyText: string): void {
    const path = blobPath(dataDir, hash)
    // Content addressed: an acceptable blob (even an orphan left by a crash) keeps the
    // first verbatim bytes seen for its digest. A missing, damaged or unacceptable one is
    // (re)written atomically from the body that was just accepted.
    if (blobIsReusable(hash)) {
      if (!durable.has(hash)) {
        // An orphan: the run that wrote it may have failed before its directory entry was
        // durable. Establish durability now, before the index refers to it (I8).
        fsyncFile(path)
        fsyncDir(blobsDir(dataDir))
        durable.add(hash)
      }
      return
    }
    writeFileAtomic(path, bodyText)
    durable.add(hash)
  }

  function assertStorable(value: unknown, what: string): void {
    const r = inspectJson(value)
    if (r.tooDeep) throw new RawStoreError(what + ' is nested too deeply and was not stored.')
    if (r.hasToken) throw new RawStoreError(what + ' contains an API token and was not stored.')
  }

  function putVersion(id: string, summary: unknown, bodyText: string): PutResult {
    requireWriter(true)
    const current = idx()
    if (current.userId === null) {
      throw new RawStoreError('Refusing to store a session before the owning account is known (call setUserId first).')
    }
    // I2 and I4: the one acceptance check, with the store's owner.
    const check = checkSessionBody(bodyText, { id, owner: current.userId })
    if (!check.ok) {
      throw new RawStoreError('A session body ' + describeBodyProblem(check.problem) + ' and was not stored.')
    }
    assertStorable(summary, 'A session summary')
    const hash = check.hash

    // 1. Blob first. If this throws, the index has not been touched.
    ensureDirs()
    writeBlob(hash, bodyText)

    // 2. Only now the index, in memory.
    const sessions = current.sessions
    let entry = sessions[id]
    if (entry === undefined) {
      entry = { summary, versions: [] }
      sessions[id] = entry
    } else {
      entry.summary = summary
    }
    const last = entry.versions[entry.versions.length - 1]
    if (last !== undefined && last.hash === hash) return 'unchanged'

    const updatedFromBody = typeof check.body.updated === 'string' ? check.body.updated : null
    const updatedFromSummary =
      isRecord(summary) && typeof summary.updated === 'string' ? summary.updated : ''
    entry.versions.push({
      hash,
      updated: updatedFromBody ?? updatedFromSummary,
      fetchedAt: now().toISOString(),
    })
    return 'new'
  }

  function updateSummary(id: string, summary: unknown): void {
    requireWriter(false)
    const entry = idx().sessions[id]
    if (entry === undefined) return
    assertStorable(summary, 'A session summary')
    entry.summary = summary
  }

  function markMissing(presentIds: Iterable<string>, mopts: MarkMissingOptions = {}): MarkMissingResult {
    requireWriter(false)
    const present = new Set(presentIds)
    const clear = mopts.clear === undefined ? present : new Set(mopts.clear)
    const stamp = now().toISOString()
    let newlyMissing = 0
    let reappeared = 0
    for (const [id, entry] of Object.entries(idx().sessions)) {
      if (present.has(id)) {
        if (entry.missingSince !== undefined && clear.has(id)) {
          delete entry.missingSince
          reappeared++
        }
      } else if (entry.missingSince === undefined) {
        entry.missingSince = stamp
        newlyMissing++
      }
    }
    return { newlyMissing, reappeared }
  }

  function isServable(id: string): boolean {
    const current = idx()
    const entry = current.sessions[id]
    if (entry === undefined) return false
    // Read from disk every time: a blob can be damaged while the lock is held.
    return readCurrentRecord(dataDir, current.userId, id, entry).ok
  }

  function countCurrent(): number {
    let n = 0
    for (const [id, entry] of Object.entries(idx().sessions)) {
      if (entry.missingSince === undefined && isServable(id)) n++
    }
    return n
  }

  function commit(): void {
    requireWriter(true)
    const current = idx()
    if (
      current.userId === null &&
      (Object.keys(current.sessions).length > 0 || current.syncedAt !== null)
    ) {
      // loadRawIndex refuses such a file, so never produce one.
      throw new RawStoreError('Refusing to commit sessions without an owning account (call setUserId first).')
    }
    const text = JSON.stringify(current) + '\n'
    if (Buffer.byteLength(text, 'utf8') > maxIndexBytes) {
      // loadRawIndex refuses such a file too (I9): keep the last committed index instead.
      throw new RawStoreError(
        'The raw index would be larger than the limit this program can read back. Nothing was committed; ' +
          'the last committed index is unchanged.',
      )
    }
    ensureDirs()
    writeFileAtomic(indexPath(dataDir), text)
  }

  return {
    dataDir,
    acquireLock,
    releaseLock,
    readIndex: idx,
    putVersion,
    updateSummary,
    markMissing,
    setUserId: (userId) => {
      requireWriter(false)
      if (typeof userId !== 'string' || userId === '') {
        throw new RawStoreError('Refusing an empty account id.')
      }
      const current = idx()
      if (current.userId !== null && current.userId !== userId) {
        throw new RawStoreError('Refusing to change the account that owns this store.')
      }
      current.userId = userId
    },
    setSyncedAt: (iso) => {
      requireWriter(false)
      idx().syncedAt = iso
    },
    hasCurrentBlob: isServable,
    countCurrent,
    commit,
  }
}

// ---------------------------------------------------------------------------
// Current sessions (read side, used by derive)
// ---------------------------------------------------------------------------

/**
 * Order by start instant at full precision (I5: "...:00Z" before "...:00.0001Z" before
 * "...:00.5Z"), then by id. A start time that does not parse sorts after every valid one;
 * among those the raw string, then the id, decides.
 */
function compareSessions(a: ThroneSession, b: ThroneSession): number {
  const ia = parseInstant(a.startTime)
  const ib = parseInstant(b.startTime)
  if (ia !== null && ib !== null) {
    const byInstant = compareInstants(ia, ib)
    if (byInstant !== 0) return byInstant
  } else if (ia !== null || ib !== null) {
    return ia !== null ? -1 : 1
  } else {
    const sa = typeof a.startTime === 'string' ? a.startTime : ''
    const sb = typeof b.startTime === 'string' ? b.startTime : ''
    if (sa !== sb) return sa < sb ? -1 : 1
  }
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
}

export interface LoadCurrentOptions {
  /**
   * Set to true only for a caller that does NOT feed derive or anything else a guest
   * exclusion must hold for. By default, when the list of excluded sessions is unknown
   * (settings.json cannot give it and no saved list exists), no session is returned (I6).
   */
  ignoreUnknownExclusions?: boolean
}

/** The problem line of the I6 refusal. */
export const EXCLUSIONS_UNKNOWN_PROBLEM =
  'The list of excluded sessions is unknown (settings.json cannot be used and no saved list exists), so no ' +
  'stored session is handed to derive. Fix settings.json or remove it; removing it means that no session is excluded.'

/**
 * Exactly one body per id: the last version of every entry without missingSince that is
 * current in the sense of I2. Unreadable, missing, oversized, tampered, too deeply nested
 * or malformed blobs, bodies of another or of no stated account, bodies that carry a
 * token, and entries without a version become problems and are skipped. Never throws.
 * Sessions are ordered by start instant, then id. Problems never name a session id (they
 * cite a short blob hash prefix instead).
 *
 * When the list of excluded sessions is unknown, NO session is returned (I6).
 */
export function loadCurrentSessions(
  dataDir: string,
  opts: LoadCurrentOptions = {},
): {
  sessions: ThroneSession[]
  problems: string[]
} {
  const sessions: ThroneSession[] = []
  const problems: string[] = []
  try {
    let index: RawIndex | null
    try {
      index = loadRawIndex(dataDir)
    } catch (err) {
      problems.push(err instanceof RawStoreError ? err.message : 'raw/index.json could not be read.')
      return { sessions, problems }
    }
    if (index === null) return { sessions, problems }

    if (opts.ignoreUnknownExclusions !== true && loadSettingsWithProblems(dataDir).exclusions === 'unknown') {
      problems.push(EXCLUSIONS_UNKNOWN_PROBLEM)
      return { sessions, problems }
    }

    for (const [id, entry] of Object.entries(index.sessions)) {
      if (entry.missingSince !== undefined) continue
      try {
        const record = readCurrentRecord(dataDir, index.userId, id, entry)
        if (record.ok) sessions.push(record.body as unknown as ThroneSession)
        else problems.push(describeQuarantine(record.reason, record.hash))
      } catch {
        problems.push('A stored session could not be processed.')
      }
    }
    sessions.sort(compareSessions)
  } catch {
    sessions.length = 0
    problems.push('The raw store could not be read completely.')
  }
  return { sessions, problems }
}

/**
 * Every blob in raw/blobs (current or an older version) whose text carries a token-shaped
 * string or a known credential, as short hash prefixes. Sync never writes such a blob;
 * one can only come from an earlier build. Reads every blob, so this is for "status",
 * not for a hot path. Never throws.
 */
export function findTokenBearingBlobs(dataDir: string): string[] {
  const found: string[] = []
  let names: string[]
  try {
    names = fs.readdirSync(blobsDir(dataDir)).sort()
  } catch {
    return found
  }
  for (const name of names) {
    const hash = name.endsWith('.json') ? name.slice(0, -5) : ''
    if (!HASH_RE.test(hash)) continue
    const blob = readBlobText(dataDir, hash)
    if (!blob.ok) continue
    let parsed: unknown
    try {
      parsed = JSON.parse(blob.text)
    } catch {
      parsed = undefined
    }
    if (inspectJsonText(blob.text, parsed).hasToken) found.push(hash.slice(0, 12))
  }
  return found
}

/** What "status" needs to know about the store, counted with the same rules derive uses. */
export interface StoreDescription {
  /** entries in the index */
  sessions: number
  /** entries that derive reads (not missing, current in the sense of I2) */
  current: number
  /** entries marked as no longer listed upstream */
  missing: number
  /**
   * entries that are neither missing nor current: no stored version, a damaged blob, a
   * body of another or of no stated account, a body that carries a token
   */
  quarantined: number
  /** versions over all entries */
  versions: number
  syncedAt: string | null
  /** one value-free line per quarantined entry */
  problems: string[]
  /** quarantined entries counted by reason class (QuarantineReason); no ids, no values */
  reasons: Partial<Record<QuarantineReason, number>>
}

/**
 * Count the store the way derive sees it. Null when there is no index yet. Throws
 * RawStoreError when the index exists but cannot be read (as loadRawIndex does).
 */
export function describeStore(dataDir: string): StoreDescription | null {
  const index = loadRawIndex(dataDir)
  if (index === null) return null
  const out: StoreDescription = {
    sessions: 0,
    current: 0,
    missing: 0,
    quarantined: 0,
    versions: 0,
    syncedAt: index.syncedAt,
    problems: [],
    reasons: {},
  }
  for (const [id, entry] of Object.entries(index.sessions)) {
    out.sessions++
    out.versions += entry.versions.length
    if (entry.missingSince !== undefined) {
      out.missing++
      continue
    }
    const record = readCurrentRecord(dataDir, index.userId, id, entry)
    if (record.ok) out.current++
    else {
      out.quarantined++
      out.reasons[record.reason] = (out.reasons[record.reason] ?? 0) + 1
      out.problems.push(describeQuarantine(record.reason, record.hash))
    }
  }
  return out
}
