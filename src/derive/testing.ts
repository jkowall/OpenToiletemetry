/**
 * Synthetic fixtures for the derive tests. Not part of the public entry point.
 * Everything here is invented data; ids are obviously fake.
 */
import { DEFAULT_SETTINGS, type Settings } from '../contracts/settings.ts'
import type { ThroneMetric, ThroneSession } from '../contracts/throne.ts'

export const UTC_SETTINGS: Settings = { ...DEFAULT_SETTINGS, timezone: 'UTC' }

export function metric(series: string, value: string, timestamp = '2026-12-01T10:00:00Z'): ThroneMetric {
  return { series, timestamp, value }
}

/** A minimal valid raw session; override anything. */
export function rawSession(over: Partial<ThroneSession> = {}): ThroneSession {
  const start = over.startTime ?? '2026-12-01T10:00:00Z'
  const startMs = Date.parse(start)
  return {
    id: 'sess-test-1',
    userId: 'user-test',
    startTime: start,
    endTime: Number.isFinite(startMs) ? new Date(startMs + 120_000).toISOString() : start,
    created: start,
    updated: start,
    status: 'COMPLETE',
    type: 'THRONE_DEVICE',
    hasStool: false,
    hasUrination: false,
    metrics: [],
    ...over,
  }
}

/** Seeded PRNG (mulberry32), so generated data is reproducible. */
export function rng(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** A realistic-looking mixed history: `count` sessions spread over time. */
export function generateSessions(count: number, seed = 1, startIso = '2025-01-01T06:00:00Z'): ThroneSession[] {
  const r = rng(seed)
  const out: ThroneSession[] = []
  let t = Date.parse(startIso)
  const bss = ['1', '2', '3', '4', '4', '4', '5', '6', '7']
  const sizes = ['small', 'medium', 'large', 'M', 'bogus']
  const buoy = ['sinking', 'floating', 'mixed', 'sink']
  for (let k = 0; k < count; k++) {
    // average about 6 sessions a day, with an occasional multi-day gap
    t += Math.floor((r() < 0.003 ? 3 * 86_400_000 : 0) + r() * 8 * 3_600_000)
    const startTime = new Date(t).toISOString()
    const durMs = 30_000 + Math.floor(r() * 600_000)
    const stool = r() < 0.2
    const ts = (offset: number): string => new Date(t + offset).toISOString()
    const metrics: ThroneMetric[] = []
    const voids = stool ? (r() < 0.5 ? 1 : 0) : r() < 0.1 ? 2 : 1
    for (let v = 0; v < voids; v++) {
      const vol = 80 + r() * 420
      const qmax = Math.pow(0.18 * Math.sqrt(vol) + 1.6 + (r() - 0.5) * 0.4, 2)
      const qavg = qmax * (0.4 + r() * 0.3)
      metrics.push(metric('urine.volume', vol.toFixed(1), ts(v * 30_000)))
      if (r() < 0.8) {
        metrics.push(metric('urine.flow.avg', qavg.toFixed(2), ts(v * 30_000)))
        metrics.push(metric('urine.flow.max', qmax.toFixed(2), ts(v * 30_000)))
      }
      metrics.push(metric('active-time.pee', String(Math.round((vol / qavg + r() * 5) * 1e6)), ts(v * 30_000)))
      metrics.push(metric('urine.osmolality.max-estimate', String(Math.round(200 + r() * 800)), ts(v * 30_000)))
      metrics.push(metric('urine.color.avg', r() < 0.5 ? '#e8d87a' : '#F5E', ts(v * 30_000)))
    }
    if (stool) {
      metrics.push(metric('bss', bss[Math.floor(r() * bss.length)] as string, ts(5_000)))
      metrics.push(metric('poo.volume', sizes[Math.floor(r() * sizes.length)] as string, ts(5_000)))
      metrics.push(metric('poo.diameter', sizes[Math.floor(r() * sizes.length)] as string, ts(5_000)))
      metrics.push(metric('poo.buoyancy', buoy[Math.floor(r() * buoy.length)] as string, ts(5_000)))
      metrics.push(metric('active-time.poo', String(Math.round(r() * 120e6)), ts(5_000)))
      metrics.push(metric('bathroom-habits.total-number-tp-wads', String(Math.floor(r() * 6)), ts(5_000)))
    }
    if (r() < 0.05) metrics.push(metric('urine.flow.avg', '', ts(0)))
    if (r() < 0.05) metrics.push(metric('mystery.series', 'NaN', 'not a time'))
    const created = startTime
    const updated = r() < 0.02 ? new Date(t + 5 * 3_600_000).toISOString() : startTime
    out.push(
      rawSession({
        id: `sess-gen-${String(k).padStart(6, '0')}`,
        startTime,
        endTime: new Date(t + durMs).toISOString(),
        created,
        updated,
        hasStool: stool,
        hasUrination: voids > 0,
        scores: stool
          ? { gutHealthScore: Math.round(r() * 100), bathroomHabitsScore: 1 + Math.floor(r() * 4) }
          : { hydrationScore: Math.round(r() * 100) },
        bathroomHabits: stool
          ? {
              totalSessionTimeS: durMs / 1000,
              timeToFirstEvacuationS: Math.round(r() * 300),
              numberOfEvacuations: String(1 + Math.floor(r() * 4)),
              activeEvacuationTimeS: Math.round(r() * 200),
              wrapUpTimeS: Math.round(r() * 120),
            }
          : {},
        metrics,
      }),
    )
    t += durMs
  }
  return out
}

/** Every number anywhere in a value, with its path. */
export function collectNumbers(value: unknown, path = '$', out: Array<[string, number]> = []): Array<[string, number]> {
  if (typeof value === 'number') out.push([path, value])
  else if (Array.isArray(value)) value.forEach((v, k) => collectNumbers(v, `${path}[${k}]`, out))
  else if (typeof value === 'object' && value !== null) {
    for (const [k, v] of Object.entries(value)) collectNumbers(v, `${path}.${k}`, out)
  }
  return out
}
