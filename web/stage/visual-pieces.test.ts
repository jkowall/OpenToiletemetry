import { readFileSync } from 'node:fs'
import { Box3, Mesh, MeshStandardMaterial, Vector3 } from 'three'
import { expect, it } from 'vitest'
import type { DerivedDataset } from '../../src/contracts/derived.ts'
import { createKinematicSolver } from '../../src/sim/index.ts'
import { compileForDataset } from '#source/ui-core/replay/compile.ts'
import { createMatter } from './matter.ts'
import { BodyArc, pieceDimensions } from './spine.ts'
import { createFormedWriter } from './stool-shape.ts'
import { Surface } from './surface.ts'
import { visualPieces } from './visual-pieces.ts'

const dataset: DerivedDataset = JSON.parse(readFileSync(new URL('../../fixtures/demo/derived.json', import.meta.url), 'utf8'))

it.each(['08ebde3a', '46c980d7', '2cad6bce', '4c73cfdb', 'e70bd75a'])(
  'draws visibly different lengths and diameters in %s', prefix => {
    const session = dataset.sessions.find(s => s.id.startsWith('SE-' + prefix))!
    const compiled = compileForDataset(session, dataset)
    if (!compiled.ok) throw Error(compiled.error)
    const surface = new Surface(new MeshStandardMaterial()), write = createFormedWriter()
    try {
      for (const seed of [3, 31, 117, 719, 1541, 2711, 9013, 64177]) {
        const { all } = visualPieces({ ...compiled.script, seed })
        const lengths: number[] = [], widths: number[] = []
        for (const { body, length, diameter } of all) {
          // Align the generated pieces along x so a change of landing heading
          // cannot masquerade as a change of material length or thickness.
          const arc = new BodyArc(), dims = pieceDimensions(body, diameter, length, length)
          arc.length = dims.axisLength
          const rows = 3 * (body.segments - 1), caps = 8, sides = 32
          surface.begin(2 + (rows + 2 * caps - 1) * sides)
          write(surface, body.bristol, body.id, seed, sides, caps, rows, dims, arc)
          const size = surface.boundsFrom(0, new Box3()).getSize(new Vector3())
          lengths.push(size.x)
          widths.push(Math.sqrt(size.y * size.z))
          if (body.bristol === 3) expect(size.x/Math.sqrt(size.y*size.z)).toBeLessThan(6.1)
        }
        expect(Math.max(...lengths) / Math.min(...lengths)).toBeGreaterThan(1.24)
        expect(Math.max(...widths) / Math.min(...widths)).toBeGreaterThan(1.08)
      }
    } finally { surface.dispose() }
  })

it('keeps the same indexed Bristol 4 surface as more solver knots emerge and the piece lands', () => {
  const session = dataset.sessions.find(s => s.id.startsWith('SE-b21086de'))!
  const compiled = compileForDataset(session, dataset)
  if (!compiled.ok) throw Error(compiled.error)
  const script = compiled.script, solver = createKinematicSolver(), matter = createMatter()
  const event = script.events.find(e => e.kind === 'stool')!
  const times = [.1, .25, .4, .6, .8, 1].map(f => event.t0 + f * (event.t1 - event.t0))
  const sourceKnots = new Set<number>(), triangles = new Set<number>()
  solver.reset(script)
  try {
    for (const time of [...times, event.t1 + .15, event.t1 + .55]) {
      while (solver.snapshot().t < time) solver.step()
      const snap = solver.snapshot()
      sourceKnots.add(snap.bodies[0]!.segments)
      matter.update(snap, script, solver.geometry, 'high', false)
      const mesh = matter.group.getObjectByName('Stool bodies')
      if (!(mesh instanceof Mesh)) throw Error('Missing formed surface')
      expect(mesh.geometry.drawRange.count).toBeGreaterThan(0)
      triangles.add(mesh.geometry.drawRange.count / 3)
    }
    expect(sourceKnots.size).toBeGreaterThan(3)
    expect(triangles.size).toBe(1)
  } finally { matter.dispose() }
})
