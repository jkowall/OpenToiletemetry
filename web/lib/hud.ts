import type { MetricKind } from '../../src/contracts/derived.ts'
import { M } from '../../src/contracts/metric-ids.ts'
import type { FlushScript, HudItem } from '../../src/contracts/script.ts'
import { hudWithProvenance } from '../../src/skins/shared/scene-info.ts'
import { asKind } from '#source/ui-core/lib/format.ts'
import { isPlaceholderValue, type ReplayFact } from '#source/ui-core/replay/describe.ts'
import { availableLabel } from './readout.ts'

export type ReadoutKind = MetricKind | 'unavailable'
export type HudReadout = Omit<HudItem, 'kind'> & { kind: ReadoutKind; note?: string }
export type ReadoutFact = Omit<ReplayFact, 'kind'> & { kind: ReadoutKind; note?: string; unavailable?: boolean }

export function safeKind(kind: unknown, value: unknown): ReadoutKind {
  // A number can have an explanatory parenthesis about a missing input; the
  // leading value is what determines whether this row has something to badge.
  return kind === 'unavailable' || typeof value !== 'string' || /^\s*not (?:applicable|modeled)\b/i.test(value) || isPlaceholderValue(value.split(/[,(;]/, 1)[0] ?? '')
    ? 'unavailable' : asKind(kind)
}

export function unavailableText(value: unknown): string {
  return (typeof value === 'string' && value.trim().replace(/drawn as /i, 'modeled as ')) || 'not measured'
}

/** Script facts can describe fixed drawing choices which have no modeled interval. */
export function intervalNote(f: Pick<ReadoutFact, 'id' | 'kind' | 'value' | 'note'>): string {
  if (f.note) return f.note
  if (f.kind !== 'modeled' || !/\d/.test(f.value) || /^#[\da-f]{6}$/i.test(f.value)) return ''
  if (f.id === 'hud.replay.interval') return 'Elapsed time on the reconstruction timeline. Event placement is modeled.'
  if (/\d\s+(?:to|through)\s+-?\d/i.test(f.value) || /no band available/i.test(f.value)) return ''
  return 'The script specifies one drawing value without a range.'
}

/** A metric can recur across voids. Only replace an unavailable readout with
 * a derived value of the same quantity from the same window. */
export function distinctReadouts<T extends ReadoutFact & { t0?: number; t1?: number }>(rows: readonly T[]): T[] {
  const key = (r: T) => JSON.stringify([r.id ?? r.label, r.t0, r.t1])
  const derived = new Set(rows.filter(r => safeKind(r.kind, r.value) === 'derived').map(key))
  return rows.filter(r => safeKind(r.kind, r.value) !== 'unavailable' || !derived.has(key(r)))
}

/** The live readouts. A void without a device flow keeps "Average flow: not measured"
 * (honesty F1): the rate the drawing uses (volume / active time) is not the average
 * flow, so it never takes the urine.flow.avg row. The event list names it on its own. */
export function replayHud(script: FlushScript): HudReadout[] {
  const rows = distinctReadouts(hudWithProvenance(script))
  return rows.map((h): HudReadout => {
    const dimensionReason = h.unit === '' && (h.id === M.stoolLength || h.id === M.stoolExtrusionSpeed)
    const kind = dimensionReason ? 'unavailable' : safeKind(h.kind, h.value)
    if (kind !== 'unavailable') return { ...h, kind }
    return { ...h, kind, label: availableLabel(h.label, false), value: unavailableText(h.value), unit: '' }
  })
}
