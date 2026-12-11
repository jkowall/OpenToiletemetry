import type { FlushScript } from '../../src/contracts/script.ts'
import { SIM_DT, tickForTime, totalTicks } from '../../src/contracts/emission.ts'
import type { SimFx, SimSnapshot, Skin, Solver } from '../../src/contracts/sim.ts'
import { realTimeAt } from '#source/ui-core/replay/describe.ts'
import type { NarrativeScript } from './narrative.ts'

function sourceTick(playback: NonNullable<NarrativeScript['playback']>, time: number): number {
  const end = playback.clock.timeline.at(-1)!
  if (time >= totalTicks(end.simT) * SIM_DT) return totalTicks(playback.source.durationS)
  return tickForTime(realTimeAt(playback.clock, time), playback.source.durationS)
}

/** Snapshots are borrowed until the next step. Keep an independent time header
 * for each consumer without cloning the live arrays or modifying the solver. */
function snapshotView() {
  let view: SimSnapshot | undefined
  return (snap: SimSnapshot, tick: number, fx: SimFx[]) => {
    view ??= { ...snap }
    view.t = tick * SIM_DT
    view.tick = tick
    view.fluid = snap.fluid
    view.bodies = snap.bodies
    view.paper = snap.paper
    view.bowl = snap.bowl
    view.urineRate = snap.urineRate
    if (snap.particlePool !== undefined) view.particlePool = snap.particlePool
    else if ('particlePool' in view) delete view.particlePool
    view.fx = fx
    return view
  }
}

/** The outer player checkpoints and seeks on the presentation clock. Inner steps
 * always use the original script and dt, including when a single displayed tick
 * crosses several particle impacts or spans less than one physical tick. */
export function narrativeSolver(inner: Solver, script: NarrativeScript): Solver {
  const playback = script.playback
  if (!playback) return inner
  let tick = 0, physical = 0
  let latest: SimSnapshot | undefined
  const view = snapshotView()
  const fx: SimFx[] = [], effects: SimFx[] = []
  function appendEffect(hit: SimFx) {
    const i = fx.length
    const entry = effects[i] ?? (effects[i] = { ...hit })
    entry.type = hit.type; entry.x = hit.x; entry.y = hit.y; entry.strength = hit.strength
    fx.push(entry)
  }
  return {
    id: inner.id, revision: inner.revision,
    get geometry() { return inner.geometry },
    reset() { inner.reset(playback.source); tick = physical = 0; fx.length = 0; latest = undefined },
    step() {
      tick++
      const target = sourceTick(playback, tick * SIM_DT)
      fx.length = 0
      while (physical < target) {
        inner.step()
        physical++
        latest = inner.snapshot()
        for (const hit of latest.fx) appendEffect(hit)
      }
    },
    snapshot() { return view(latest ??= inner.snapshot(), tick, fx) },
    save() { return { state: inner.save(), tick, physical, fx: fx.map(hit => ({ ...hit })) } },
    restore(saved) {
      const s = saved as { state: unknown; tick: number; physical: number; fx: SimFx[] }
      inner.restore(s.state)
      tick = s.tick; physical = s.physical; latest = undefined
      fx.length = 0
      for (const hit of s.fx) appendEffect(hit)
    },
    hash() { return tick.toString(16) + '-' + inner.hash() },
  }
}

/** Skins sample rates, splash age, flush time, and the HUD on the solver's clock. */
export function narrativeSkin(skin: Skin, forScreen?: (script: FlushScript) => FlushScript): Skin {
  const physical = snapshotView()
  return { id: skin.id, name: skin.name, draw(ctx, view, snap, geometry, script: NarrativeScript, opts) {
    const playback = script.playback
    const native = playback?.source ?? script
    const legacy = skin.id === 'cutaway' || skin.id === 'clay' || skin.id === 'blueprint'
    const visible = forScreen && legacy && !opts.burnLabels ? forScreen(native) : native
    if (!playback) return skin.draw(ctx, view, snap, geometry, visible, opts)
    const tick = sourceTick(playback, snap.t)
    skin.draw(ctx, view, physical(snap, tick, snap.fx), geometry, visible, opts)
  } }
}
