/**
 * The parameters and the serialisation of the committed demo dataset (fixtures/demo).
 * The CLI "demo" command, src/synth/cli.ts and the fixture-match test all use these, so
 * the test checks exactly what the command writes.
 */
import type { ThroneSession } from '../contracts/throne.ts'
import { generateSessions } from './generate.ts'

export const DEMO_SEED = 20261209
export const DEMO_DAYS = 180
export const DEMO_END_DATE = '2026-12-08'
export const DEMO_TIMEZONE = 'America/New_York'
/** The user id of every synthetic session (and of the mock server's /me). */
export const DEMO_USER_ID = 'demo-user'

export interface DemoSessionOptions {
  seed?: number
  days?: number
}

/** The synthetic sessions "demo" writes, for a seed and a number of days. */
export function generateDemoSessions(opts: DemoSessionOptions = {}): ThroneSession[] {
  return generateSessions({
    seed: opts.seed ?? DEMO_SEED,
    days: opts.days ?? DEMO_DAYS,
    endDate: DEMO_END_DATE,
    timezone: DEMO_TIMEZONE,
  })
}

/** sessions.json as written to disk: one-space indent and a trailing newline. */
export function serializeSessions(sessions: ThroneSession[]): string {
  return JSON.stringify(sessions, null, 1) + '\n'
}
