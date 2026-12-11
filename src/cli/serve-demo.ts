/**
 * The payload "serve --demo" serves without a key, and the checks that make an open data
 * route safe.
 *
 * Open access is never chosen by a file name. The demo payload is regenerated in memory
 * from the fixed-seed synthetic generators (the same parameters the "demo" command and
 * scripts/demo-data.ts use), so a personal export copied over fixtures/demo is never
 * served by "serve --demo". createStaticServer applies the same content checks to any
 * payload it is asked to serve openly, whatever produced it: demo === true, every session
 * id has the synthetic generator's shape, any user id is the synthetic one, and every
 * context file comes from a synthetic source. These are the checks of
 * scripts/check-fixtures.ts (demo-flag, synthetic-id) and scripts/demo-data.ts.
 */
import type { ContextBundle } from '../contracts/context.ts'
import { DEFAULT_SETTINGS } from '../contracts/settings.ts'
import type { Settings } from '../contracts/settings.ts'
import { derive } from '../derive/index.ts'
import { DEMO_WEARABLE_SOURCE, DEMO_WEATHER_SOURCE, generateDemoContext } from '../synth/context.ts'
import { DEMO_DAYS, DEMO_END_DATE, DEMO_SEED, DEMO_TIMEZONE, DEMO_USER_ID, generateDemoSessions } from '../synth/demo.ts'
import { parseContextBundle } from './context-bundle.ts'

/** The id shape produced by makeSessionId in src/synth/rand.ts (as in scripts/check-fixtures.ts). */
export const SYNTHETIC_SESSION_ID = /^SE-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
/** The only context sources the synthetic context generator emits. */
export const DEMO_CONTEXT_SOURCES: ReadonlySet<string> = new Set([DEMO_WEATHER_SOURCE, DEMO_WEARABLE_SOURCE])

export interface ServeDemoPayload {
  /** derived.json, byte for byte what the "demo" command writes with its defaults */
  derivedJson: string
  context: ContextBundle | null
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** Build the demo payload from the fixed-seed generators. Deterministic; reads no file. */
export function buildServeDemoPayload(): ServeDemoPayload {
  const sessions = generateDemoSessions({ seed: DEMO_SEED, days: DEMO_DAYS })
  const settings: Settings = { ...DEFAULT_SETTINGS, timezone: DEMO_TIMEZONE }
  const derived = derive(sessions, settings, { generatedAt: `${DEMO_END_DATE}T23:59:59Z`, demo: true })
  const context = parseContextBundle(
    generateDemoContext({ seed: DEMO_SEED, days: DEMO_DAYS, endDate: DEMO_END_DATE, timezone: DEMO_TIMEZONE }),
  )
  return { derivedJson: JSON.stringify(derived), context }
}

/**
 * Why a derived dataset is not the synthetic demo; empty when it is. Never quotes the
 * content (a refused file may be personal).
 */
export function demoDatasetProblems(derived: unknown): string[] {
  if (!isRecord(derived)) return ['it is not a JSON object']
  const out: string[] = []
  if (derived['demo'] !== true) out.push('it does not declare demo: true')
  const sessions = derived['sessions']
  if (!Array.isArray(sessions)) return [...out, 'it has no sessions list']
  let badIds = 0
  let badUsers = 0
  for (const s of sessions) {
    const id = isRecord(s) ? s['id'] : undefined
    if (typeof id !== 'string' || !SYNTHETIC_SESSION_ID.test(id)) badIds++
    if (isRecord(s) && Object.hasOwn(s, 'userId') && s['userId'] !== DEMO_USER_ID) badUsers++
  }
  if (badIds > 0) out.push(`${badIds} sessions do not have a synthetic id`)
  if (badUsers > 0) out.push(`${badUsers} sessions carry a user id other than the synthetic one`)
  return out
}

/** Why a context bundle is not the synthetic demo context; empty when it is (null is fine). */
export function demoContextProblems(bundle: ContextBundle | null): string[] {
  if (bundle === null) return []
  const bad = bundle.files.filter((f) => !DEMO_CONTEXT_SOURCES.has(f.source)).length
  return bad > 0 ? [`${bad} context files come from a source other than the synthetic generator`] : []
}
