import { readFileSync } from 'node:fs'
import { Vector3, type Mesh } from 'three'
import { expect, it } from 'vitest'
import type { DerivedDataset } from '../../src/contracts/derived.ts'
import { flushWindowTicks } from '../../src/script/tail.ts'
import { createKinematicSolver } from '../../src/sim/index.ts'
import { compileForDataset } from '#source/ui-core/replay/compile.ts'
import { createMatter } from './matter.ts'
import { bowlProfile, bowlRadius, ringAt } from './profile.ts'
import { createBodyPlacement, pieceDimensions } from './spine.ts'
import { visualPieces } from './visual-pieces.ts'
import { trapPassage } from './passage.ts'
import { createFlushMotion } from './flush-motion.ts'

const demo = JSON.parse(
  readFileSync(new URL('../../fixtures/demo/derived.json', import.meta.url), 'utf8')
) as DerivedDataset
function setup(id: string) {
  const visit = demo.sessions.find((s) => s.id.startsWith('SE-' + id))!
  const compiled = compileForDataset(visit, demo)
  if (!compiled.ok) throw Error(compiled.error)
  const script = compiled.script,
    solver = createKinematicSolver()
  solver.reset(script)
  return { script, solver, rings: bowlProfile(solver.geometry), window: flushWindowTicks(script) }
}

it.each(['b21086de', '08ebde3a', 'e70bd75a'])(
  'carries %s below the falling surface as its queue clears the intake',
  (id) => {
    const { script, solver, rings, window } = setup(id)
    const matter = createMatter(),
      ring = { x: 0, y: 0, r: 0 }
    let submerged = 0,
      lowest = Infinity,
      highestAboveWater = -Infinity
    try {
      const mesh = matter.group.getObjectByName('Stool bodies') as Mesh
      while (solver.snapshot().tick < window.startTick + window.lengthTicks) {
        solver.step()
        const snap = solver.snapshot()
        if (snap.tick < window.startTick || !snap.bowl.flush || snap.tick % 7) continue
        matter.update(snap, script, solver.geometry, 'low', false, 1, rings)
        if (!mesh.visible) continue
        const position = mesh.geometry.getAttribute('position'),
          index = mesh.geometry.index!
        for (let i = 0; i < mesh.geometry.drawRange.count; i += 3) {
          const j = index.getX(i),
            y = position.getY(j),
            z = position.getZ(j)
          if (z > 0) continue
          lowest = Math.min(lowest, y)
          if (y < rings[0]!.y) continue
          ringAt(rings, y, ring)
          if (bowlRadius(ring, position.getX(j) - ring.x, z) > ring.r * 0.99) continue
          // The four floating pieces can support each other as the water falls.
          // packing.test.ts checks those exposed vertices against the lower mesh.
          if (id !== 'e70bd75a' || snap.tick >= window.startTick + 0.25 * window.lengthTicks) {
            highestAboveWater = Math.max(highestAboveWater, y - snap.bowl.waterLevel)
          }
          submerged++
        }
      }
      expect(submerged).toBeGreaterThan(0)
      expect(highestAboveWater).toBeLessThanOrEqual(0.01)
      expect(lowest).toBeLessThan(rings[0]!.y - 2)
    } finally {
      matter.dispose()
    }
  }
)

it('keeps the long B4 sweep continuous at the turn into the intake', () => {
  const { script, rings } = setup('b21086de')
  const plan = visualPieces(script),
    piece = plan.all[0]!
  const dims = pieceDimensions(piece.body, piece.diameter, piece.length, piece.length)
  const deposited = createBodyPlacement().rest(
    0,
    piece.body.id,
    piece.body.bristol,
    dims,
    script.seed,
    false,
    rings,
    plan.groupPlan
  )
  const motion = createFlushMotion()
  // The checker observed a sharp hinge in this frame before the lower cap
  // reached the trap. Evaluate the actual axis at equal material intervals.
  motion.begin(rings, 0.65, 0.18, 1)
  const arc = motion.place(deposited.arc, dims.nominalRadius, 0, false, dims.capReach)!
  const intervals = 48,
    step = dims.axisLength / intervals
  const points = Array.from({ length: intervals + 1 }, (_, i) => arc.point(i / intervals, new Vector3()))
  const tangents = points.slice(1).map((p, i) => p.clone().sub(points[i]!).normalize())
  const length = points.slice(1).reduce((total, p, i) => total + p.distanceTo(points[i]!), 0)
  expect(Math.abs(length - dims.axisLength) / dims.axisLength).toBeLessThan(0.01)
  for (let i = 1; i < tangents.length; i++) {
    const turn = tangents[i]!.angleTo(tangents[i - 1]!)
    expect(turn).toBeLessThan(step / (3 * dims.nominalRadius) + 0.01)
  }
})

it.each([
  ['b21086de', 17.1],
  ['060543bf', 106]
] as const)('keeps the entire moving %s solid inside the opened fixture', (id, time) => {
  const { script, solver, rings } = setup(id)
  while (solver.snapshot().tick < Math.round(time * 120)) solver.step()
  const matter = createMatter(),
    snap = solver.snapshot()
  const ring = { x: 0, y: 0, r: 0 }
  try {
    expect(snap.bowl.flush).toBeGreaterThan(0)
    matter.update(snap, script, solver.geometry, 'high', false, 1, rings)
    const mesh = matter.group.getObjectByName('Stool bodies') as Mesh
    const pos = mesh.geometry.getAttribute('position'),
      ix = mesh.geometry.index!
    const bore = trapPassage(rings[0]!).rings
    let worstWall = -Infinity
    for (let i = 0; i < mesh.geometry.drawRange.count; i++) {
      const j = ix.getX(i),
        y = pos.getY(j),
        z = pos.getZ(j)
      ringAt(rings, y, ring)
      const x = pos.getX(j)
      let gap = y >= rings[0]!.y ? bowlRadius(ring, x - ring.x, z) - ring.r : Infinity
      for (let k = 1; gap > 0 && k < bore.length; k++) {
        const a = bore[k - 1]!,
          b = bore[k]!,
          dx = b.x - a.x,
          dy = b.y - a.y
        const t = Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / (dx * dx + dy * dy)))
        const radial = Math.hypot(x - a.x - t * dx, y - a.y - t * dy, z / (a.depth + t * (b.depth - a.depth)))
        gap = Math.min(gap, radial - a.r - t * (b.r - a.r))
      }
      worstWall = Math.max(worstWall, gap)
    }
    expect(mesh.visible).toBe(true)
    expect(worstWall).toBeLessThan(0)
  } finally {
    matter.dispose()
  }
})

it('produces identical flush vertices on a cold seek, forward playback and rewind', () => {
  const { script, solver, rings, window } = setup('e70bd75a')
  const earlier = createMatter(),
    direct = createMatter()
  const at = (offset: number) => {
    while (solver.snapshot().tick < window.startTick + offset) solver.step()
    return structuredClone(solver.snapshot())
  }
  const first = at(9),
    middle = at(42),
    last = at(104)
  function verticesAt(matter: ReturnType<typeof createMatter>, frame: typeof first) {
    matter.update(frame, script, solver.geometry, 'high', false, 1, rings)
    const mesh = matter.group.getObjectByName('Stool bodies') as Mesh,
      ix = mesh.geometry.index!
    let used = 0
    for (let i = 0; i < mesh.geometry.drawRange.count; i++) used = Math.max(used, ix.getX(i) + 1)
    return mesh.geometry.getAttribute('position').array.slice(0, 3 * used)
  }
  try {
    verticesAt(earlier, first)
    const reference = verticesAt(direct, middle)
    expect(verticesAt(earlier, middle)).toEqual(reference)
    verticesAt(earlier, last)
    expect(verticesAt(earlier, middle)).toEqual(reference)
  } finally {
    earlier.dispose()
    direct.dispose()
  }
})
