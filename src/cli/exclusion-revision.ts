/**
 * Which exclusion list was a derived.json built from? (release-S2)
 *
 * "exclude" only edits settings; the guest's sessions leave the derived data when derive
 * runs again. Until then, or after a derive that failed, the old derived.json still holds
 * them. So derive writes the revision of the exclusion list it applied into derived.json
 * (DerivedDataset.exclusionRevision), and every place that publishes derived data (OTLP,
 * MCP on every call, serve on every data request, which covers the browser's file
 * exports) compares it with the list in settings as it is at that moment. A mismatch, or
 * an exclusion list that cannot be read, publishes nothing and says to run derive.
 *
 * The revision is a SHA-256 over the sorted, de-duplicated ids with a domain prefix: the
 * excluded ids themselves are never written into derived.json. A dataset with no revision
 * (written before this check existed, or the synthetic demo) counts as built with no
 * exclusions, so it is refused as soon as any session is excluded.
 */
import { createHash } from 'node:crypto'

const DOMAIN = 'opentoiletemetry exclusion revision v1\n'

/** The revision of an exclusion list: lowercase sha256 hex, independent of order and repeats. */
export function exclusionRevision(ids: readonly string[]): string {
  const sorted = [...new Set(ids)].sort()
  return createHash('sha256').update(DOMAIN).update(JSON.stringify(sorted)).digest('hex')
}

/**
 * The revision a parsed derived.json was built with: its exclusionRevision when that is a
 * sha256 hex string, the empty list's revision when the field is absent, and null when the
 * value is malformed (or the dataset is not an object), which matches no list.
 */
export function datasetExclusionRevision(dataset: unknown): string | null {
  if (typeof dataset !== 'object' || dataset === null || Array.isArray(dataset)) return null
  if (!Object.hasOwn(dataset, 'exclusionRevision')) return exclusionRevision([])
  const rev = (dataset as { exclusionRevision?: unknown }).exclusionRevision
  return typeof rev === 'string' && /^[0-9a-f]{64}$/.test(rev) ? rev : null
}

/**
 * True when `dataset` was built from exactly the exclusion list `current`. 'unknown' (the
 * list cannot be read) never matches: fail closed.
 */
export function exclusionsMatch(dataset: unknown, current: readonly string[] | 'unknown'): boolean {
  if (current === 'unknown') return false
  const built = datasetExclusionRevision(dataset)
  return built !== null && built === exclusionRevision(current)
}

/**
 * The refusal every publication point gives. Value-free (no ids, no paths), so it may be
 * returned to an MCP client or a browser as it is.
 */
export const STALE_EXCLUSIONS_MESSAGE =
  'The derived data was not built from the current list of excluded sessions, so it could still hold a ' +
  'session you excluded. Run "opentoiletemetry derive" again, then retry.'

/** The refusal when the exclusion list itself cannot be read. Value-free. */
export const UNKNOWN_EXCLUSIONS_MESSAGE =
  'The list of excluded sessions cannot be read (settings.json is unreadable and there is no readable ' +
  'settings.exclusions.json), so excluded sessions could be included. Fix or delete settings.json, then ' +
  'run "opentoiletemetry derive" again.'

/** Null when `dataset` may be published under `current`, else the value-free refusal. */
export function exclusionRefusal(dataset: unknown, current: readonly string[] | 'unknown'): string | null {
  if (current === 'unknown') return UNKNOWN_EXCLUSIONS_MESSAGE
  return exclusionsMatch(dataset, current) ? null : STALE_EXCLUSIONS_MESSAGE
}
