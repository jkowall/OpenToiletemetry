/**
 * The flush-script compiler: DerivedSession -> FlushScript.
 *
 * Pure: no I/O, no clock, no randomness. The same session and context always give a
 * deep-equal script. The normative rules are in the header of src/contracts/script.ts;
 * this file is the orchestration, in four steps:
 *
 *  1. plan     what the data supports: one plan per void, one model for the stool;
 *  2. place    each plan on the REAL session clock. Measured timing is used where it
 *              fits the session; models fill what the device did not report, and every
 *              placement that is not the delivered timestamp is labelled as modeled
 *              (see placeVoids);
 *  3. map      real time to sim time, compressing idle stretches only (layout.ts);
 *  4. emit     events in contract order, plus the HUD.
 *
 * Urine and stool are placed independently because their timings come from different
 * measurements, so in a combined session they may overlap in time. Two voids never
 * overlap each other, and neither do two evacuations.
 *
 * A session can be recorded as shorter than what it contains (a manual entry of length
 * 0, or a flow time longer than the session). Events are then still drawn in full; the
 * real clock runs to the recorded end and is held there, and the HUD says so.
 *
 * Replay cost is bounded (constants.ts): a void is drawn for at most MAX_VOID_DRAWN_S,
 * the evacuations of a session together for at most MAX_STOOL_LANE_S, counts are capped
 * at MAX_VOIDS_DRAWN, MAX_EVACUATIONS and MAX_PAPER_EVENTS. Whenever one of these bounds changes what is
 * drawn relative to the numbers on screen, a modeled HUD item says so.
 */
import type { DerivedSession, VoidRecord } from '../contracts/derived.ts'
import { isStoolSession } from '../contracts/derived.ts'
import type {
  CaptionEvent,
  CompileFn,
  FlushScript,
  PaperEvent,
  Posture,
  ScriptEvent,
  StoolEvent,
} from '../contracts/script.ts'
import type { DatasetSettings } from '../contracts/settings.ts'
import { DEFAULT_SETTINGS } from '../contracts/settings.ts'
import { fnv1a32 } from '../contracts/emission.ts'
import { exitAreaMm2 } from '../contracts/models.ts'
import {
  BETWEEN_VOIDS_S,
  CAPTION_TIMING_AS_END,
  CAPTION_TIMING_FITTED,
  CAPTION_STREAM_MODELED,
  CAPTION_STREAM_MODELED_FLOW_MEASURED,
  CAPTION_TIMING_NOT_MEASURED,
  CAPTION_VOLUME_NOT_MEASURED,
  DISCLAIMER,
  SOURCE_CAPTION,
  MAX_PAPER_EVENTS,
  MAX_VOIDS_DRAWN,
  MODELED_STOOL_LEAD_S,
  TIMING_CAPTION_S,
  VOID_TIMING_TOLERANCE_S,
} from './constants.ts'
import { buildHud, measuredWrapUpS, sessionSource, stoolWrapUpCaption } from './hud.ts'
import type { HudStool, HudVoid, VoidTiming } from './hud.ts'
import { buildTimeMap, fitLane } from './layout.ts'
import type { RealSpan } from './layout.ts'
import { buildStoolEvent, modelStool, pieceDensities, planStoolTiming } from './stool.ts'
import { buildUrineEvent, planVoid, withoutPauses } from './urine.ts'
import type { VoidPlan } from './urine.ts'

function finite(x: unknown): x is number {
  return typeof x === 'number' && Number.isFinite(x)
}

function positiveOr(x: unknown, fallback: number): number {
  return finite(x) && x > 0 ? x : fallback
}

/**
 * Posture for a session. Explicit settings win; 'auto' (and any unknown value) resolves
 * as documented on Settings.posture:
 *  - seated when the session counts as a stool under isStoolSession (a record that holds
 *    only timing, such as the zero active-time.poo row the API sends on nearly every
 *    visit, is not a stool);
 *  - seated when the record did not come from the device (a photo, a manual entry or an
 *    unrecognised type): nothing observed the posture, so the fallback is assumed and the
 *    HUD's record-source item says so;
 *  - otherwise standing when any void has a usable average flow (avgFlowAvailable, which
 *    the pair flowAvailable implies), since the device reports flow on pee-only visits
 *    only (an average without a peak is still flow, F2);
 *  - otherwise seated.
 */
export function resolvePosture(
  session: Pick<DerivedSession, 'hasStool' | 'stool' | 'voids'> & Partial<Pick<DerivedSession, 'type'>>,
  setting: DatasetSettings['posture'],
): Posture {
  if (setting === 'standing' || setting === 'seated') return setting
  if (isStoolSession(session)) return 'seated'
  if (session.type !== undefined && sessionSource(session.type) !== 'device') return 'seated'
  return (session.voids ?? []).some((v) => v.flowAvailable || v.avgFlowAvailable === true) ? 'standing' : 'seated'
}

/**
 * Real session length when the data gives one: session.totalSessionS when the vendor
 * produced it, else end minus start (DerivedSession.durationS). null when neither is a
 * usable non-negative number: the length is then UNKNOWN, which is not the same as 0
 * (a recorded length of 0 is a known length). A photo or manual entry has a null durationS
 * (contract change 2026-12-11: the device did not time it), so its length is unknown
 * unless the vendor total exists.
 */
export function knownRealDurationOf(
  session: Pick<DerivedSession, 'totalSessionS' | 'durationS'>,
): number | null {
  if (finite(session.totalSessionS) && session.totalSessionS >= 0) return session.totalSessionS
  if (finite(session.durationS) && session.durationS >= 0) return session.durationS
  return null
}

/**
 * The recorded session length (see knownRealDurationOf), or 0 when it is unknown. Kept
 * for callers that need a number; compile itself never reads an unknown length as 0:
 * it builds the real clock from the events alone and labels it as not measured.
 */
export function realDurationOf(session: Pick<DerivedSession, 'totalSessionS' | 'durationS'>): number {
  return knownRealDurationOf(session) ?? 0
}

/**
 * Seconds from the session start to a void's delivered timestamp (negative when the
 * timestamp lies before the session), or null when the void has none.
 */
function voidOffsetS(session: DerivedSession, v: VoidRecord): number | null {
  if (typeof v.t !== 'string') return null
  const ms = Date.parse(v.t) - Date.parse(session.start)
  return Number.isFinite(ms) ? ms / 1000 : null
}

export interface VoidPlacement {
  /** real seconds from the session start at which the void is drawn */
  startS: number
  timing: VoidTiming
}

/** Slack for comparing real times in seconds. */
const PLACE_EPS_S = 1e-9

/**
 * Place the voids on the real clock, in index order.
 *
 * VoidRecord.t is the timestamp of the void's urine.volume row. The API does not document
 * it, but the real-account probe (F4) found it marks the void START, usually at the
 * session start itself; the as-end reading below remains a guard for rows that would
 * overrun the session. The rule, per void:
 *
 *  1. t is read as the START of the void.
 *  2. If start + duration overruns the session (by more than
 *     VOID_TIMING_TOLERANCE_S: timestamps are delivered in whole seconds, and a void
 *     that overruns by a rounding error is still a start) and t - duration fits (it
 *     underruns neither the session start nor the previous void), t is read as the END.
 *  3. Otherwise the void starts at t, pushed behind the previous void and pulled back
 *     so the lane ends with the session where that is possible (fitLane).
 *  4. A void without a timestamp follows the previous void, and the first one starts
 *     with the session (urine comes first when timestamps do not order urine and stool).
 *
 * The result says how each start came about. Only 'delivered' (drawn within
 * VOID_TIMING_TOLERANCE_S of the timestamp) is measured timing; everything else is
 * labelled as modeled on the HUD and announced by a caption.
 */
export function placeVoids(
  session: DerivedSession,
  plans: readonly { source: VoidRecord; durationS: number }[],
  limitS: number,
): VoidPlacement[] {
  const spans: RealSpan[] = []
  const offsets: (number | null)[] = []
  const readAsEnd: boolean[] = []
  let previousEndS = 0
  plans.forEach((plan, i) => {
    const offsetS = voidOffsetS(session, plan.source)
    const durationS = plan.durationS
    let startS: number
    let asEnd = false
    if (offsetS === null) {
      startS = i === 0 ? 0 : previousEndS + BETWEEN_VOIDS_S
    } else if (
      offsetS + durationS > limitS + VOID_TIMING_TOLERANCE_S &&
      offsetS <= limitS + PLACE_EPS_S &&
      offsetS - durationS >= previousEndS - PLACE_EPS_S
    ) {
      startS = Math.max(previousEndS, offsetS - durationS)
      asEnd = true
    } else {
      startS = Math.max(offsetS, previousEndS)
    }
    spans.push({ startS, durationS })
    offsets.push(offsetS)
    readAsEnd.push(asEnd)
    previousEndS = startS + durationS
  })
  return fitLane(spans, limitS).map((startS, i) => {
    const offsetS = offsets[i] ?? null
    if (offsetS === null) return { startS, timing: 'none' }
    if (Math.abs(startS - offsetS) <= VOID_TIMING_TOLERANCE_S) return { startS, timing: 'delivered' }
    const endS = startS + spans[i]!.durationS
    if (readAsEnd[i] === true && Math.abs(endS - offsetS) <= VOID_TIMING_TOLERANCE_S) {
      return { startS, timing: 'as-end' }
    }
    return { startS, timing: 'fitted' }
  })
}

const TIMING_CAPTION: Readonly<Record<Exclude<VoidTiming, 'delivered'>, string>> = {
  none: CAPTION_TIMING_NOT_MEASURED,
  'as-end': CAPTION_TIMING_AS_END,
  fitted: CAPTION_TIMING_FITTED,
}

function positive(x: unknown): boolean {
  return finite(x) && x > 0
}

const HEX_RE = /^#[0-9a-fA-F]{6}$/

/**
 * Whether a void carries evidence of a urination, by the rule derive applies (VOID
 * CONSTRUCTION in src/contracts/derived.ts): the session is flagged hasUrination, or the
 * void has a urine.volume row (a timestamp), or any urine value that passes its rule (a
 * positive volume, flow or osmolality, a valid colour) or a positive active time. Derive
 * already builds no void without such evidence; this guard keeps a dataset written
 * before that rule (zero active-time.pee rows counted as voids) from drawing a phantom
 * modeled stream.
 */
function hasVoidEvidence(session: Pick<DerivedSession, 'hasUrination'>, v: VoidRecord): boolean {
  return (
    session.hasUrination === true ||
    typeof v.t === 'string' ||
    positive(v.volumeMl) ||
    positive(v.qAvgMlS) ||
    positive(v.qMaxMlS) ||
    positive(v.osmolality) ||
    positive(v.activeS) ||
    (typeof v.colorHex === 'string' && HEX_RE.test(v.colorHex))
  )
}

/** The session's voids that carry urination evidence (hasVoidEvidence), in index order. */
function evidencedVoids(session: DerivedSession): VoidRecord[] {
  return [...(session.voids ?? [])].filter((v) => hasVoidEvidence(session, v)).sort((a, b) => a.index - b.index)
}

function planVoids(voids: readonly VoidRecord[], limitS: number): VoidPlan[] {
  const plans = voids.map((v) => planVoid(v, { recordedS: limitS }))
  const totalS = plans.reduce((sum, plan) => sum + plan.durationS, 0)
  // Pauses are an interpretation of the active time. If they do not fit inside the
  // session, the session length wins and each void is drawn as one continuous lobe.
  if (totalS <= limitS) return plans
  return plans.map((plan) => (plan.kind === 'void' ? withoutPauses(plan) : plan))
}

function paperCount(session: DerivedSession): number {
  // Paper use is real even in a session without a stool, so it is not gated on one.
  const wads = session.stool?.tpWads
  return finite(wads) && wads >= 1 ? Math.min(Math.floor(wads), MAX_PAPER_EVENTS) : 0
}

/** Contract ORDER: by start time, then caption, urine, stool, paper, flush, then source index. */
const KIND_RANK: Readonly<Record<ScriptEvent['kind'], number>> = {
  caption: 0,
  urine: 1,
  stool: 2,
  paper: 3,
  flush: 4,
}

function startOf(ev: ScriptEvent): number {
  return ev.kind === 'paper' || ev.kind === 'flush' ? ev.t : ev.t0
}

function sortEvents(entries: { ev: ScriptEvent; source: number }[]): ScriptEvent[] {
  return entries
    .sort(
      (a, b) =>
        startOf(a.ev) - startOf(b.ev) ||
        KIND_RANK[a.ev.kind] - KIND_RANK[b.ev.kind] ||
        a.source - b.source,
    )
    .map((entry) => entry.ev)
}

export const compile: CompileFn = (session, ctx) => {
  // An unknown session length (no vendor total, no usable end time) is never read as 0:
  // nothing is fitted to it, and the real clock is built from the events alone (it ends
  // where the last event ends) and labelled as not measured on the HUD.
  const recordedS = knownRealDurationOf(session)
  const limitS = recordedS ?? Infinity
  const bodyMassKg = positiveOr(ctx.settings.bodyMassKg, DEFAULT_SETTINGS.bodyMassKg)
  const exitArea = exitAreaMm2(bodyMassKg)

  // 1 + 2: plan and place on the real clock. At most MAX_VOIDS_DRAWN voids are drawn
  // (the first ones by index), and only those with urination evidence.
  const reportedVoids = evidencedVoids(session)
  const voids = reportedVoids.slice(0, MAX_VOIDS_DRAWN)
  const voidPlans = planVoids(voids, limitS)
  const voidPlacements = placeVoids(session, voidPlans, limitS)
  const voidStartsS = voidPlacements.map((placement) => placement.startS)
  const urineEndS = voidPlans.reduce(
    (end, plan, i) => Math.max(end, voidStartsS[i]! + plan.durationS),
    0,
  )

  // Only a session that counts as a stool is drawn with one (isStoolSession). A record
  // that holds only timing or paper counts is not a stool: no extrusion, no wrap-up.
  const stoolRecord = isStoolSession(session) ? (session.stool ?? null) : null
  const stoolModel = stoolRecord === null ? null : modelStool(stoolRecord)
  const stoolTiming =
    stoolRecord === null || stoolModel === null
      ? null
      : planStoolTiming(stoolRecord, stoolModel, {
          modeledStartS: urineEndS + MODELED_STOOL_LEAD_S,
          realDurationS: limitS,
        })
  const stoolSpans: RealSpan[] =
    stoolTiming === null
      ? []
      : stoolTiming.startsS.map((startS, i) => ({ startS, durationS: stoolTiming.durationsS[i]! }))
  const stoolStartsS = fitLane(stoolSpans, limitS)

  // 3: the sim clock.
  const physical: RealSpan[] = [
    ...voidPlans.map((plan, i) => ({ startS: voidStartsS[i]!, durationS: plan.durationS })),
    ...stoolSpans.map((span, i) => ({ startS: stoolStartsS[i]!, durationS: span.durationS })),
  ]
  const realDurationS =
    recordedS ?? physical.reduce((end, span) => Math.max(end, span.startS + span.durationS), 0)
  const papers = paperCount(session)
  const wrapCaption = stoolRecord === null ? undefined : stoolWrapUpCaption(measuredWrapUpS(session))
  const map = buildTimeMap(physical, realDurationS, papers, wrapCaption)

  // 4: events.
  const entries: { ev: ScriptEvent; source: number }[] = []
  let captionSource = 0
  const addCaption = (ev: CaptionEvent): void => {
    entries.push({ ev, source: captionSource++ })
  }
  map.captions.forEach(addCaption)

  const hudVoids: HudVoid[] = voidPlans.map((plan, i) => {
    const t0 = map.toSim(voidStartsS[i]!)
    const timing = voidPlacements[i]!.timing
    if (plan.kind === 'unmeasured') {
      // Values no finite curve can carry: the slot carries its own caption; the HUD item
      // labels the timing.
      const t1 = t0 + plan.durationS
      addCaption({ kind: 'caption', t0, t1, text: CAPTION_VOLUME_NOT_MEASURED })
      return { plan, event: null, t0, t1, timing }
    }
    // Colour samples are timed from the void's instant (its row, else the session start);
    // the event carries them from its drawn start, on the same real clock.
    const instantS = voidOffsetS(session, plan.source) ?? 0
    const event = buildUrineEvent(plan, t0, exitArea, timing, instantS - voidStartsS[i]!)
    entries.push({ ev: event, source: plan.source.index })
    if (plan.volumeSource === 'modeled') {
      // A void without a usable volume is drawn as a modeled stream; the caption over the
      // whole stream says what was not measured. A void whose device flow is measured but
      // not drawn (its volume was rejected) must not have that flow called not measured.
      const text = plan.deviceFlowNotDrawn === null ? CAPTION_STREAM_MODELED : CAPTION_STREAM_MODELED_FLOW_MEASURED
      addCaption({ kind: 'caption', t0: event.t0, t1: event.t1, text })
    }
    if (timing !== 'delivered') {
      addCaption({
        kind: 'caption',
        t0: event.t0,
        t1: Math.min(event.t1, event.t0 + TIMING_CAPTION_S),
        text: TIMING_CAPTION[timing],
      })
    }
    return { plan, event, t0: event.t0, t1: event.t1, timing }
  })

  let hudStool: HudStool | null = null
  if (stoolRecord !== null && stoolModel !== null && stoolTiming !== null) {
    const stoolEvents: StoolEvent[] = stoolSpans.map((span, i) =>
      buildStoolEvent(
        stoolModel,
        i,
        map.toSim(stoolStartsS[i]!),
        span.durationS,
        pieceDensities(stoolModel.buoyancy, stoolModel.pieces, i * stoolModel.pieces),
      ),
    )
    stoolEvents.forEach((ev) => entries.push({ ev, source: ev.evacuationIndex }))
    hudStool = {
      record: stoolRecord,
      model: stoolModel,
      events: stoolEvents,
      timingMeasured: stoolTiming.measured,
    }
  }

  for (let k = 0; k < papers; k++) {
    const ev: PaperEvent = {
      kind: 'paper',
      t: map.wrapStartS + ((map.flushS - map.wrapStartS) * (k + 1)) / (papers + 1),
    }
    entries.push({ ev, source: k })
  }
  entries.push({ ev: { kind: 'flush', t: map.flushS }, source: 0 })

  // A record the device did not produce (a photo, a manual entry, an unrecognised type)
  // keeps the event structure; a caption at the first physical event says where it came
  // from, and the HUD's record-source item repeats it for the whole replay.
  const source = sessionSource(session.type)
  if (source !== 'device') {
    const firstT0 = entries.reduce(
      (min, { ev }) => (ev.kind === 'urine' || ev.kind === 'stool' ? Math.min(min, ev.t0) : ev.kind === 'paper' ? Math.min(min, ev.t) : min),
      Infinity,
    )
    const t0 = Number.isFinite(firstT0) ? firstT0 : 0
    const t1 = Math.min(t0 + TIMING_CAPTION_S, map.durationS)
    if (t1 > t0) addCaption({ kind: 'caption', t0, t1, text: SOURCE_CAPTION[source] })
  }

  const script: FlushScript = {
    version: 1,
    sessionId: session.id,
    seed: fnv1a32(session.id),
    posture: resolvePosture(session, ctx.settings.posture),
    dropHeightCm: positiveOr(ctx.settings.dropHeightCm, DEFAULT_SETTINGS.dropHeightCm),
    durationS: map.durationS,
    realDurationS,
    timeline: map.timeline,
    events: sortEvents(entries),
    hud: buildHud({
      session,
      registry: ctx.registry ?? [],
      bodyMassKg,
      voids: hudVoids,
      stool: hudStool,
      wrapStartS: map.wrapStartS,
      flushS: map.flushS,
      clockHeld: map.clockHeld,
      clockUnknown: recordedS === null,
      voidsReported: reportedVoids.length,
      papersDrawn: papers,
    }),
    disclaimer: DISCLAIMER,
    demo: ctx.demo,
  }
  return script
}
