import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import type { DerivedDataset } from '../../src/contracts/derived.ts'
import { compileForDataset } from '#source/ui-core/replay/compile.ts'
import { createRecordingContext } from '../../src/skins/clay/recording-context.ts'
import { createKinematicSolver } from '../../src/sim/index.ts'
import { narrativeScript } from '../lib/narrative.ts'
import { eventDescriptions } from '../lib/replay-description.ts'
import { shareCardSkin } from '../replay/export-skins.ts'
import { stagePieceReadouts } from './piece-readouts.ts'
import { createLabels } from './labels.ts'

const demo: DerivedDataset = JSON.parse(readFileSync(new URL('../../fixtures/demo/derived.json', import.meta.url), 'utf8'))
const id = 'hud.stool.pieces'

function example(prefix: string) {
  const visit = demo.sessions.find(s => s.id.startsWith('SE-' + prefix))!
  const compiled = compileForDataset(visit, demo)
  if (!compiled.ok) throw Error(compiled.error)
  const script = narrativeScript(compiled.script, visit)
  return { script, items: eventDescriptions(script, visit) }
}

it('uses per-evacuation counts in the transcript and the total across the long-stool HUD window', () => {
  const { script, items } = example('2cad6bce')
  const display = stagePieceReadouts(script)
  const row = display.script.hud.find(h => h.id === id)!
  expect(row).toMatchObject({ kind: 'modeled', t0: 4, t1: 31 })
  expect(row.value).toContain('Across evacuations, 8 modeled, 4 drawn in 3D')
  expect(row.value).toContain('modeled length is over 20 cm')
  const facts = display.eventItems(items).flatMap(i => i.facts)
  expect(facts.filter(f => f.label === 'Pieces').map(f => f.value)).toEqual(Array(2).fill('4 modeled, 2 drawn in 3D (no band available for drawing counts)'))
  expect(facts.find(f => f.id === id)?.value).toBe(row.value)
  expect(script.hud.find(h => h.id === id)?.value).toMatch(/^drawn in 4 pieces/)
})

it('scopes soft-blob counts to each evacuation and leaves an ungrouped 3D replay intact', () => {
  const soft = example('ebe92487')
  const rows = stagePieceReadouts(soft.script).script.hud.filter(h => h.id === id)
  expect(rows).toHaveLength(2)
  const expected = soft.script.events.filter(e => e.kind === 'stool').map(e => [e.t0, e.t1])
  expect(rows.map(row => [row.t0, row.t1])).toEqual(expected)
  expect(rows.every(h => h.kind === 'modeled' && h.value.includes('9 modeled, 5 drawn in 3D'))).toBe(true)
  const ungrouped = example('e70bd75a')
  const unchanged = stagePieceReadouts(ungrouped.script)
  expect(unchanged.script).toBe(ungrouped.script)
  expect(unchanged.eventItems(ungrouped.items)).toBe(ungrouped.items)
})

it('burns the 3D count only for a grouped 3D export and keeps the 2D wording', () => {
  const { script } = example('08ebde3a')
  const source = { ...script, hud: script.hud.filter(h => h.id === id) }
  const solver = createKinematicSolver()
  solver.reset(source)
  for (const mode of ['2d','3d'] as const) {
    const rec = createRecordingContext(), labels = createLabels(mode)
    labels.prepare(rec.ctx, 1600, 1000, source, 8, true)
    labels.paint(rec.ctx, 1600, 1000, true)
    const words = rec.texts().join(' ').replaceAll('\u00a0', ' ')
    const expected = mode === '3d' ? '4 modeled, 2 drawn in 3D' : 'drawn in 4 pieces'
    expect(words).toContain(expected)
    expect(words).toContain('~  modeled')
    const card = createRecordingContext()
    shareCardSkin({ id: mode === '3d' ? 'stage3d' : 'cutaway', name: 'Fixture', draw() {} }).draw(card.ctx,
      { width: 1200, height: 630, dpr: 1 }, { ...solver.snapshot(), t: 8 }, solver.geometry, source, { hud: true, burnLabels: true })
    expect(card.texts().join(' ')).toContain(expected)
  }
})
