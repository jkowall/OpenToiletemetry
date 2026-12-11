import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { Rng } from '../contracts/emission.ts'
import type { ThroneSession } from '../contracts/throne.ts'
import { containsThroneToken } from '../contracts/throne.ts'
import { DEMO_DAYS, DEMO_END_DATE, DEMO_SEED, DEMO_TIMEZONE, generateDemoSessions, serializeSessions } from './demo.ts'
import { generateSessions } from './generate.ts'
import { INSIGHT_TITLES, buildInsights } from './insights.ts'
import { addDays, localDate, localHour } from './time.ts'

const TZ = 'America/New_York'
const OPTS = { seed: 20261209, days: 180, endDate: '2026-12-08' }
const sessions = generateSessions(OPTS)

const RFC3339_Z = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/
const ms = (t: string): number => Date.parse(t)
const rows = (s: ThroneSession, series: string) => (s.metrics ?? []).filter((m) => m.series === series)
const num = (s: ThroneSession, series: string): number | null => {
  const r = rows(s, series)[0]
  return r ? Number(r.value) : null
}
const device = sessions.filter((s) => s.type === 'THRONE_DEVICE')
const voidSessions = sessions.filter((s) => s.hasUrination && (s.metrics ?? []).some((m) => m.series === 'urine.volume'))

function mean(xs: number[]): number {
  return xs.reduce((a, b) => a + b, 0) / xs.length
}
function corr(xs: number[], ys: number[]): number {
  const mx = mean(xs)
  const my = mean(ys)
  let sxy = 0
  let sxx = 0
  let syy = 0
  xs.forEach((x, i) => {
    sxy += (x - mx) * (ys[i]! - my)
    sxx += (x - mx) ** 2
    syy += (ys[i]! - my) ** 2
  })
  return sxy / Math.sqrt(sxx * syy)
}

describe('determinism', () => {
  it('same seed gives identical JSON', () => {
    expect(JSON.stringify(generateSessions(OPTS))).toBe(JSON.stringify(sessions))
  })
  it('a different seed gives different data', () => {
    expect(JSON.stringify(generateSessions({ ...OPTS, seed: 1 }))).not.toBe(JSON.stringify(sessions))
  })
  it('handles short ranges and other zones', () => {
    const short = generateSessions({ seed: 3, days: 5, endDate: '2026-03-09', timezone: 'UTC' })
    expect(short.length).toBeGreaterThan(10)
    expect(() => generateSessions({ seed: 3, days: 0, endDate: '2026-03-09' })).toThrow()
    expect(() => generateSessions({ seed: 3, days: 3, endDate: '2026-13-09' })).toThrow()
  })
})

describe('committed fixture', () => {
  it('uses the same parameters as the "demo" command', () => {
    // OPTS (used by every statistical test below) must describe the committed dataset.
    expect(OPTS).toEqual({ seed: DEMO_SEED, days: DEMO_DAYS, endDate: DEMO_END_DATE })
    expect(DEMO_TIMEZONE).toBe(TZ)
    expect(serializeSessions(generateDemoSessions())).toBe(serializeSessions(sessions))
  })
  it('matches the generator output byte for byte', () => {
    const file = readFileSync(new URL('../../fixtures/demo/sessions.json', import.meta.url), 'utf8')
    // Exactly what "opentoiletemetry demo" writes (same parameters, same serialisation).
    expect(file).toBe(serializeSessions(generateDemoSessions()))
    expect(file.endsWith(']\n')).toBe(true)
  })
})

describe('wire format', () => {
  it('uses strings for every metric value, and valid UTC timestamps', () => {
    for (const s of sessions) {
      for (const k of ['startTime', 'endTime', 'created', 'updated'] as const) {
        expect(s[k]).toMatch(RFC3339_Z)
        expect(new Date(ms(s[k])).toISOString().replace('.000Z', 'Z')).toBe(s[k])
      }
      expect(s.status).toBe('DONE')
      expect(s.deletedAt).toBeNull()
      expect(s.userId).toBe('demo-user')
      expect(s.id).toMatch(/^SE-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/)
      expect(ms(s.endTime)).toBeGreaterThan(ms(s.startTime))
      for (const m of s.metrics ?? []) {
        expect(typeof m.value).toBe('string')
        expect(m.timestamp).toMatch(RFC3339_Z)
        expect(ms(m.timestamp)).toBeGreaterThanOrEqual(ms(s.startTime))
        expect(ms(m.timestamp)).toBeLessThanOrEqual(ms(s.endTime))
      }
    }
  })
  it('has unique ids and no token-shaped text', () => {
    expect(new Set(sessions.map((s) => s.id)).size).toBe(sessions.length)
    expect(containsThroneToken(JSON.stringify(sessions))).toBe(false)
  })
  it('sends active-time in microseconds and counts as integer strings', () => {
    let seen = 0
    for (const s of sessions) {
      for (const m of s.metrics ?? []) {
        if (m.series.startsWith('active-time.')) {
          expect(m.value).toMatch(/^\d+$/)
          expect(Number(m.value)).toBeGreaterThanOrEqual(1_000_000)
          seen++
        }
      }
      if (s.bathroomHabits) {
        expect(s.bathroomHabits.numberOfEvacuations).toMatch(/^\d+$/)
        expect(s.bathroomHabits.totalTpWads).toMatch(/^\d+$/)
      }
    }
    expect(seen).toBeGreaterThan(1000)
  })
  it('is chronological and ends on the requested day', () => {
    const starts = sessions.map((s) => ms(s.startTime))
    expect([...starts].sort((a, b) => a - b)).toEqual(starts)
    expect(localDate(starts[starts.length - 1]!, TZ)).toBe(OPTS.endDate)
    expect(localDate(starts[0]!, TZ)).toBe(addDays(OPTS.endDate, -(OPTS.days - 1)))
  })
})

describe('volume of data', () => {
  it('has about 6 to 8 urinations and about 1 stool a day', () => {
    const perDay = new Map<string, { u: number; s: number }>()
    for (const s of sessions) {
      const d = localDate(ms(s.startTime), TZ)
      const e = perDay.get(d) ?? { u: 0, s: 0 }
      if (s.hasUrination) e.u++
      if (s.hasStool) e.s++
      perDay.set(d, e)
    }
    const active = [...perDay.values()]
    expect(mean(active.map((e) => e.u))).toBeGreaterThan(6)
    expect(mean(active.map((e) => e.u))).toBeLessThan(8.2)
    expect(mean(active.map((e) => e.s))).toBeGreaterThan(0.85)
    expect(mean(active.map((e) => e.s))).toBeLessThan(1.25)
  })
  it('wakes later at weekends', () => {
    const firstByDay = new Map<string, number>()
    for (const s of voidSessions) {
      const d = localDate(ms(s.startTime), TZ)
      const h = localHour(ms(s.startTime), TZ)
      if (h >= 6.5 && !firstByDay.has(d)) firstByDay.set(d, h)
    }
    const wk: number[] = []
    const we: number[] = []
    for (const [d, h] of firstByDay) {
      const dow = new Date(`${d}T12:00:00Z`).getUTCDay()
      ;(dow === 0 || dow === 6 ? we : wk).push(h)
    }
    expect(mean(we)).toBeGreaterThan(mean(wk) + 0.8)
  })
})

describe('urine features', () => {
  const urOnly = device.filter((s) => s.hasUrination && !s.hasStool)
  it('has flow series on about 55% of urination-only sessions and none on seated ones', () => {
    const withFlow = urOnly.filter((s) => rows(s, 'urine.flow.max').length > 0)
    const share = withFlow.length / urOnly.length
    expect(share).toBeGreaterThan(0.45)
    expect(share).toBeLessThan(0.65)
    expect(urOnly.length - withFlow.length).toBeGreaterThan(0)
    for (const s of device.filter((x) => x.hasStool && x.hasUrination)) {
      expect(rows(s, 'urine.flow.max')).toHaveLength(0)
    }
    for (const s of withFlow) {
      expect(rows(s, 'urine.flow.avg').length).toBe(rows(s, 'urine.flow.max').length)
    }
  })
  it('follows a square-root law for Qmax with Qavg/Qmax in 0.5 to 0.7', () => {
    const sv: number[] = []
    const sq: number[] = []
    for (const s of voidSessions) {
      const v = rows(s, 'urine.volume')
      const q = rows(s, 'urine.flow.max')
      const a = rows(s, 'urine.flow.avg')
      if (v.length !== 1 || q.length !== 1 || a.length !== 1) continue
      sv.push(Math.sqrt(Number(v[0]!.value)))
      sq.push(Math.sqrt(Number(q[0]!.value)))
      const ratio = Number(a[0]!.value) / Number(q[0]!.value)
      expect(ratio).toBeGreaterThanOrEqual(0.49)
      expect(ratio).toBeLessThanOrEqual(0.71)
    }
    expect(sv.length).toBeGreaterThan(300)
    expect(corr(sv, sq)).toBeGreaterThan(0.75)
    const mv = mean(sv)
    const mq = mean(sq)
    let sxy = 0
    let sxx = 0
    sv.forEach((x, i) => {
      sxy += (x - mv) * (sq[i]! - mq)
      sxx += (x - mv) ** 2
    })
    expect(sxy / sxx).toBeGreaterThan(0.12)
    expect(sxy / sxx).toBeLessThan(0.25)
  })
  it('active-time.pee exceeds flow time, occasionally by a lot', () => {
    const ratios: number[] = []
    for (const s of voidSessions) {
      const v = rows(s, 'urine.volume')
      const a = rows(s, 'urine.flow.avg')
      if (v.length !== 1 || a.length !== 1) continue
      const flowTime = Number(v[0]!.value) / Number(a[0]!.value)
      ratios.push(num(s, 'active-time.pee')! / 1e6 / flowTime)
    }
    expect(Math.min(...ratios)).toBeGreaterThan(0.97)
    expect(ratios.filter((x) => x > 1.6).length).toBeGreaterThan(5)
    expect(ratios.filter((x) => x < 1.3).length / ratios.length).toBeGreaterThan(0.8)
  })
  it('correlates osmolality with colour and concentrates morning voids', () => {
    const osm: number[] = []
    const green: number[] = []
    const morning: number[] = []
    const other: number[] = []
    for (const s of voidSessions) {
      const o = rows(s, 'urine.osmolality.max-estimate')[0]
      const c = rows(s, 'urine.color.avg')[0]
      expect(c!.value).toMatch(/^#[0-9a-f]{6}$/)
      osm.push(Number(o!.value))
      green.push(parseInt(c!.value.slice(3, 5), 16))
      const h = localHour(ms(s.startTime), TZ)
      if (h >= 6 && h < 10) morning.push(Number(o!.value))
      else if (h >= 11 && h < 21) other.push(Number(o!.value))
    }
    expect(corr(osm, green)).toBeLessThan(-0.9)
    expect(mean(morning)).toBeGreaterThan(mean(other) + 80)
  })
  it('drifts in hydration over weeks', () => {
    const weekly: number[] = []
    for (let w = 0; w + 14 <= voidSessions.length; w += 100) {
      weekly.push(mean(voidSessions.slice(w, w + 100).map((s) => Number(rows(s, 'urine.osmolality.max-estimate')[0]!.value))))
    }
    expect(Math.max(...weekly) - Math.min(...weekly)).toBeGreaterThan(40)
  })
  it('includes night voids', () => {
    const night = voidSessions.filter((s) => {
      const h = localHour(ms(s.startTime), TZ)
      return h >= 1 && h < 6
    })
    expect(night.length).toBeGreaterThan(8)
  })
  it('has double voids with matching pairs at distinct timestamps', () => {
    const doubles = voidSessions.filter((s) => rows(s, 'urine.volume').length === 2)
    const share = doubles.length / voidSessions.length
    expect(doubles.length).toBeGreaterThan(5)
    expect(share).toBeGreaterThan(0.01)
    expect(share).toBeLessThan(0.06)
    for (const s of doubles) {
      const vols = rows(s, 'urine.volume')
      expect(vols[0]!.timestamp).not.toBe(vols[1]!.timestamp)
      expect(rows(s, 'urine.osmolality.max-estimate')).toHaveLength(2)
      expect(rows(s, 'urine.color.avg')).toHaveLength(2)
      expect(rows(s, 'active-time.pee')).toHaveLength(1)
      const flow = rows(s, 'urine.flow.max').length
      expect([0, 2]).toContain(flow)
    }
  })
})

describe('stool features', () => {
  const stool = sessions.filter((s) => s.hasStool)
  const bssOf = (s: ThroneSession): number => s.scores?.bristolStoolScale ?? num(s, 'bss') ?? num(s, 'user-input.bss') ?? 0
  it('is mostly Bristol 3 to 4 with every type present and a loose run', () => {
    const counts = [0, 0, 0, 0, 0, 0, 0, 0]
    for (const s of stool) counts[bssOf(s)]!++
    for (let t = 1; t <= 7; t++) expect(counts[t]).toBeGreaterThan(0)
    const mid = (counts[3]! + counts[4]!) / stool.length
    expect(mid).toBeGreaterThan(0.6)
    expect(mid).toBeLessThan(0.8)
    // Four consecutive days whose stools are all loose (5 to 7).
    const byDay = new Map<string, number[]>()
    for (const s of stool) {
      const d = localDate(ms(s.startTime), TZ)
      byDay.set(d, [...(byDay.get(d) ?? []), bssOf(s)])
    }
    let best = 0
    let run = 0
    for (let i = 0; i < OPTS.days; i++) {
      const v = byDay.get(addDays(OPTS.endDate, -(OPTS.days - 1 - i)))
      run = v && v.every((b) => b >= 5) ? run + 1 : 0
      best = Math.max(best, run)
    }
    expect(best).toBeGreaterThanOrEqual(4)
  })
  it('has combined pee+poo sessions and the three stool classes', () => {
    expect(sessions.filter((s) => s.hasStool && s.hasUrination).length).toBeGreaterThan(30)
    for (const series of ['poo.buoyancy', 'poo.diameter', 'poo.volume']) {
      const values = new Set(stool.flatMap((s) => rows(s, series).map((m) => m.value)))
      expect(values.size).toBe(3)
    }
  })
  it('has structured bathroom habits that match the series', () => {
    let withObject = 0
    for (const s of device.filter((x) => x.hasStool)) {
      const h = s.bathroomHabits
      if (h) {
        withObject++
        expect(h.timeToFirstEvacuationS! + h.activeEvacuationTimeS! + h.wrapUpTimeS!).toBe(h.totalSessionTimeS)
        expect(String(h.totalTpWads)).toBe(rows(s, 'bathroom-habits.total-number-tp-wads')[0]!.value)
        expect(String(h.timeToFirstEvacuationS)).toBe(rows(s, 'bathroom-habits.time-to-first-evacuation-s')[0]!.value)
        expect((ms(s.endTime) - ms(s.startTime)) / 1000).toBe(h.totalSessionTimeS)
      } else {
        expect(rows(s, 'bathroom-habits.total-session-time-s')).toHaveLength(1)
      }
    }
    expect(withObject).toBeGreaterThan(100)
  })
  it('uses more tissue for looser stools', () => {
    const wads = (pred: (b: number) => boolean): number[] =>
      device
        .filter((s) => s.hasStool && pred(bssOf(s)))
        .map((s) => num(s, 'bathroom-habits.total-number-tp-wads')!)
    expect(mean(wads((b) => b >= 6))).toBeGreaterThan(mean(wads((b) => b === 3 || b === 4)) + 1.5)
  })
  it('has user-input.bss on some sessions, taking precedence in scores', () => {
    const withUser = stool.filter((s) => rows(s, 'user-input.bss').length > 0)
    expect(withUser.length).toBeGreaterThan(20)
    let checked = 0
    for (const s of withUser) {
      if (!s.scores) continue
      expect(s.scores.bristolStoolScale).toBe(num(s, 'user-input.bss'))
      checked++
    }
    expect(checked).toBeGreaterThan(15)
  })
})

describe('scores, insights and session kinds', () => {
  it('has scores on most sessions with some null or absent', () => {
    const stoolDev = device.filter((s) => s.hasStool)
    const hasHabits = stoolDev.filter((s) => typeof s.scores?.bathroomHabitsScore === 'number').length
    expect(hasHabits / stoolDev.length).toBeGreaterThan(0.7)
    expect(stoolDev.filter((s) => s.scores?.bathroomHabitsScore === null).length).toBeGreaterThan(0)
    expect(stoolDev.filter((s) => s.scores && !('gutHealthScore' in s.scores)).length).toBeGreaterThan(0)
    expect(device.filter((s) => s.scores && 'hydrationScore' in s.scores).length).toBeGreaterThan(100)
  })
  it('has short neutral insights', () => {
    const texts = device.flatMap((s) => Object.values(s.insights ?? {}))
    expect(texts.length).toBeGreaterThan(500)
    for (const t of texts) {
      expect(t.length).toBeLessThan(100)
      expect(t).not.toMatch(/—|–|abnormal|diagnos|disease|treat/i)
    }
  })
  it('WORD-06, HON-07: no insight claims a comparison the generator does not compute', () => {
    const texts = device.flatMap((s) => Object.values(s.insights ?? {}))
    // no personal baseline, no "usual", no comparison with other visits, no interpretation
    const comparative =
      /usual|most often|typical|baseline|pattern|normal|than your|your (quickest|slowest|average)|more (concentrated|dilute)|less (concentrated|dilute)|quicker|slower|longer than|shorter than|higher than|lower than|close to|on the .* side|which can|reflect|fluid intake|steady|routine|unhurried|quick/i
    for (const t of texts) expect(t).not.toMatch(comparative)
    // the reviewers' reproductions: a fixed 750 mOsm/kg cutoff and a fixed Bristol 3 to 4 rule
    const r: Rng = { next: () => 0.1, state: () => 0, setState: () => {} }
    const a = buildInsights(r, { durationS: 300, bss: 4, meanOsm: 800, meanQavg: 15, timeToFirstS: 30, hasGutScore: true, hasHydrationScore: true })
    expect(a).toEqual({
      title: 'Visit summary',
      subtitle: 'This visit lasted about 5 minutes.',
      gut_health: 'Stool form for this visit: Bristol type 4.',
      bathroom_habits: 'Time to first evacuation was about 30 seconds.',
      hydration: 'The urine concentration estimate for this visit averaged about 800 (unit unverified).',
      flow_rate: 'Average flow was about 15 mL/s.',
    })
    expect(JSON.stringify(a)).not.toMatch(/you see most often|than usual/)
    // the optical concentration unit is unverified in the API contract, so no insight states one
    for (const t of texts) expect(t).not.toMatch(/mOsm/i)
    // the wording does not change with the value: only the number does
    const shape = (x: Record<string, string>): string[] => Object.values(x).map((t) => t.replace(/\d+/g, 'N'))
    for (const [bss, meanOsm, timeToFirstS] of [[1, 200, 400], [7, 1100, 2], [3, 751, 90], [5, 349, 91]] as const) {
      const b = buildInsights(r, { durationS: 300, bss, meanOsm, meanQavg: 15, timeToFirstS, hasGutScore: true, hasHydrationScore: true })
      expect(shape(b)).toEqual(shape(a))
    }
    expect(buildInsights(r, { durationS: 20, bss: null, meanOsm: null, meanQavg: null, timeToFirstS: 1, hasGutScore: false, hasHydrationScore: false })).toEqual({
      title: 'Visit summary',
      subtitle: 'This visit lasted about 1 minute.',
      bathroom_habits: 'Time to first evacuation was about 1 second.',
    })
  })
  it('every insight states a value of its own session', () => {
    const numberIn = (t: string): number => Number(/(\d+)/.exec(t)![1])
    const seen = { subtitle: 0, gut_health: 0, bathroom_habits: 0, hydration: 0, flow_rate: 0 }
    for (const s of device) {
      const i = s.insights ?? {}
      if (i.title !== undefined) expect(INSIGHT_TITLES).toContain(i.title)
      if (i.subtitle !== undefined) {
        seen.subtitle++
        const minutes = Math.max(1, Math.round((ms(s.endTime) - ms(s.startTime)) / 60_000))
        expect(numberIn(i.subtitle), s.id).toBe(minutes)
      }
      if (i.gut_health !== undefined) {
        seen.gut_health++
        // the chosen type: the user entry when there is one, else the device estimate
        const chosen = num(s, 'user-input.bss') ?? num(s, 'bss')
        expect(numberIn(i.gut_health), s.id).toBe(chosen)
        if (typeof s.scores?.bristolStoolScale === 'number') expect(s.scores.bristolStoolScale, s.id).toBe(chosen)
      }
      if (i.bathroom_habits !== undefined) {
        seen.bathroom_habits++
        // the visit-level time to first evacuation, as the bathroom-habits series reports it
        expect(numberIn(i.bathroom_habits), s.id).toBe(num(s, 'bathroom-habits.time-to-first-evacuation-s'))
      }
      if (i.hydration !== undefined) {
        seen.hydration++
        // the volume-weighted mean of the osmolality rows of this visit
        const vols = rows(s, 'urine.volume').map((m) => Number(m.value))
        const osm = rows(s, 'urine.osmolality.max-estimate').map((m) => Number(m.value))
        expect(osm.length, s.id).toBe(vols.length)
        const total = vols.reduce((a, b) => a + b, 0)
        const weighted = osm.reduce((a, o, k) => a + o * vols[k]!, 0) / total
        // volumes are written with one decimal, so the recomputed mean can sit a hair off
        expect(Math.abs(numberIn(i.hydration) - weighted), s.id).toBeLessThanOrEqual(0.6)
      }
      if (i.flow_rate !== undefined) {
        seen.flow_rate++
        const avg = rows(s, 'urine.flow.avg').map((m) => Number(m.value))
        expect(avg.length, s.id).toBeGreaterThan(0)
        expect(Math.abs(numberIn(i.flow_rate) - mean(avg)), s.id).toBeLessThanOrEqual(0.51)
      }
    }
    for (const [key, n] of Object.entries(seen)) expect(n, key).toBeGreaterThan(50)
  })
  it('insights draw the same number of random values as before, so every other generated value is unchanged', () => {
    const counting = (value: number): Rng & { calls: number } => {
      const r = { calls: 0, next: () => (r.calls++, value), state: () => 0, setState: () => {} }
      return r
    }
    const full = { durationS: 300, bss: 4, meanOsm: 800, meanQavg: 15, timeToFirstS: 30, hasGutScore: true, hasHydrationScore: true }
    // gate, title pick, then one gate each for gut health, bathroom habits, hydration and flow
    const all = counting(0.1)
    buildInsights(all, full)
    expect(all.calls).toBe(6)
    // every gate closed: one draw per gate, no title pick
    const none = counting(0.99)
    expect(buildInsights(none, full)).toEqual({})
    expect(none.calls).toBe(5)
    // absent inputs skip their gate
    const bare = counting(0.1)
    buildInsights(bare, { durationS: 300, bss: null, meanOsm: null, meanQavg: null, timeToFirstS: null, hasGutScore: false, hasHydrationScore: false })
    expect(bare.calls).toBe(2)
  })
  it('has APP_IMAGE and MANUAL sessions without device series', () => {
    for (const type of ['APP_IMAGE', 'MANUAL']) {
      const list = sessions.filter((s) => s.type === type)
      expect(list.length).toBeGreaterThan(0)
      for (const s of list) {
        expect((s.metrics ?? []).some((m) => m.series.startsWith('active-time.') || m.series.startsWith('urine.'))).toBe(false)
        expect(s.bathroomHabits).toBeUndefined()
      }
    }
  })
  it('has a 5-day gap and low-coverage days', () => {
    const counts = new Map<string, number>()
    for (const s of sessions) {
      const d = localDate(ms(s.startTime), TZ)
      counts.set(d, (counts.get(d) ?? 0) + (s.hasUrination ? 1 : 0))
    }
    let run = 0
    let longest = 0
    for (let i = 0; i < OPTS.days; i++) {
      const has = counts.has(addDays(OPTS.endDate, -(OPTS.days - 1 - i)))
      run = has ? 0 : run + 1
      longest = Math.max(longest, run)
    }
    expect(longest).toBe(5)
    const low = [...counts.values()].filter((n) => n > 0 && n < 3)
    expect(low.length).toBeGreaterThanOrEqual(2)
  })
  it('has one day with at least 4 older sessions updated over an hour late', () => {
    const byDay = new Map<string, number>()
    for (const s of sessions) {
      if (ms(s.updated) > ms(s.created) + 3600_000) {
        // "Older" sessions: created on an earlier local day than the update.
        expect(localDate(ms(s.created), TZ) < localDate(ms(s.updated), TZ)).toBe(true)
        const d = localDate(ms(s.updated), TZ)
        byDay.set(d, (byDay.get(d) ?? 0) + 1)
      }
    }
    expect(Math.max(...byDay.values())).toBeGreaterThanOrEqual(4)
    expect(byDay.size).toBe(1)
  })
})
