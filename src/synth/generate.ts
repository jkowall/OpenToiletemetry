/**
 * Seeded synthetic Throne sessions. Wire-format identical to GET /me/sessions/{id}
 * (see src/contracts/throne.ts). Chronological output (oldest first); the mock server
 * serves newest first like the real API.
 *
 * Determinism: the only randomness is makeRng(seed) consumed in a fixed order, and the only
 * clock is the explicit endDate. The same options give byte-identical JSON.
 *
 * API shape. Every value is invented, but the SHAPE follows the aggregate findings of the
 * real-account probe (the same findings src/derive/real-shape.ts encodes for unit tests):
 *  - F1   urine.volume and urine.flow.* appear only on visits without stool (on about 95%
 *         of them); a combined visit carries colour, osmolality, hydration and
 *         active-time.pee only.
 *  - F2   about 18% of flow voids carry urine.flow.avg without urine.flow.max.
 *  - F3   urine.color.avg is a within-void series strictly inside (startTime, endTime]. The
 *         demo keeps it bounded (24 to 60 rows a void, a few voids at the real maximum of
 *         488) so the committed fixtures stay inside their size budget.
 *  - F4   every other series has one row stamped at startTime: the void rows mark the void
 *         START. Flow time is about 0.91 of active-time.pee.
 *  - F5   active-time.pee / poo / total sit on every device session, '0' when that activity
 *         did not happen; about 13% of device sessions have neither activity.
 *  - F6   poo.volume / diameter / buoyancy are one class row per visit, while
 *         numberOfEvacuations is above 1 on about 73% of stool visits.
 *  - F7   every bathroomHabits field is null on about 29% of stool visits.
 *  - F8   poo.time-to-first-evacuation agrees with the habits value only about 20% of the time.
 *  - F9   APP_IMAGE (photo) entries carry a Bristol type and a gut score, no device timing.
 *  - F10  bss and gut-health.score occasionally repeat inside the visit; the score card's
 *         Bristol type equals the bss row. user-input.bss and user-input.poo-size never
 *         appear on the real account, so they are behind the `userInputs` option.
 *  - F12  user-input.stool-features and user-input.symptoms arrive as empty JSON arrays.
 *  - counts arrive as strings; timestamps end in Z with 0, 3 or 6 fractional digits;
 *    created and updated carry 6.
 * Double voids (two urine.volume rows in one visit) never appear on the real account either;
 * they are behind the `doubleVoidRate` option, 0 by default.
 */
import { makeRng } from '../contracts/emission.ts'
import type { Rng } from '../contracts/emission.ts'
import type { ThroneBathroomHabits, ThroneMetric, ThroneScores, ThroneSession } from '../contracts/throne.ts'
import { THRONE_SERIES as S } from '../contracts/throne.ts'
import {
  drawBristol,
  drawStool,
  drawUrine,
  habitsScore,
  randomUserBss,
  round,
} from './physiology.ts'
import type { StoolLatent, UrineLatent, VoidRole } from './physiology.ts'
import { chance, clamp, int, makeSessionId, normal, pick, uniform, weighted } from './rand.ts'
import { addDays, isoWire, localToUtcMs, parseYmd, weekdayOf } from './time.ts'
import type { WireDigits } from './time.ts'
import { buildInsights } from './insights.ts'

export interface GenerateOptions {
  seed: number
  days: number
  /** Last local day, 'YYYY-MM-DD'. */
  endDate: string
  /** IANA zone for the local calendar; default America/New_York. */
  timezone?: string
  /**
   * Emit user-input.bss and user-input.poo-size on about 25% of device stool visits, with the
   * score card's Bristol type following the user entry. The real account never sends these
   * rows (F10), so this is off by default and in the demo; robustness tests turn it on.
   */
  userInputs?: boolean
  /**
   * Share of device voids split into two parts (two urine.volume rows in one visit). The real
   * account has at most one volume row per visit, so this is 0 by default and in the demo.
   */
  doubleVoidRate?: number
}

export const DEFAULT_TIMEZONE = 'America/New_York'
const USER_ID = 'demo-user'
const H = 3600

/** Probability that a pee-only device void carries urine.volume and urine.flow.avg (F1). */
export const FLOW_CAPTURE_RATE = 0.95
/** Probability that a captured void also carries urine.flow.max (F2: about 18% lack it). */
export const FLOW_MAX_RATE = 0.82
/** Bounds of the demo's per-void colour series (F3, kept small for the fixture size budget). */
export const DEMO_COLOUR_ROWS = { min: 24, max: 60, median: 32, sd: 7 } as const
/** The real maximum number of urine.color.avg rows seen on one void (F3). */
export const MAX_COLOUR_ROWS = 488
/** How many demo voids carry the real maximum colour density. */
export const DENSE_COLOUR_VOIDS = 4
/** Share of device stool visits whose bathroomHabits fields are all null (F7). */
export const NULL_HABITS_RATE = 0.29

type VisitKind = 'void' | 'stool' | 'combo' | 'neither' | 'app_image' | 'manual_stool' | 'manual_void'
type DayKind = 'normal' | 'gap' | 'low'

interface DayPlan {
  index: number
  date: string
  weekend: boolean
  hydration: number
  kind: DayKind
  loose: boolean
  extras: Array<'app_image' | 'manual_stool' | 'manual_void'>
}

interface Visit {
  kind: VisitKind
  /** Local seconds of day at which the visit starts. */
  sod: number
  durationS: number
  urine?: UrineLatent
  stool?: StoolLatent
  /** Seconds from the start to the first evacuation (stool and combo visits). */
  ttfS?: number
  hydration: number
  /** Colour rows for this void when it carries the real maximum density. */
  denseColour?: boolean
}

interface Rendered {
  session: ThroneSession
  dayIndex: number
}

interface Shape {
  userInputs: boolean
  doubleVoidRate: number
}

export function generateSessions(opts: GenerateOptions): ThroneSession[] {
  const { seed, days, endDate } = opts
  const timezone = opts.timezone ?? DEFAULT_TIMEZONE
  if (!Number.isInteger(days) || days < 1) throw new Error('days must be a positive integer')
  parseYmd(endDate)
  const doubleVoidRate = opts.doubleVoidRate ?? 0
  if (!(doubleVoidRate >= 0 && doubleVoidRate <= 1)) throw new Error('doubleVoidRate must be between 0 and 1')
  const shape: Shape = { userInputs: opts.userInputs === true, doubleVoidRate }
  const r = makeRng(seed)
  const used = new Set<string>()
  const plans = planDays(r, days, endDate)

  const planned: Array<{ plan: DayPlan; visits: Visit[] }> = []
  for (const plan of plans) {
    if (plan.kind === 'gap') continue
    planned.push({ plan, visits: resolveOverlaps(genDay(r, plan, shape)) })
  }

  // A few device voids carry the real maximum colour density (F3).
  const urinating = planned.flatMap((x) => x.visits).filter((v) => v.urine !== undefined)
  for (let k = 0; k < DENSE_COLOUR_VOIDS && urinating.length > 0; k++) {
    const [v] = urinating.splice(int(r, 0, urinating.length - 1), 1)
    if (v) v.denseColour = true
  }

  const rendered: Rendered[] = []
  for (const { plan, visits } of planned) {
    for (const v of visits) {
      const startMs = localToUtcMs(plan.date, v.sod, timezone)
      rendered.push({ session: renderVisit(r, v, startMs, used, shape), dayIndex: plan.index })
    }
  }

  applyLateUpdates(r, rendered, plans, days, timezone)
  return rendered.map((x) => x.session)
}

// ---------------------------------------------------------------------------------------
// Day planning

function planDays(r: Rng, days: number, endDate: string): DayPlan[] {
  const plans: DayPlan[] = []
  const phase = r.next()
  let ar = 0
  for (let i = 0; i < days; i++) {
    const date = addDays(endDate, -(days - 1 - i))
    // Slow multi-week hydration drift plus day-to-day noise.
    ar = 0.6 * ar + normal(r, 0, 0.3)
    const hydration = clamp(0.75 * Math.sin(2 * Math.PI * (i / 41 + phase)) + 0.25 * ar, -1.2, 1.2)
    const dow = weekdayOf(date)
    plans.push({
      index: i,
      date,
      weekend: dow === 0 || dow === 6,
      hydration,
      kind: 'normal',
      loose: false,
      extras: [],
    })
  }
  const at = (i: number): DayPlan | undefined => plans[i]
  if (days >= 30) {
    const g = Math.floor(days * 0.42)
    for (let k = 0; k < 5; k++) {
      const p = at(g + k)
      if (p) p.kind = 'gap'
    }
  }
  if (days >= 20) {
    for (const f of [0.2, 0.78]) {
      const p = at(Math.floor(days * f))
      if (p && p.kind === 'normal') p.kind = 'low'
    }
  }
  if (days >= 21) {
    for (let k = 0; k < 4; k++) {
      const p = at(Math.floor(days * 0.65) + k)
      if (p && p.kind === 'normal') p.loose = true
    }
  }
  // Non-device entries on distinct normal days, chosen by the PRNG.
  const candidates = plans.filter((p) => p.kind === 'normal' && p.index < days - 1)
  const take = (n: number, tag: 'app_image' | 'manual_stool' | 'manual_void'): void => {
    for (let k = 0; k < n && candidates.length > 0; k++) {
      const [p] = candidates.splice(int(r, 0, candidates.length - 1), 1)
      p?.extras.push(tag)
    }
  }
  take(Math.max(2, Math.round(days / 45)), 'app_image')
  take(Math.max(2, Math.round(days / 45)), 'manual_stool')
  take(Math.max(2, Math.round(days / 60)), 'manual_void')
  return plans
}

// ---------------------------------------------------------------------------------------
// One day of visits

interface Slot {
  sod: number
  role: VoidRole
  combo: StoolLatent | null
}

function genDay(r: Rng, plan: DayPlan, shape: Shape): Visit[] {
  const low = plan.kind === 'low'
  const wake = plan.weekend
    ? clamp(normal(r, 8.5, 0.6), 7.5, 10.5) * H
    : clamp(normal(r, 7.25, 0.3), 7.05, 9) * H
  const bed = plan.weekend
    ? clamp(normal(r, 23.5, 0.5), 21.5, 23.8) * H
    : clamp(normal(r, 22.4, 0.4), 21, 22.9) * H

  // Void slots.
  const slots: Slot[] = []
  const nDay = low ? 2 : clamp(Math.round(normal(r, 6.8 + 0.3 * plan.hydration, 0.9)), 5, 9)
  const later = nDay - 1
  const span = bed - (wake + 1.2 * H)
  const sods: number[] = [wake + uniform(r, 0, 480)]
  for (let k = 0; k < later; k++) {
    const t = wake + 1.2 * H + (span * (k + 0.5)) / Math.max(later, 1) + normal(r, 0, 25 * 60)
    sods.push(clamp(t, wake + 0.5 * H, bed))
  }
  sods.sort((a, b) => a - b)
  for (let k = 1; k < sods.length; k++) sods[k] = Math.max(sods[k]!, sods[k - 1]! + 40 * 60)
  sods.forEach((s, k) =>
    slots.push({ sod: Math.min(Math.round(s), 86100), role: k === 0 ? 'first' : 'day', combo: null }),
  )
  if (!low && chance(r, 0.14)) {
    slots.push({ sod: Math.round(uniform(r, 1.5 * H, 5.5 * H)), role: 'night', combo: null })
  }
  slots.sort((a, b) => a.sod - b.sod)

  // Stools. On the real account most stool visits also include a urination, so almost
  // every stool joins the nearest void slot; stool-only visits are about 2% of sessions.
  const stoolOnly: Visit[] = []
  const nStool = low
    ? weighted(r, [[0, 1], [1, 1]] as const)
    : plan.loose
      ? weighted(r, [[1, 55], [2, 45]] as const)
      : weighted(r, [[0, 7], [1, 86], [2, 7]] as const)
  for (let k = 0; k < nStool; k++) {
    const when = weighted(r, [['morning', 62], ['afternoon', 25], ['evening', 13]] as const)
    const raw =
      when === 'morning'
        ? wake + normal(r, 50 * 60, 35 * 60)
        : when === 'afternoon'
          ? normal(r, 14 * H, 1.5 * H)
          : normal(r, 19.5 * H, 1.2 * H)
    const sod = Math.round(clamp(raw, wake + 10 * 60, bed - 5 * 60))
    const stool = drawStool(r, drawBristol(r, plan.loose), plan.weekend)
    const wantCombo = chance(r, 0.88)
    const nearest = nearestFreeSlot(slots, sod)
    if (wantCombo && nearest && Math.abs(nearest.sod - sod) < 3 * H) {
      nearest.combo = stool
    } else {
      stoolOnly.push({
        kind: 'stool',
        sod,
        stool,
        ttfS: stool.timeToFirstS,
        durationS: stool.timeToFirstS + stool.activeEvacS + stool.wrapUpS,
        hydration: plan.hydration,
      })
    }
  }

  // Void latents in time order.
  const visits: Visit[] = []
  let prevSod: number | null = null
  for (const s of slots) {
    const intervalH: number = prevSod === null ? 8.5 : (s.sod - prevSod) / H
    prevSod = s.sod
    // F1: a visit with stool never carries volume or flow; F2: some flow voids lack the peak
    const flowCaptured = s.combo === null && chance(r, FLOW_CAPTURE_RATE)
    const urine = drawUrine(r, {
      hydration: plan.hydration,
      role: s.role,
      sinceWakeH: Math.max(0, (s.sod - wake) / H),
      intervalH,
      flowCaptured,
      maxReported: flowCaptured && chance(r, FLOW_MAX_RATE),
      doubleVoid: shape.doubleVoidRate > 0 && s.combo === null && chance(r, shape.doubleVoidRate),
    })
    if (s.combo) {
      const tail = Math.round(uniform(r, 8, 25))
      const lead = urine.preS + Math.round(urine.activeS) + urine.pauseS + tail
      const ttfS = lead + s.combo.timeToFirstS
      visits.push({
        kind: 'combo',
        sod: s.sod,
        urine,
        stool: s.combo,
        ttfS,
        durationS: ttfS + s.combo.activeEvacS + s.combo.wrapUpS,
        hydration: plan.hydration,
      })
    } else {
      visits.push({
        kind: 'void',
        sod: s.sod,
        urine,
        durationS: urine.preS + Math.round(urine.activeS) + urine.pauseS + urine.postS,
        hydration: plan.hydration,
      })
    }
  }
  visits.push(...stoolOnly)

  // Device visits with neither activity (F5, F11): about 13% of device sessions.
  if (!low) {
    const nNeither = weighted(r, [[0, 30], [1, 40], [2, 25], [3, 5]] as const)
    for (let k = 0; k < nNeither; k++) {
      visits.push({
        kind: 'neither',
        sod: Math.round(uniform(r, wake + 0.3 * H, bed - 0.2 * H)),
        durationS: int(r, 8, 90),
        hydration: plan.hydration,
      })
    }
  }

  // Entries logged without the device.
  for (const extra of plan.extras) {
    const sod = Math.round(uniform(r, wake + 2 * H, bed - H))
    if (extra === 'manual_void') {
      // F9: a record the device did not produce has no device timing: endTime equals
      // startTime, so it adds nothing to the day's time on the toilet
      visits.push({ kind: 'manual_void', sod, durationS: 0, hydration: plan.hydration })
    } else {
      const stool = drawStool(r, drawBristol(r, false), plan.weekend)
      visits.push({
        kind: extra,
        sod,
        stool,
        durationS: 0,
        hydration: plan.hydration,
      })
    }
  }
  return visits
}

function nearestFreeSlot(slots: Slot[], sod: number): Slot | null {
  let best: Slot | null = null
  for (const s of slots) {
    if (s.role === 'night' || s.combo) continue
    if (!best || Math.abs(s.sod - sod) < Math.abs(best.sod - sod)) best = s
  }
  return best
}

/** Visits in one day must not overlap; push later ones out by up to a few minutes. */
function resolveOverlaps(visits: Visit[]): Visit[] {
  const sorted = [...visits].sort((a, b) => a.sod - b.sod)
  let prevEnd = -Infinity
  for (const v of sorted) {
    if (v.sod < prevEnd + 90) v.sod = Math.ceil(prevEnd + 90)
    prevEnd = v.sod + v.durationS
  }
  return sorted
}

// ---------------------------------------------------------------------------------------
// Rendering a visit into the wire format

/** The habits object with every field null (F7). */
function nullHabits(): ThroneBathroomHabits {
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

/** A wire timestamp for a whole-millisecond instant: 0 digits on a whole second, else 3 or 6. */
function rowTime(r: Rng, ms: number): string {
  if (ms % 1000 === 0) return isoWire(ms, 0)
  return chance(r, 0.5) ? isoWire(ms, 3) : isoWire(ms, 6, int(r, 0, 999))
}

function hexByte(x: number): string {
  return clamp(Math.round(x), 0, 255).toString(16).padStart(2, '0')
}

/**
 * A within-void colour series (F3): `n` '#rrggbb' rows in time order, strictly after
 * `afterMs` and at or before `untilMs`, spread over [fromMs, toMs], drifting slightly around
 * `hex` with a little per-row noise.
 */
function colourSeries(
  r: Rng,
  afterMs: number,
  untilMs: number,
  fromMs: number,
  toMs: number,
  n: number,
  hex: string,
): ThroneMetric[] {
  const base = [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16))
  const drift = uniform(r, -6, 6)
  const out: ThroneMetric[] = []
  let prev = afterMs
  const lo = Math.max(fromMs, afterMs + 1)
  const hi = Math.max(lo, Math.min(toMs, untilMs))
  for (let k = 0; k < n; k++) {
    const target = Math.floor(lo + ((hi - lo) * (k + 1)) / (n + 1))
    // strictly increasing, strictly after the start, never after the end
    const ms = Math.min(untilMs, Math.max(prev + 1, target))
    prev = ms
    const w = n === 1 ? 0 : k / (n - 1) - 0.5
    const value = `#${base.map((c) => hexByte(c + drift * w + int(r, -2, 2))).join('')}`
    out.push({ series: S.urineColor, timestamp: rowTime(r, ms), value })
  }
  return out
}

function renderVisit(r: Rng, v: Visit, wholeStartMs: number, used: Set<string>, shape: Shape): ThroneSession {
  const id = makeSessionId(r, used)
  // Fractional seconds as the real API writes them: some starts on a whole second (no
  // fraction), others with 3 or 6 digits. endTime keeps the same fraction.
  const digits = weighted<WireDigits>(r, [[0, 30], [3, 30], [6, 40]])
  const startMs = digits === 0 ? wholeStartMs : wholeStartMs + int(r, 1, 999)
  const startMicros = digits === 6 ? int(r, 0, 999) : 0
  const endMs = startMs + v.durationS * 1000
  const startTime = isoWire(startMs, digits, startMicros)
  const endTime = isoWire(endMs, digits, startMicros)
  const device = v.kind === 'void' || v.kind === 'stool' || v.kind === 'combo' || v.kind === 'neither'
  const hasUrination = v.urine !== undefined || v.kind === 'manual_void'
  const hasStool = v.stool !== undefined
  const metrics: ThroneMetric[] = []
  /** a row at the session start (F4: every series but colour is stamped there) */
  const add = (series: string, value: string): void => {
    metrics.push({ series, timestamp: startTime, value })
  }
  /** a row at a later instant strictly inside (start, end] */
  const addAt = (series: string, ms: number, value: string): void => {
    metrics.push({ series, timestamp: rowTime(r, ms), value })
  }

  let peeMicros = 0
  let pooMicros = 0
  const scores: ThroneScores = {}
  let hydrationScore: number | null = null
  let meanOsm = 0
  let meanQavg = 0
  let userBss: number | null = null
  let habitsObj: ThroneSession['bathroomHabits']
  let gutScore: number | null = null
  let habitsScoreValue: number | null = null
  let habitsTtf: number | null = null
  const colour: ThroneMetric[] = []

  const u = v.urine
  if (u) {
    // part k starts after the pre-flow delay, the earlier parts and the pauses between them
    const sumT = u.parts.reduce((s, p) => s + p.flowTimeS, 0)
    const windows: Array<[number, number]> = []
    let cursor = u.preS
    for (const p of u.parts) {
      const len = (u.activeS * p.flowTimeS) / sumT
      windows.push([cursor, cursor + len])
      cursor += len + u.pauseS
    }
    // F4: the first part's rows sit at startTime; a second part (doubleVoidRate only) at its own start
    const partRow = (k: number, series: string, value: string): void => {
      if (k === 0) add(series, value)
      else addAt(series, startMs + Math.round(windows[k]![0] * 1000), value)
    }
    // F1: a visit with stool carries no volume and no flow; a pee-only visit always has its
    // volume and, on about 95% of them, the flow rows
    if (!v.stool) u.parts.forEach((p, k) => partRow(k, S.urineVolume, fmt(p.volumeMl, 1)))
    if (u.flowCaptured) {
      u.parts.forEach((p, k) => partRow(k, S.urineFlowAvg, fmt(p.qavg, 2)))
      if (u.maxReported) u.parts.forEach((p, k) => partRow(k, S.urineFlowMax, fmt(p.qmax, 2)))
    }
    u.parts.forEach((p, k) => partRow(k, S.urineOsmolality, String(p.osmolality)))
    // F3: a colour series inside each part's flow window
    u.parts.forEach((p, k) => {
      const n = v.denseColour
        ? MAX_COLOUR_ROWS
        : Math.round(clamp(normal(r, DEMO_COLOUR_ROWS.median, DEMO_COLOUR_ROWS.sd), DEMO_COLOUR_ROWS.min, DEMO_COLOUR_ROWS.max))
      const [from, to] = windows[k]!
      // a later part's rows start after that part's own volume row
      const after = k === 0 ? startMs : startMs + Math.round(from * 1000)
      colour.push(...colourSeries(r, after, endMs, startMs + Math.round(from * 1000), startMs + Math.round(to * 1000), n, p.color))
    })
    peeMicros = Math.round(u.activeS * 1e6)
    const totalV = u.parts.reduce((s, p) => s + p.volumeMl, 0)
    meanOsm = u.parts.reduce((s, p) => s + p.osmolality * p.volumeMl, 0) / totalV
    meanQavg = u.parts.reduce((s, p) => s + p.qavg, 0) / u.parts.length
    hydrationScore = round(clamp(92 - (meanOsm - 250) / 9 + normal(r, 0, 4), 8, 98), 1)
  }

  const st = v.stool
  if (st && device) {
    const ttf = v.ttfS ?? st.timeToFirstS
    const evacEnd = ttf + st.activeEvacS
    const total = v.durationS
    pooMicros = st.activeEvacS * 1_000_000
    const nullHabitsVisit = chance(r, NULL_HABITS_RATE)
    // F8: the poo series agrees with the habits value only about 20% of the time
    if (!nullHabitsVisit) {
      const pooTtf = chance(r, 0.2)
        ? ttf
        : st.timeToFirstS !== ttf
          ? st.timeToFirstS
          : round(ttf * uniform(r, 0.5, 0.9), 1)
      add(S.pooTimeToFirst, String(pooTtf))
    }
    add(S.bss, String(st.bss))
    add(S.pooBuoyancy, st.buoyancy)
    add(S.pooDiameter, st.diameter)
    add(S.pooVolume, st.volume)
    if (shape.userInputs && chance(r, 0.25)) {
      userBss = randomUserBss(r, st.bss)
      add(S.userBss, String(userBss))
      if (chance(r, 0.5)) add(S.userPooSize, st.volume)
    }
    // F12: the free-text inputs arrive as empty JSON arrays
    if (chance(r, 0.08)) {
      add(S.userStoolFeatures, '[]')
      add(S.userSymptoms, '[]')
    }
    gutScore = chance(r, 0.88)
      ? Math.round(clamp(88 - 5 * Math.abs(st.bss - 3.7) + normal(r, 0, 5), 20, 98))
      : null
    if (gutScore !== null) add(S.gutHealthScore, String(gutScore))
    if (nullHabitsVisit) {
      // F7: every habits field null, and no bathroom-habits.* series
      habitsObj = nullHabits()
    } else {
      habitsScoreValue = habitsScore(total, st.bss)
      if (chance(r, 0.1)) habitsScoreValue = null
      const wrapUp = total - evacEnd
      habitsTtf = ttf
      habitsObj = {
        activeEvacuationTimeS: st.activeEvacS,
        numberOfEvacuations: String(st.evacuations),
        score: habitsScoreValue,
        timeToFirstEvacuationS: ttf,
        totalSessionTimeS: total,
        totalTpWads: String(st.tpWads),
        wrapUpTimeS: wrapUp,
      }
      add(S.habitsTotalSessionTime, String(total))
      add(S.habitsTimeToFirst, String(ttf))
      add(S.habitsEvacuations, String(st.evacuations))
      add(S.habitsActiveEvacuation, String(st.activeEvacS))
      add(S.habitsWrapUp, String(wrapUp))
      add(S.habitsTpWads, String(st.tpWads))
      if (habitsScoreValue !== null) add(S.habitsScore, String(habitsScoreValue))
    }
    // F10: on a few visits bss and gut-health.score repeat strictly inside the visit
    if (chance(r, 0.06)) {
      const inside = startMs + Math.round(clamp(evacEnd, 1, total) * 1000)
      addAt(S.bss, inside, String(st.bss))
      if (gutScore !== null) addAt(S.gutHealthScore, inside, String(gutScore))
    }
  } else if (st && v.kind === 'app_image') {
    // F9: a photo entry carries a Bristol type and a gut score, no device timing
    add(S.bss, String(st.bss))
    gutScore = Math.round(clamp(88 - 5 * Math.abs(st.bss - 3.7) + normal(r, 0, 5), 20, 98))
    add(S.gutHealthScore, String(gutScore))
  } else if (st && v.kind === 'manual_stool') {
    if (shape.userInputs) {
      userBss = st.bss
      add(S.userBss, String(st.bss))
    } else {
      add(S.bss, String(st.bss))
    }
  }

  if (device) {
    // F5: the three activity rows on every device session, '0' for an activity that did not happen
    add(S.activeTimePee, String(peeMicros))
    add(S.activeTimePoo, String(pooMicros))
    add(S.activeTimeTotal, String(peeMicros + pooMicros))
    if (hydrationScore !== null) add(S.hydration, hydrationScore.toFixed(1))
    // F7: a visit without stool data sends the habits object with every field null
    if (habitsObj === undefined) habitsObj = nullHabits()
  }
  metrics.push(...colour)

  // Scores: present on most device sessions, null or absent on some.
  if (device && !chance(r, 0.04)) {
    const put = (key: keyof ThroneScores, val: number | null): void => {
      if (val !== null) scores[key] = val
      else if (chance(r, 0.5)) scores[key] = null
    }
    if (st) {
      // F10: the score card's Bristol type is the bss row (or the user entry, userInputs only)
      scores.bristolStoolScale = userBss ?? st.bss
      put('bathroomHabitsScore', habitsScoreValue)
      put('gutHealthScore', gutScore)
    }
    if (u) put('hydrationScore', hydrationScore)
  } else if (!device && st) {
    scores.bristolStoolScale = st.bss
    if (v.kind === 'app_image' && gutScore !== null) scores.gutHealthScore = gutScore
  }

  const insights = device
    ? buildInsights(r, {
        durationS: v.durationS,
        // the insight states the visit's own values, so it gets the ones the session
        // reports: the chosen Bristol type (user entry over device estimate) and the
        // visit-level time to first evacuation from the habits values
        bss: st ? (userBss ?? st.bss) : null,
        meanOsm: u ? meanOsm : null,
        meanQavg: u && u.flowCaptured ? meanQavg : null,
        timeToFirstS: st ? habitsTtf : null,
        hasGutScore: gutScore !== null,
        hasHydrationScore: hydrationScore !== null,
      })
    : undefined

  // created and updated always carry 6 fractional digits
  const created =
    v.kind === 'app_image'
      ? endMs + int(r, 60, 600) * 1000
      : v.kind === 'manual_stool' || v.kind === 'manual_void'
        ? endMs + int(r, 120, 5400) * 1000
        : endMs + int(r, 4, 40) * 1000
  const updated = device ? created + int(r, 15, 300) * 1000 : created + int(r, 0, 30) * 1000

  const session: ThroneSession = {
    id,
    userId: USER_ID,
    startTime,
    endTime,
    created: isoWire(created, 6, int(r, 0, 999)),
    updated: isoWire(updated, 6, int(r, 0, 999)),
    status: 'DONE',
    type: device ? 'THRONE_DEVICE' : v.kind === 'app_image' ? 'APP_IMAGE' : 'MANUAL',
    hasStool,
    hasUrination,
  }
  if (Object.keys(scores).length > 0) session.scores = scores
  session.tags = chance(r, 0.06) ? [pick(r, ['after-coffee', 'after-exercise', 'high-fibre-day'])] : []
  if (habitsObj) session.bathroomHabits = habitsObj
  if (insights) session.insights = insights
  session.metrics = metrics
  session.deletedAt = null
  return session
}

function fmt(x: number, digits: number): string {
  return x.toFixed(digits)
}

// ---------------------------------------------------------------------------------------
// Late updates

/**
 * On one late day, several older sessions are updated more than an hour after they were
 * created (as if scores were recomputed). Fewer than the project's epoch threshold are
 * not produced: this always touches five sessions when enough exist.
 */
function applyLateUpdates(
  r: Rng,
  rendered: Rendered[],
  plans: DayPlan[],
  days: number,
  timezone: string,
): void {
  if (days < 30) return
  const lateIdx = Math.floor(days * 0.88)
  const lateDay = plans[lateIdx]
  if (!lateDay || lateDay.kind === 'gap') return
  const pool = rendered.filter(
    (x) => x.dayIndex >= lateIdx - 12 && x.dayIndex <= lateIdx - 3 && x.session.type === 'THRONE_DEVICE',
  )
  const chosen: Rendered[] = []
  for (let k = 0; k < 5 && pool.length > 0; k++) {
    chosen.push(...pool.splice(int(r, 0, pool.length - 1), 1))
  }
  chosen.forEach((x, k) => {
    const when = localToUtcMs(lateDay.date, 20 * H + k * 7 * 60, timezone) + int(r, 0, 999)
    x.session.updated = isoWire(when, 6, int(r, 0, 999))
  })
}
