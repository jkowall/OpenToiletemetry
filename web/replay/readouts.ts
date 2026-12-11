import { TICKS_PER_SECOND } from '../../src/contracts/emission.ts'
import type { FlushScript } from '../../src/contracts/script.ts'
import { realClockMeasured } from '../../src/skins/shared/scene-info.ts'
import { scriptFlushS } from '../../src/audio/index.ts'
import { captionParts } from '../lib/narrative.ts'
import type { HudReadout, ReadoutFact } from '../lib/hud.ts'
import type { ReplayItem } from '#source/ui-core/replay/describe.ts'

export const laneNames = { urine: 'Urination', stool: 'Evacuation', paper: 'Paper', flush: 'Flush', caption: 'Caption' } as const
export function eventTitle(item: ReplayItem): string {
  if (item.kind !== 'caption') return item.title
  const caption = captionParts(item.note ?? '').text
  return caption.split(/[,;]|\.\s/, 1)[0]?.trim() || 'Replay note'
}
export function spokenTitle(item: ReplayItem): string {
  if (item.kind !== 'caption') return item.title
  const caption = captionParts(item.note ?? '')
  return eventTitle(item) + (caption.kind ? ' (' + (caption.kind === 'input' ? 'made-up input' : caption.kind) + ')' : '')
}

/** A phase caption may span several releases. Prefer the most recent physical
 * event while it is visible, then describe the phase between releases. */
export function currentEvent(items: readonly ReplayItem[], time: number, flushS: number) {
  let physical: ReplayItem | undefined, caption: ReplayItem | undefined
  for (const item of items) {
    if (item.t0 > time) break
    const end = item.kind === 'flush' ? item.t0 + flushS : item.kind === 'paper' ? item.t0 + 1 : item.t1
    if (time >= end) continue
    if (item.kind === 'caption') caption = item
    else physical = item
  }
  return physical ?? caption
}

// Captions retain their original indices for the solver, trace and spoken clock.
// A transcript disclosure owns the captions that explain its release.
export function transcriptRows(items: readonly ReplayItem[]) {
  const attached = new Map<ReplayItem, ReplayItem[]>()
  const merged = new Set<ReplayItem>()
  for (const caption of items) {
    if (caption.kind !== 'caption') continue
    const owners = items.filter(item => item.kind !== 'caption' && item.t0 === caption.t0)
    const owner = owners.find(item => item.t1 === caption.t1) ??
      owners.find(item => item.kind === 'stool' && caption.note?.startsWith('Passing stool')) ??
      owners.find(item => item.t1 >= caption.t1 && item.t1 > item.t0)
    if (!owner) continue
    attached.set(owner, [...(attached.get(owner) ?? []), caption])
    merged.add(caption)
  }
  return items.filter(item => !merged.has(item)).map(item => ({ item, captions: attached.get(item) ?? [] }))
}

export function traceRows(items: ReplayItem[], script: FlushScript) {
  const duration = script.durationS
  const flushS = scriptFlushS(script)
  return Object.entries(laneNames).flatMap(([kind, label]) => {
    const segments = items.filter(item => item.kind === kind).map(item => {
      const left = 100 * item.t0 / Math.max(0.01, duration)
      const end = item.kind === 'flush' ? Math.min(duration, item.t0 + flushS) : item.t1
      return { item, left, width: Math.max(0, Math.min(100 - left, 100 * (end - item.t0) / Math.max(0.01, duration))) }
    })
    return segments.length ? [{ kind, label, segments }] : []
  })
}

type Segment = ReturnType<typeof traceRows>[number]['segments'][number]

/** Preserve the actual marker positions. Hit regions can share a button when
 * starts fall less than a finger width apart. The transcript retains each jump. */
export function traceTargets(segments: readonly Segment[], laneWidth: number) {
  const width = Math.max(24, laneWidth)
  const result: { start: number; end: number; items: ReplayItem[] }[] = []
  let lastStart = -Infinity
  for (const {item, left, width: span} of segments) {
    const start = Math.min(width - 24, Math.max(0, width * left / 100 - 12))
    const end = Math.min(width, Math.max(start + 24, width * (left + span) / 100))
    const previous = result.at(-1)
    if (previous && start < lastStart + 24) {
      previous.items.push(item)
      previous.end = Math.max(previous.end, end)
    } else {
      if (previous) previous.end = Math.min(previous.end, start)
      result.push({ start, end, items: [item] })
    }
    lastStart = start
  }
  return result
}

/** Snapshot ticks use half-open ranges. Build the HUD lists once, not on every frame. */
export function hudWindows(rows: readonly HudReadout[]) {
  const boundaries = new Set([0])
  for (const row of rows) {
    if (row.t0 !== undefined) boundaries.add(Math.ceil(row.t0 * TICKS_PER_SECOND))
    if (row.t1 !== undefined) boundaries.add(Math.floor(row.t1 * TICKS_PER_SECOND) + 1)
  }
  const windows = [...boundaries].sort((a,b) => a-b).map(tick => {
    const t = tick / TICKS_PER_SECOND
    const facts: ReadoutFact[] = rows.filter(h => (h.t0 === undefined || t >= h.t0) && (h.t1 === undefined || t <= h.t1))
      .map(h => ({ id:h.id, label:h.label, value:h.unit ? h.value + ' ' + h.unit : h.value, kind:h.kind, note:h.note }))
    return { tick, facts }
  })
  return (time: number) => {
    const tick = Math.round(time * TICKS_PER_SECOND)
    let lo = 0, hi = windows.length
    while (hi - lo > 1) {
      const mid = (hi + lo) >>> 1
      if (windows[mid]!.tick <= tick) lo = mid
      else hi = mid
    }
    return windows[lo]!.facts
  }
}

/** The compiler inserts flat real-time segments wherever the reconstructed clock is held. */
export function heldClock(script: FlushScript, time: number): string {
  if (!realClockMeasured(script)) return ''
  const points = script.timeline
  const upper = points.findIndex((p,i) => i > 0 && time < p.simT)
  const i = upper < 0 ? points.length - 1 : upper
  const before = points[i - 1], after = points[i]
  if (!before || !after || before.realT !== after.realT) return ''
  if (time === 0 && script.realDurationS === 0) return 'held'
  if (before.realT === script.realDurationS) return 'held at end'
  return before.realT === 0 ? 'held at start' : 'held'
}
