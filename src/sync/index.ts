/**
 * Public entry point of the sync layer: API client, token loading, raw store, sync run.
 * Other modules import from here only.
 *
 * The invariants of this layer, and the one place that enforces each, are listed at the
 * top of store.ts. Every writer exported here (runSync, openRawStore, saveSettings) passes
 * the data directory through the write gate (openDataDirForWrite) itself.
 */
export {
  resolveDataDir,
  assertSafeDataDir,
  openDataDirForWrite,
  assertStillSameDataDir,
  loadSettings,
  loadSettingsWithProblems,
  saveSettings,
  sanitizeSettings,
  loadToken,
  resolveApiBase,
  assertAllowedApiBase,
  isThroneOrigin,
  TEST_TOKEN_PREFIX,
} from './config.ts'
export type { Env, TokenDeps, DataDirDeps, SettingsLoad, SettingsOptions, ExclusionSource } from './config.ts'

export { createThroneClient, DEFAULT_REQUEST_INTERVAL_MS, LIST_PAGE_SIZE, MAX_BODY_BYTES } from './client.ts'
export type { ThroneClient, ThroneClientOptions, ListSessionsParams } from './client.ts'

export { canonicalJson, sha256Hex, bodyHash } from './canonical.ts'

export {
  openRawStore,
  loadRawIndex,
  loadCurrentSessions,
  describeStore,
  findTokenBearingBlobs,
  blobPath,
  indexPath,
  EXCLUSIONS_UNKNOWN_PROBLEM,
} from './store.ts'
export type {
  RawStore,
  PutResult,
  MarkMissingResult,
  MarkMissingOptions,
  OpenRawStoreOptions,
  LoadCurrentOptions,
  StoreDescription,
  QuarantineReason,
} from './store.ts'

export { withSettingsLock, waitForSettingsLockRelease, SettingsLockedError, SETTINGS_LOCK_FILE } from './settings-lock.ts'
export type { SettingsLockOptions } from './settings-lock.ts'

export { runSync, EMPTY_LIST_WARNING, UNATTRIBUTED_LIST_WARNING, SHRINK_GUARD_MIN_SESSIONS } from './run.ts'
export type { SyncResult, RunSyncOptions } from './run.ts'

export {
  SyncError,
  TokenMissingError,
  InvalidApiBaseError,
  ThroneApiError,
  ThroneAuthError,
  ThroneNotFoundError,
  ThroneRetryLaterError,
  AccountMismatchError,
  SyncLockedError,
  RawStoreError,
  InvalidSettingsError,
} from './errors.ts'
export type { SyncErrorCode } from './errors.ts'

export {
  containsToken,
  containsCredential,
  redactTokens,
  createScrubber,
  registerCredential,
  MIN_CREDENTIAL_LENGTH,
} from './redact.ts'
