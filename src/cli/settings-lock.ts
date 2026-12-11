/**
 * The CLI face of settings.lock. The lock itself lives in the sync layer
 * (src/sync/settings-lock.ts), where saveSettings and the sidecar refresh sync does take
 * it too, so every writer of settings.json and settings.exclusions.json shares one lock.
 * This wrapper passes the data directory through the write gate first and turns a timeout
 * into a CliError with exit code 3.
 */
import { SETTINGS_LOCK_FILE, openDataDirForWrite, withSettingsLock as withSyncSettingsLock } from '../sync/index.ts'
import { EXIT_LOCKED } from './exit-codes.ts'
import { CliError } from './io.ts'

export { SETTINGS_LOCK_FILE }

export interface SettingsLockOptions {
  timeoutMs?: number
  /** Injectable clock for tests. */
  now?: () => number
}

/**
 * Run `fn` while holding <dataDir>/settings.lock. `fn` must be synchronous so the lock
 * covers exactly the read, merge and write. Throws CliError (exit 3) when another
 * command holds the lock for longer than the timeout.
 */
export function withSettingsLock<T>(dataDir: string, fn: () => T, opts: SettingsLockOptions = {}): T {
  const root = openDataDirForWrite(dataDir)
  return withSyncSettingsLock(root, fn, {
    ...opts,
    timeoutError: (path) =>
      new CliError(
        `Another command is changing settings (${path} is held). Try again in a moment; ` +
          'if no other opentoiletemetry command is running, delete that file.',
        EXIT_LOCKED,
      ),
  })
}
