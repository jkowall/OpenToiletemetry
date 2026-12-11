import type { FlushScript } from '../../../src/contracts/script.ts'
import type { CameraPreset, CameraPose, StageQuality } from '../../../src/contracts/stage3d.ts'
import { totalTicks, tickForTime } from '../../../src/contracts/emission.ts'
import { createAudioEngine, type AudioEngine } from '../../../src/audio/index.ts'
import { resolveSkin } from '#source/ui-core/replay/skins.ts'
import { createSolver, guardSolver, type SolverKind } from '#source/ui-core/replay/solvers.ts'
import { slicedSeek, yieldToBrowser } from '#source/ui-core/replay/sliced-seek.ts'
import { mountPlayer } from '../../lib/replay-player.ts'
import { bindCamera } from '../../replay/camera-controls.ts'
import { attachStageHost, pausedRedraw } from '../../replay/stage-host.ts'
import { qualityMonitor } from '../../replay/quality.ts'
import type { ReplayRuntime } from '../../replay/runtime.ts'

interface StudioCallbacks {
  frame(time: number, playing: boolean): void
  context(lost: boolean): void
  manualCamera(): void
  error(message: string): void
  pending?(time: number | null): void
  quality?(tier: StageQuality): void
}

export interface Studio extends ReplayRuntime {
  setPresentation(id: string): void
  load(script: FlushScript, kind: SolverKind, at: number): Promise<void>
  dispose(): void
}

/** A player owns one immutable script. The lab owns the stage, camera and audio
 * across edits, and lends that same stage to each successive player. */
export async function openStudio(canvas: HTMLCanvasElement, callbacks: StudioCallbacks, signal: AbortSignal): Promise<Studio> {
  const { createStage3D } = await import('../../stage/index.ts')
  signal.throwIfAborted()
  const stage = createStage3D()
  if (stage) callbacks.quality?.(stage.getQuality())
  const listeners = new AbortController()
  const options = { signal: listeners.signal }
  const motion = matchMedia('(prefers-reduced-motion: reduce)')
  const monitor = qualityMonitor()
  let automaticQuality = true
  let rate = 1
  let sound: AudioEngine | undefined
  let detachSound: (() => void) | undefined
  let bound: ReturnType<typeof mountPlayer> | undefined
  let kind: SolverKind = 'kinematic'
  let generation = 0
  let frontier = 0
  let seeking: { cancelled: boolean } | undefined
  let wantsPlayback = false

  function redraw() {
    if (!bound?.player.playing && host.visible) bound?.player.setOptions({})
  }
  const invalidate = pausedRedraw(listeners.signal, () => {
    if (bound && !bound.player.playing) bound.player.setOptions({})
  })
  let activeSkin = stage ?? resolveSkin('cutaway')
  let savedView: CameraPreset | CameraPose = 'hero'
  let cameraMoved = false
  function attachCamera() {
    return stage && bindCamera(canvas, stage, invalidate, () => { cameraMoved = true; callbacks.manualCamera() })
  }
  let camera = attachCamera()
  const currentView = () => camera && cameraMoved ? camera.current : savedView

  function cancelSeek() {
    if (seeking) {
      seeking.cancelled = true
      seeking = undefined
      callbacks.pending?.(null)
    }
  }
  function stop() {
    cancelSeek()
    bound?.player.pause()
    monitor.reset()
    if (bound) callbacks.frame(bound.player.time, false)
  }
  function pause() {
    wantsPlayback = false
    stop()
  }
  function play() {
    if (!bound || (activeSkin === stage && stage?.contextLost)) return
    cancelSeek()
    wantsPlayback = true
    if (!host.visible) return
    bound.player.play()
    callbacks.frame(bound.player.time, true)
  }
  const host = attachStageHost(canvas, stage, listeners.signal, {
    resize: redraw, skin: () => activeSkin, camera: currentView,
    visibility(visible) {
      if (!visible) { stop(); camera?.stop() }
      else if (wantsPlayback) play()
      else redraw()
    },
  })
  motion.addEventListener('change', () => {
    if (motion.matches) { pause(); camera?.stop() }
  }, options)
  canvas.addEventListener('stagecontextchange', () => {
    if (!stage || activeSkin !== stage) return
    if (stage.contextLost) { pause(); camera?.stop() }
    callbacks.context(stage.contextLost)
    redraw()
  }, options)

  async function position(at: number) {
    cancelSeek()
    if (!bound) return false
    const { player } = bound
    const target = Math.min(player.durationS, Math.max(0, at))
    if (kind === 'kinematic') { player.seek(target); return true }
    const token = { cancelled: false }
    seeking = token
    callbacks.pending?.(target)
    try {
      return await slicedSeek(player, target, { frontier, token, yieldFn: yieldToBrowser })
    } finally {
      if (seeking === token) { seeking = undefined; callbacks.pending?.(null) }
    }
  }
  function releasePlayer() {
    cancelSeek()
    detachSound?.()
    detachSound = undefined
    bound?.player.destroy()
    bound = undefined
  }
  function dispose() {
    if (listeners.signal.aborted) return
    generation++
    listeners.abort()
    camera?.destroy()
    releasePlayer()
    sound?.destroy()
    stage?.dispose()
  }
  signal.addEventListener('abort', dispose, { ...options, once: true })

  return {
    // This reports 3D availability. The view owns the current presentation choice.
    renderer: stage ? '3d' : '2d',
    setPresentation(id) {
      const next = id === 'stage3d' && stage ? stage : resolveSkin(id)
      if (next === activeSkin) return
      if (camera) {
        savedView = currentView()
        camera.destroy()
        camera = null
        cameraMoved = false
      }
      activeSkin = next
      if (next === stage) {
        stage.setCamera(savedView)
        camera = attachCamera()
        if (typeof savedView !== 'string') callbacks.manualCamera()
      }
      callbacks.context(next === stage && stage.contextLost)
      bound?.player.setSkin(next)
    },
    async load(script, choice, at) {
      listeners.signal.throwIfAborted()
      const current = ++generation
      releasePlayer()
      const solver = await createSolver(choice)
      if (generation !== current) return
      const guarded = guardSolver(solver, () => queueMicrotask(() => {
        if (current !== generation) return
        pause()
        callbacks.error('The solver stopped while reconstructing these inputs.')
      }))
      kind = choice
      frontier = 0
      monitor.reset()
      bound = mountPlayer(canvas, script, guarded, activeSkin)
      bound.setRate(rate)
      const { player } = bound
      detachSound = sound?.attach(player)
      const last = totalTicks(script.durationS)
      player.onFrame(snap => {
        frontier = Math.max(frontier, snap.t)
        const running = player.playing && snap.tick < last
        if (player.playing && !running) wantsPlayback = false
        callbacks.frame(snap.t, running)
        if (!running || !stage || activeSkin !== stage || !automaticQuality) return
        const previous = stage.getQuality()
        const tier = monitor.sample(stage.takeGpuTime(), previous)
        if (previous !== tier) { stage.setQuality(tier); callbacks.quality?.(tier) }
      })
      if (await position(at) && current === generation && wantsPlayback) play()
    },
    pause, play,
    toggle() { if (wantsPlayback) pause(); else play() },
    async seek(time) {
      const current = generation
      stop()
      if (!await position(time) || current !== generation || !bound) return
      const duration = bound.player.durationS
      if (tickForTime(bound.player.time, duration) >= totalTicks(duration)) wantsPlayback = false
      if (wantsPlayback) play()
    },
    restart() {
      pause()
      const current = generation
      void position(0).then(reached => {
        if (reached && current === generation && !motion.matches) play()
      })
    },
    setCamera(view) { if (camera) { cameraMoved = true; camera.preset(view, motion.matches) } },
    setCutaway(amount) { stage?.setCutaway(amount); invalidate() },
    setRate(next) {
      if (Number.isFinite(next) && next > 0) { rate = next; bound?.setRate(next) }
    },
    setQuality(setting) {
      automaticQuality = setting === 'auto'
      const tier = setting === 'auto' ? stage?.initialQuality ?? 'high' : setting
      monitor.reset()
      stage?.setQuality(tier)
      callbacks.quality?.(tier)
      redraw()
    },
    setSound(enabled) {
      if (enabled && !sound) {
        sound = createAudioEngine()
        if (bound) detachSound = sound.attach(bound.player)
      }
      sound?.setEnabled(enabled)
    },
    exportSkin: host.exportSkin,
    dispose,
  }
}
