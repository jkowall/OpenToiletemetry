/**
 * Real-shape session builders for tests. Not part of the public entry point.
 *
 * Every value here is invented. The SHAPE follows the aggregate findings of the
 * real-account probe (F1 to F13), which the older hand fixtures (testing.ts) and the
 * synthetic generator did not reproduce:
 *  - F1   flow and volume appear only on pee-only visits, never when the visit also has
 *         stool; a combined visit carries colour, osmolality and hydration only.
 *  - F2   about 18% of flow voids carry urine.flow.avg without urine.flow.max.
 *  - F3   urine.color.avg is a within-void SERIES (up to about 488 '#rrggbb' rows) strictly
 *         inside (startTime, endTime]; every other series has one row at startTime (bss and
 *         gut-health.score occasionally a second one inside the visit).
 *  - F4   void rows mark the void START; flow time is about 0.91 of active-time.pee.
 *  - F5   active-time.pee / poo / total are present on nearly every device session, with
 *         the value '0' when that activity did not happen.
 *  - F6   poo.volume / diameter / buoyancy are one class row per visit, while
 *         bathroomHabits.numberOfEvacuations is often above 1.
 *  - F7   every bathroomHabits field is null on about 29% of stool visits.
 *  - F8   poo.time-to-first-evacuation agrees with bathroomHabits.timeToFirstEvacuationS
 *         only about 20% of the time.
 *  - F9   session types include THRONE_DEVICE, APP_IMAGE (a photo entry: Bristol and gut
 *         score, no device timing) and an undocumented value.
 *  - F12  user-input.* arrive as JSON array strings, usually empty ('[]').
 *  - counts arrive as strings; timestamps always end in Z with 0, 3 or 6 fractional
 *    digits; created and updated carry 6 fractional digits.
 */
import type { ThroneBathroomHabits, ThroneMetric, ThroneSession } from '../contracts/throne.ts'

/** Fractional-second digits a wire timestamp carries. */
export type WireDigits = 0 | 3 | 6

/** The real maximum number of urine.color.avg rows seen on one void (F3). */
export const REAL_MAX_COLOUR_ROWS = 488

/** Flow time divided by active time on a typical real void (F4). */
export const REAL_FLOW_TO_ACTIVE = 0.91

const MICROS_PER_S = 1_000_000

/**
 * A wire timestamp: UTC, always with Z, with 0, 3 or 6 fractional digits. `micros` adds
 * microseconds below the millisecond (used only when digits is 6).
 */
export function wireTime(ms: number, digits: WireDigits = 3, micros = 0): string {
  const iso = new Date(Math.floor(ms)).toISOString() // YYYY-MM-DDTHH:MM:SS.mmmZ
  const base = iso.slice(0, 19)
  if (digits === 0) return `${base}Z`
  const milli = iso.slice(20, 23)
  if (digits === 3) return `${base}.${milli}Z`
  const sub = String(Math.max(0, Math.min(999, Math.floor(micros)))).padStart(3, '0')
  return `${base}.${milli}${sub}Z`
}

/** The habits object with every field null (F7). */
export function nullHabits(): ThroneBathroomHabits {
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

/** Seconds to the active-time micros string ('0' for zero). */
function micros(seconds: number): string {
  return String(Math.round(seconds * MICROS_PER_S))
}

/** A decimal string the way the API writes one. */
function dec(x: number, places = 1): string {
  return x.toFixed(places)
}

function hexByte(x: number): string {
  return Math.max(0, Math.min(255, Math.round(x))).toString(16).padStart(2, '0')
}

/**
 * A within-void colour series: `n` lowercase '#rrggbb' rows strictly inside
 * (startMs, endMs], drifting between two colours, with mixed fractional digits.
 */
export function colourSeries(startMs: number, endMs: number, n: number, from = '#f2dc8a', to = '#e0c060'): ThroneMetric[] {
  const out: ThroneMetric[] = []
  if (n <= 0 || !(endMs > startMs)) return out
  const a = [1, 3, 5].map((i) => Number.parseInt(from.slice(i, i + 2), 16))
  const b = [1, 3, 5].map((i) => Number.parseInt(to.slice(i, i + 2), 16))
  const span = endMs - startMs
  const digitsCycle: WireDigits[] = [6, 3, 6, 0]
  for (let k = 0; k < n; k++) {
    // strictly after the start; the last row may sit exactly at the end
    const frac = (k + 1) / (n + 1)
    const ms = startMs + Math.max(1, Math.floor(span * frac))
    const w = n === 1 ? 0 : k / (n - 1)
    const hex = `#${a.map((c, i) => hexByte(c + (b[i]! - c) * w)).join('')}`
    let digits = digitsCycle[k % digitsCycle.length]!
    // a 0-digit timestamp truncates to the second; keep it strictly inside the window
    if (digits === 0 && Math.floor(ms / 1000) * 1000 <= startMs) digits = 3
    out.push({ series: 'urine.color.avg', timestamp: wireTime(ms, digits, (k * 37) % 1000), value: hex })
  }
  return out
}

/** Options shared by every builder. */
export interface RealShapeBase {
  id?: string
  /** the session start, ms since the epoch */
  startMs?: number
  /** session length in seconds (endTime minus startTime) */
  durationS?: number
  /** fractional digits of startTime / endTime and of every row stamped at the start */
  digits?: WireDigits
  /**
   * user-input.stool-features and user-input.symptoms rows: 'empty' sends '[]' (the usual
   * real value), 'none' sends no row, an array sends it as a JSON array string.
   */
  userInputs?: 'empty' | 'none' | string[]
  /** applied last, to override anything */
  over?: Partial<ThroneSession>
}

const DEFAULT_START_MS = Date.parse('2026-12-01T10:00:00.000Z')

function frame(o: RealShapeBase, defaultId: string, defaultDurationS: number) {
  const digits = o.digits ?? 3
  const wholeSecond = (ms: number) => (digits === 0 ? Math.floor(ms / 1000) * 1000 : ms)
  // the instants the wire strings actually denote (a 0-digit timestamp drops the fraction)
  const startMs = wholeSecond(o.startMs ?? DEFAULT_START_MS)
  const durationS = o.durationS ?? defaultDurationS
  const endMs = wholeSecond(startMs + durationS * 1000)
  // created and updated always carry 6 fractional digits
  const created = wireTime(endMs + 2_000, 6, 417)
  return {
    id: o.id ?? defaultId,
    startMs,
    endMs,
    durationS,
    startTime: wireTime(startMs, digits, 250),
    // the end keeps the start's sub-millisecond digits, so a 6-digit pair differs by exactly
    // durationS (0 for a photo or manual record, which has no device timing)
    endTime: wireTime(endMs, digits, 250),
    created,
    updated: wireTime(endMs + 95_000, 6, 82),
  }
}

function userInputRows(mode: RealShapeBase['userInputs'], at: string): ThroneMetric[] {
  if (mode === 'none' || mode === undefined) return []
  const value = mode === 'empty' ? '[]' : JSON.stringify(mode)
  return [
    { series: 'user-input.stool-features', timestamp: at, value },
    { series: 'user-input.symptoms', timestamp: at, value: '[]' },
  ]
}

function session(
  f: ReturnType<typeof frame>,
  fields: Omit<ThroneSession, 'id' | 'userId' | 'startTime' | 'endTime' | 'created' | 'updated' | 'status'>,
  over: Partial<ThroneSession> | undefined,
): ThroneSession {
  return {
    id: f.id,
    userId: 'user-test',
    startTime: f.startTime,
    endTime: f.endTime,
    created: f.created,
    updated: f.updated,
    status: 'COMPLETE',
    tags: [],
    insights: {},
    ...fields,
    ...over,
  }
}

export interface PeeOnlyOptions extends RealShapeBase {
  volumeMl?: number
  qAvgMlS?: number
  qMaxMlS?: number
  /** F2: send urine.flow.avg without urine.flow.max */
  avgOnly?: boolean
  /** F1/F2: no flow rows at all (a void the device did not capture flow for) */
  noFlow?: boolean
  /** number of urine.color.avg rows; default 40, real maximum REAL_MAX_COLOUR_ROWS */
  colourRows?: number
}

/**
 * A pee-only device visit: volume, flow, osmolality, hydration and the three active-time
 * rows at startTime (poo '0'), a colour series inside the visit, all-null habits.
 */
export function realPeeOnly(o: PeeOnlyOptions = {}): ThroneSession {
  const f = frame(o, 'real-shape-pee-1', 45)
  const at = f.startTime
  const volume = o.volumeMl ?? 280
  const qAvg = o.qAvgMlS ?? 14
  const qMax = o.qMaxMlS ?? 24
  const flowS = volume / qAvg
  const activeS = flowS / REAL_FLOW_TO_ACTIVE
  const metrics: ThroneMetric[] = [
    { series: 'urine.volume', timestamp: at, value: dec(volume) },
  ]
  if (o.noFlow !== true) {
    metrics.push({ series: 'urine.flow.avg', timestamp: at, value: dec(qAvg, 2) })
    if (o.avgOnly !== true) metrics.push({ series: 'urine.flow.max', timestamp: at, value: dec(qMax, 2) })
  }
  metrics.push(
    { series: 'urine.osmolality.max-estimate', timestamp: at, value: '540' },
    { series: 'hydration', timestamp: at, value: '78.0' },
    { series: 'active-time.pee', timestamp: at, value: micros(activeS) },
    { series: 'active-time.poo', timestamp: at, value: '0' },
    { series: 'active-time.total', timestamp: at, value: micros(activeS) },
    ...userInputRows(o.userInputs ?? 'none', at),
    ...colourSeries(f.startMs, f.endMs, o.colourRows ?? 40),
  )
  return session(
    f,
    {
      type: 'THRONE_DEVICE',
      hasStool: false,
      hasUrination: true,
      scores: { hydrationScore: 78 },
      bathroomHabits: nullHabits(),
      metrics,
    },
    o.over,
  )
}

export interface StoolOptions extends RealShapeBase {
  bristol?: number
  /** bathroomHabits.numberOfEvacuations, sent as a string (F6: often above 1) */
  evacuations?: number
  /** F7: send every bathroomHabits field as null */
  nullHabits?: boolean
  /** active-time.poo in seconds */
  activePooS?: number
}

function stoolRows(f: ReturnType<typeof frame>, bristol: number, at: string, repeatInside: boolean): ThroneMetric[] {
  const rows: ThroneMetric[] = [
    { series: 'bss', timestamp: at, value: String(bristol) },
    { series: 'gut-health.score', timestamp: at, value: '71.0' },
    { series: 'poo.volume', timestamp: at, value: 'medium' },
    { series: 'poo.diameter', timestamp: at, value: 'medium' },
    { series: 'poo.buoyancy', timestamp: at, value: 'sinking' },
  ]
  if (repeatInside) {
    // F3/F10: occasionally a second bss and gut-health row strictly inside the visit
    const mid = wireTime(f.startMs + Math.floor((f.endMs - f.startMs) / 2), 6, 9)
    rows.push(
      { series: 'bss', timestamp: mid, value: String(bristol) },
      { series: 'gut-health.score', timestamp: mid, value: '73.0' },
    )
  }
  return rows
}

function stoolHabits(f: ReturnType<typeof frame>, o: StoolOptions): ThroneBathroomHabits {
  if (o.nullHabits === true) return nullHabits()
  return {
    activeEvacuationTimeS: 95.5,
    // counts arrive as strings
    numberOfEvacuations: String(o.evacuations ?? 3),
    score: 3,
    timeToFirstEvacuationS: 41.2,
    totalSessionTimeS: f.durationS,
    totalTpWads: '2',
    wrapUpTimeS: 60.25,
  }
}

/**
 * A combined device visit (stool and urination). F1: no urine.volume and no urine.flow.*;
 * the urination is visible through colour, osmolality, hydration and active-time.pee.
 * numberOfEvacuations is above the single poo.volume row (F6), poo.time-to-first disagrees
 * with the habits value (F8), and bss / gut-health repeat inside the visit (F10).
 */
export function realCombined(o: StoolOptions & { colourRows?: number; activePeeS?: number } = {}): ThroneSession {
  const f = frame(o, 'real-shape-combined-1', 420)
  const at = f.startTime
  const bristol = o.bristol ?? 4
  const pee = o.activePeeS ?? 18
  const poo = o.activePooS ?? 150
  const metrics: ThroneMetric[] = [
    { series: 'urine.osmolality.max-estimate', timestamp: at, value: '610' },
    { series: 'hydration', timestamp: at, value: '64.0' },
    { series: 'active-time.pee', timestamp: at, value: micros(pee) },
    { series: 'active-time.poo', timestamp: at, value: micros(poo) },
    { series: 'active-time.total', timestamp: at, value: micros(pee + poo) },
    // F8: disagrees with bathroomHabits.timeToFirstEvacuationS (41.2)
    { series: 'poo.time-to-first-evacuation', timestamp: at, value: '33.3' },
    ...stoolRows(f, bristol, at, true),
    ...userInputRows(o.userInputs ?? 'empty', at),
    ...colourSeries(f.startMs, f.startMs + Math.min(f.durationS, 60) * 1000, o.colourRows ?? 40),
  ]
  return session(
    f,
    {
      type: 'THRONE_DEVICE',
      hasStool: true,
      hasUrination: true,
      scores: { bristolStoolScale: bristol, gutHealthScore: 73, bathroomHabitsScore: 3, hydrationScore: 64 },
      bathroomHabits: stoolHabits(f, o),
      metrics,
    },
    o.over,
  )
}

/** A stool-only device visit: active-time.pee is '0' (F5). */
export function realStoolOnly(o: StoolOptions = {}): ThroneSession {
  const f = frame(o, 'real-shape-stool-1', 380)
  const at = f.startTime
  const bristol = o.bristol ?? 3
  const poo = o.activePooS ?? 130
  const metrics: ThroneMetric[] = [
    { series: 'active-time.pee', timestamp: at, value: '0' },
    { series: 'active-time.poo', timestamp: at, value: micros(poo) },
    { series: 'active-time.total', timestamp: at, value: micros(poo) },
    { series: 'poo.time-to-first-evacuation', timestamp: at, value: '52.0' },
    ...stoolRows(f, bristol, at, false),
    ...userInputRows(o.userInputs ?? 'empty', at),
  ]
  return session(
    f,
    {
      type: 'THRONE_DEVICE',
      hasStool: true,
      hasUrination: false,
      scores: { bristolStoolScale: bristol, gutHealthScore: 71, bathroomHabitsScore: 3 },
      bathroomHabits: stoolHabits(f, o),
      metrics,
    },
    o.over,
  )
}

/** A stool visit whose bathroomHabits fields are all null (F7), with no poo timing series. */
export function realStoolNullHabits(o: StoolOptions = {}): ThroneSession {
  const s = realStoolOnly({ id: 'real-shape-stool-nullhabits-1', ...o, nullHabits: true, over: undefined })
  return {
    ...s,
    metrics: (s.metrics ?? []).filter((m) => m.series !== 'poo.time-to-first-evacuation'),
    ...o.over,
  }
}

/** A device visit with neither activity: the three active-time rows, all '0' (F5, F11). */
export function realNeither(o: RealShapeBase = {}): ThroneSession {
  const f = frame(o, 'real-shape-neither-1', 25)
  const at = f.startTime
  return session(
    f,
    {
      type: 'THRONE_DEVICE',
      hasStool: false,
      hasUrination: false,
      scores: {},
      bathroomHabits: nullHabits(),
      metrics: [
        { series: 'active-time.pee', timestamp: at, value: '0' },
        { series: 'active-time.poo', timestamp: at, value: '0' },
        { series: 'active-time.total', timestamp: at, value: '0' },
        ...userInputRows(o.userInputs ?? 'none', at),
      ],
    },
    o.over,
  )
}

/**
 * A photo entry logged in the app (F9): a Bristol type and a gut score, no device timing
 * (endTime equals startTime), no active-time rows, no hydration and no habits values.
 */
export function realAppImage(o: StoolOptions = {}): ThroneSession {
  const f = frame(o, 'real-shape-photo-1', 0)
  const at = f.startTime
  const bristol = o.bristol ?? 5
  return session(
    f,
    {
      type: 'APP_IMAGE',
      hasStool: true,
      hasUrination: false,
      scores: { bristolStoolScale: bristol, gutHealthScore: 66 },
      bathroomHabits: nullHabits(),
      metrics: [
        { series: 'bss', timestamp: at, value: String(bristol) },
        { series: 'gut-health.score', timestamp: at, value: '66.0' },
      ],
    },
    o.over,
  )
}

/** A record with an undocumented type value (F9): no flags, all-null habits, no rows. */
export function realUnknownType(o: RealShapeBase & { type?: string } = {}): ThroneSession {
  const f = frame(o, 'real-shape-unknown-1', 10)
  return session(
    f,
    {
      type: o.type ?? 'SOMETHING_NEW',
      hasStool: false,
      hasUrination: false,
      scores: {},
      bathroomHabits: nullHabits(),
      metrics: [],
    },
    o.over,
  )
}

/**
 * One of each real shape on one UTC day, in start order, with distinct ids and starts
 * and a mix of 0, 3 and 6 fractional digits. Useful as a smoke set for any stage.
 */
export function realShapeSet(dayIso = '2026-12-01'): ThroneSession[] {
  const at = (h: number, m = 0) => Date.parse(`${dayIso}T${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:00.000Z`) + 123
  return [
    realPeeOnly({ id: 'real-shape-pee-1', startMs: at(7), digits: 3 }),
    realPeeOnly({ id: 'real-shape-pee-avgonly-1', startMs: at(9), digits: 6, avgOnly: true, volumeMl: 300, qAvgMlS: 15 }),
    realNeither({ id: 'real-shape-neither-1', startMs: at(10), digits: 0 }),
    realCombined({ id: 'real-shape-combined-1', startMs: at(11), digits: 6 }),
    realStoolOnly({ id: 'real-shape-stool-1', startMs: at(13), digits: 3 }),
    realStoolNullHabits({ id: 'real-shape-stool-nullhabits-1', startMs: at(15), digits: 0 }),
    realAppImage({ id: 'real-shape-photo-1', startMs: at(17), digits: 3 }),
    realPeeOnly({ id: 'real-shape-pee-dense-1', startMs: at(19), digits: 6, colourRows: REAL_MAX_COLOUR_ROWS, durationS: 60 }),
    realUnknownType({ id: 'real-shape-unknown-1', startMs: at(21), digits: 3 }),
  ]
}
