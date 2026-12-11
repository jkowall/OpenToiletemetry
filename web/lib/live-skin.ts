import type { FlushScript } from '../../src/contracts/script.ts'

const cache = new WeakMap<FlushScript, FlushScript>()

/** Legacy 2D skins paint captions regardless of burnLabels. The live deck displays
 * them accessibly in HTML. Keep event indices intact for snapshots and emissions. */
export function liveScript(script: FlushScript): FlushScript {
  let copy = cache.get(script)
  if (!copy) {
    copy = { ...script, events: script.events.map(e => e.kind === 'caption' ? { ...e, t0: 0, t1: 0 } : e) }
    cache.set(script, copy)
  }
  return copy
}
