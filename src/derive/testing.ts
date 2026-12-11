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

/**
 * A HOSTILE mixed history: `count` sessions spread over time, with the older synthetic shape
 * and deliberately bad values (non-canonical size and buoyancy tokens, a 3-digit colour, an
 * empty flow value, an unknown series with an unparsable timestamp, volume and flow on
 * visits with stool, one colour row a void). For robustness and fuzz tests only; the API
 * shape the real account produces is generateSessions below.
 */
export function generateHostileSessions(count: number, seed = 1, startIso = '2025-01-01T06:00:00Z'): ThroneSession[] {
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

/** The habits object with every field null (F7). */
function nullHabits(): NonNullable<ThroneSession['bathroomHabits']> {
  return {
    activeEvacuationTimeS: null,
    numberOfEvacuations: null,
    score: null,
    timeToFirstEvacuationS: null,
    totalSessionTimeS: null,
    totalTpWads: null,
    wrapUpTimeS: null,
  }
}

/**
 * A mixed history in the API shape the real account produces (the probe findings that
 * src/derive/real-shape.ts documents): `count` sessions spread over time, about 6 a day with
 * an occasional multi-day gap.
 *  - about 13% device visits with neither activity, 2% stool-only, 12% combined (stool and
 *    urination), the rest pee-only;
 *  - every non-colour row at startTime, and the three active-time rows on every visit, '0'
 *    for an activity that did not happen (F4, F5);
 *  - volume and flow only on pee-only visits, flow on about 95% of them and the peak missing
 *    on about 18% of those (F1, F2);
 *  - a short within-void colour series strictly inside the visit (F3);
 *  - bathroomHabits all null on about 29% of stool visits and on every visit without stool,
 *    counts as strings, empty user-input arrays now and then (F6, F7, F12);
 *  - timestamps with 0, 3 or 6 fractional digits.
 * Every value is valid; generateHostileSessions keeps the bad ones.
 */
export function generateSessions(count: number, seed = 1, startIso = '2025-01-01T06:00:00Z'): ThroneSession[] {
  const r = rng(seed)
  const out: ThroneSession[] = []
  let t = Date.parse(startIso)
  const bss = [1, 2, 3, 4, 4, 4, 5, 6, 7]
  const sizes = ['small', 'medium', 'large']
  const buoy = ['sinking', 'floating', 'mixed']
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(r() * xs.length)] as T
  for (let k = 0; k < count; k++) {
    // average about 6 sessions a day, with an occasional multi-day gap
    t += Math.floor((r() < 0.003 ? 3 * 86_400_000 : 0) + r() * 8 * 3_600_000)
    // 0, 3 or 6 fractional digits; endTime keeps the same fraction
    const digits = k % 3 === 2 ? 0 : k % 3 === 1 ? 6 : 3
    if (digits === 0) t = Math.floor(t / 1000) * 1000
    const iso = (ms: number, d: number = digits): string => {
      const base = new Date(ms).toISOString()
      return d === 0 ? `${base.slice(0, 19)}Z` : d === 3 ? base : `${base.slice(0, 23)}417Z`
    }
    // whole seconds, so endTime keeps the start's fraction
    const durMs = 30_000 + Math.floor(r() * 600) * 1000
    const startTime = iso(t)
    const roll = r()
    const kind = roll < 0.13 ? 'neither' : roll < 0.15 ? 'stool' : roll < 0.27 ? 'combined' : 'pee'
    const urine = kind === 'pee' || kind === 'combined'
    const stool = kind === 'stool' || kind === 'combined'
    const metrics: ThroneMetric[] = []
    const at = (series: string, value: string): void => {
      metrics.push(metric(series, value, startTime))
    }
    let peeS = 0
    let pooS = 0
    const scores: NonNullable<ThroneSession['scores']> = {}
    if (urine) {
      const vol = 80 + r() * 420
      const qmax = Math.pow(0.18 * Math.sqrt(vol) + 1.6 + (r() - 0.5) * 0.4, 2)
      const qavg = qmax * (0.5 + r() * 0.2)
      peeS = vol / qavg / 0.91
      if (kind === 'pee') {
        at('urine.volume', vol.toFixed(1))
        if (r() < 0.95) {
          at('urine.flow.avg', qavg.toFixed(2))
          if (r() < 0.82) at('urine.flow.max', qmax.toFixed(2))
        }
      }
      at('urine.osmolality.max-estimate', String(Math.round(200 + r() * 800)))
      const hydration = Math.round(30 + r() * 60)
      at('hydration', `${hydration}.0`)
      scores.hydrationScore = hydration
      // a short colour series strictly inside the visit
      const n = 8 + Math.floor(r() * 16)
      for (let j = 0; j < n; j++) {
        const ms = t + 1 + Math.floor(((j + 1) * Math.min(durMs, Math.max(2_000, peeS * 1000))) / (n + 1))
        metrics.push(metric('urine.color.avg', r() < 0.5 ? '#e8d87a' : '#dcc35a', iso(ms, j % 2 === 0 ? 3 : 6)))
      }
    }
    let habits = nullHabits()
    if (stool) {
      const b = pick(bss)
      at('bss', String(b))
      at('poo.volume', pick(sizes))
      at('poo.diameter', pick(sizes))
      at('poo.buoyancy', pick(buoy))
      pooS = 15 + Math.floor(r() * 120)
      scores.bristolStoolScale = b
      scores.gutHealthScore = Math.round(r() * 100)
      if (r() >= 0.29) {
        const wads = Math.floor(r() * 6)
        const ttf = Math.round(r() * 300)
        at('poo.time-to-first-evacuation', String(r() < 0.2 ? ttf : Math.round(ttf * 0.6)))
        at('bathroom-habits.total-number-tp-wads', String(wads))
        habits = {
          totalSessionTimeS: durMs / 1000,
          timeToFirstEvacuationS: ttf,
          numberOfEvacuations: String(r() < 0.27 ? 1 : 2 + Math.floor(r() * 4)),
          activeEvacuationTimeS: pooS,
          wrapUpTimeS: Math.round(r() * 120),
          totalTpWads: String(wads),
          score: 1 + Math.floor(r() * 4),
        }
        scores.bathroomHabitsScore = habits.score as number
      }
      if (r() < 0.1) {
        at('user-input.stool-features', '[]')
        at('user-input.symptoms', '[]')
      }
    }
    at('active-time.pee', String(Math.round(peeS * 1e6)))
    at('active-time.poo', String(Math.round(pooS * 1e6)))
    at('active-time.total', String(Math.round((peeS + pooS) * 1e6)))
    const created = iso(t + durMs + 2_000, 6)
    const updated = r() < 0.02 ? iso(t + 5 * 3_600_000, 6) : iso(t + durMs + 60_000, 6)
    out.push(
      rawSession({
        id: `sess-gen-${String(k).padStart(6, '0')}`,
        startTime,
        endTime: iso(t + durMs),
        created,
        updated,
        hasStool: stool,
        hasUrination: urine,
        scores,
        bathroomHabits: habits,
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
