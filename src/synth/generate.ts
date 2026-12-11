/**
 * Seeded synthetic Throne sessions. Wire-format identical to GET /me/sessions/{id}
 * (see src/contracts/throne.ts). Chronological output (oldest first); the mock server
 * serves newest first like the real API.
 *
 * Determinism: the only randomness is makeRng(seed) consumed in a fixed order, and the only
 * clock is the explicit endDate. The same options give byte-identical JSON.
 *
 * Void timestamps: each void's urine rows are stamped at the END of that void's flow
 * (pre-flow delay plus its share of the active time). The real API does not document
 * whether the timestamp marks the start or the end of a void (src/contracts/derived.ts,
 * clarifications; the day-one probe is meant to answer it). This is a deliberate choice of
 * one reading, left as is so the committed demo fixture stays byte-identical; consumers
 * must not treat it as evidence for either reading.
 */
import { makeRng } from '../contracts/emission.ts'
import type { Rng } from '../contracts/emission.ts'
import type { ThroneMetric, ThroneScores, ThroneSession } from '../contracts/throne.ts'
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
import { addDays, isoSeconds, localToUtcMs, parseYmd, weekdayOf } from './time.ts'
import { buildInsights } from './insights.ts'

export interface GenerateOptions {
  seed: number
  days: number
  /** Last local day, 'YYYY-MM-DD'. */
  endDate: string
  /** IANA zone for the local calendar; default America/New_York. */
  timezone?: string
}

export const DEFAULT_TIMEZONE = 'America/New_York'
const USER_ID = 'demo-user'
const H = 3600

type VisitKind = 'void' | 'stool' | 'combo' | 'app_image' | 'manual_stool' | 'manual_void'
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
}

interface Rendered {
  session: ThroneSession
  dayIndex: number
}

export function generateSessions(opts: GenerateOptions): ThroneSession[] {
  const { seed, days, endDate } = opts
  const timezone = opts.timezone ?? DEFAULT_TIMEZONE
  if (!Number.isInteger(days) || days < 1) throw new Error('days must be a positive integer')
  parseYmd(endDate)
  const r = makeRng(seed)
  const used = new Set<string>()
  const plans = planDays(r, days, endDate)
  const rendered: Rendered[] = []

  for (const plan of plans) {
    if (plan.kind === 'gap') continue
    const visits = resolveOverlaps(genDay(r, plan))
    for (const v of visits) {
      const startMs = localToUtcMs(plan.date, v.sod, timezone)
      rendered.push({ session: renderVisit(r, v, startMs, used), dayIndex: plan.index })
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

function genDay(r: Rng, plan: DayPlan): Visit[] {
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

  // Stools.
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
    const wantCombo = chance(r, 0.4)
    const nearest = nearestFreeSlot(slots, sod)
    if (wantCombo && nearest && Math.abs(nearest.sod - sod) < 2 * H) {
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
    const urine = drawUrine(r, {
      hydration: plan.hydration,
      role: s.role,
      sinceWakeH: Math.max(0, (s.sod - wake) / H),
      intervalH,
      standing: s.combo === null && chance(r, 0.55),
      doubleVoid: chance(r, 0.03),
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

  // Entries logged without the device.
  for (const extra of plan.extras) {
    const sod = Math.round(uniform(r, wake + 2 * H, bed - H))
    if (extra === 'manual_void') {
      visits.push({ kind: 'manual_void', sod, durationS: 30, hydration: plan.hydration })
    } else {
      const stool = drawStool(r, drawBristol(r, false), plan.weekend)
      visits.push({
        kind: extra,
        sod,
        stool,
        durationS: extra === 'app_image' ? 20 : 30,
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

function renderVisit(r: Rng, v: Visit, startMs: number, used: Set<string>): ThroneSession {
  const id = makeSessionId(r, used)
  const endMs = startMs + v.durationS * 1000
  const device = v.kind === 'void' || v.kind === 'stool' || v.kind === 'combo'
  const hasUrination = v.urine !== undefined || v.kind === 'manual_void'
  const hasStool = v.stool !== undefined
  const metrics: ThroneMetric[] = []
  const at = (offsetS: number): string =>
    isoSeconds(startMs + clamp(Math.round(offsetS), 0, v.durationS) * 1000)
  const add = (series: string, offsetS: number, value: string): void => {
    metrics.push({ series, timestamp: at(offsetS), value })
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

  const u = v.urine
  if (u) {
    const sumT = u.parts.reduce((s, p) => s + p.flowTimeS, 0)
    const offsets: number[] = []
    let cursor = u.preS
    for (const p of u.parts) {
      cursor += (u.activeS * p.flowTimeS) / sumT
      offsets.push(Math.round(cursor))
      cursor += u.pauseS
    }
    u.parts.forEach((p, i) => add(S.urineVolume, offsets[i]!, fmt(p.volumeMl, 1)))
    if (u.standing) {
      u.parts.forEach((p, i) => add(S.urineFlowAvg, offsets[i]!, fmt(p.qavg, 2)))
      u.parts.forEach((p, i) => add(S.urineFlowMax, offsets[i]!, fmt(p.qmax, 2)))
    }
    u.parts.forEach((p, i) => add(S.urineOsmolality, offsets[i]!, String(p.osmolality)))
    u.parts.forEach((p, i) => add(S.urineColor, offsets[i]!, p.color))
    peeMicros = Math.round(u.activeS * 1e6)
    add(S.activeTimePee, offsets[offsets.length - 1]!, String(peeMicros))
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
    add(S.pooTimeToFirst, ttf, String(st.timeToFirstS))
    add(S.bss, evacEnd, String(st.bss))
    add(S.pooBuoyancy, evacEnd, st.buoyancy)
    add(S.pooDiameter, evacEnd, st.diameter)
    add(S.pooVolume, evacEnd, st.volume)
    add(S.activeTimePoo, evacEnd, String(pooMicros))
    if (chance(r, 0.25)) {
      userBss = randomUserBss(r, st.bss)
      add(S.userBss, total, String(userBss))
      if (chance(r, 0.5)) add(S.userPooSize, total, st.volume)
    }
    habitsScoreValue = habitsScore(total, st.bss)
    if (chance(r, 0.1)) habitsScoreValue = null
    const hasObject = !chance(r, 0.04)
    const wrapUp = total - evacEnd
    if (hasObject) {
      habitsObj = {
        activeEvacuationTimeS: st.activeEvacS,
        numberOfEvacuations: String(st.evacuations),
        score: habitsScoreValue,
        timeToFirstEvacuationS: ttf,
        totalSessionTimeS: total,
        totalTpWads: String(st.tpWads),
        wrapUpTimeS: wrapUp,
      }
    }
    add(S.habitsTotalSessionTime, total, String(total))
    add(S.habitsTimeToFirst, total, String(ttf))
    add(S.habitsEvacuations, total, String(st.evacuations))
    add(S.habitsActiveEvacuation, total, String(st.activeEvacS))
    add(S.habitsWrapUp, total, String(wrapUp))
    add(S.habitsTpWads, total, String(st.tpWads))
    if (habitsScoreValue !== null) add(S.habitsScore, total, String(habitsScoreValue))
    gutScore = chance(r, 0.88)
      ? Math.round(clamp(88 - 5 * Math.abs(st.bss - 3.7) + normal(r, 0, 5), 20, 98))
      : null
    if (gutScore !== null) add(S.gutHealthScore, total, String(gutScore))
  } else if (st && v.kind === 'app_image') {
    add(S.bss, 5, String(st.bss))
  } else if (st && v.kind === 'manual_stool') {
    userBss = st.bss
    add(S.userBss, 5, String(st.bss))
  }

  if (device) {
    if (u || st) add(S.activeTimeTotal, v.durationS, String(peeMicros + pooMicros))
    if (hydrationScore !== null && chance(r, 0.9)) {
      add(S.hydration, v.durationS, hydrationScore.toFixed(1))
    } else {
      hydrationScore = null
    }
  }

  // Scores: present on most device sessions, null or absent on some.
  if (device && !chance(r, 0.04)) {
    const put = (key: keyof ThroneScores, val: number | null): void => {
      if (val !== null) scores[key] = val
      else if (chance(r, 0.5)) scores[key] = null
    }
    if (st) {
      scores.bristolStoolScale = userBss ?? st.bss
      put('bathroomHabitsScore', habitsScoreValue)
      put('gutHealthScore', gutScore)
    }
    if (u) put('hydrationScore', hydrationScore)
  } else if (!device && st) {
    scores.bristolStoolScale = st.bss
  }

  const insights = device
    ? buildInsights(r, {
        durationS: v.durationS,
        // the insight states the visit's own values, so it gets the ones the session
        // reports: the chosen Bristol type (user entry over device estimate) and the
        // visit-level time to first evacuation
        bss: st ? (userBss ?? st.bss) : null,
        meanOsm: u ? meanOsm : null,
        meanQavg: u && u.standing ? meanQavg : null,
        timeToFirstS: v.ttfS !== undefined && st ? v.ttfS : null,
        hasGutScore: gutScore !== null,
        hasHydrationScore: hydrationScore !== null,
      })
    : undefined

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
    startTime: isoSeconds(startMs),
    endTime: isoSeconds(endMs),
    created: isoSeconds(created),
    updated: isoSeconds(updated),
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
    const when = localToUtcMs(lateDay.date, 20 * H + k * 7 * 60, timezone)
    x.session.updated = isoSeconds(when)
  })
}

