/**
 * Effective settings for computation. Valid settings pass through unchanged; an invalid
 * timezone, sleep window, body mass or drop height falls back to DEFAULT_SETTINGS so
 * derive never throws and dataset.settings never carries NaN, Infinity, zero or a
 * negative size. bodyMassKg and dropHeightCm must be finite and > 0 (the same predicate
 * src/sync/config.ts applies to settings loaded from disk).
 */
import { DEFAULT_SETTINGS, type Settings } from '../contracts/settings.ts'
import { isRecord } from './parse.ts'
import { isValidTimeZone, parseClock } from './time.ts'

export interface EffectiveSettings extends Settings {
  sleepStartMin: number
  sleepEndMin: number
}

function isPositiveFinite(x: unknown): x is number {
  return typeof x === 'number' && Number.isFinite(x) && x > 0
}

export function effectiveSettings(raw: Settings): EffectiveSettings {
  const s: Partial<Settings> = isRecord(raw) ? raw : {}
  const timezone = isValidTimeZone(s.timezone) ? s.timezone : DEFAULT_SETTINGS.timezone
  const sw = isRecord(s.sleepWindow) ? s.sleepWindow : undefined
  const startMin = parseClock(sw?.start)
  const endMin = parseClock(sw?.end)
  const windowValid = sw !== undefined && startMin !== null && endMin !== null
  const sleepWindow = windowValid
    ? { start: sw.start, end: sw.end }
    : { ...DEFAULT_SETTINGS.sleepWindow }
  const excluded = Array.isArray(s.excludedSessionIds)
    ? s.excludedSessionIds.filter((x): x is string => typeof x === 'string')
    : []
  const out: EffectiveSettings = {
    timezone,
    bodyMassKg: isPositiveFinite(s.bodyMassKg) ? s.bodyMassKg : DEFAULT_SETTINGS.bodyMassKg,
    posture:
      s.posture === 'auto' || s.posture === 'standing' || s.posture === 'seated'
        ? s.posture
        : DEFAULT_SETTINGS.posture,
    dropHeightCm: isPositiveFinite(s.dropHeightCm) ? s.dropHeightCm : DEFAULT_SETTINGS.dropHeightCm,
    sleepWindow,
    skin: typeof s.skin === 'string' ? s.skin : DEFAULT_SETTINGS.skin,
    excludedSessionIds: excluded,
    sleepStartMin: parseClock(sleepWindow.start) ?? 0,
    sleepEndMin: parseClock(sleepWindow.end) ?? 0,
  }
  if (typeof s.otlpEndpoint === 'string') out.otlpEndpoint = s.otlpEndpoint
  return out
}
