/**
 * Whole-output invariants of derive() over the demo fixture (fixtures/demo/sessions.json):
 * finite numbers only, every null carries a reason, values sit inside their bands, no
 * modeled metric is trended, daily aggregates are never measured, unknown durations and
 * volumes propagate to their totals, and the output does not depend on the process time
 * zone or on input order.
 *
 * The "golden numbers" block at the end recomputes selected values BY HAND from the raw
 * fixture, with plain arithmetic and literal constants written in the test (it does not
 * import the engine's parsers, statistics or model constants), so the engine cannot drift
 * without a test noticing. The cases are the ones the external math audit recomputed.
 */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import type { DerivedDataset, MetricDef, MetricValue } from '../contracts/derived.ts'
import { DEFAULT_SETTINGS, type Settings } from '../contracts/settings.ts'
import { M } from '../contracts/metric-ids.ts'
import type { ThroneSession } from '../contracts/throne.ts'
import { awakeInterval } from './days.ts'
import { baselineSeriesInfo, derive, effectiveKind, trendValueOf } from './index.ts'
import { OBSERVED_GAP } from './metrics/day.ts'
import { isStoolSession } from './metrics/types.ts'
import { effectiveSettings } from './settings.ts'
import { collectNumbers, generateSessions, rng } from './testing.ts'
import { addDays } from './time.ts'

const FIXTURE = fileURLToPath(new URL('../../fixtures/demo/sessions.json', import.meta.url))
const ENTRY = fileURLToPath(new URL('./index.ts', import.meta.url))
const SETTINGS: Settings = { ...DEFAULT_SETTINGS, timezone: 'America/New_York' }
const OPTS = { generatedAt: '2026-12-08T23:59:59Z', demo: true }

const raw = JSON.parse(readFileSync(FIXTURE, 'utf8')) as ThroneSession[]
const ds = derive(raw, SETTINGS, OPTS)
const json = JSON.stringify(ds)
const sha = (s: string): string => createHash('sha256').update(s).digest('hex')

/**
 * The exact sum of `values`, rounded once, by a route that shares no code with the engine:
 * every value here is a multiple of 2^-62 (anything from 2^-10 up is), so value * 2^62 is
 * an exact integer, BigInt adds the integers exactly, and Number(bigint) rounds the total
 * to the nearest double (ties to even, per ECMAScript). Dividing by 2^62 is exact.
 */
function exactSumOf(values: readonly number[]): number {
  let total = 0n
  for (const v of values) {
    const scaled = v * 2 ** 62
    if (!Number.isInteger(scaled)) throw new Error(`${v} is not a multiple of 2^-62`)
    total += BigInt(scaled)
  }
  return Number(total) / 2 ** 62
}

/** Every "k of n <what>" subtotal text of the lifetime totals, parsed. */
function subtotals(d: DerivedDataset): Array<{ id: string; k: number; n: number; what: string; src: string }> {
  const out: Array<{ id: string; k: number; n: number; what: string; src: string }> = []
  for (const [id, mv] of Object.entries(d.lifetime)) {
    if (mv.src === undefined) continue
    const m = /^(\d+) of (\d+) (voids have a volume|stool sessions have a toilet paper count|stool sessions have a modeled stool length)(?:; the total also includes (\d+) visits? without stool)?$/.exec(mv.src)
    // a lifetime src is always one of the three documented subtotal texts
    if (m === null) throw new Error(`${id}: unexpected src "${mv.src}"`)
    out.push({ id, k: Number(m[1]), n: Number(m[2]), what: m[3] as string, src: mv.src })
  }
  return out
}

/**
 * The subtotal invariant: every "k of n" names ONE population, counts each member once,
 * and k never exceeds n. n is recounted here from the sessions: the voids, or the stool
 * sessions under the single stool-presence rule.
 */
function expectSubtotalsConsistent(d: DerivedDataset, label: string): number {
  const voids = d.sessions.flatMap((x) => x.voids)
  const stools = d.sessions.filter(isStoolSession)
  const expected: Record<string, { k: number; n: number }> = {
    'voids have a volume': { k: voids.filter((v) => v.volumeMl !== null).length, n: voids.length },
    'stool sessions have a toilet paper count': {
      k: stools.filter((x) => typeof x.metrics[M.stoolTpWads]!.v === 'number').length,
      n: stools.length,
    },
    'stool sessions have a modeled stool length': {
      k: stools.filter((x) => typeof x.metrics[M.stoolLength]!.v === 'number').length,
      n: stools.length,
    },
  }
  const found = subtotals(d)
  for (const s of found) {
    expect(s.k, `${label} ${s.id}: ${s.src}`).toBeLessThanOrEqual(s.n)
    expect(s.k, `${label} ${s.id}: ${s.src}`).toBeLessThan(s.n) // a complete total carries no subtotal text
    expect({ k: s.k, n: s.n }, `${label} ${s.id}: ${s.src}`).toEqual(expected[s.what])
  }
  // and the other way round: an incomplete population always carries its text
  const ids: Record<string, string> = {
    'voids have a volume': M.lifetimeUrineVolume,
    'stool sessions have a toilet paper count': M.lifetimeTpWads,
    'stool sessions have a modeled stool length': M.lifetimeStoolLength,
  }
  for (const [what, e] of Object.entries(expected)) {
    const mv = d.lifetime[ids[what] as string]!
    if (mv.v !== null && e.k < e.n) expect(mv.src, `${label} ${what}`).toMatch(new RegExp(`^${e.k} of ${e.n} ${what}`))
    if (e.k === e.n) expect(mv.src, `${label} ${what}`).toBeUndefined()
  }
  expect(d.lifetime[M.lifetimeStoolCount]!.v, label).toBe(stools.length)
  expect(d.lifetime[M.lifetimeVoidCount]!.v, label).toBe(voids.length)
  return found.length
}

/** Every MetricValue in the dataset with its path and definition. */
function allValues(d: DerivedDataset): Array<{ path: string; mv: MetricValue; def: MetricDef | undefined }> {
  const defs = new Map(d.registry.map((x) => [x.id, x]))
  const out: Array<{ path: string; mv: MetricValue; def: MetricDef | undefined }> = []
  const add = (prefix: string, rec: Record<string, MetricValue>): void => {
    for (const id of Object.keys(rec)) out.push({ path: `${prefix}.${id}`, mv: rec[id] as MetricValue, def: defs.get(id) })
  }
  for (const s of d.sessions) {
    add(`session ${s.id}`, s.metrics)
    for (const v of s.voids) add(`void ${v.key}`, v.metrics)
  }
  for (const day of d.days) add(`day ${day.day}`, day.metrics)
  add('lifetime', d.lifetime)
  if (d.qmaxFit) out.push({ path: 'qmaxFit.qmaxAt300', mv: d.qmaxFit.qmaxAt300, def: undefined })
  return out
}

describe('derive over fixtures/demo/sessions.json', () => {
  it('produces a non-trivial dataset', () => {
    expect(ds.sessions.length).toBeGreaterThan(1000)
    expect(ds.days.length).toBe(180)
  })

  it('contains no NaN or Infinity anywhere and survives a JSON round trip unchanged', () => {
    for (const [path, n] of collectNumbers(ds)) expect(Number.isFinite(n), path).toBe(true)
    expect(JSON.parse(json)).toEqual(ds)
  })

  it('every MetricValue has a v, every null carries a reason, bands are paired and ordered', () => {
    const values = allValues(ds)
    expect(values.length).toBeGreaterThan(10_000)
    for (const { path, mv } of values) {
      expect('v' in mv, path).toBe(true)
      if (mv.v === null) {
        expect(typeof mv.reason === 'string' && mv.reason.length > 0, `${path} null without reason`).toBe(true)
      } else {
        expect(typeof mv.v === 'number' || typeof mv.v === 'string', path).toBe(true)
      }
      expect(mv.lo === undefined, `${path} unpaired band`).toBe(mv.hi === undefined)
      if (mv.lo !== undefined && mv.hi !== undefined) {
        expect(mv.lo <= mv.hi, `${path} lo > hi`).toBe(true)
        if (typeof mv.v === 'number') {
          expect(mv.lo <= mv.v && mv.v <= mv.hi, `${path}: ${mv.lo} <= ${mv.v} <= ${mv.hi}`).toBe(true)
        }
      }
    }
  })

  it('no modeled metric is trendable or trended', () => {
    const defs = new Map(ds.registry.map((d) => [d.id, d]))
    for (const d of ds.registry) {
      if (d.kind === 'modeled') expect(d.trendable, d.id).toBe(false)
    }
    for (const id of Object.keys(ds.baselines)) {
      const d = defs.get(id)
      expect(d, id).toBeDefined()
      expect(d!.trendable, id).toBe(true)
      expect(d!.kind, id).not.toBe('modeled')
      expect(ds.baselines[id], id).toHaveLength(ds.days.length)
    }
    // a value that overrides its kind to modeled must not belong to a trended metric
    for (const { path, mv, def } of allValues(ds)) {
      if (mv.kind === 'modeled' && def !== undefined) expect(def.trendable, path).toBe(false)
    }
  })

  it('NUM-05: every baseline value comes from values whose effective kind is not modeled', () => {
    const defs = new Map(ds.registry.map((d) => [d.id, d]))
    // per value: the effective kind decides, and a modeled value contributes nothing
    let modeled = 0
    for (const { path, mv, def } of allValues(ds)) {
      if (def === undefined) continue
      if (effectiveKind(def, mv) === 'modeled') {
        modeled++
        expect(trendValueOf(def, mv), path).toBeNull()
        expect(def.trendable, path).toBe(false)
      } else if (typeof mv.v === 'number') {
        expect(trendValueOf(def, mv), path).toBe(mv.v)
      }
    }
    expect(modeled).toBeGreaterThan(1000)
    // the day-scope series are the day values themselves, filtered by that rule
    for (const [id, points] of Object.entries(ds.baselines)) {
      const def = defs.get(id)!
      if (def.scope !== 'day') continue
      points.forEach((p, k) => expect(p.value, `${id} ${p.day}`).toBe(trendValueOf(def, ds.days[k]!.metrics[id])))
    }
    // a copy of the dataset in which one trended day value is overridden to modeled loses
    // exactly that point (the engine never produces such a value today; a later
    // production path must not leak it into a trend)
    const k = ds.days.findIndex((d) => typeof d.metrics[M.daySessionCount]!.v === 'number')
    const def = defs.get(M.daySessionCount)!
    const overridden: MetricValue = { ...ds.days[k]!.metrics[M.daySessionCount]!, kind: 'modeled', lo: 0, hi: 99 }
    expect(trendValueOf(def, overridden)).toBeNull()
    expect(trendValueOf(def, ds.days[k]!.metrics[M.daySessionCount])).toBe(ds.days[k]!.sessionCount)
  })

  it('g3r-012: every subtotal text counts one population, each member once, with k below n', () => {
    expect(expectSubtotalsConsistent(ds, 'demo')).toBe(3)
    // fuzzed histories: counts on visits without stool, stools without counts, voids without volumes
    let texts = 0
    let crossPopulation = 0
    for (const seed of [1, 2, 3, 4, 5, 6]) {
      const r = rng(100 + seed)
      const fuzzed = generateSessions(400, seed, '2026-06-01T06:00:00Z').map((sess): ThroneSession => {
        const metrics = (sess.metrics ?? []).filter((m) => {
          if (m.series === 'bathroom-habits.total-number-tp-wads') return r() < 0.7
          if (m.series === 'urine.volume') return r() < 0.9
          if (m.series === 'poo.volume' || m.series === 'poo.diameter') return r() < 0.8
          return true
        })
        // a paper count on a visit without stool: it adds to the sum, not to the stool sessions
        if (!sess.hasStool && r() < 0.2) return { ...sess, metrics, bathroomHabits: { totalTpWads: String(1 + Math.floor(r() * 4)) } }
        // a stool known only from the flag, with nothing else
        if (sess.hasStool && r() < 0.1) return { ...sess, metrics: metrics.filter((m) => !m.series.startsWith('poo.') && m.series !== 'bss') }
        return { ...sess, metrics }
      })
      const out = derive(fuzzed, SETTINGS, OPTS)
      texts += expectSubtotalsConsistent(out, `seed ${seed}`)
      const wads = out.lifetime[M.lifetimeTpWads]!
      const others = out.sessions.filter((x) => !isStoolSession(x) && typeof x.metrics[M.stoolTpWads]!.v === 'number')
      if (others.length > 0 && wads.src !== undefined) {
        crossPopulation++
        expect(wads.src, `seed ${seed}`).toMatch(new RegExp(`; the total also includes ${others.length} visits? without stool$`))
      }
      // the sum itself is every recorded count, whichever visit carries it
      const sum = out.sessions.reduce((a, x) => a + ((x.metrics[M.stoolTpWads]!.v as number | null) ?? 0), 0)
      expect(wads.v, `seed ${seed}`).toBe(sum)
    }
    expect(texts).toBeGreaterThanOrEqual(12)
    expect(crossPopulation).toBeGreaterThan(0)
  })

  it('g3r-015: the night flag of every session is exactly "outside every awake interval"', () => {
    const eff = effectiveSettings(SETTINGS)
    const awakeByDay = new Map<string, { start: number; end: number }>()
    const awakeOf = (day: string): { start: number; end: number } => {
      let iv = awakeByDay.get(day)
      if (iv === undefined) awakeByDay.set(day, (iv = awakeInterval(day, eff)))
      return iv
    }
    let nights = 0
    for (const sess of ds.sessions) {
      const t = Date.parse(sess.start)
      const awake = [addDays(sess.localDay, -1), sess.localDay, addDays(sess.localDay, 1)].some((d) => {
        const iv = awakeOf(d)
        return t >= iv.start && t < iv.end
      })
      expect(sess.night, sess.id).toBe(!awake)
      if (sess.night) nights++
    }
    expect(nights).toBeGreaterThan(10)
    // so a covered day never counts a void inside its awake interval as a night void
    for (const day of ds.days) {
      const count = day.metrics[M.dayNightVoidCount]!.v
      if (count === null) continue
      const own = ds.sessions.filter((x) => x.localDay === day.day)
      expect(count, day.day).toBe(own.filter((x) => x.night).reduce((a, x) => a + x.voids.length, 0))
    }
  })

  it('g3r-002: a dwell ratio built from the pee rows exists only when every void has an active time', () => {
    let fromRows = 0
    const check = (d: DerivedDataset, label: string): void => {
      for (const sess of d.sessions) {
        const mv = sess.metrics[M.dwellRatio]!
        if (mv.v === null || mv.src !== 'active-time.pee+active-time.poo') continue
        fromRows++
        for (const v of sess.voids) expect(v.activeS, `${label} ${v.key}`).not.toBeNull()
        if (isStoolSession(sess)) expect(sess.stool?.activeS, `${label} ${sess.id}`).not.toBeNull()
      }
    }
    check(ds, 'demo')
    // the demo carries active-time.total; without it the pee rows decide
    const withoutTotal = raw.map((r) => ({ ...r, metrics: (r.metrics ?? []).filter((m) => m.series !== 'active-time.total') }))
    const out = derive(withoutTotal, SETTINGS, OPTS)
    check(out, 'demo without active-time.total')
    expect(fromRows).toBeGreaterThan(500)
    // the 35 demo visits with two volume rows and one active-time.pee row have no ratio
    const multi = out.sessions.filter((x) => x.voids.length > 1)
    expect(multi.length).toBeGreaterThan(20)
    for (const sess of multi) {
      expect(sess.rawSeries['active-time.pee'], sess.id).toHaveLength(1)
      expect(sess.metrics[M.dwellRatio]!.v, sess.id).toBeNull()
      expect(sess.metrics[M.dwellRatio]!.reason, sess.id).toMatch(/1 active-time\.pee rows for \d voids/)
    }
  })

  it('is identical under input shuffling', () => {
    for (const seed of [1, 2, 3]) {
      const r = rng(seed)
      const shuffled = [...raw]
      for (let k = shuffled.length - 1; k > 0; k--) {
        const j = Math.floor(r() * (k + 1))
        ;[shuffled[k], shuffled[j]] = [shuffled[j] as ThroneSession, shuffled[k] as ThroneSession]
      }
      expect(sha(JSON.stringify(derive(shuffled, SETTINGS, OPTS))), `seed ${seed}`).toBe(sha(json))
    }
  })

  it('is identical under TZ=UTC and TZ=Asia/Kolkata (child processes)', () => {
    const script = [
      `import { readFileSync } from 'node:fs'`,
      `import { createHash } from 'node:crypto'`,
      `const { derive } = await import(process.env.OTM_TEST_ENTRY)`,
      `const raw = JSON.parse(readFileSync(process.env.OTM_TEST_FIXTURE, 'utf8'))`,
      `const settings = JSON.parse(process.env.OTM_TEST_SETTINGS)`,
      `const opts = JSON.parse(process.env.OTM_TEST_OPTS)`,
      `const out = JSON.stringify(derive(raw, settings, opts))`,
      `process.stdout.write(createHash('sha256').update(out).digest('hex'))`,
    ].join('\n')
    const run = (tz: string): string =>
      execFileSync(process.execPath, ['--input-type=module', '-e', script], {
        env: {
          ...process.env,
          TZ: tz,
          LANG: tz === 'UTC' ? 'C' : 'hi_IN.UTF-8',
          OTM_TEST_ENTRY: ENTRY,
          OTM_TEST_FIXTURE: FIXTURE,
          OTM_TEST_SETTINGS: JSON.stringify(SETTINGS),
          OTM_TEST_OPTS: JSON.stringify(OPTS),
        },
        encoding: 'utf8',
        timeout: 60_000,
      }).trim()
    const utc = run('UTC')
    const ist = run('Asia/Kolkata')
    expect(utc).toMatch(/^[0-9a-f]{64}$/)
    expect(ist).toBe(utc)
    expect(utc).toBe(sha(json))
  }, 120_000)

  it('no daily aggregate of a void- or session-scope metric is presented as measured', () => {
    const defs = new Map(ds.registry.map((d) => [d.id, d]))
    let scoped = 0
    for (const id of Object.keys(ds.baselines)) {
      const d = defs.get(id)!
      const info = baselineSeriesInfo(d)
      if (d.scope === 'void' || d.scope === 'session') {
        scoped++
        // the marker: the series is a derived daily median, and the registry text says so
        expect(info, id).toEqual({ aggregate: 'daily-median', kind: 'derived', label: `daily median of ${d.label}` })
        expect(d.description, id).toMatch(/daily median of this value, which is derived/)
      } else {
        expect(d.scope, id).toBe('day')
        expect(info.aggregate, id).toBe('day-value')
        expect(info.kind, id).toBe('derived')
        expect(d.description, id).not.toMatch(/daily median of this value/)
      }
      expect(info.kind, id).not.toBe('measured')
    }
    expect(scoped).toBeGreaterThan(15)
    // day records carry day-scope ids only, all derived, none overriding its kind to measured
    for (const day of ds.days) {
      for (const [id, mv] of Object.entries(day.metrics)) {
        expect(defs.get(id)?.scope, `${day.day} ${id}`).toBe('day')
        expect(defs.get(id)?.kind, `${day.day} ${id}`).toBe('derived')
        expect(mv.kind, `${day.day} ${id}`).not.toBe('measured')
      }
    }
    // a daily median really can be a value no observation has: 2026-06-30 holds types 4 and 3
    const k = ds.days.findIndex((d) => d.day === '2026-06-30')
    expect(ds.baselines[M.stoolBristol]![k]!.value).toBe(3.5)
    for (const sess of ds.sessions) {
      const b = sess.metrics[M.stoolBristol]!.v
      if (b !== null) expect(Number.isInteger(b), sess.id).toBe(true)
    }
  })

  it('durations: durationS is end minus start or null, and day and lifetime totals follow the sessions', () => {
    for (const sess of ds.sessions) {
      if (sess.durationS === null) continue
      expect(sess.durationS, sess.id).toBeGreaterThanOrEqual(0)
      expect(sess.durationS, sess.id).toBe((Date.parse(sess.end) - Date.parse(sess.start)) / 1000)
    }
    const byDay = new Map<string, typeof ds.sessions>()
    for (const sess of ds.sessions) byDay.set(sess.localDay, [...(byDay.get(sess.localDay) ?? []), sess])
    let lifetimeS = 0
    for (const day of ds.days) {
      const list = byDay.get(day.day) ?? []
      const durations = list.map((x) => x.metrics[M.sessionDuration]!.v)
      const total = day.metrics[M.daySeatedTime]!
      if (day.inGap) {
        expect(list, day.day).toEqual([])
        expect(total, day.day).toEqual({ v: null, reason: OBSERVED_GAP })
      } else if (durations.some((d) => d === null)) {
        expect(total.v, day.day).toBeNull()
      } else {
        const sum = (durations as number[]).reduce((a, b) => a + b, 0)
        expect(total.v, day.day).toBe(sum)
        lifetimeS += sum
      }
    }
    // the demo has no unknown duration, so the lifetime total exists and matches the days
    expect(ds.sessions.every((x) => x.metrics[M.sessionDuration]!.v !== null)).toBe(true)
    expect(ds.lifetime[M.lifetimeSeatedTime]!.v as number).toBeCloseTo(lifetimeS / 3600, 9)
  })

  it('a null durationS propagates to the day total and to the lifetime total', () => {
    const victim = raw.find((r) => r.id.startsWith('SE-71392cf3'))!
    const broken = raw.map((r) => {
      if (r !== victim) return r
      const { bathroomHabits: _habits, ...rest } = r
      return {
        ...rest,
        endTime: 'not a time',
        metrics: (r.metrics ?? []).filter((m) => m.series !== 'bathroom-habits.total-session-time-s'),
      }
    })
    const out = derive(broken, SETTINGS, OPTS)
    const sess = out.sessions.find((x) => x.id === victim.id)!
    expect(sess.durationS).toBeNull()
    expect(sess.metrics[M.sessionDuration]!.v).toBeNull()
    const day = out.days.find((d) => d.day === sess.localDay)!
    expect(day.metrics[M.daySeatedTime]).toEqual({
      v: null,
      reason: `1 of ${day.sessionCount} sessions have no known duration`,
    })
    expect(out.lifetime[M.lifetimeSeatedTime]).toEqual({
      v: null,
      reason: `1 of ${out.sessions.length} sessions have no known duration`,
    })
    // every other day keeps the total it had
    for (const d of out.days) {
      if (d.day === day.day) continue
      const before = ds.days.find((x) => x.day === d.day)!
      expect(d.metrics[M.daySeatedTime], d.day).toEqual(before.metrics[M.daySeatedTime])
    }
    for (const [path, n] of collectNumbers(out)) expect(Number.isFinite(n), path).toBe(true)
  })

  it('day volumes: a total exists only on covered days where every void has a volume', () => {
    const byDay = new Map<string, typeof ds.sessions>()
    for (const sess of ds.sessions) byDay.set(sess.localDay, [...(byDay.get(sess.localDay) ?? []), sess])
    const incomplete: string[] = []
    for (const day of ds.days) {
      const voids = (byDay.get(day.day) ?? []).flatMap((x) => x.voids)
      expect(day.voidCount, day.day).toBe(voids.length)
      const unknown = voids.filter((v) => v.volumeMl === null).length
      const total = day.metrics[M.dayUrineVolume]!
      if (day.inGap) {
        expect(total, day.day).toEqual({ v: null, reason: OBSERVED_GAP })
      } else if (!day.coverageOk) {
        expect(total.v, day.day).toBeNull()
        expect(total.reason, day.day).toMatch(/coverage/)
      } else if (unknown > 0) {
        incomplete.push(day.day)
        expect(total, day.day).toEqual({ v: null, reason: `${unknown} of ${voids.length} voids have no volume` })
      } else {
        // the total is the EXACT sum of the volumes, rounded once (g3r-010); plain
        // left-to-right addition differs from it in the last place on some days
        expect(total.v, day.day).toBe(exactSumOf(voids.map((v) => v.volumeMl as number)))
        expect(total.v as number, day.day).toBeCloseTo(voids.reduce((a, v) => a + (v.volumeMl as number), 0), 9)
      }
    }
    // the three demo days the audit named (math-11)
    expect(incomplete).toEqual(['2026-07-25', '2026-08-23', '2026-09-26'])
  })

  it('stool counts use one rule on every level, and stored scores sit inside their documented ranges', () => {
    let total = 0
    for (const day of ds.days) {
      total += day.stoolCount
      if (day.inGap) {
        expect(day.stoolCount, day.day).toBe(0)
        expect(day.metrics[M.dayStoolCount], day.day).toEqual({ v: null, reason: OBSERVED_GAP })
      } else {
        expect(day.metrics[M.dayStoolCount]!.v, day.day).toBe(day.stoolCount)
      }
    }
    expect(ds.sessions.filter(isStoolSession)).toHaveLength(total)
    expect(ds.lifetime[M.lifetimeStoolCount]!.v).toBe(total)
    for (const sess of ds.sessions) {
      const sc = sess.scores
      if (typeof sc.gutHealthScore === 'number') expect(sc.gutHealthScore >= 0 && sc.gutHealthScore <= 100, sess.id).toBe(true)
      if (typeof sc.bathroomHabitsScore === 'number') {
        expect(sc.bathroomHabitsScore >= 1 && sc.bathroomHabitsScore <= 4, sess.id).toBe(true)
      }
      if (typeof sc.bristolStoolScale === 'number') {
        expect([1, 2, 3, 4, 5, 6, 7], sess.id).toContain(sc.bristolStoolScale)
      }
      // the score card and the score metric are the same validated number
      expect(sess.metrics[M.throneGutHealth]!.v, sess.id).toBe(sc.gutHealthScore ?? null)
      expect(sess.metrics[M.throneBathroomHabits]!.v, sess.id).toBe(sc.bathroomHabitsScore ?? null)
      expect(sess.metrics[M.throneHydration]!.v, sess.id).toBe(sc.hydrationScore ?? null)
    }
  })
})

// ---------------------------------------------------------------- golden numbers

/** Rows of one series in (timestamp, array index) order. Demo timestamps are whole seconds. */
function rowsOf(r: ThroneSession, series: string): Array<{ t: number; v: string }> {
  return (r.metrics ?? [])
    .map((m, index) => ({ m, index }))
    .filter((x) => x.m.series === series)
    .sort((a, b) => Date.parse(a.m.timestamp) - Date.parse(b.m.timestamp) || a.index - b.index)
    .map((x) => ({ t: Date.parse(x.m.timestamp), v: x.m.value }))
}

/** Local day in America/New_York by plain arithmetic: EDT (UTC-4) until 2026-11-01T06:00Z, then EST (UTC-5). */
function nyDay(iso: string): string {
  const ms = Date.parse(iso)
  const offsetH = ms < Date.parse('2026-11-01T06:00:00Z') ? 4 : 5
  return new Date(ms - offsetH * 3_600_000).toISOString().slice(0, 10)
}

function medianOf(values: number[]): number {
  const s = [...values].sort((a, b) => a - b)
  const mid = Math.floor(s.length / 2)
  return s.length % 2 === 1 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2
}

/** Every void of the raw fixture, by the contract's construction rule, written out by hand. */
function handVoids(r: ThroneSession): Array<{ t: number; volume: number | null; qAvg: number | null; qMax: number | null }> {
  const vol = rowsOf(r, 'urine.volume')
  // urine evidence is a value, not a series name: a valid colour, or a documented numeric
  // urine.* or active-time.pee value above 0 (a zero activity row is not a void, F5)
  const numericUrine = ['urine.flow.avg', 'urine.flow.max', 'urine.osmolality.max-estimate', 'active-time.pee']
  const anyUrine = (r.metrics ?? []).some(
    (m) =>
      (m.series === 'urine.color.avg' && /^#?[0-9a-fA-F]{6}$|^#[0-9a-fA-F]{3}$/.test(m.value.trim())) ||
      (numericUrine.includes(m.series) && /^\d+(\.\d*)?$/.test(m.value.trim()) && Number(m.value) > 0),
  )
  const count = vol.length > 0 ? vol.length : r.hasUrination || anyUrine ? 1 : 0
  const avg = rowsOf(r, 'urine.flow.avg')
  const max = rowsOf(r, 'urine.flow.max')
  const out = []
  for (let k = 0; k < count; k++) {
    out.push({
      t: vol[k]?.t ?? Date.parse(r.startTime),
      volume: vol[k] === undefined ? null : Number(vol[k]!.v),
      qAvg: avg.length === count ? Number(avg[k]!.v) : null,
      qMax: max.length === count ? Number(max[k]!.v) : null,
    })
  }
  return out
}

describe('golden numbers, recomputed by hand from fixtures/demo/sessions.json', () => {
  const session = (prefix: string) => {
    const r = raw.find((x) => x.id.startsWith(prefix))!
    return { r, d: ds.sessions.find((x) => x.id === r.id)! }
  }
  const value = (r: ThroneSession, series: string): string => rowsOf(r, series)[0]!.v

  it('the demo fixture has the shape the hand calculations assume', () => {
    // whole-second timestamps, canonical class tokens, one row per stool series
    for (const r of raw) {
      for (const m of r.metrics ?? []) expect(m.timestamp, r.id).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/)
      for (const series of ['poo.volume', 'poo.diameter', 'poo.buoyancy']) {
        const rows = rowsOf(r, series)
        expect(rows.length, `${r.id} ${series}`).toBeLessThanOrEqual(1)
        const allowed = series === 'poo.buoyancy' ? ['sinking', 'floating', 'mixed'] : ['small', 'medium', 'large']
        for (const row of rows) expect(allowed, `${r.id} ${series}`).toContain(row.v)
      }
    }
  })

  it('June 12 combined visit: dwell ratio 0.5248920595 and stool length 18.8817481 cm [12.5878321, 28.3226221]', () => {
    const { r, d } = session('SE-5debf402')
    expect(d.localDay).toBe('2026-06-12')
    // 159636268 microseconds of activity in a 336 s visit
    expect(value(r, 'active-time.total')).toBe('159636268')
    expect(r.bathroomHabits!.totalSessionTimeS).toBe(336)
    const dwell = 1 - 159636268 / 1e6 / 336
    expect(dwell).toBeCloseTo(0.5248920595, 10)
    expect(d.metrics[M.dwellRatio]!.v as number).toBeCloseTo(dwell, 14)
    expect(d.metrics[M.dwellRatio]!.src).toBe('active-time.total')
    // medium volume (80 / 120 / 180 g), medium diameter (2.75 cm), sinking (1.07 g/mL)
    expect([value(r, 'poo.volume'), value(r, 'poo.diameter'), value(r, 'poo.buoyancy')]).toEqual(['medium', 'medium', 'sinking'])
    const length = (grams: number): number => (4 * (grams / 1.07)) / (Math.PI * 2.75 * 2.75)
    expect(length(120)).toBeCloseTo(18.8817481, 7)
    expect(length(80)).toBeCloseTo(12.5878321, 7)
    expect(length(180)).toBeCloseTo(28.3226221, 7)
    const mv = d.metrics[M.stoolLength]!
    expect(mv.v as number).toBeCloseTo(length(120), 12)
    expect(mv.lo!).toBeCloseTo(length(80), 12)
    expect(mv.hi!).toBeCloseTo(length(180), 12)
  })

  it('June 12 void: flow time 13.30571665 s, shape 0.61739130, intermittency 0.63985324, exit speeds 0.6296761 and 1.0198979 m/s', () => {
    const { r, d } = session('SE-71392cf3')
    expect([value(r, 'urine.volume'), value(r, 'urine.flow.avg'), value(r, 'urine.flow.max'), value(r, 'active-time.pee')]).toEqual([
      '160.6',
      '12.07',
      '19.55',
      '36945263',
    ])
    const v = d.voids[0]!
    const flowTime = 160.6 / 12.07
    expect(flowTime).toBeCloseTo(13.30571665, 8)
    expect(v.metrics[M.urineFlowTime]!.v as number).toBeCloseTo(flowTime, 13)
    const shape = 12.07 / 19.55
    expect(shape).toBeCloseTo(0.6173913, 8)
    expect(v.metrics[M.urineShapeFactor]!.v as number).toBeCloseTo(shape, 14)
    const intermittency = 1 - flowTime / (36945263 / 1e6)
    expect(intermittency).toBeCloseTo(0.63985324, 8)
    expect(v.metrics[M.urineIntermittency]!.v as number).toBeCloseTo(intermittency, 14)
    // exit area at 80 kg: alpha 0.2 of a circle of diameter 2.0 * 80^0.39 mm
    const diameter = 2.0 * 80 ** 0.39
    const area = (0.2 * Math.PI * diameter * diameter) / 4
    expect(area).toBeCloseTo(19.1685851, 7)
    expect(12.07 / area).toBeCloseTo(0.6296761, 7)
    expect(19.55 / area).toBeCloseTo(1.0198979, 7)
    expect(v.metrics[M.urineExitVelocityMean]!.v as number).toBeCloseTo(12.07 / area, 13)
    expect(v.metrics[M.urineExitVelocityPeak]!.v as number).toBeCloseTo(19.55 / area, 13)
    // the band runs over alpha 0.17 to 0.23: a larger area is the slower end
    const areaAt = (alpha: number): number => (alpha * Math.PI * diameter * diameter) / 4
    expect(v.metrics[M.urineExitVelocityPeak]!.lo!).toBeCloseTo(19.55 / areaAt(0.23), 13)
    expect(v.metrics[M.urineExitVelocityPeak]!.hi!).toBeCloseTo(19.55 / areaAt(0.17), 13)
  })

  it('June 12 day: seven volumes total 1860.9 mL, median 182.1 mL, median gap 2.113333 h', () => {
    const voids = raw.filter((r) => nyDay(r.startTime) === '2026-06-12').flatMap(handVoids)
    const volumes = voids.map((v) => v.volume)
    expect(volumes).toHaveLength(7)
    expect(volumes.every((x) => x !== null)).toBe(true)
    const total = (volumes as number[]).reduce((a, b) => a + b, 0)
    expect(total).toBeCloseTo(1860.9, 9)
    const times = voids.map((v) => v.t).sort((a, b) => a - b)
    const gapsH = times.slice(1).map((t, k) => (t - times[k]!) / 3_600_000)
    const day = ds.days[0]!
    expect(day.day).toBe('2026-06-12')
    expect(day.coverageOk).toBe(true)
    // math-11 leaves this day alone: every one of its seven voids has a volume.
    // By hand, in tenths of a millilitre (integers): the seven volumes are 18609 tenths.
    const tenths = (volumes as number[]).reduce((a, v) => a + Math.round(v * 10), 0)
    expect(tenths).toBe(18609)
    expect(day.metrics[M.dayUrineVolume]!.v as number).toBeCloseTo(1860.9, 9)
    // The stored volumes are doubles (160.6 is stored as 160.599999999999994...), and the
    // total is THEIR exact sum rounded once (g3r-010). Here that is the double just below
    // 1860.9: the exact sum of the seven stored values is nearer to it than to 1860.9.
    expect(day.metrics[M.dayUrineVolume]!.v).toBe(exactSumOf(volumes as number[]))
    expect(day.metrics[M.dayUrineVolume]!.v).toBe(1860.8999999999999)
    expect(day.metrics[M.dayVoidCount]!.v).toBe(7)
    expect(medianOf(volumes as number[])).toBe(182.1)
    expect(day.metrics[M.dayMedianVoid]!.v).toBe(182.1)
    expect(medianOf(gapsH)).toBeCloseTo(2.113333, 6)
    expect(day.metrics[M.dayMedianInterval]!.v as number).toBeCloseTo(medianOf(gapsH), 12)
  })

  it('June 13: six volumes total exactly 1992.1 mL (the exact sum, rounded once), not 1992.1000000000001', () => {
    // CHANGED by g3r-010. The total used to be accumulated left to right in doubles,
    // which gives 1992.1000000000001 for these six values. The engine now adds the stored
    // values exactly and rounds once. By hand, in tenths of a millilitre (integers, so no
    // rounding at all): 4887 + 4455 + 2803 + 3747 + 2087 + 1942 = 19921 tenths, 1992.1 mL.
    const voids = raw.filter((r) => nyDay(r.startTime) === '2026-06-13').flatMap(handVoids)
    const volumes = voids.map((v) => v.volume as number)
    expect(volumes).toEqual([488.7, 445.5, 280.3, 374.7, 208.7, 194.2])
    expect(4887 + 4455 + 2803 + 3747 + 2087 + 1942).toBe(19921)
    expect(volumes.reduce((a, v) => a + Math.round(v * 10), 0)).toBe(19921)
    expect(volumes.reduce((a, b) => a + b, 0)).toBe(1992.1000000000001)
    expect(exactSumOf(volumes)).toBe(1992.1)
    const day = ds.days.find((d) => d.day === '2026-06-13')!
    expect(day.coverageOk).toBe(true)
    expect(day.metrics[M.dayUrineVolume]).toEqual({ v: 1992.1 })
  })

  it('July 25: six known volumes sum to 1898.5 mL, but one of the seven voids has none, so there is no total', () => {
    const voids = raw.filter((r) => nyDay(r.startTime) === '2026-07-25').flatMap(handVoids)
    expect(voids).toHaveLength(7)
    const known = voids.map((v) => v.volume).filter((x): x is number => x !== null)
    expect(known).toHaveLength(6)
    expect(known.reduce((a, b) => a + b, 0)).toBeCloseTo(1898.5, 9)
    const day = ds.days.find((d) => d.day === '2026-07-25')!
    expect(day.coverageOk).toBe(true)
    expect(day.metrics[M.dayUrineVolume]).toEqual({ v: null, reason: '1 of 7 voids have no volume' })
    expect(day.metrics[M.dayVoidCount]).toEqual({ v: 7 })
  })

  it('December 1 session-count baseline: value 10 against a 28-day median of 8, MAD 1, n 28', () => {
    const counts = new Map<string, number>()
    for (const r of raw) counts.set(nyDay(r.startTime), (counts.get(nyDay(r.startTime)) ?? 0) + 1)
    expect(counts.get('2026-12-01')).toBe(10)
    const window: number[] = []
    for (let dayOfMonth = 3; dayOfMonth <= 30; dayOfMonth++) {
      window.push(counts.get(`2026-11-${String(dayOfMonth).padStart(2, '0')}`) ?? 0)
    }
    expect(window).toHaveLength(28)
    const med = medianOf(window)
    const mad = medianOf(window.map((x) => Math.abs(x - med)))
    expect([med, mad]).toEqual([8, 1])
    const k = ds.days.findIndex((d) => d.day === '2026-12-01')
    expect(ds.baselines[M.daySessionCount]![k]).toEqual({ day: '2026-12-01', value: 10, median: 8, mad: 1, n: 28 })
  })

  it('personal fit: 527 eligible voids give 24.30381709 mL/s at 300 mL, band [24.11444772, 24.49392710]', () => {
    // eligible: average and peak flow present and positive, average <= peak, volume >= 150 mL
    const pts: Array<{ x: number; y: number }> = []
    for (const r of raw) {
      for (const v of handVoids(r)) {
        if (v.volume === null || v.qAvg === null || v.qMax === null) continue
        if (!(v.qAvg > 0 && v.qMax > 0 && v.qAvg <= v.qMax && v.volume >= 150)) continue
        pts.push({ x: Math.sqrt(v.volume), y: Math.sqrt(v.qMax) })
      }
    }
    const n = pts.length
    expect(n).toBe(527)
    const mx = pts.reduce((a, p) => a + p.x, 0) / n
    const my = pts.reduce((a, p) => a + p.y, 0) / n
    const sxx = pts.reduce((a, p) => a + (p.x - mx) ** 2, 0)
    const sxy = pts.reduce((a, p) => a + (p.x - mx) * (p.y - my), 0)
    const b1 = sxy / sxx
    const b0 = my - b1 * mx
    const sd = Math.sqrt(pts.reduce((a, p) => a + (p.y - (b1 * p.x + b0)) ** 2, 0) / (n - 2))
    expect(b0).toBeCloseTo(1.84917379924, 9)
    expect(b1).toBeCloseTo(0.1778652426, 9)
    expect(sd).toBeCloseTo(0.22482891689, 9)
    const x0 = Math.sqrt(300)
    const yHat = b1 * x0 + b0
    // Student t, 97.5th percentile, 525 degrees of freedom (numerical integration of the density)
    const t = 1.9644928544
    const half = t * sd * Math.sqrt(1 / n + (x0 - mx) ** 2 / sxx)
    expect(yHat ** 2).toBeCloseTo(24.30381709, 7)
    expect((yHat - half) ** 2).toBeCloseTo(24.11444772, 7)
    expect((yHat + half) ** 2).toBeCloseTo(24.4939271, 7)

    const fit = ds.qmaxFit!
    expect(fit.n).toBe(527)
    expect(fit.b0).toBeCloseTo(b0, 11)
    expect(fit.b1).toBeCloseTo(b1, 11)
    expect(fit.residualSd).toBeCloseTo(sd, 11)
    expect(fit.qmaxAt300.v as number).toBeCloseTo(yHat ** 2, 9)
    expect(fit.qmaxAt300.lo!).toBeCloseTo((yHat - half) ** 2, 7)
    expect(fit.qmaxAt300.hi!).toBeCloseTo((yHat + half) ** 2, 7)
  })

  it('lifetime: 343.3411 L, 1253 voids, 192 stool sessions, 621 wads, 43.545 h, 47.45252161 m [31.71843688, 73.98703816]', () => {
    const voids = raw.flatMap(handVoids)
    expect(voids).toHaveLength(1253)
    const known = voids.map((v) => v.volume).filter((x): x is number => x !== null)
    // three voids have no volume (math-11): the lifetime figure is a sum over the other 1250
    expect(known).toHaveLength(1250)
    const litres = known.reduce((a, b) => a + b, 0) / 1000
    expect(litres).toBeCloseTo(343.3411, 9)
    expect(ds.lifetime[M.lifetimeUrineVolume]!.v as number).toBeCloseTo(litres, 9)
    // By hand in tenths of a millilitre (integers): 3433411 tenths, that is 343.3411 L. The
    // engine adds the stored volumes exactly and converts once (g3r-010); here that exact
    // sum, divided by 1000 and rounded once, is the double 343.3411 itself.
    expect(known.reduce((a, v) => a + Math.round(v * 10), 0)).toBe(3433411)
    expect(ds.lifetime[M.lifetimeUrineVolume]!.v).toBe(343.3411)
    expect(ds.lifetime[M.lifetimeUrineVolume]!.src).toBe('1250 of 1253 voids have a volume')
    expect(ds.lifetime[M.lifetimeVoidCount]!.v).toBe(1253)

    // every demo stool session is flagged; none exists on stool evidence alone
    const stools = raw.filter((r) => r.hasStool)
    expect(stools).toHaveLength(192)
    expect(raw.filter((r) => !r.hasStool && (r.metrics ?? []).some((m) => m.series.startsWith('poo.') || m.series.endsWith('bss')))).toHaveLength(0)
    expect(ds.lifetime[M.lifetimeStoolCount]!.v).toBe(192)

    // wads: the bathroomHabits field when present, else the matching series row
    const wadsOf = (r: ThroneSession): number => {
      const field = r.bathroomHabits?.totalTpWads
      if (field !== undefined && field !== null) return Number(field)
      const row = rowsOf(r, 'bathroom-habits.total-number-tp-wads')[0]
      return row === undefined ? 0 : Number(row.v)
    }
    const wads = raw.reduce((a, r) => a + wadsOf(r), 0)
    expect(wads).toBe(621)
    expect(ds.lifetime[M.lifetimeTpWads]!.v).toBe(621)
    // 8 demo stool sessions carry no paper count: the total is a labelled subtotal
    expect(ds.lifetime[M.lifetimeTpWads]!.src).toBe('184 of 192 stool sessions have a toilet paper count')

    // duration: the vendor total when present, else end minus start
    const secondsOf = (r: ThroneSession): number => {
      const field = r.bathroomHabits?.totalSessionTimeS
      if (field !== undefined && field !== null) return field
      const row = rowsOf(r, 'bathroom-habits.total-session-time-s')[0]
      return row === undefined ? (Date.parse(r.endTime) - Date.parse(r.startTime)) / 1000 : Number(row.v)
    }
    const seconds = raw.reduce((a, r) => a + secondsOf(r), 0)
    expect(seconds / 3600).toBeCloseTo(43.545, 9)
    expect(ds.lifetime[M.lifetimeSeatedTime]!.v as number).toBeCloseTo(seconds / 3600, 9)
    // the demo durations are whole seconds: 156762 s exactly, which is 43.545 h
    expect(seconds).toBe(156762)
    expect(ds.lifetime[M.lifetimeSeatedTime]!.v).toBe(43.545)

    // stool length: mass (lo, mid, hi) by volume class, diameter by class, density by buoyancy
    const mass: Record<string, [number, number, number]> = { small: [20, 50, 80], medium: [80, 120, 180], large: [180, 250, 400] }
    const diameterCm: Record<string, number> = { small: 1.5, medium: 2.75, large: 4.0 }
    const density: Record<string, number> = { sinking: 1.07, floating: 0.95, mixed: 1.01 }
    const sumCm = [0, 0, 0]
    for (const r of raw) {
      const vol = rowsOf(r, 'poo.volume')[0]?.v
      const dia = rowsOf(r, 'poo.diameter')[0]?.v
      if (vol === undefined || dia === undefined) continue
      // loose stool (Bristol 6 to 7) has no modeled length: the chosen type is the
      // numeric score when present, else the latest user-input.bss row, else the latest bss row
      const bss =
        r.scores?.bristolStoolScale ?? Number((rowsOf(r, 'user-input.bss').at(-1) ?? rowsOf(r, 'bss').at(-1))?.v)
      if (bss >= 6) continue
      const rho = density[rowsOf(r, 'poo.buoyancy')[0]?.v ?? 'mixed']!
      const d = diameterCm[dia]!
      mass[vol]!.forEach((grams, k) => {
        sumCm[k] = sumCm[k]! + (4 * (grams / rho)) / (Math.PI * d * d)
      })
    }
    const [lo, mid, hi] = sumCm.map((cm) => cm / 100) as [number, number, number]
    expect(mid).toBeCloseTo(47.45252161, 7)
    expect(lo).toBeCloseTo(31.71843688, 7)
    expect(hi).toBeCloseTo(73.98703816, 7)
    const mv = ds.lifetime[M.lifetimeStoolLength]!
    expect(mv.v as number).toBeCloseTo(mid, 9)
    expect(mv.lo!).toBeCloseTo(lo, 9)
    expect(mv.hi!).toBeCloseTo(hi, 9)
    expect(mv.src).toBe('159 of 192 stool sessions have a modeled stool length')
  })
})
