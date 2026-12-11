/**
 * Builds the small development sample (30 days, demo: true) that the dashboard's
 * dev server falls back to when fixtures/demo/derived.json is missing.
 *
 *   From this directory, run node make-sample.ts to regenerate derived.sample.json.
 *
 * The sample is produced by the production pipeline, not by a second implementation of
 * the metric arithmetic: the seeded synthetic session generator (src/synth) feeds the real
 * derive stage (src/derive). Every rule derive enforces (loose stool has no modeled length
 * or extrusion speed, modeled values carry bands, missing values carry reasons) therefore
 * holds for the sample by construction. A hand-written stand-in did not: it once shipped
 * a length and a speed for Bristol 6 stools.
 *
 * Deterministic: a fixed seed, fixed dates and a fixed generation time; no clock.
 */
import { writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import type { DerivedDataset } from '../../contracts/derived.ts'
import { DEFAULT_SETTINGS } from '../../contracts/settings.ts'
import type { Settings } from '../../contracts/settings.ts'
import { derive } from '../../derive/index.ts'
import { generateSessions } from '../../synth/index.ts'

/** Seed, span and zone of the sample. Changing any of them changes every value in it. */
export const SAMPLE_SEED = 20261209
export const SAMPLE_DAYS = 30
export const SAMPLE_END_DATE = '2026-11-30'
export const SAMPLE_TIMEZONE = 'America/New_York'
export const SAMPLE_GENERATED_AT = `${SAMPLE_END_DATE}T23:59:59Z`

export function sampleSettings(): Settings {
  return { ...DEFAULT_SETTINGS, timezone: SAMPLE_TIMEZONE }
}

/** The development sample: synthetic sessions run through production derive. */
export function makeSampleDataset(): DerivedDataset {
  const sessions = generateSessions({ seed: SAMPLE_SEED, days: SAMPLE_DAYS, endDate: SAMPLE_END_DATE, timezone: SAMPLE_TIMEZONE })
  return derive(sessions, sampleSettings(), { generatedAt: SAMPLE_GENERATED_AT, demo: true })
}

if (import.meta.main) {
  const out = fileURLToPath(new URL('./derived.sample.json', import.meta.url))
  const json = JSON.stringify(makeSampleDataset())
  writeFileSync(out, `${json}\n`)
  process.stdout.write(`wrote ${out} (${json.length} bytes)\n`)
}
