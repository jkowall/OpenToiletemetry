/**
 * The public demo payload, built ONLY from the fixed-seed synthetic generators.
 *
 * The demo site never copies a file from disk: a path that today holds synthetic data could
 * tomorrow hold a personal export, and a verbatim copy would publish it. Instead the payload is
 * regenerated in memory from src/synth with the parameters the CLI "demo" command uses, and then
 * validated (demo flag, synthetic user and session ids, ContextBundle shape, synthetic sources
 * only). The committed files in fixtures/demo are checked against the same generators by
 * test/scripts/generated-fresh.test.ts.
 *
 * The parameters below must match cmdDemo in src/cli.ts; the freshness test fails if they drift,
 * because the fixtures the CLI writes would then differ from what this module builds.
 */
import type { ContextBundle } from '../src/contracts/context.ts'
import type { DerivedDataset } from '../src/contracts/derived.ts'
import { DEFAULT_SETTINGS, type Settings } from '../src/contracts/settings.ts'
import type { ThroneSession } from '../src/contracts/throne.ts'
import { derive } from '../src/derive/index.ts'
import { parseContextBundle } from '../src/cli/context-bundle.ts'
import { DEMO_WEARABLE_SOURCE, DEMO_WEATHER_SOURCE, generateDemoContext } from '../src/synth/context.ts'
import {
  DEMO_DAYS,
  DEMO_END_DATE,
  DEMO_SEED,
  DEMO_TIMEZONE,
  DEMO_USER_ID,
  generateDemoSessions,
  serializeSessions,
} from '../src/synth/demo.ts'

/** The fixed generation timestamp the CLI "demo" command writes. */
export const DEMO_GENERATED_AT = `${DEMO_END_DATE}T23:59:59Z`
/** The id shape produced by makeSessionId in src/synth/rand.ts. */
export const SYNTHETIC_SESSION_ID = /^SE-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
/** The only context sources the synthetic context generator emits. */
export const DEMO_CONTEXT_SOURCES: ReadonlySet<string> = new Set([DEMO_WEATHER_SOURCE, DEMO_WEARABLE_SOURCE])
/** The command that regenerates fixtures/demo. */
export const REGENERATE_DEMO_COMMAND = 'node bin/opentoiletemetry.js demo'

export interface DemoPayload {
  sessions: ThroneSession[]
  derived: DerivedDataset
  context: ContextBundle
  /** sessions.json exactly as the CLI writes it */
  sessionsJson: string
  /** derived.json exactly as the CLI writes it */
  derivedJson: string
  /** context.json exactly as the CLI writes it */
  contextJson: string
}

export function demoSettings(): Settings {
  return { ...DEFAULT_SETTINGS, timezone: DEMO_TIMEZONE }
}

/** Build the demo payload from the generators. Pure and deterministic. */
export function buildDemoPayload(): DemoPayload {
  const sessions = generateDemoSessions({ seed: DEMO_SEED, days: DEMO_DAYS })
  const derived = derive(sessions, demoSettings(), { generatedAt: DEMO_GENERATED_AT, demo: true })
  const context = generateDemoContext({ seed: DEMO_SEED, days: DEMO_DAYS, endDate: DEMO_END_DATE, timezone: DEMO_TIMEZONE })
  return {
    sessions,
    derived,
    context,
    sessionsJson: serializeSessions(sessions),
    derivedJson: JSON.stringify(derived),
    contextJson: JSON.stringify(context),
  }
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** Problems with a sessions list that is meant to be synthetic; empty when it is. */
export function syntheticSessionProblems(sessions: unknown): string[] {
  if (!Array.isArray(sessions) || sessions.length === 0) return ['sessions are not a non-empty list']
  let badIds = 0
  const badUsers = new Set<string>()
  for (const s of sessions) {
    const id = isRecord(s) ? s['id'] : undefined
    if (typeof id !== 'string' || !SYNTHETIC_SESSION_ID.test(id)) badIds++
    const user = isRecord(s) ? s['userId'] : undefined
    if (user !== DEMO_USER_ID) badUsers.add(typeof user === 'string' ? 'a non-synthetic user id' : 'a missing user id')
  }
  const out: string[] = []
  if (badIds > 0) out.push(`${badIds} sessions have a missing or non-synthetic id`)
  for (const u of badUsers) out.push(`sessions carry ${u} (only "${DEMO_USER_ID}" may be published)`)
  return out
}

/** Problems with a derived dataset that is meant to be the synthetic demo; empty when it is. */
export function demoDerivedProblems(derived: unknown, allowedSessionIds?: ReadonlySet<string>): string[] {
  if (!isRecord(derived)) return ['derived dataset is not an object']
  const out: string[] = []
  if (derived['demo'] !== true) out.push('derived dataset does not declare demo === true')
  const sessions = derived['sessions']
  if (!Array.isArray(sessions)) return [...out, 'derived dataset has no sessions list']
  let bad = 0
  for (const s of sessions) {
    const id = isRecord(s) ? s['id'] : undefined
    if (typeof id !== 'string' || !SYNTHETIC_SESSION_ID.test(id) || (allowedSessionIds && !allowedSessionIds.has(id))) bad++
  }
  if (bad > 0) out.push(`${bad} derived sessions are not sessions of the synthetic generator`)
  return out
}

/**
 * Problems with a context bundle that is meant to be the synthetic demo context; empty when it
 * is. It must be a ContextBundle (every file and point survives the strict parser unchanged) and
 * every file must come from a synthetic source.
 */
export function demoContextProblems(bundle: unknown): string[] {
  const parsed = parseContextBundle(bundle)
  if (!parsed || !isRecord(bundle)) return ['context is not a ContextBundle (schemaVersion 1, files[])']
  const out: string[] = []
  const rawFiles = bundle['files'] as unknown[]
  if (parsed.files.length !== rawFiles.length) out.push(`${rawFiles.length - parsed.files.length} context files are not valid ContextFiles`)
  for (const [i, f] of parsed.files.entries()) {
    if (!DEMO_CONTEXT_SOURCES.has(f.source)) out.push(`context file ${i} comes from a non-synthetic source`)
    const raw = rawFiles[i]
    const rawPoints = isRecord(raw) && Array.isArray(raw['points']) ? raw['points'].length : -1
    if (rawPoints !== f.points.length) out.push(`context file ${i} has points that are not valid ContextPoints`)
  }
  if (JSON.stringify(parsed) !== JSON.stringify(bundle)) out.push('context bundle carries fields outside the ContextBundle shape')
  return out
}

/** Every problem with a payload about to be published; empty when it is publishable. */
export function demoPayloadProblems(p: Pick<DemoPayload, 'sessions' | 'derived' | 'context'>): string[] {
  const ids = new Set<string>()
  if (Array.isArray(p.sessions)) for (const s of p.sessions) if (isRecord(s) && typeof s['id'] === 'string') ids.add(s['id'])
  return [...syntheticSessionProblems(p.sessions), ...demoDerivedProblems(p.derived, ids), ...demoContextProblems(p.context)]
}
