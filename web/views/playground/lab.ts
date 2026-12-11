import type { MetricDef } from '../../../src/contracts/derived.ts'
import type { FlushScript } from '../../../src/contracts/script.ts'
import { compilePlayground, type CompileOutcome } from '#source/ui-core/replay/compile.ts'
import { posterTime, type ReplayFact } from '#source/ui-core/replay/describe.ts'
import {
  DEFAULT_INPUTS, sanitizeInputs, typedInputIds, type PlaygroundInputs,
} from '#source/ui-core/replay/playground.ts'
import { narrativeScript } from '../../lib/narrative.ts'
import { eventDescriptions } from '../../lib/replay-description.ts'

type Field = keyof PlaygroundInputs
export type EditInput = <K extends Field>(key: K, value: PlaygroundInputs[K]) => void
type Focus = 'urine' | 'stool' | 'paper'
export type LabInputs = {
  inputs: PlaygroundInputs
  touched: ReadonlySet<Field>
  focus: Focus
  preset: string | null
}

interface Preset {
  name: string
  detail: string
  icon: string
  values: Partial<PlaygroundInputs>
  focus: Focus
}

export const PRESETS: readonly Preset[] = [
  { name: 'Reference run', detail: 'Seated, combined session', icon: 'playground', values: {}, focus: 'urine' },
  { name: 'Standing stream', detail: 'A single standing void', icon: 'flow',
    values: { urineMl: 450, qAvgMlS: 16, qMaxMlS: 28, posture: 'standing', stool: false, paperWads: 0 }, focus: 'urine' },
  { name: 'Float test', detail: 'Small, floating pellets', icon: 'stool',
    values: { urineMl: 0, posture: 'seated', stool: true, bristol: 1, size: 'small', buoyancy: 'floating', paperWads: 1 }, focus: 'stool' },
  { name: 'Liquid release', detail: 'Large, liquid evacuation', icon: 'hydration',
    values: { urineMl: 0, posture: 'seated', stool: true, bristol: 7, size: 'large', buoyancy: 'mixed', paperWads: 4 }, focus: 'stool' },
]

export function presetInputs(preset = PRESETS[0]!): LabInputs {
  return { inputs: sanitizeInputs({ ...DEFAULT_INPUTS, ...preset.values }), touched: new Set(Object.keys(preset.values) as Field[]),
    focus: preset.focus, preset: preset.name }
}

export function editInput<K extends Field>(state: LabInputs, key: K, value: PlaygroundInputs[K]): LabInputs {
  if (state.inputs[key] === value) return state
  const next = { ...state.inputs, [key]: value }
  const touched = new Set(state.touched).add(key)
  if (key === 'qMaxMlS' && next.qAvgMlS > next.qMaxMlS) next.qAvgMlS = next.qMaxMlS
  const inputs = sanitizeInputs(next)
  // An automatically linked flow limit is calculated from the edited input.
  if (key === 'qAvgMlS' && inputs.qMaxMlS !== state.inputs.qMaxMlS) touched.add('qMaxMlS')
  if (key === 'qMaxMlS' && inputs.qAvgMlS !== state.inputs.qAvgMlS) touched.add('qAvgMlS')
  let focus = state.focus
  if (['urineMl', 'qAvgMlS', 'qMaxMlS', 'posture'].includes(key)) focus = 'urine'
  if (['stool', 'size', 'buoyancy', 'bristol'].includes(key)) focus = 'stool'
  if (key === 'paperWads') focus = 'paper'
  return { inputs, touched, focus, preset: null }
}

/** Point the edited preview at the affected event, even if there is a long void before it. */
export function previewTime(script: FlushScript, focus: Focus): number {
  const events = script.events.filter(e => e.kind === focus)
  return posterTime(events.length ? { events, durationS: script.durationS } : script)
}

export function markDefaults<T extends Pick<ReplayFact, 'kind' | 'id' | 'label'>>(rows: readonly T[], editedIds: ReadonlySet<string>): T[] {
  return rows.map(row => row.kind === 'measured' && row.id && !editedIds.has(row.id) && !row.label.endsWith(' (default input)')
    ? { ...row, label: row.label + ' (default input)' } : row)
}

// Session descriptions also serve device replays. Only their device-specific wording
// changes here; the numeric facts, guard reasons and uncertainty come from the engine.
function inputWording(text: string): string {
  return text.replaceAll('faster than measured', 'faster than the made-up flow')
    .replaceAll('the measured peak flow', 'the made-up peak flow')
}

export function labEvents(script: FlushScript, editedIds: ReadonlySet<string>) {
  return eventDescriptions(script, null).map(item => ({
    ...item,
    note: item.kind === 'urine' ? 'The reconstructed curve uses the made-up volume and flow inputs.'
      : item.kind === 'stool' ? 'The replay uses the made-up Bristol type and size classes.' : item.note,
    facts: markDefaults(item.facts, editedIds).map(f => ({ ...f, label: inputWording(f.label), value: inputWording(f.value) })),
  }))
}

export function compileLab(state: LabInputs, registry: MetricDef[]): CompileOutcome {
  const result = compilePlayground(state.inputs, registry)
  if (!result.ok) return result
  // The footer survives a hidden HUD, a late flush-only frame and the share-card layout.
  return { ok: true, script: narrativeScript({ ...result.script, disclaimer: 'Driven by the made-up inputs on this page, not by your data. ' + result.script.disclaimer,
    hud: markDefaults(result.script.hud, typedInputIds(state.touched)).map(row => ({ ...row, value: inputWording(row.value) })) }) }
}
