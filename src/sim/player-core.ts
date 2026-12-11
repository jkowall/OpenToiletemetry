/**
 * Headless player engine: all stepping, checkpointing, seeking and fx batching, with the
 * clock, the frame scheduler and the draw call injected. The canvas wrapper in
 * player.ts supplies browser versions of those; tests supply fakes.
 */
import { SIM_DT, TICKS_PER_SECOND, tickForFrame, tickForTime, totalTicks } from '../contracts/emission.ts'
import type { FlushScript } from '../contracts/script.ts'
import type { Player, RenderOptions, SceneGeometry, SimSnapshot, Skin, Solver, TickFx } from '../contracts/sim.ts'

export const DEFAULT_RENDER_OPTIONS: RenderOptions = { hud: true, burnLabels: false }

export interface PlayerEngineDeps {
  script: FlushScript
  solver: Solver
  skin: Skin
  render?: Partial<RenderOptions>
  /** monotonic wall clock in milliseconds */
  now: () => number
  /** schedule one call of cb on the next display frame; returns a handle for cancel */
  schedule: (cb: () => void) => unknown
  cancel: (handle: unknown) => void
  /** draw one frame; called after every state change */
  draw: (skin: Skin, snapshot: SimSnapshot, geometry: SceneGeometry, script: FlushScript, opts: RenderOptions) => void
}

export interface PlayerEngine extends Player {
  /** current solver tick */
  readonly tick: number
  /** run one display frame now (what the scheduler calls); exposed for tests */
  frame(): void
  /** ticks for which a checkpoint exists, ascending */
  checkpointTicks(): number[]
}

function sanitiseDuration(d: unknown): number {
  return typeof d === 'number' && Number.isFinite(d) && d > 0 ? d : 0
}

export function createPlayerEngine(deps: PlayerEngineDeps): PlayerEngine {
  const { script, solver } = deps
  const durationS = sanitiseDuration(script.durationS)
  const lastTick = totalTicks(durationS)
  let skin = deps.skin
  let options: RenderOptions = { ...DEFAULT_RENDER_OPTIONS, ...deps.render }
  const listeners = new Set<(snapshot: SimSnapshot, fx: TickFx[]) => void>()
  /** checkpoint per whole sim second, keyed by second index */
  const checkpoints = new Map<number, unknown>()

  let tick = 0
  let playing = false
  let destroyed = false
  let handle: unknown = null
  let anchorWallMs = 0
  let anchorSimS = 0

  solver.reset(script)
  checkpoints.set(0, solver.save())

  function afterStep(): void {
    tick++
    if (tick % TICKS_PER_SECOND === 0) {
      const k = tick / TICKS_PER_SECOND
      if (!checkpoints.has(k)) checkpoints.set(k, solver.save())
    }
  }

  /** nearest checkpoint tick at or before target */
  function checkpointAtOrBefore(target: number): number {
    let k = Math.floor(target / TICKS_PER_SECOND)
    while (k > 0 && !checkpoints.has(k)) k--
    return k * TICKS_PER_SECOND
  }

  /**
   * Bring the solver to `target`. With `collect`, every intermediate step is taken and
   * its fx appended (playback). Without, the shortest silent path is used (seek).
   */
  function stepTo(target: number, collect: TickFx[] | null): void {
    if (target < tick) {
      const cp = checkpointAtOrBefore(target)
      solver.restore(checkpoints.get(cp / TICKS_PER_SECOND))
      tick = cp
    } else if (!collect) {
      const cp = checkpointAtOrBefore(target)
      if (cp > tick) {
        solver.restore(checkpoints.get(cp / TICKS_PER_SECOND))
        tick = cp
      }
    }
    while (tick < target) {
      solver.step()
      afterStep()
      if (collect) {
        const snap = solver.snapshot()
        for (const fx of snap.fx) collect.push({ ...fx, tick: snap.tick })
      }
    }
  }

  function present(fx: TickFx[], opts: RenderOptions): SimSnapshot {
    const snap = solver.snapshot()
    deps.draw(skin, snap, solver.geometry, script, opts)
    for (const cb of [...listeners]) cb(snap, fx)
    return snap
  }

  function scheduleNext(): void {
    handle = deps.schedule(() => {
      handle = null
      engine.frame()
    })
  }

  function stopScheduling(): void {
    if (handle !== null) deps.cancel(handle)
    handle = null
  }

  const engine: PlayerEngine = {
    get script() {
      return script
    },
    get durationS() {
      return durationS
    },
    get time() {
      return tick * SIM_DT
    },
    get tick() {
      return tick
    },
    get playing() {
      return playing
    },
    play() {
      if (destroyed || playing) return
      if (tick >= lastTick) stepTo(0, null)
      playing = true
      anchorWallMs = deps.now()
      anchorSimS = tick * SIM_DT
      scheduleNext()
    },
    pause() {
      playing = false
      stopScheduling()
    },
    seek(t: number) {
      if (destroyed) return
      const target = tickForTime(Number.isFinite(t) ? t : 0, durationS)
      stepTo(target, null)
      if (playing) {
        anchorWallMs = deps.now()
        anchorSimS = tick * SIM_DT
      }
      present([], options)
    },
    setSkin(next: Skin) {
      skin = next
      if (!destroyed) present([], options)
    },
    setOptions(opts: Partial<RenderOptions>) {
      options = { ...options, ...opts }
      if (!destroyed) present([], options)
    },
    onFrame(cb) {
      listeners.add(cb)
      return () => {
        listeners.delete(cb)
      }
    },
    renderFrame(n: number, fps: number) {
      if (destroyed) return solver.snapshot()
      // exporting takes over the player: stop wall-clock playback so frames stay exact
      if (playing) engine.pause()
      const target = tickForFrame(Number.isFinite(n) ? n : 0, fps > 0 ? fps : 30, durationS)
      stepTo(target, null)
      return present([], { ...options, burnLabels: true })
    },
    destroy() {
      engine.pause()
      destroyed = true
      listeners.clear()
      checkpoints.clear()
    },
    frame() {
      if (!playing || destroyed) return
      const elapsedS = anchorSimS + (deps.now() - anchorWallMs) / 1000
      const target = tickForTime(elapsedS, durationS)
      const fx: TickFx[] = []
      stepTo(target, fx)
      present(fx, options)
      if (tick >= lastTick) {
        playing = false
        return
      }
      scheduleNext()
    },
    checkpointTicks() {
      return [...checkpoints.keys()].sort((a, b) => a - b).map((k) => k * TICKS_PER_SECOND)
    },
  }

  present([], options)
  return engine
}
