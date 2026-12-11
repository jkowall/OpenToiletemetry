import type { DerivedSession } from '../../src/contracts/derived.ts'
import { M } from '../../src/contracts/metric-ids.ts'
import type { NarrativeScript } from './narrative.ts'
import { DRAWN_FLOW_ACTIVE_TIME_LABEL, describeEvents, endOf, noBandSuffix, startOf } from '#source/ui-core/replay/describe.ts'

const CAPPED_REASON = 'a drawing choice to keep the replay short, not an estimate'

/** Keep the number, replace any reason in parentheses with the capped-drawing one. */
function withCappedReason(value: string): string {
  return value.replace(/\s*\(.*\)\s*$/, '') + noBandSuffix(CAPPED_REASON)
}

/** Keep the compiler's recorded, derived and capped drawing values distinct. A missing
 * average flow stays "not measured"; no drawing value replaces it. */
export function eventDescriptions(script: NarrativeScript, session: DerivedSession | null) {
  const source = script.playback?.source ?? script
  return describeEvents(source, session).map(original => {
    const displayed = script.events[original.index]!
    const item = { ...original, t0: startOf(displayed), t1: endOf(displayed) }
    if (displayed.kind === 'stool') {
      // Read the compiler's dimension rows. Event drawing parameters can
      // describe mesh geometry even when both physical metrics are unavailable.
      const dimensions = source.hud.filter(h => (h.id === M.stoolLength || h.id === M.stoolExtrusionSpeed) &&
        h.unit === '' && (h.t0 === undefined || h.t0 <= original.t0) && (h.t1 === undefined || h.t1 >= original.t0))
      const noDimensions = dimensions.length === 2
      const facts = item.facts.filter(f => !(noDimensions && f.kind === 'modeled' &&
        (f.label === 'Pieces' || /^Diameter(?:$| \()/.test(f.label)))).map(f => {
        const id = f.label.startsWith('Length') ? M.stoolLength : f.label === 'Extrusion speed' ? M.stoolExtrusionSpeed : undefined
        const row = id && dimensions.find(h => h.id === id)
        // The compiler emits a unitless reason for an unavailable dimension.
        // A formed release has its own length and actual (possibly capped) speed.
        if (!row) return f
        return { ...f, id: row.id, label: row.label, value: row.value, kind: row.kind, unavailable: true }
      })
      return { ...item, facts, note: noDimensions ? 'The Bristol type and reported classes guide the reconstructed release.' : item.note }
    }
    if (displayed.kind !== 'urine' || !script.playback) return item
    const shortened = script.hud.some(h => h.id === 'hud.urine.replay_length' && h.t0 === item.t0 &&
      h.t1 === item.t1 && h.value.includes('flow drawn faster'))
    if (displayed.avgFlowSource !== 'active-time') {
      return { ...item, facts: item.facts.map(f => f.label.startsWith('Average flow drawn (capped')
        ? { ...f, label: 'Average flow in capped model' }
        : f.label.startsWith('Flow time drawn (capped') ? { ...f, label: 'Flow time in capped model' } : f) }
    }
    // Honesty F1: a void without device flow keeps its "Average flow: not measured"
    // fact. The drawing rate keeps its own label and never takes the urine.flow.avg id.
    // When the replay also caps a long void, the drawn rate and duration are no longer
    // volume / active time: they are drawing choices, labelled as such.
    if (!shortened) return item
    return { ...item, facts: item.facts.map(f => f.label === DRAWN_FLOW_ACTIVE_TIME_LABEL
      ? { ...f, label: 'Drawn flow rate in capped model', kind: 'modeled' as const, value: withCappedReason(f.value) }
      : f.label === 'Stream drawn for'
        ? { ...f, label: 'Stream drawn for (capped model)', value: withCappedReason(f.value) }
        : f) }
  })
}
