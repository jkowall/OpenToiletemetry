/**
 * One sync run: pass the write gate, lock, verify the account, list everything, fetch
 * what changed, commit.
 *
 * THE OUTCOME IS APPLIED IN ONE PLACE (invariant I3 in store.ts). Everything derive reads
 * about presence and completeness (missingSince set or cleared, syncedAt) is only PLANNED
 * while the run is going on, outside the index, and applied by applyOutcome at the very
 * end. applyOutcome is reached only when nothing was thrown, and it applies presence
 * changes only when the list was complete, not empty against a non-empty store, and
 * attributable to the account. The owner of a new store is recorded together with the
 * first stored session, never before, and an existing owner never changes.
 *
 * Refusal (AccountMismatchError: the store's owner, every listed row, or every fetched
 * detail belongs to someone else): thrown, and NOTHING is committed.
 * Other fatal failures (auth failure, any failure or malformed page of the list, a storage
 * failure, a lost lock): thrown; only bodies that were fetched and verified as the
 * account's own before the failure are committed (resumability), never a presence change.
 * Per session (recorded in `errors`, run continues): 404, other 4xx, a bad body, a body
 * that carries a token, a body that does not name its owner, a session that belongs to
 * another account.
 * Transient (rate limit, 5xx, network, after the client's own retries): recorded; after
 * MAX_CONSECUTIVE_TRANSIENT in a row the run stops early with completed = false. A
 * Retry-After longer than the client waits (ThroneRetryLaterError) stops the run at once
 * the same way, with the earliest permitted retry time in `retryAt` and a warning; on the
 * /me or list request it is thrown, and its message names that time.
 * Guards (SyncResult.warnings): an empty list never empties a non-empty store, a list
 * that cannot be attributed to the account marks nothing, and a list that drops more than
 * half of a larger store is reported.
 *
 * Log lines carry counts only: no ids, no values, never the token.
 */
import type { ThroneSessionSummary } from '../contracts/throne.ts'
import type { ThroneClient } from './client.ts'
import type { DataDirDeps } from './config.ts'
import { AccountMismatchError, SyncError, ThroneApiError, ThroneAuthError, ThroneRetryLaterError } from './errors.ts'
import type { SyncErrorCode } from './errors.ts'
import { sameInstant } from './instant.ts'
import { inspectJson } from './json-guard.ts'
import type { LockDeps } from './lock.ts'
import { checkSessionBody } from './record-guard.ts'
import { sanitizeMessage } from './redact.ts'
import { openRawStore } from './store.ts'

export interface SyncResult {
  /** sessions returned by the full list */
  listed: number
  /** detail bodies fetched and accepted */
  fetched: number
  /** listed sessions that ended without a new version and without an error */
  unchanged: number
  /** versions appended to the index */
  newVersions: number
  /** sessions that got missingSince in this run */
  missing: number
  /** sessions whose missingSince was cleared in this run */
  reappeared: number
  /** per-session failures; `code` is a SyncErrorCode or 'unknown' */
  errors: { id: string; code: string }[]
  /**
   * The list traversal finished (so deletion marking was allowed and was done) and the
   * detail loop ran through every listed session. False only when the run stopped early
   * after MAX_CONSECUTIVE_TRANSIENT transient failures in a row, or because the server
   * asked for a longer wait than a run takes (see `retryAt`). It does NOT say that
   * every detail was stored: a run with per-session errors is still `completed`. A run
   * whose list failed throws and returns no result at all.
   */
  completed: boolean
  /**
   * The run fully succeeded: the list was complete, the run was not stopped early, and
   * every detail that had to be fetched was stored, or answered with a benign
   * `not_found`. A 404 is benign only for a session of which nothing is stored (deleted
   * upstream between the list and the fetch). A 404 for a session that IS stored
   * contradicts the list that still names it: the stored copy is kept, and the run is
   * not ok. This is the value to use for an exit status. RawIndex.syncedAt ("last FULL
   * sync") advances only when `ok` is true; a `completed` run with other errors leaves it
   * unchanged.
   *
   * Also false when the empty-list guard or the attribution guard fired (see `warnings`).
   */
  ok: boolean
  /**
   * Value-free lines about the run as a whole (counts only, never ids), for the caller to
   * print as warnings. These guards produce them:
   *  - Empty list: a well-formed list with ZERO sessions while the store holds at least
   *    one current (not missing) session marks nothing missing. The warning is
   *    EMPTY_LIST_WARNING and `ok` is false, so syncedAt does not advance and the exit
   *    status is a failure. An account that really deleted everything upstream keeps its
   *    local copies until a later list contains at least one session.
   *  - Large shrink: when more than SHRINK_GUARD_MIN_SESSIONS current sessions were stored
   *    and the list no longer contains more than half of them, they are marked missing as
   *    usual (the list is complete) but a warning with the counts is added. `ok` is not
   *    affected by this one.
   *  - Attribution: the list would mark stored sessions as removed (or restore some), but
   *    nothing in it ties it to the account: no row names the account, no listed session
   *    is one the store already holds as its own, and no detail was accepted. Nothing is
   *    marked; the warning is UNATTRIBUTED_LIST_WARNING and `ok` is false.
   *  - Stored but 404: a count of listed sessions whose detail answered 404 although a
   *    copy is stored (see `ok`).
   */
  warnings: string[]
  /**
   * Set when the run stopped early because the server asked (Retry-After) for a wait
   * longer than the client waits within a run (MAX_RETRY_AFTER_S): the earliest time the
   * server permits the next request, ISO 8601 UTC. A warning says the same. Absent
   * otherwise, and when the requested wait is too long to be written as a date (the
   * warning then says so).
   */
  retryAt?: string
}

/** The warning for a run stopped by a long Retry-After (see SyncResult.retryAt). */
function retryLaterWarning(err: ThroneRetryLaterError): string {
  return err.retryAt !== null
    ? 'the Throne API asked to wait longer than a sync waits; the run stopped early. Run sync again after ' +
        err.retryAt
    : 'the Throne API asked to wait longer than a sync waits (too long to show as a date); the run stopped early'
}

/** The warning of the empty-list guard (see SyncResult.warnings). */
export const EMPTY_LIST_WARNING = 'the API returned no sessions; nothing was marked as removed'
/** The warning of the attribution guard (see SyncResult.warnings). */
export const UNATTRIBUTED_LIST_WARNING =
  'the listed sessions could not be tied to this account; nothing was marked as removed or restored'
/** The large-shrink warning applies only above this many current stored sessions. */
export const SHRINK_GUARD_MIN_SESSIONS = 20

export interface RunSyncOptions {
  dataDir: string
  client: ThroneClient
  now?: () => Date
  log?: (line: string) => void
  /**
   * Fetch every detail even when `updated` did not change. This also verifies every
   * current blob against its hash and rewrites one that is missing or damaged.
   */
  force?: boolean
  /** test seams for the data directory checks (the write gate) */
  dataDirDeps?: DataDirDeps
  /** test seams for the lock */
  lockDeps?: LockDeps
}

export const COMMIT_EVERY = 50
export const MAX_CONSECUTIVE_TRANSIENT = 3

const TRANSIENT_CODES = new Set(['rate_limited', 'server_error', 'network'])

const FOREIGN_SESSIONS_MESSAGE =
  'The Throne API returned sessions that belong to a different account than the current token. ' +
  'Nothing from them was stored. Run sync again later; if it keeps happening, stop using this token.'

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

function summaryUpdated(s: ThroneSessionSummary): string | undefined {
  return typeof s.updated === 'string' ? s.updated : undefined
}

/** `updated` of the list summary stored for an entry (the last verified list revision). */
function storedSummaryUpdated(entry: { summary: unknown } | undefined): string | undefined {
  const summary = entry?.summary
  return isRecord(summary) && typeof summary.updated === 'string' ? summary.updated : undefined
}

/**
 * A list row whose userId is a non-empty string naming another account. A row without a
 * userId (or with an empty one) is not foreign: its ownership is decided by its detail, which must name the account.
 */
function isForeign(value: unknown, meId: string): boolean {
  return isRecord(value) && typeof value.userId === 'string' && value.userId !== '' && value.userId !== meId
}

/**
 * The list as returned by the client, checked again here so the guarantees hold for any
 * ThroneClient implementation: every row is an object with a string id, nothing is
 * nested too deeply, nothing carries a token. Any violation fails the listing as a unit.
 */
function checkedList(listed: unknown): ThroneSessionSummary[] {
  const incomplete = (why: string): never => {
    throw new ThroneApiError('invalid_response', 'GET /me/sessions ' + why + '; the listing is incomplete.')
  }
  if (!Array.isArray(listed)) return incomplete('did not return a list')
  const byId = new Map<string, ThroneSessionSummary>()
  for (const row of listed as unknown[]) {
    if (!isRecord(row) || typeof row.id !== 'string' || row.id === '') {
      return incomplete('returned a list entry without a session id')
    }
    const inspected = inspectJson(row)
    if (inspected.tooDeep) return incomplete('returned a list entry that is nested too deeply')
    if (inspected.hasToken) return incomplete('returned a list entry that contains an API token')
    byId.set(row.id, row as unknown as ThroneSessionSummary)
  }
  return [...byId.values()]
}

/**
 * Decide whether a fetched detail body may be stored: the one acceptance check of the
 * sync layer (checkSessionBody), with the account from /me as the required owner. Returns
 * the error code that keeps the body out of the store, or null when it is acceptable.
 */
function detailProblem(text: unknown, id: string, meId: string): SyncErrorCode | null {
  const check = checkSessionBody(text, { id, owner: meId })
  if (check.ok) return null
  return check.problem === 'foreign_owner' ? 'account_mismatch' : 'invalid_response'
}

export async function runSync(opts: RunSyncOptions): Promise<SyncResult> {
  const now = opts.now ?? (() => new Date())
  const log = (line: string): void => opts.log?.(sanitizeMessage(line))
  const store = openRawStore(opts.dataDir, {
    now,
    ...(opts.dataDirDeps !== undefined ? { dataDirDeps: opts.dataDirDeps } : {}),
    ...(opts.lockDeps !== undefined ? { lockDeps: opts.lockDeps } : {}),
  })
  const result: SyncResult = {
    listed: 0,
    fetched: 0,
    unchanged: 0,
    newVersions: 0,
    missing: 0,
    reappeared: 0,
    errors: [],
    completed: false,
    ok: false,
    warnings: [],
  }

  // The write gate (I1) and the lock (I7). Nothing is written before both passed.
  store.acquireLock()
  /** verified bodies or summaries changed in memory since the last commit */
  let dirty = false
  /** an account refusal is propagating: commit nothing at all */
  let refused = false
  /** applyOutcome started: from here on only its own commit may persist anything */
  let outcomeStarted = false
  try {
    // 1. Account check. The owner of a new store is recorded with its first session.
    const me = await opts.client.me()
    if (!isRecord(me) || typeof me.id !== 'string' || me.id === '') {
      throw new ThroneApiError('invalid_response', 'GET /me returned no user id.')
    }
    const meId = me.id
    const recordedOwner = store.readIndex().userId
    if (recordedOwner !== null && recordedOwner !== meId) throw new AccountMismatchError()

    // 2. Full, unfiltered list. Any failure or malformed row here is fatal and changes
    //    nothing.
    const summaries = checkedList(await opts.client.listAllSessions())
    result.listed = summaries.length
    log('listed ' + summaries.length + ' sessions')

    // 3. Ownership of the listed rows. If every row belongs to someone else, the token
    //    and the list disagree about the account: stop before anything is planned.
    const foreign = new Set<string>()
    /** listed ids whose stored record is current in the sense of I2 (read once per id) */
    const heldAsOurs = new Set<string>()
    /** rows that name this account themselves */
    let ownedRows = 0
    /**
     * Rows that do not name an account but whose id is a session this store holds as
     * ours. That ties the list to the account too, unless the detail served for the same
     * row in this run says otherwise (see heldEvidenceVoid).
     */
    const heldUnowned = new Set<string>()
    for (const s of summaries) {
      if (isForeign(s, meId)) {
        foreign.add(s.id)
        continue
      }
      if (store.hasCurrentBlob(s.id)) heldAsOurs.add(s.id)
      if ((s as { userId?: unknown }).userId === meId) ownedRows++
      else if (heldAsOurs.has(s.id)) heldUnowned.add(s.id)
    }
    if (summaries.length > 0 && foreign.size === summaries.length) {
      throw new AccountMismatchError(FOREIGN_SESSIONS_MESSAGE)
    }

    // 4. Presence is only PLANNED here (I3). For an empty list the store is counted the
    //    way derive reads it, so an entry without a usable body (no version, or a
    //    quarantined one) never keeps the empty-list guard alive.
    const storedCurrent = Object.values(store.readIndex().sessions).filter(
      (e) => e.missingSince === undefined && e.versions.length > 0,
    ).length
    const emptyListGuard = summaries.length === 0 && storedCurrent > 0 && store.countCurrent() > 0
    /** listed ids whose missingSince may be cleared: trusted evidence only */
    const restorable = new Set<string>()

    // 5. Details.
    let processed = 0
    let consecutiveTransient = 0
    let aborted = false
    let detailsChecked = 0
    let detailsForeign = 0
    /** held, unowned rows whose detail in this run was foreign or could not be verified */
    const heldEvidenceVoid = new Set<string>()
    let detailsAccepted = 0
    /** errors that keep the run from being ok */
    let blockingErrors = 0
    let storedButNotFound = 0
    for (const summary of summaries) {
      if (foreign.has(summary.id)) {
        // Not ours: never stored, and what is already stored for this id is left alone.
        result.errors.push({ id: summary.id, code: 'account_mismatch' })
        blockingErrors++
      } else {
        const entry = store.readIndex().sessions[summary.id]
        const last = entry?.versions[entry.versions.length - 1]
        const ownedRow = (summary as { userId?: unknown }).userId === meId
        const wasMissing = entry?.missingSince !== undefined
        const listedRevision = summaryUpdated(summary)
        const needsFetch =
          opts.force === true ||
          last === undefined ||
          // Unchanged when the list revision equals the body's own `updated`, or equals the
          // list revision at which the current body was last fetched and verified: the
          // stored summary, which putVersion replaces only after an accepted fetch and
          // updateSummary only on this skip path. Without the second test a list
          // revision that moves while the body stays identical is refetched on every
          // run, because the version (and its `updated`) does not change (release-S9).
          !(sameInstant(last.updated, listedRevision) || sameInstant(storedSummaryUpdated(entry), listedRevision)) ||
          // Missing, damaged, of another or of no stated account, or token bearing on
          // disk (I2): fetch again so the record is repaired or stays out of derive.
          !heldAsOurs.has(summary.id) ||
          // Listed again after it was marked missing, by a row that does not name the
          // account: only its detail can show that it is ours again.
          (wasMissing && !ownedRow)

        if (!needsFetch) {
          store.updateSummary(summary.id, summary)
          dirty = true
          result.unchanged++
          if (wasMissing) restorable.add(summary.id)
        } else {
          // API failures and unacceptable bodies are per-session errors.
          let accepted: string | undefined
          try {
            const { text } = await opts.client.getSession(summary.id)
            consecutiveTransient = 0
            const problem = detailProblem(text, summary.id, meId)
            if (problem === null) {
              accepted = text
            } else {
              if (problem === 'account_mismatch') detailsForeign++
              heldEvidenceVoid.add(summary.id)
              result.errors.push({ id: summary.id, code: problem })
              blockingErrors++
            }
            if (problem === null || problem === 'account_mismatch') detailsChecked++
          } catch (err) {
            if (err instanceof ThroneAuthError) throw err
            const code = err instanceof SyncError ? err.code : 'unknown'
            // A body the client refused says nothing good about whose list this is. (A
            // transport failure says nothing either way and leaves the evidence alone.)
            if (code === 'invalid_response') heldEvidenceVoid.add(summary.id)
            result.errors.push({ id: summary.id, code })
            if (code === 'not_found' && last === undefined) {
              // Benign: nothing is stored, the session went away between list and fetch.
            } else {
              blockingErrors++
              if (code === 'not_found') storedButNotFound++
            }
            if (err instanceof ThroneRetryLaterError) {
              // The server asked for a longer wait than a run takes: stop now instead of
              // sending more requests inside that window (release-S10).
              if (err.retryAt !== null) result.retryAt = err.retryAt
              result.warnings.push(retryLaterWarning(err))
              log('stopping early: the Throne API asked to wait ' + err.waitSeconds + ' s; run sync again later')
              aborted = true
            } else if (TRANSIENT_CODES.has(code)) {
              consecutiveTransient++
              if (consecutiveTransient >= MAX_CONSECUTIVE_TRANSIENT) {
                log(
                  'stopping early after ' + consecutiveTransient +
                    ' consecutive transient failures; run sync again later',
                )
                aborted = true
              }
            } else {
              consecutiveTransient = 0
            }
          }
          // Storage is outside the per-session handler on purpose: a failure to write is
          // a local fault (disk full, I/O error) and ends the run.
          if (accepted !== undefined) {
            result.fetched++
            detailsAccepted++
            // The body names meId as its owner (checked above), so the owner of a new
            // store is recorded exactly when its first session is.
            if (store.readIndex().userId === null) store.setUserId(meId)
            if (store.putVersion(summary.id, summary, accepted) === 'new') result.newVersions++
            else result.unchanged++
            dirty = true
            if (wasMissing) restorable.add(summary.id)
          }
        }
      }
      processed++
      if (processed % COMMIT_EVERY === 0) {
        if (dirty) {
          store.commit()
          dirty = false
        }
        log('processed ' + processed + ' of ' + summaries.length + ' sessions')
      }
      if (aborted) break
    }

    // Nothing ties the list to this account, and every detail that was fetched belongs
    // to another account: same disagreement as in step 3.
    let heldEvidence = 0
    for (const id of heldUnowned) if (!heldEvidenceVoid.has(id)) heldEvidence++
    /** something affirmative ties this list to the account of the token */
    const listIsOurs = ownedRows > 0 || detailsAccepted > 0 || heldEvidence > 0
    if (!listIsOurs && detailsChecked > 0 && detailsForeign === detailsChecked) {
      throw new AccountMismatchError(FOREIGN_SESSIONS_MESSAGE)
    }

    // 6. THE one place where the outcome is applied (I3). Reached only without a throw.
    const applyOutcome = (): void => {
      // If the commit at the end of this function fails, the error handler below must not
      // commit again: memory now holds presence changes, and a run that ends in an error
      // must not persist those (the last committed index stays as it is).
      outcomeStarted = true
      const index = store.readIndex()
      const present = new Set(summaries.map((s) => s.id))
      let wouldMark = 0
      let wouldRestore = 0
      for (const [id, entry] of Object.entries(index.sessions)) {
        if (!present.has(id)) {
          if (entry.missingSince === undefined) wouldMark++
        } else if (entry.missingSince !== undefined && restorable.has(id)) {
          wouldRestore++
        }
      }
      const attributable = listIsOurs
      let presenceWithheld = false
      if (emptyListGuard) {
        // An empty list against a non-empty store is far more likely an API fault than a
        // wiped account, so it marks nothing.
        presenceWithheld = true
        result.warnings.push(EMPTY_LIST_WARNING)
      } else if (summaries.length > 0 && wouldMark + wouldRestore > 0 && !attributable) {
        // A non-empty list that nothing ties to this account must not decide presence.
        // (An empty list that passed the guard above concerns only entries derive does
        // not read anyway: no stored version, or quarantined.)
        presenceWithheld = true
        result.warnings.push(UNATTRIBUTED_LIST_WARNING)
      } else if (wouldMark + wouldRestore > 0) {
        // Deletions: valid only because the list is complete, unfiltered and ours.
        const marks = store.markMissing(present, { clear: restorable })
        result.missing = marks.newlyMissing
        result.reappeared = marks.reappeared
        dirty = true
        if (storedCurrent > SHRINK_GUARD_MIN_SESSIONS && marks.newlyMissing * 2 > storedCurrent) {
          result.warnings.push(
            'the API listed ' + summaries.length + ' sessions; ' + marks.newlyMissing + ' of the ' + storedCurrent +
              ' stored sessions are no longer listed and were marked as removed upstream (nothing was deleted ' +
              'from disk; they are restored if they are listed again)',
          )
        }
      }
      if (storedButNotFound > 0) {
        result.warnings.push(
          'the API listed ' + storedButNotFound + ' stored session(s) but answered 404 for their detail; the stored ' +
            'copies were kept and this run does not count as a full sync',
        )
      }
      result.completed = !aborted
      result.ok = !presenceWithheld && result.completed && blockingErrors === 0
      // syncedAt is the last FULL sync: it moves only when nothing is left to retry.
      if (result.ok) {
        // A store whose account has no sessions at all still records its owner here.
        if (index.userId === null) store.setUserId(meId)
        store.setSyncedAt(now().toISOString())
        dirty = true
      }
      if (dirty) store.commit()
      dirty = false
    }
    applyOutcome()

    log(
      'sync ' +
        (result.ok
          ? 'complete'
          : !result.completed
            ? 'incomplete'
            : result.errors.length > 0
              ? 'finished with errors'
              : 'finished with warnings') +
        ': ' +
        result.listed + ' listed, ' + result.fetched + ' fetched, ' +
        result.newVersions + ' new versions, ' + result.unchanged + ' unchanged, ' +
        result.missing + ' newly missing, ' + result.reappeared + ' reappeared, ' +
        result.errors.length + ' errors' +
        (result.warnings.length > 0 ? ', ' + result.warnings.length + ' warnings' : ''),
    )
    return result
  } catch (err) {
    if (err instanceof AccountMismatchError) refused = true
    throw err
  } finally {
    try {
      // Only reached with dirty = true when an error is propagating. Before applyOutcome
      // started, memory holds verified bodies and summaries only (presence is never
      // staged in the index), so keeping those is safe. After a refusal, or once
      // applyOutcome started, nothing is kept. A failure here must not mask the original
      // error.
      if (dirty && !refused && !outcomeStarted) store.commit()
    } catch {
      // The index on disk is still the last committed one, which is consistent.
    } finally {
      store.releaseLock()
    }
  }
}
