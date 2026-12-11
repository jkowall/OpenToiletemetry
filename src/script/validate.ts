/**
 * validateScript: check a FlushScript against the invariants written in
 * src/contracts/script.ts. Returns one human-readable sentence per violation; an empty
 * array means the script is valid. It never throws on a well-typed script.
 *
 * compile() is expected to produce a valid script for every session, including
 * inconsistent ones, so a violation points at a bug in whatever produced the script.
 *
 * One invariant is read with an explicit exception, documented on checkRealSpeed: when
 * a session is recorded as shorter than its events, the real clock may be held at
 * realDurationS inside an event, because no timeline can satisfy the contract otherwise.
 *
 * This is the only validator. src/sim/validate.ts re-exports it.
 */
import type {
  CurvePoint,
  FlushScript,
  HudItem,
  ScriptEvent,
  StoolEvent,
  UrineEvent,
} from '../contracts/script.ts'
import { MAX_COLOR_SAMPLES } from '../contracts/derived.ts'
import { fnv1a32, realTimeAt } from '../contracts/emission.ts'
import { BRISTOL_PRESET } from '../contracts/models.ts'
import { MAX_STOOL_EVENT_S } from './constants.ts'
import { integrateCurve } from './flow.ts'

/** Absolute slack for comparing times in seconds. */
const TIME_EPS = 1e-6
/** Contract: the curve integral equals volumeMl within 1%. */
const VOLUME_TOLERANCE = 0.01
/** Slack for 'the envelope brackets the curve', relative to the larger value. */
const ENVELOPE_EPS = 1e-9

const KIND_RANK: Readonly<Record<string, number>> = {
  caption: 0,
  urine: 1,
  stool: 2,
  paper: 3,
  flush: 4,
}
const METRIC_KINDS: readonly string[] = ['measured', 'derived', 'modeled']
const HEX_RE = /^#[0-9a-fA-F]{6}$/

function finite(x: unknown): x is number {
  return typeof x === 'number' && Number.isFinite(x)
}

function near(a: number, b: number, scale = 1): boolean {
  return Math.abs(a - b) <= TIME_EPS * Math.max(1, Math.abs(scale))
}

function startOf(ev: ScriptEvent): number {
  return ev.kind === 'paper' || ev.kind === 'flush' ? ev.t : ev.t0
}

function describe(ev: ScriptEvent, index: number): string {
  return `event ${index} (${ev.kind})`
}

function checkHeader(script: FlushScript, out: string[]): void {
  if (script.version !== 1) out.push(`version is ${String(script.version)}, expected 1`)
  if (script.seed !== fnv1a32(script.sessionId)) {
    out.push(`seed ${script.seed} is not fnv1a32(sessionId) = ${fnv1a32(script.sessionId)}`)
  }
  if (script.posture !== 'standing' && script.posture !== 'seated') {
    out.push(`posture '${String(script.posture)}' is not 'standing' or 'seated'`)
  }
  if (!finite(script.dropHeightCm) || script.dropHeightCm <= 0) {
    out.push('dropHeightCm is not a positive number')
  }
  if (!finite(script.durationS) || script.durationS <= 0) out.push('durationS is not a positive number')
  if (!finite(script.realDurationS) || script.realDurationS < 0) {
    out.push('realDurationS is not a non-negative number')
  }
  if (typeof script.disclaimer !== 'string' || script.disclaimer.trim() === '') {
    out.push('disclaimer is empty')
  }
  if (typeof script.demo !== 'boolean') out.push('demo is not a boolean')
}

function checkTimeline(script: FlushScript, out: string[]): void {
  const tl = script.timeline
  if (!Array.isArray(tl) || tl.length < 2) {
    out.push('timeline has fewer than 2 points')
    return
  }
  const first = tl[0]!
  const last = tl[tl.length - 1]!
  if (first.simT !== 0 || first.realT !== 0) {
    out.push(`timeline starts at (${first.simT}, ${first.realT}), expected (0, 0)`)
  }
  if (!near(last.simT, script.durationS, script.durationS) || !near(last.realT, script.realDurationS, script.realDurationS)) {
    out.push(
      `timeline ends at (${last.simT}, ${last.realT}), expected (durationS, realDurationS) = (${script.durationS}, ${script.realDurationS})`,
    )
  }
  for (let i = 0; i < tl.length; i++) {
    const p = tl[i]!
    if (!finite(p.simT) || !finite(p.realT)) {
      out.push(`timeline point ${i} is not finite`)
      return
    }
    if (i === 0) continue
    const prev = tl[i - 1]!
    if (!(p.simT > prev.simT)) out.push(`timeline simT is not strictly increasing at point ${i}`)
    if (p.realT < prev.realT) out.push(`timeline realT decreases at point ${i}`)
  }
}

/**
 * Slope of the timeline must be exactly 1 from t0 to t1 (no knot inside may bend it).
 *
 * One reading is added to the contract, because the contract cannot be met otherwise:
 * when a session is recorded as shorter than the events it contains (a manual entry of
 * length 0, or a flow time longer than the session), real time cannot both advance at
 * slope 1 and end at realDurationS. Such a stretch is accepted only when real time sits
 * exactly at realDurationS at both of its ends, i.e. the clock ran at slope 1 until the
 * session end and is held there. Any other bend is a violation.
 */
function checkRealSpeed(script: FlushScript, t0: number, t1: number, what: string, out: string[]): void {
  const endS = script.realDurationS
  const knots = [t0, ...script.timeline.map((p) => p.simT).filter((t) => t > t0 && t < t1), t1]
  for (let i = 1; i < knots.length; i++) {
    const simSpan = knots[i]! - knots[i - 1]!
    const realFrom = realTimeAt(script, knots[i - 1]!)
    const realTo = realTimeAt(script, knots[i]!)
    const heldAtEnd = near(realFrom, endS, endS) && near(realTo, endS, endS)
    if (!heldAtEnd && !near(simSpan, realTo - realFrom, t1)) {
      out.push(`${what}: timeline slope is not 1 (sim ${simSpan} s maps to real ${realTo - realFrom} s)`)
      return
    }
  }
}

function checkCurveShape(curve: readonly CurvePoint[], name: string, what: string, out: string[]): boolean {
  if (!Array.isArray(curve) || curve.length < 2) {
    out.push(`${what}: ${name} has fewer than 2 points`)
    return false
  }
  for (let i = 0; i < curve.length; i++) {
    const p = curve[i]!
    if (!finite(p.t) || !finite(p.q) || p.q < 0) {
      out.push(`${what}: ${name} point ${i} is not a finite, non-negative sample`)
      return false
    }
    if (i > 0 && !(p.t > curve[i - 1]!.t)) {
      out.push(`${what}: ${name} t is not strictly increasing at point ${i}`)
      return false
    }
  }
  return true
}

const URINE_TIMINGS: readonly NonNullable<UrineEvent['timing']>[] = ['delivered', 'as-end', 'fitted', 'none']
const AVG_FLOW_SOURCES: readonly NonNullable<UrineEvent['avgFlowSource']>[] = ['measured', 'active-time', 'default']
const PEAK_FLOW_SOURCES: readonly NonNullable<UrineEvent['peakFlowSource']>[] = ['measured', 'modeled']

/**
 * UrineEvent.colorSamples: at most MAX_COLOR_SAMPLES measured '#rrggbb' samples inside
 * the event, offsets non-decreasing; none when the colour is the default.
 */
function checkColorSamples(ev: UrineEvent, what: string, out: string[]): void {
  const samples = ev.colorSamples
  if (!Array.isArray(samples)) {
    out.push(`${what}: colorSamples is not an array`)
    return
  }
  if (samples.length > MAX_COLOR_SAMPLES) out.push(`${what}: more than ${MAX_COLOR_SAMPLES} colorSamples`)
  if (samples.length > 0 && ev.colorMeasured !== true) out.push(`${what}: colorSamples on a colour that is not measured`)
  const lengthS = ev.t1 - ev.t0
  let previous = -Infinity
  samples.forEach((sample, i) => {
    const ok =
      sample !== null &&
      typeof sample === 'object' &&
      finite(sample.offsetS) &&
      sample.offsetS >= 0 &&
      sample.offsetS <= lengthS + 1e-9 &&
      typeof sample.hex === 'string' &&
      HEX_RE.test(sample.hex) &&
      sample.kind === 'measured'
    if (!ok) {
      out.push(`${what}: colorSamples[${i}] is not a measured '#rrggbb' sample inside the event`)
      return
    }
    if (sample.offsetS < previous) out.push(`${what}: colorSamples are not in time order at ${i}`)
    previous = sample.offsetS
  })
}

function checkUrine(script: FlushScript, ev: UrineEvent, what: string, out: string[]): void {
  if (!(ev.t1 > ev.t0)) out.push(`${what}: t1 is not after t0`)
  if (!finite(ev.volumeMl) || ev.volumeMl <= 0) out.push(`${what}: volumeMl is not positive`)
  if (!finite(ev.exitAreaMm2) || ev.exitAreaMm2 <= 0) out.push(`${what}: exitAreaMm2 is not positive`)
  if (typeof ev.colorHex !== 'string' || !HEX_RE.test(ev.colorHex)) {
    out.push(`${what}: colorHex is not '#rrggbb'`)
  }
  // Optional provenance fields: absent is fine (older scripts), anything else must be known.
  if (ev.timing !== undefined && !URINE_TIMINGS.includes(ev.timing)) {
    out.push(`${what}: timing '${String(ev.timing)}' is not one of ${URINE_TIMINGS.join(', ')}`)
  }
  if (ev.avgFlowSource !== undefined && !AVG_FLOW_SOURCES.includes(ev.avgFlowSource)) {
    out.push(`${what}: avgFlowSource '${String(ev.avgFlowSource)}' is not one of ${AVG_FLOW_SOURCES.join(', ')}`)
  }
  if (ev.avgFlowSource !== undefined && ev.avgFlowSource !== 'measured' && ev.flowMeasured === true) {
    out.push(`${what}: flowMeasured is true but the average flow is not a device value`)
  }
  if (ev.peakFlowSource !== undefined && !PEAK_FLOW_SOURCES.includes(ev.peakFlowSource)) {
    out.push(`${what}: peakFlowSource '${String(ev.peakFlowSource)}' is not one of ${PEAK_FLOW_SOURCES.join(', ')}`)
  }
  if (ev.peakFlowSource === 'modeled' && ev.flowMeasured === true) {
    out.push(`${what}: flowMeasured is true but the peak flow is modeled`)
  }
  if (ev.peakFlowSource === 'measured' && ev.avgFlowSource !== undefined && ev.avgFlowSource !== 'measured') {
    out.push(`${what}: the peak flow is measured but the average flow is not`)
  }
  if (ev.volumeMeasured !== undefined && typeof ev.volumeMeasured !== 'boolean') {
    out.push(`${what}: volumeMeasured is not a boolean`)
  }
  if (ev.volumeMeasured === false) {
    // a modeled stream: no device value may be presented as drawn
    if (ev.avgFlowSource !== 'default') {
      out.push(`${what}: volumeMeasured is false but avgFlowSource is '${String(ev.avgFlowSource)}', not 'default'`)
    }
    if (ev.flowMeasured !== false) out.push(`${what}: volumeMeasured is false but flowMeasured is not false`)
  }
  if (ev.capped !== undefined && typeof ev.capped !== 'boolean') out.push(`${what}: capped is not a boolean`)
  if (ev.capped === true && ev.flowMeasured === true) {
    out.push(`${what}: flowMeasured is true but the void is drawn faster than measured (capped)`)
  }
  if (ev.colorSamples !== undefined) checkColorSamples(ev, what, out)
  if (checkCurveShape(ev.curve, 'curve', what, out)) {
    const first = ev.curve[0]!
    const last = ev.curve[ev.curve.length - 1]!
    if (!near(first.t, ev.t0, ev.t0) || !near(last.t, ev.t1, ev.t1)) {
      out.push(`${what}: curve does not run from t0 to t1`)
    }
    if (first.q !== 0 || last.q !== 0) out.push(`${what}: curve does not start and end at q = 0`)
    const integral = integrateCurve(ev.curve)
    if (finite(ev.volumeMl) && Math.abs(integral - ev.volumeMl) > VOLUME_TOLERANCE * ev.volumeMl) {
      out.push(`${what}: curve integrates to ${integral} mL, not volumeMl = ${ev.volumeMl} within 1%`)
    }
    if (ev.envelope !== null) checkEnvelope(ev, what, out)
  }
  checkRealSpeed(script, ev.t0, ev.t1, what, out)
}

function checkEnvelope(ev: UrineEvent, what: string, out: string[]): void {
  const env = ev.envelope
  if (env === null) return
  if (!checkCurveShape(env.lo, 'envelope.lo', what, out)) return
  if (!checkCurveShape(env.hi, 'envelope.hi', what, out)) return
  if (env.lo.length !== ev.curve.length || env.hi.length !== ev.curve.length) {
    out.push(`${what}: envelope is not sampled at the same points as the curve`)
    return
  }
  for (let i = 0; i < ev.curve.length; i++) {
    const c = ev.curve[i]!
    const lo = env.lo[i]!
    const hi = env.hi[i]!
    if (lo.t !== c.t || hi.t !== c.t) {
      out.push(`${what}: envelope is not sampled at the same t as the curve (point ${i})`)
      return
    }
    const slack = ENVELOPE_EPS * Math.max(1, hi.q)
    if (lo.q > c.q + slack || hi.q < c.q - slack) {
      out.push(`${what}: envelope does not bracket the curve at point ${i}`)
      return
    }
  }
}

function checkStool(script: FlushScript, ev: StoolEvent, what: string, out: string[]): void {
  for (const [name, value] of [
    ['diameterCm', ev.diameterCm],
    ['lengthCm', ev.lengthCm],
    ['volumeMl', ev.volumeMl],
    ['extrusionSpeedCmS', ev.extrusionSpeedCmS],
  ] as const) {
    if (!finite(value) || value <= 0) out.push(`${what}: ${name} is not positive`)
  }
  if (!Number.isInteger(ev.bristol) || ev.bristol < 1 || ev.bristol > 7) {
    out.push(`${what}: bristol ${String(ev.bristol)} is not an integer from 1 to 7`)
  } else if (BRISTOL_PRESET[ev.bristol] !== ev.preset) {
    out.push(`${what}: preset '${ev.preset}' does not match Bristol type ${ev.bristol}`)
  }
  if (!Number.isInteger(ev.pieces) || ev.pieces < 1) out.push(`${what}: pieces is not a positive integer`)
  if (ev.preset !== 'pellets' && ev.pieces !== 1) {
    out.push(`${what}: only pellets may have more than one piece`)
  }
  if (!Array.isArray(ev.pieceDensity) || ev.pieceDensity.length !== ev.pieces) {
    out.push(`${what}: pieceDensity has ${ev.pieceDensity?.length ?? 0} entries for ${ev.pieces} pieces`)
  } else if (ev.pieceDensity.some((d) => !finite(d) || d <= 0)) {
    out.push(`${what}: pieceDensity has a non-positive entry`)
  }
  if (finite(ev.lengthCm) && finite(ev.extrusionSpeedCmS) && ev.extrusionSpeedCmS > 0) {
    const expected = ev.t0 + ev.lengthCm / ev.extrusionSpeedCmS
    if (!near(ev.t1, expected, expected)) {
      out.push(`${what}: t1 = ${ev.t1} is not t0 + lengthCm / extrusionSpeedCmS = ${expected}`)
    }
  }
  if (!(ev.t1 > ev.t0)) out.push(`${what}: t1 is not after t0`)
  if (ev.t1 - ev.t0 > MAX_STOOL_EVENT_S + TIME_EPS) {
    out.push(`${what}: lasts ${ev.t1 - ev.t0} s, more than the ${MAX_STOOL_EVENT_S} s cap`)
  }
  checkRealSpeed(script, ev.t0, ev.t1, what, out)
}

/** The contract ORDER rule for two adjacent events. */
function inOrder(prev: ScriptEvent, ev: ScriptEvent): boolean {
  const a = startOf(prev)
  const b = startOf(ev)
  if (a !== b) return a < b
  const rankA = KIND_RANK[prev.kind] ?? 0
  const rankB = KIND_RANK[ev.kind] ?? 0
  if (rankA !== rankB) return rankA < rankB
  if (prev.kind === 'urine' && ev.kind === 'urine') return prev.voidIndex < ev.voidIndex
  if (prev.kind === 'stool' && ev.kind === 'stool') return prev.evacuationIndex < ev.evacuationIndex
  return true
}

function checkEvents(script: FlushScript, out: string[]): void {
  const events = script.events
  if (!Array.isArray(events)) {
    out.push('events is not an array')
    return
  }
  let flushCount = 0
  let flushT = Infinity
  let nextEvacuation = 0

  events.forEach((ev, i) => {
    const what = describe(ev, i)
    if (!(ev.kind in KIND_RANK)) {
      out.push(`${what}: unknown kind`)
      return
    }
    const start = startOf(ev)
    const end = ev.kind === 'paper' || ev.kind === 'flush' ? ev.t : ev.t1
    if (!finite(start) || !finite(end)) {
      out.push(`${what}: time is not finite`)
      return
    }
    if (start < 0 || end > script.durationS + TIME_EPS) {
      out.push(`${what}: lies outside [0, durationS]`)
    }
    if (i > 0 && !inOrder(events[i - 1]!, ev)) {
      out.push(
        `${what}: out of order (events sort by start time, then caption, urine, stool, paper, flush, then source index)`,
      )
    }
    switch (ev.kind) {
      case 'urine':
        checkUrine(script, ev, what, out)
        break
      case 'stool':
        if (ev.evacuationIndex !== nextEvacuation) {
          out.push(`${what}: evacuationIndex is ${ev.evacuationIndex}, expected ${nextEvacuation}`)
        }
        nextEvacuation++
        checkStool(script, ev, what, out)
        break
      case 'caption':
        if (!(ev.t1 > ev.t0)) out.push(`${what}: t1 is not after t0`)
        if (typeof ev.text !== 'string' || ev.text.trim() === '') out.push(`${what}: text is empty`)
        break
      case 'flush':
        flushCount++
        flushT = ev.t
        break
      case 'paper':
        break
    }
  })

  if (flushCount !== 1) {
    out.push(`expected exactly 1 flush event, found ${flushCount}`)
    return
  }
  events.forEach((ev, i) => {
    if (ev.kind !== 'flush' && startOf(ev) > flushT) {
      out.push(`${describe(ev, i)}: starts after the flush`)
    }
    if ((ev.kind === 'urine' || ev.kind === 'stool') && ev.t1 > flushT + TIME_EPS) {
      out.push(`${describe(ev, i)}: still running at the flush`)
    }
  })
  if (finite(script.realDurationS) && script.timeline.length > 0) {
    const realAtFlush = realTimeAt(script, flushT)
    if (!near(realAtFlush, script.realDurationS, script.realDurationS)) {
      out.push(
        `real time at the flush is ${realAtFlush} s; it must be held at realDurationS = ${script.realDurationS} through the synthetic tail`,
      )
    }
  }
}

function checkHud(script: FlushScript, out: string[]): void {
  if (!Array.isArray(script.hud)) {
    out.push('hud is not an array')
    return
  }
  script.hud.forEach((item: HudItem, i) => {
    const what = `hud item ${i} (${String(item.id)})`
    if (typeof item.id !== 'string' || item.id === '') out.push(`${what}: id is empty`)
    if (typeof item.label !== 'string' || item.label.trim() === '') out.push(`${what}: label is empty`)
    if (typeof item.value !== 'string' || item.value.trim() === '') out.push(`${what}: value is empty`)
    if (typeof item.unit !== 'string') out.push(`${what}: unit is not a string`)
    if (!METRIC_KINDS.includes(item.kind)) {
      out.push(`${what}: kind '${String(item.kind)}' is not measured, derived or modeled`)
    }
    const { t0, t1 } = item
    if (t0 !== undefined && (!finite(t0) || t0 < 0)) out.push(`${what}: t0 is not a valid sim time`)
    if (t1 !== undefined && (!finite(t1) || t1 > script.durationS + TIME_EPS)) {
      out.push(`${what}: t1 is not a valid sim time`)
    }
    if (finite(t0) && finite(t1) && t1 < t0) out.push(`${what}: window ends before it starts`)
  })
}

/**
 * A modeled stream (UrineEvent.volumeMeasured false) has no measured volume, so no
 * urine.volume readout over its window may carry kind 'measured'.
 */
function checkModeledVolumes(script: FlushScript, out: string[]): void {
  if (!Array.isArray(script.events) || !Array.isArray(script.hud)) return
  script.events.forEach((ev, i) => {
    if (ev?.kind !== 'urine' || ev.volumeMeasured !== false) return
    script.hud.forEach((item, j) => {
      if (item?.id !== 'urine.volume' || item.kind !== 'measured') return
      // strict overlap: consecutive voids may touch at an end point. A point window
      // (t0 equal to t1) belongs to the stream from its start up to, not including, its end.
      const a = item.t0 ?? -Infinity
      const b = item.t1 ?? Infinity
      const point = Math.abs(b - a) <= TIME_EPS
      const overlaps = point
        ? a >= ev.t0 - TIME_EPS && a < ev.t1 - TIME_EPS
        : a < ev.t1 - TIME_EPS && b > ev.t0 + TIME_EPS
      if (overlaps) out.push(`hud item ${j} (urine.volume): shown as measured over event ${i}, whose volume is modeled`)
    })
  })
}

export function validateScript(script: FlushScript): string[] {
  const out: string[] = []
  checkHeader(script, out)
  checkTimeline(script, out)
  if (Array.isArray(script.timeline) && script.timeline.length >= 2) checkEvents(script, out)
  checkHud(script, out)
  checkModeledVolumes(script, out)
  return out
}
