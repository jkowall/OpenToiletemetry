import type { FlushScript, HudItem } from '../../src/contracts/script.ts'
import type { ReplayItem } from '#source/ui-core/replay/describe.ts'
import { visualPieces } from './visual-pieces.ts'

const pieceId = 'hud.stool.pieces'
const countNote = ' (no band available for drawing counts)'

interface Counts { modeled: number; drawn: number; t0: number; t1: number }

function wording(counts: Counts[]) {
  const modeled = counts.reduce((n, c) => n + c.modeled, 0)
  const drawn = counts.reduce((n, c) => n + c.drawn, 0)
  return (counts.length > 1 ? 'Across evacuations, ' : '') + modeled + ' modeled, ' + drawn + ' drawn in 3D'
}

/** Counts come from the same density-aware groups as the mesh. Only presentation
 * copies are changed. Original HUD windows and input provenance stay intact. */
export function stagePieceReadouts(script: FlushScript) {
  const counts = new Map<number, Counts>()
  for (const p of visualPieces(script).all) {
    const index = p.body.eventIndex
    const event = script.events[index]!
    if (event.kind !== 'stool') continue
    const c = counts.get(index) ?? { modeled: 0, drawn: 0, t0: event.t0, t1: event.t1 }
    c.modeled += p.last - p.first + 1
    c.drawn++
    counts.set(index, c)
  }
  const grouped = [...counts.values()].filter(c => c.modeled !== c.drawn)
  const replacements = new Map<HudItem, HudItem>()
  const covered = new Set<Counts>()
  let displayed = script
  if (grouped.length) {
    const hud = script.hud.map(row => {
      if (row.id !== pieceId || row.kind !== 'modeled' || !/^drawn in \d+ pieces\b/.test(row.value)) return row
      const window = [...counts.values()].filter(c => c.t0 >= (row.t0 ?? -Infinity) && c.t1 <= (row.t1 ?? Infinity))
      if (!window.some(c => c.modeled !== c.drawn)) return row
      window.forEach(c => covered.add(c))
      const replacement = { ...row, value: row.value.replace(/^drawn in \d+ pieces/, wording(window)) + countNote }
      replacements.set(row, replacement)
      return replacement
    })
    for (const c of grouped) {
      if (!covered.has(c)) hud.push({ id: pieceId, label: 'Pieces', kind: 'modeled', unit: '',
        value: wording([c]) + countNote, t0: c.t0, t1: c.t1 })
    }
    displayed = { ...script, hud }
  }
  function eventItems(items: ReplayItem[]) {
    if (!grouped.length) return items
    return items.map(item => {
      const count = counts.get(item.index)
      const facts = item.facts.map(fact => {
        if (fact.kind !== 'modeled' || fact.unavailable) return fact
        if (fact.id === pieceId) {
          for (const [before, after] of replacements) {
            if (fact.value.startsWith(before.value) && item.t1 >= (before.t0 ?? -Infinity) && item.t0 <= (before.t1 ?? Infinity))
              return { ...fact, value: after.value }
          }
        }
        if (count && count.modeled !== count.drawn && fact.label === 'Pieces') return { ...fact, value: wording([count]) + countNote }
        return fact
      })
      return { ...item, facts }
    })
  }
  return { script: displayed, eventItems }
}
