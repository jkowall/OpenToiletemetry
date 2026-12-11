import { MeshStandardMaterial, Vector3 } from 'three'
import type { FlushScript } from '../../src/contracts/script.ts'
import { flushWindowTicks } from '../../src/script/tail.ts'
import { createFlushMotion, type FlushPose } from './flush-motion.ts'
import { createBodyPlacement, pieceDimensions } from './spine.ts'
import { createFormedWriter } from './stool-shape.ts'
import { Surface } from './surface.ts'
import type { VisualBody } from './visual-pieces.ts'
import type { ProfileRing } from './profile.ts'

const WAYPOINT_TICKS = 18
const LAST_QUEUE_PHASE = 0.52

/** Fixed material-space waypoints for the waiting queue. Derive in increasing
 * model time even if the first requested frame is a seek into the flush. The
 * displayed mesh never integrates from the previously displayed frame. */
export function createFlushPlan() {
  const placement = createBodyPlacement(),
    motion = createFlushMotion(),
    write = createFormedWriter()
  const material = new MeshStandardMaterial(),
    scratch = new Surface(material)
  let chart: FlushScript | undefined,
    profile: readonly ProfileRing[] | undefined,
    lastSides = 0
  let duration = 1
  const frames: Map<number, FlushPose>[] = []
  function sample(
    script: FlushScript,
    rings: readonly ProfileRing[],
    group: readonly VisualBody[],
    sides: number,
    caps: number,
    phase: number
  ) {
    if (!group.length || phase > LAST_QUEUE_PHASE) return undefined
    if (chart !== script || profile !== rings || lastSides !== sides) {
      chart = script
      profile = rings
      lastSides = sides
      frames.length = 0
      duration = flushWindowTicks(script).lengthTicks
    }
    const time = Math.max(0, (phase * duration) / WAYPOINT_TICKS),
      lo = Math.floor(time),
      hi = lo + 1
    for (let k = frames.length; k <= hi; k++) {
      // Plan the horizontal circulation at the bowl datum. The live contact
      // pass resolves every frame against the snapshot water elevation.
      motion.begin(rings, 0, (k * WAYPOINT_TICKS) / duration, group.length, frames[k - 1], true)
      const frame = new Map<number, FlushPose>()
      for (const [slot, { body, length, diameter, floats }] of group.entries()) {
        const dims = pieceDimensions(body, diameter, length, length)
        const { arc } = placement.rest(slot, body.id, body.bristol, dims, script.seed, floats, rings, group)
        const swept = motion.place(
          arc,
          dims.nominalRadius,
          slot,
          floats,
          dims.capReach,
          body.bristol,
          body.id,
          script.seed
        )
        if (!swept) continue
        const rows = 3 * (body.segments - 1)
        scratch.begin(2 + sides * (rows + 2 * caps - 1))
        write(scratch, body.bristol, body.id, script.seed, sides, caps, rows, dims, swept)
        const p = swept.settleSurface(scratch, 0, 0)
        if (p) frame.set(body.id, p)
      }
      frames.push(frame)
    }
    const out = new Map<number, FlushPose>(),
      weight = time - lo
    for (const [id, p] of frames[lo]!) {
      const q = frames[hi]!.get(id) ?? p
      out.set(id, {
        center: p.center.clone().lerp(q.center, weight),
        direction: new Vector3().lerpVectors(p.direction, q.direction, weight).normalize(),
      })
    }
    return out
  }
  function dispose() {
    scratch.dispose()
    material.dispose()
  }
  return { sample, dispose }
}
