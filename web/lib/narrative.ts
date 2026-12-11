import type { DerivedSession, MetricKind } from '../../src/contracts/derived.ts'
import { M } from '../../src/contracts/metric-ids.ts'
import { GRAVITY } from '../../src/sim/stool.ts'
import { scriptFlushS } from '../../src/audio/index.ts'
import { SIM_DT, tickForTime, urineRateAt } from '../../src/contracts/emission.ts'
import type { CurvePoint, FlushScript, HudItem, ScriptEvent } from '../../src/contracts/script.ts'
import {
  CAPTION_IDLE_TAIL,
  CAPTION_STREAM_MODELED,
  CAPTION_STREAM_MODELED_FLOW_MEASURED,
  CAPTION_VOLUME_NOT_MEASURED,
} from '../../src/script/constants.ts'
import { inputsAreMadeUp } from '../../src/skins/shared/scene-info.ts'
import { REPLAY_INTERVAL_HUD_ID } from '../../src/export/sharecard.ts'
import { realTimeAt, startOf } from '#source/ui-core/replay/describe.ts'


type Clock = Pick<FlushScript, 'timeline'>
type CaptionKind = MetricKind | 'input'
interface Caption { text: string; kind: CaptionKind | null }

/** Every canvas consumer, including legacy skins, reads the suffix. The DOM renders it as a badge. */
export function captionParts(text: string): Caption {
  const match = / (?:\[[MD~I]\] )?\((measured|derived|modeled|made-up input)\)$/.exec(text)
  if (!match) return { text, kind: /\bmodeled\b/i.test(text) ? 'modeled' : null }
  return { text: text.slice(0, match.index), kind: match[1] === 'made-up input' ? 'input' : match[1] as MetricKind }
}

/**
 * Caption over a zero-rate span the compiler drew between lobes. Every real void has a
 * device active time about 10% longer than its flow time (onset and tail detection), so a
 * drawn gap is a modeled reading of that excess, never evidence of an interrupted stream
 * (H4). The modeled badge is rendered from `kind`.
 */
export const GAP_CAPTION_TEXT = 'Gap between active time and flow time'
const pause: Caption = { text: GAP_CAPTION_TEXT, kind: 'modeled' }
type CaptionWindow = { start: number; captions: Caption[]; duringPause: Caption[]; paused: boolean }
const emptyWindow: CaptionWindow = { start: -Infinity, captions: [], duringPause: [pause], paused: false }
const tracks = new WeakMap<FlushScript, CaptionWindow[]>()

/** Index the immutable script once. Zero-rate spans between lobes are presentation
 * cues, so they never insert a new event into the solver's indexed event array. */
function captionTrack(script: FlushScript): CaptionWindow[] {
  const spans: { start: number; end: number; caption: Caption }[] = []
  const edges = new Set<number>()
  function add(start: number, end: number, caption: Caption) {
    if (end <= start) return
    spans.push({ start, end, caption })
    edges.add(start)
    edges.add(end)
  }
  for (const event of script.events) {
    if (event.kind === 'flush') add(event.t, event.t + scriptFlushS(script), { text: 'Flush, modeled timing', kind: 'modeled' })
    if (event.kind === 'caption' && event.text) add(event.t0, event.t1, captionParts(event.text))
    if (event.kind !== 'urine') continue
    for (let i = 1; i < event.curve.length; i++) {
      const a = event.curve[i - 1]!, b = event.curve[i]!
      if (a.q === 0 && b.q === 0) {
        // Both endpoints have zero rate. Use the first physical tick after the
        // second endpoint as the exclusive end of the displayed pause.
        add(a.t, (Math.floor(b.t / SIM_DT) + 1) * SIM_DT, pause)
      }
    }
  }
  return [...edges].sort((a, b) => a - b).map(start => {
    const active = spans.filter(s => start >= s.start && start < s.end).map(s => s.caption)
    const captions = active.filter(c => c !== pause)
    return { start, captions, duringPause: [pause, ...captions.filter(c => !/^Urination (?:\d|length not measured)/.test(c.text))], paused: active.includes(pause) }
  })
}

function captionWindow(script: FlushScript, time: number): CaptionWindow {
  let track = tracks.get(script)
  if (!track) { track = captionTrack(script); tracks.set(script, track) }
  let lo = 0, hi = track.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (track[mid]!.start <= time) lo = mid + 1
    else hi = mid
  }
  return track[lo - 1] ?? emptyWindow
}

/** A sequence of pellets shares one mounted port throughout the release window. */
export function emitting(event: ScriptEvent, t: number): boolean {
  if (event.kind !== 'urine' && event.kind !== 'stool' || t < event.t0) return false
  if (event.kind === 'urine') return t < event.t1 && urineRateAt(event, t) > 0
  // The upper cap is still passing through the port just after the solver unpins it.
  const formed = event.preset === 'log' || event.preset === 'lumpy'
  const clearance = formed ? Math.sqrt(4 * event.diameterCm / GRAVITY) : 0
  return t < event.t1 + clearance
}

export function emittingAt(script: NarrativeScript, time: number): boolean {
  if (!script.playback) return script.events.some(e => emitting(e, time))
  const { source, clock } = script.playback
  const t = tickForTime(realTimeAt(clock, time), source.durationS) * SIM_DT
  return source.events.some(e => emitting(e, t))
}

export function activeCaptions(script: NarrativeScript, time: number): Caption[] {
  const window = captionWindow(script, time)
  let paused = window.paused
  if (script.playback) {
    const { source, clock } = script.playback
    const tick = tickForTime(realTimeAt(clock, time), source.durationS)
    // Match the actual solver step at lobe boundaries, while drawing only
    // caption text from this presentation (which may be redacted for export).
    paused = captionWindow(source, tick * SIM_DT).paused
  }
  return paused ? window.duringPause : window.captions
}

export interface NarrativeScript extends FlushScript {
  /** Unmodified physical time and emission curves, with the same event indices as the presentation. */
  playback?: { source: FlushScript; clock: Clock }
}

function hudSeconds(h: HudItem | undefined): number | null {
  if (!h || !h.value.trim()) return null
  const n = Number(h.value)
  return Number.isFinite(n) && n >= 0 ? n : null
}

// Keep the HUD's precision, including fractional seconds and any remainder after a minute.
function elapsed(n: number): string {
  const minutes = Math.floor(n / 60)
  const seconds = Number((n % 60).toFixed(6))
  return [minutes ? minutes + ' min' : '', seconds || !minutes ? seconds + ' s' : ''].filter(Boolean).join(' ')
}

const maxVoidS = 14
const maxPassageS = 12

/** A piecewise presentation clock. Hold very brief liquid releases in view and
 * condense long emissions. The solver still receives every original fixed step. */
function pacing(events: ScriptEvent[], durationS: number) {
  const zero = new Map<ScriptEvent, { t0: number; t1: number }[]>()
  const spans = events.flatMap(e => {
    if (e.kind !== 'urine' && e.kind !== 'stool') return []
    const length = e.t1 - e.t0
    if (length <= 0) return []
    const wanted = e.kind === 'urine' ? Math.min(maxVoidS, length)
      : Math.max(e.bristol >= 6 ? Math.min(2.5, length * 8) : 0, Math.min(maxPassageS, length))
    if (e.kind === 'urine') {
      const gaps: { t0: number; t1: number }[] = []
      for (let i = 1; i < e.curve.length; i++) {
        const a = e.curve[i - 1]!, b = e.curve[i]!
        if (a.q !== 0 || b.q !== 0 || b.t <= a.t) continue
        const last = gaps.at(-1)
        if (last && last.t1 === a.t) last.t1 = b.t
        else gaps.push({ t0: a.t, t1: b.t })
      }
      const on = length - gaps.reduce((n, g) => n + g.t1 - g.t0, 0)
      if (on > 0 && gaps.length) {
        zero.set(e, gaps)
        const capped = gaps.map(g => Math.min(1.16, (g.t1 - g.t0) * wanted / length))
        const sum = capped.reduce((a, b) => a + b, 0)
        const budget = Math.min(wanted * .28, sum)
        const activeRatio = (wanted - budget) / on
        const parts: { t0: number; t1: number; ratio: number }[] = []
        let start = e.t0
        for (const [i, g] of gaps.entries()) {
          if (g.t0 > start) parts.push({ t0: start, t1: g.t0, ratio: activeRatio })
          parts.push({ ...g, ratio: capped[i]! * budget / (sum * (g.t1 - g.t0)) })
          start = g.t1
        }
        if (start < e.t1) parts.push({ t0: start, t1: e.t1, ratio: activeRatio })
        return parts
      }
    }
    // A real-speed void still constrains the clock when a brief release overlaps it.
    return [{ t0: e.t0, t1: e.t1, ratio: wanted / length }]
  })
  const edges = [...new Set([0, durationS, ...spans.flatMap(s => [s.t0, s.t1])])].sort((a, b) => a - b)
  const forward: Clock = { timeline: [{ simT: 0, realT: 0 }] }
  const intervals = edges.slice(1).map((end, i) => {
    const start = edges[i]!
    const ratios = spans.filter(s => s.t0 < end && s.t1 > start).map(s => s.ratio)
    return { start, end, seconds: (end - start) * (ratios.length ? Math.min(...ratios) : 1) }
  })
  // A simultaneous passage can compress an active lobe further. Budget
  // silent time against the active time that actually survived that overlap.
  for (const [event, gaps] of zero) {
    if (event.kind !== 'urine') continue
    let active = 0, silent = 0
    const paused = []
    for (const span of intervals) {
      if (span.start < event.t0 || span.end > event.t1) continue
      if (gaps.some(g => span.start >= g.t0 && span.end <= g.t1)) {
        silent += span.seconds
        paused.push(span)
      } else active += span.seconds
    }
    // Reserve one displayed tick per gap for the inclusive boundary caption.
    const allowance = Math.max(active * .04, active * .28 / .72 - gaps.length * SIM_DT)
    if (silent > allowance) for (const span of paused) span.seconds *= allowance / silent
  }
  let presentation = 0
  let changed = false
  for (const span of intervals) {
    changed ||= Math.abs(span.seconds - (span.end - span.start)) > 1e-10
    presentation += span.seconds
    forward.timeline.push({ simT: span.end, realT: presentation })
  }
  const clock: Clock = { timeline: forward.timeline.map(p => ({ simT: p.realT, realT: p.simT })) }
  return { forward, clock, changed }
}

/** HUD id and label of a span that only the reconstruction timeline supplies. */
export const REPLAY_INTERVAL_ID = REPLAY_INTERVAL_HUD_ID
export const REPLAY_INTERVAL_LABEL = 'Replay interval'
/** What a missing device duration is called when its span is shown as a replay interval. */
const notMeasuredContext: Record<string, string> = {
  'Wrap-up': 'Wrap-up not measured',
  'Time to first movement': 'Time to first movement not measured',
  'Passing stool': 'Passing stool time not measured',
  'Urination': 'Urination length not measured',
}

/** The compiler ends every condensed-gap caption with "time compressed)", whether
 * it reads "(time compressed)" or "(measured; time compressed)". */
const COMPRESSED_CAPTION = /time compressed\)$/

function storyEvents(script: FlushScript, forward: Clock) {
  const stools = script.events.filter(e => e.kind === 'stool')
  const first = stools[0], last = stools.at(-1)
  const flush = script.events.find(e => e.kind === 'flush')
  const wrapRow = script.hud.find(h => h.id === M.stoolWrapUpTime)
  const active = script.hud.find(h => h.id === M.stoolActiveEvacuationTime)
  const untilFirst = script.hud.find(h => h.id === M.stoolTimeToFirst)
  const wrapStart = wrapRow?.t0 ?? script.hud.find(h => h.id === M.stoolTpWads)?.t0
  const events: ScriptEvent[] = []
  const layoutRows: HudItem[] = []
  function caption(t0: number, t1: number, label: string, metric: HudItem | undefined, fallbackS: number, compressed = true) {
    const observed = hudSeconds(metric)
    if (observed !== null && metric) {
      const provenance = inputsAreMadeUp(script) && metric.kind === 'measured' ? 'made-up input' : metric.kind
      events.push({ kind: 'caption', t0, t1, text: label + ' ' + elapsed(observed) +
        (compressed ? ' (time compressed)' : '') + ' (' + provenance + ')' })
      return
    }
    // No recorded duration: the span is only where the reconstruction placed
    // events. It never borrows the label of a device quantity (honesty F2).
    // A label that names a device duration gives way to "Replay interval"; a plain
    // layout label (for example "Interval before next event") is already honest.
    const context = Object.hasOwn(notMeasuredContext, label) ? notMeasuredContext[label] : undefined
    const row = { id: REPLAY_INTERVAL_ID, t0, t1, label: context ? REPLAY_INTERVAL_LABEL : label, value: String(Math.round(fallbackS)), unit: 's', kind: 'modeled' as const }
    layoutRows.push(row)
    events.push({ kind: 'caption', t0, t1, text: (context ? context + '; replay interval ' : label + ' ') +
      elapsed(Number(row.value)) + (compressed ? ' (time compressed)' : '') + ' (modeled)' })
  }
  let hasWrap = false
  let activeGap = false
  for (const e of script.events) {
    if (e.kind === 'caption' && COMPRESSED_CAPTION.test(e.text)) {
      const gap = realTimeAt(script, e.t1) - realTimeAt(script, e.t0)
      if (e.text.startsWith('Wrap-up ')) {
        caption(e.t0, e.t1, 'Wrap-up', wrapRow, gap)
        hasWrap = true
      } else if (e.text.startsWith(CAPTION_IDLE_TAIL + ' ')) {
        // A visit with no stool: the tail before the flush is layout, not a wrap-up.
        caption(e.t0, e.t1, CAPTION_IDLE_TAIL, undefined, gap)
      } else if (first && last && e.t0 >= first.t0 && e.t1 <= last.t1) {
        // The device reports the active phase as one duration, never as a
        // per-evacuation wait. One caption covers the whole phase below.
        activeGap = true
      } else if (first && Math.abs(e.t1 - first.t0) < 1e-6) {
        caption(e.t0, e.t1, 'Time to first movement', untilFirst, gap)
      } else {
        caption(e.t0, e.t1, 'Interval before next event', undefined, gap)
      }
      continue
    }
    if (e.kind === 'caption' && e.text === CAPTION_VOLUME_NOT_MEASURED) {
      // Detection is delivered even when the device supplied no volume.
      const kind = inputsAreMadeUp(script) ? 'made-up input' : 'measured'
      events.push({ ...e, text: e.text + ' (' + kind + ')' })
    } else if (e.kind === 'caption' && (e.text === CAPTION_STREAM_MODELED || e.text === CAPTION_STREAM_MODELED_FLOW_MEASURED)) {
      // A void without a usable volume is drawn as a modeled stream: the row carries the
      // modeled kind, never measured, whatever the inputs were.
      events.push({ ...e, text: e.text + ' (modeled)' })
    } else events.push(e)
    if (e.kind === 'urine' && realTimeAt(forward, e.t1) - realTimeAt(forward, e.t0) < e.t1 - e.t0 - 1e-6) {
      const rows = script.hud.filter(h => h.t0 === e.t0 && h.t1 === e.t1)
      const metric = [M.urineActiveTime, M.urineFlowTime].map(id => rows.find(h => h.id === id && hudSeconds(h) !== null)).find(Boolean)
      const drawn = realTimeAt(forward, e.t1) - realTimeAt(forward, e.t0)
      const stated = hudSeconds(metric) ?? Math.round(e.t1 - e.t0)
      caption(e.t0, e.t1, 'Urination', metric, e.t1 - e.t0, stated - drawn >= 0.5)
    }
  }
  if (first && last) {
    const drawn = realTimeAt(forward, last.t1) - realTimeAt(forward, first.t0)
    const observed = hudSeconds(active)
    const gap = realTimeAt(script, last.t1) - realTimeAt(script, first.t0)
    if (activeGap || (observed ?? gap) > drawn + 0.5) {
      caption(first.t0, last.t1, 'Passing stool', active, gap, (observed ?? gap) > drawn)
    }
  }
  if (!hasWrap && flush && wrapStart !== undefined && (hudSeconds(wrapRow) ?? 0) > flush.t - wrapStart) {
    caption(wrapStart, flush.t, 'Wrap-up', wrapRow, 0)
  }
  // Stable order keeps the compiler's tie break for physical events.
  events.sort((a, b) => startOf(a) - startOf(b) || Number(b.kind === 'caption') - Number(a.kind === 'caption'))
  return { events, hud: [...script.hud, ...layoutRows] }
}

const stoolTimes = [M.stoolTimeToFirst, M.stoolActiveEvacuationTime, M.stoolWrapUpTime] as const

/** When the device supplies a complete partition of elapsed time, anchor the
 * clock to the phase boundaries. A drawing's extrusion duration cannot stand
 * in for the time spent passing stool. Inconsistent observations stay separate. */
function measuredPhaseClock(script: FlushScript): FlushScript['timeline'] {
  const durations = stoolTimes.map(id => script.hud.find(h => h.id === id && h.kind === 'measured'))
  const before = hudSeconds(durations[0]), active = hudSeconds(durations[1]), wrap = hudSeconds(durations[2])
  if (before === null || active === null || wrap === null || Math.abs(before + active + wrap - script.realDurationS) > 0.01) {
    return script.timeline
  }
  const stool = script.events.filter(e => e.kind === 'stool')
  const first = stool[0], last = stool.at(-1)
  const flush = script.events.find(e => e.kind === 'flush')
  if (!first || !last || !flush || Math.abs(last.t1 - (durations[2]?.t0 ?? -1)) > 1e-6) return script.timeline
  const anchors = [
    { simT: 0, realT: 0 }, { simT: first.t0, realT: before },
    { simT: last.t1, realT: before + active }, { simT: flush.t, realT: script.realDurationS },
    { simT: script.durationS, realT: script.realDurationS },
  ]
  const knots = [...new Set([...script.timeline, ...anchors].map(p => p.simT))].sort((a, b) => a - b)
  return knots.map(simT => {
    const edge = anchors.findIndex(p => p.simT >= simT)
    const b = anchors[edge]!
    if (b.simT === simT) return { ...b }
    const a = anchors[edge - 1]!
    const from = realTimeAt(script, a.simT), to = realTimeAt(script, b.simT)
    const fraction = to > from ? (realTimeAt(script, simT) - from) / (to - from) : (simT - a.simT) / (b.simT - a.simT)
    return { simT, realT: a.realT + fraction * (b.realT - a.realT) }
  })
}

export function narrativeScript(compiled: FlushScript, session?: DerivedSession): NarrativeScript {
  const { forward, clock, changed } = pacing(compiled.events, compiled.durationS)
  const urinations = compiled.events.filter(e => e.kind === 'urine')
  const hud = compiled.hud.map(h => {
    if (h.id === 'hud.urine.replay_length' && h.t0 !== undefined && h.t1 !== undefined) {
      const modelS = h.t1 - h.t0
      const screenS = realTimeAt(forward, h.t1) - realTimeAt(forward, h.t0)
      const adjustment = h.value.includes('flow drawn faster') ? 'flow drawn faster to preserve volume' : 'pauses shortened'
      return { ...h, label: h.label.replace('Replay length', 'Flow model and playback'),
        value: elapsed(modelS) + ' in the flow model (' + adjustment + '). ' + elapsed(screenS) + ' on the replay clock.' }
    }
    const stoolTime = stoolTimes.some(id => id === h.id)
    if (!stoolTime && h.id !== M.urineActiveTime && h.id !== M.urineFlowTime) return h
    const event = !stoolTime && urinations.find(e => e.t0 === h.t0 && e.t1 === h.t1)
    const record = stoolTime ? session?.metrics[h.id] : event
      ? session?.voids.find(v => v.index === event.voidIndex)?.metrics[h.id] : undefined
    if (record?.v === null) return { ...h, value: 'not measured (' + (record.reason ?? 'no usable reading') + ')', unit: '' }
    const value = hudSeconds(h)
    // Long voids are displayed to the nearest whole second in both places.
    const shown = !stoolTime && value !== null && value >= 60 ? String(Math.round(value)) : h.value
    return { ...h, kind: record?.kind ?? h.kind, value: shown }
  })
  const observed = { ...compiled, hud }
  const story = { ...observed, timeline: measuredPhaseClock(observed) }
  const source = { ...story, ...storyEvents(story, forward) }
  if (!changed) return source
  const at = (t: number) => realTimeAt(forward, t)
  const curve = (points: CurvePoint[]) => points.map(p => ({ ...p, t: at(p.t) }))
  // Consumers of presentation time include the scrubber, transcript and offline
  // audio sampler. Never feed these warped timestamps to a physics solver.
  const projected = source.events.map((e): ScriptEvent => {
    if (e.kind === 'flush' || e.kind === 'paper') return { ...e, t: at(e.t) }
    const window = { t0: at(e.t0), t1: at(e.t1) }
    if (e.kind !== 'urine') return { ...e, ...window }
    return { ...e, ...window, curve: curve(e.curve), envelope: e.envelope && { lo: curve(e.envelope.lo), hi: curve(e.envelope.hi) } }
  })
  const knots = [...new Set([...source.timeline, ...forward.timeline].map(p => p.simT))].sort((a, b) => a - b)
  return { ...source, events: projected, durationS: at(source.durationS),
    timeline: knots.map(t => ({ simT: at(t), realT: realTimeAt(source, t) })),
    hud: source.hud.map(h => ({ ...h, ...(h.t0 === undefined ? {} : { t0: at(h.t0) }), ...(h.t1 === undefined ? {} : { t1: at(h.t1) }) })),
    playback: { source, clock } }
}
