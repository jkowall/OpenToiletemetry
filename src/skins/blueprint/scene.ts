/** Read-only queries over the script at a given sim time. */
import type { CaptionEvent, FlushScript, HudItem, ScriptEvent, StoolEvent, UrineEvent } from '../../contracts/script.ts'
import { num } from './format.ts'
import { hudWithProvenance } from '../shared/scene-info.ts'

function eventsOf(script: FlushScript): readonly ScriptEvent[] {
  return Array.isArray(script.events) ? script.events : []
}

/** HUD items whose window contains t (inclusive). An omitted bound is open. */
export function hudItemsAt(script: FlushScript, t: number): HudItem[] {
  const items = hudWithProvenance(script)
  return items.filter((item) => {
    if (!item || typeof item !== 'object') return false
    const lo = num(item.t0, -Infinity)
    const hi = num(item.t1, Infinity)
    return t >= lo && t <= hi
  })
}

/** Captions active at t: t0 <= t < t1. */
export function captionsAt(script: FlushScript, t: number): CaptionEvent[] {
  return eventsOf(script).filter(
    (ev): ev is CaptionEvent => ev?.kind === 'caption' && t >= num(ev.t0, Infinity) && t < num(ev.t1, -Infinity),
  )
}

/** The urine event emitting at t (the latest-starting one if several overlap), or null. */
export function activeUrineEvent(script: FlushScript, t: number): UrineEvent | null {
  let found: UrineEvent | null = null
  for (const ev of eventsOf(script)) {
    if (ev?.kind === 'urine' && t >= num(ev.t0, Infinity) && t <= num(ev.t1, -Infinity)) found = ev
  }
  return found
}

export function eventAt(script: FlushScript, index: number): ScriptEvent | undefined {
  if (!Number.isInteger(index) || index < 0) return undefined
  return eventsOf(script)[index]
}

export function stoolEventAt(script: FlushScript, index: number): StoolEvent | null {
  const ev = eventAt(script, index)
  return ev?.kind === 'stool' ? ev : null
}
