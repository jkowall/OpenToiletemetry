import { totalTicks } from '../contracts/emission.ts'
import type { FlushScript } from '../contracts/script.ts'
import type { CollectFxFn, Solver, TickFx } from '../contracts/sim.ts'

/**
 * Run a solver over a whole script and return every effect in order. Each effect is
 * tagged with the tick of the state it first appears in (snapshot.tick right after the
 * step that raised it), which is the same tick the Player reports it on.
 */
export const collectFx: CollectFxFn = (solver: Solver, script: FlushScript): TickFx[] => {
  solver.reset(script)
  const out: TickFx[] = []
  const n = totalTicks(script.durationS)
  for (let k = 0; k < n; k++) {
    solver.step()
    const snap = solver.snapshot()
    for (const fx of snap.fx) out.push({ ...fx, tick: snap.tick })
  }
  return out
}
