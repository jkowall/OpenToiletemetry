/**
 * Is derived.json still what derive would build from the store and settings today?
 *
 * derive records a fingerprint of its inputs (the readable current sessions, the
 * effective settings and the account id) next to derived.json. Anything that changes
 * those inputs (a sync, a repaired or corrupted blob, an exclusion, a settings change)
 * changes the fingerprint, so "status" can say the derived data is out of date, "serve"
 * can warn, and a sync that fails part way can tell whether it must derive again. The
 * fingerprint covers the session bodies themselves, so a blob repaired with the same hash
 * after it was unreadable at the last derive is seen as a change too.
 */
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Settings } from '../contracts/settings.ts'
import { writeFileAtomic } from './io.ts'

export const DERIVE_STATE_FILE = 'derive-state.json'

export function deriveStatePath(dataDir: string): string {
  return join(dataDir, 'derived', DERIVE_STATE_FILE)
}

/** Fingerprint of everything derive reads. Sessions must be in loadCurrentSessions order. */
export function deriveInputFingerprint(
  sessions: readonly unknown[],
  settings: Settings,
  userId: string | null,
): string {
  const h = createHash('sha256')
  // The OTLP endpoint is not a derive input (derive never reads or writes it), so changing
  // it must not mark derived.json out of date.
  const { otlpEndpoint: _notADeriveInput, ...deriveSettings } = settings
  h.update(JSON.stringify({ userId, settings: deriveSettings }))
  for (const s of sessions) {
    h.update('\n')
    h.update(JSON.stringify(s))
  }
  return h.digest('hex')
}

interface DeriveState {
  schemaVersion: 1
  inputs: string
}

/** Record the fingerprint of the inputs derived.json was just built from. */
export function writeDeriveState(dataDir: string, inputs: string): void {
  writeFileAtomic(deriveStatePath(dataDir), serializeDeriveState(inputs))
}

/** The file content writeDeriveState writes (the CLI writes it through the write gate). */
export function serializeDeriveState(inputs: string): string {
  const state: DeriveState = { schemaVersion: 1, inputs }
  return JSON.stringify(state) + '\n'
}

/** The fingerprint recorded by the last derive, or null when unknown. */
export function readDeriveState(dataDir: string): string | null {
  const p = deriveStatePath(dataDir)
  if (!existsSync(p)) return null
  try {
    const parsed = JSON.parse(readFileSync(p, 'utf8')) as Partial<DeriveState> | null
    return parsed && parsed.schemaVersion === 1 && typeof parsed.inputs === 'string' && /^[0-9a-f]{64}$/.test(parsed.inputs)
      ? parsed.inputs
      : null
  } catch {
    return null
  }
}

export type DerivedFreshness = 'current' | 'stale' | 'unknown'

export function derivedFreshness(recorded: string | null, current: string): DerivedFreshness {
  if (recorded === null) return 'unknown'
  return recorded === current ? 'current' : 'stale'
}

/** The line "status" and "serve" print about derived.json freshness, or null when current. */
export function freshnessWarning(f: DerivedFreshness): string | null {
  switch (f) {
    case 'current':
      return null
    case 'stale':
      return (
        'derived data is out of date: the stored sessions or the settings changed since it was built. ' +
        'Run "opentoiletemetry derive" to rebuild it.'
      )
    case 'unknown':
      return 'derived data was built by an earlier run that recorded no fingerprint; run "opentoiletemetry derive" to be sure it is current.'
  }
}
