/**
 * CONTRACT: user settings and the on-disk raw store.
 *
 * Data directory (never inside the repo): default ~/.opentoiletemetry, override OTM_DATA_DIR.
 * Directories are created 0700 and files 0600.
 *
 *   <dataDir>/
 *     settings.json              Settings (partial; merged over DEFAULT_SETTINGS)
 *     sync.lock                  single-writer lock (see below)
 *     raw/index.json             RawIndex: THE commit point
 *     raw/blobs/<sha256>.json    verbatim response body of GET /me/sessions/{id}
 *     derived/derived.json       DerivedDataset (see derived.ts)
 *     context/<source>/...       optional context data (weather, Apple Health, WHOOP)
 *
 * CANONICAL HASH. <sha256> is the full lowercase hex SHA-256 of the UTF-8 bytes of the
 * canonical JSON of the parsed body: objects serialised with keys sorted by plain
 * JavaScript string comparison (UTF-16 code units), arrays in order, no whitespace,
 * strings and numbers via JSON.stringify. Serialise recursively to a string; do NOT
 * build a sorted object and stringify it (integer-like keys would be reordered).
 * Blobs are content-addressed and immutable: the file holds the first verbatim body
 * seen for that digest. Session ids never appear in file names.
 *
 * COMMIT PROTOCOL.
 *  1. One writer per data directory. sync.lock is a JSON record {pid, nonce, startedAt},
 *     written in full to a temp file and published atomically with link(2), so an empty
 *     or half-written lock never exists. If the lock exists and its pid is alive, refuse
 *     to run. A stale lock is reclaimed only through an exclusive guard file named after
 *     that lock's nonce (.sync.lock.reclaim.<nonce>), so two contenders can never both
 *     take over. Remove the lock on exit. (A bare-pid lock from older builds is still
 *     read.) A lock carrying this process's own pid is stale when its file or recorded
 *     startedAt predates the process.
 *  2. Write each blob to a temp file in the same directory, fsync, rename. A blob that
 *     already exists is left alone (safe to reuse after a crash).
 *  3. Only then update the index in memory, and persist it the same way (temp, fsync,
 *     rename). The index is persisted at least every 50 sessions and at the end, so an
 *     interrupted run leaves a readable index and at most some orphan blobs.
 *
 * VERSIONS. `versions` is in observation order. A fetched body whose hash equals the
 * LAST version's hash adds nothing. Any other hash is appended, even if it was seen
 * earlier (A, B, A is three entries; the blob for A is reused).
 *
 * DELETIONS. After a COMPLETE, unfiltered list, an id that is absent gets
 * `missingSince` (first time only). If it reappears, `missingSince` is cleared.
 *
 * ACCOUNT. `userId` is taken from GET /me on first sync. Later syncs verify it and
 * refuse to run on mismatch (a different account would make every session look deleted).
 *
 * CURRENT SESSIONS. Derive reads exactly one body per id: the last version of every
 * entry without `missingSince`.
 */

export interface Settings {
  /** IANA zone used for local-day and hour-of-day maths. API timestamps are UTC. */
  timezone: string
  /** Drives the modeled urethral exit area (Yang 2014 scaling). */
  bodyMassKg: number
  /**
   * 'auto' resolves per session: seated when the session has stool (isStoolSession in
   * src/contracts/derived.ts: a record holding only timing, such as the zero
   * active-time.poo row the API sends on nearly every visit, is not a stool); seated when
   * the record did not come from the device (APP_IMAGE, MANUAL or an unrecognised type:
   * posture assumed); otherwise standing when any void has a usable average flow
   * (avgFlowAvailable: an average without a peak counts; Throne reports flow on pee-only
   * visits only); otherwise seated.
   */
  posture: 'auto' | 'standing' | 'seated'
  /** Seat/rim to water surface, cm. Typical 14 to 15. */
  dropHeightCm: number
  /** Main sleep period in local time, 'HH:MM'. May wrap past midnight. */
  sleepWindow: { start: string; end: string }
  /** Renderer skin id. */
  skin: string
  /** Sessions the user marks as not theirs (guests) or junk. Kept in raw, dropped by derive. */
  excludedSessionIds: string[]
  /**
   * FULL OTLP/HTTP metrics endpoint URL, e.g. 'http://localhost:4318/v1/metrics'.
   * Export is OFF unless set. Local only: never copied into derived.json.
   */
  otlpEndpoint?: string
}

/**
 * The allowlisted subset of Settings that is written into derived.json and so reaches
 * the static UI, exports and the MCP server. No endpoints, no excluded ids.
 */
export type DatasetSettings = Pick<
  Settings,
  'timezone' | 'bodyMassKg' | 'posture' | 'dropHeightCm' | 'sleepWindow' | 'skin'
>

export const DEFAULT_SETTINGS: Settings = {
  timezone: 'UTC',
  bodyMassKg: 80,
  posture: 'auto',
  dropHeightCm: 15,
  sleepWindow: { start: '23:00', end: '07:00' },
  skin: 'cutaway',
  excludedSessionIds: [],
}

export function toDatasetSettings(s: Settings): DatasetSettings {
  return {
    timezone: s.timezone,
    bodyMassKg: s.bodyMassKg,
    posture: s.posture,
    dropHeightCm: s.dropHeightCm,
    sleepWindow: { start: s.sleepWindow.start, end: s.sleepWindow.end },
    skin: s.skin,
  }
}

export interface RawVersion {
  /** full lowercase sha256 hex; the blob is raw/blobs/<hash>.json */
  hash: string
  /** `updated` from the body */
  updated: string
  /** when this version was first observed by sync */
  fetchedAt: string
}

export interface RawIndexEntry {
  /** latest list summary seen for this id (verbatim) */
  summary: unknown
  /** observation order; the last entry is the current version */
  versions: RawVersion[]
  /** set when a complete list no longer returns the id; cleared if it reappears */
  missingSince?: string
}

export interface RawIndex {
  schemaVersion: 1
  /**
   * Throne user id that owns this store; null only before the first successful /me. An
   * index with a null userId together with stored sessions or a non-null syncedAt is
   * invalid and refused, never silently adopted.
   */
  userId: string | null
  /**
   * Completion time of the last FULL sync: it advances only when the list was complete
   * and every required detail was stored (or was a benign not_found). A run that finished
   * with per-session errors leaves it unchanged.
   */
  syncedAt: string | null
  sessions: Record<string, RawIndexEntry>
}

export const DATA_DIR_ENV = 'OTM_DATA_DIR'
export const DEFAULT_DATA_DIR_NAME = '.opentoiletemetry'
export const KEYCHAIN_SERVICE = 'opentoiletemetry'
export const KEYCHAIN_ACCOUNT = 'throne-pat'
export const TOKEN_ENV = 'THRONE_TOKEN'
/** Test-only override of the API origin. Must be a loopback host or the real origin. */
export const API_BASE_ENV = 'THRONE_API_BASE'

/**
 * MORE CLARIFICATIONS (round three):
 *  - settings.exclusions.json ({ schemaVersion: 1, excludedSessionIds: string[] }) sits
 *    next to settings.json and is written BEFORE it on every successful save. It is the
 *    last known-good exclusion list. When settings.json cannot be read, the sidecar keeps
 *    the exclusions in force; when neither can be read the exclusions are UNKNOWN and no
 *    session is handed to derive (fail closed): the CLI keeps the existing derived.json
 *    and exits non-zero instead of publishing an empty or over-inclusive dataset.
 *  - The lock record may carry an optional process identity (`proc`) used to tell a live
 *    holder from a reused pid. A data directory on a filesystem without hard links is
 *    refused: there is no degraded locking mode.
 *  - A refused run (account mismatch, auth failure, empty list over a non-empty store, a
 *    page error) commits nothing that derive reads. A first run that fails leaves no index.
 *  - A 404 for a session that is already stored is NOT benign: the run is not ok and
 *    syncedAt does not advance.
 *  - Tokens shorter than 8 characters are refused. A session body containing a duplicate
 *    JSON member name is refused as ambiguous.
 *  - While `serve` runs with real data, the data routes require the per-run key. It is
 *    printed once in the #k= fragment of the URL, kept per tab in sessionStorage and sent
 *    as the X-OTM-Key header; there is no cookie. `serve --demo` needs none.
 */
