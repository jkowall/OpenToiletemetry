import type { CameraPreset, StageQuality } from '../../src/contracts/stage3d.ts'
import type { FlushScript } from '../../src/contracts/script.ts'
import { tickForTime, totalTicks } from '../../src/contracts/emission.ts'
import { createAudioEngine, type AudioEngine } from '../../src/audio/index.ts'
import { skin as cutaway } from '../../src/skins/cutaway/index.ts'
import { createSolver, guardSolver, type SolverKind } from '#source/ui-core/replay/solvers.ts'
import { slicedSeek, yieldToBrowser } from '#source/ui-core/replay/sliced-seek.ts'
import { mountPlayer } from '../lib/replay-player.ts'
import { qualityMonitor } from './quality.ts'
import { attachStageHost, pausedRedraw } from './stage-host.ts'
import { bindCamera } from './camera-controls.ts'

export type QualitySetting = StageQuality | 'auto'
export interface ReplayOptions {
  canvas: HTMLCanvasElement
  script: FlushScript
  kind: SolverKind
  signal: AbortSignal
  initialTime: number
  autoplay: boolean
  onFrame(time: number, playing: boolean): void
  onPending(time: number | null): void
  onQuality(q: StageQuality): void
  onManualCamera(): void
  onFailure(message: string): void
  onContext(lost: boolean): void
}

export async function openReplay(o: ReplayOptions) {
  const { canvas, script, kind, signal } = o
  const [solver, stageModule] = await Promise.all([createSolver(kind), import('../stage/index.ts')])
  signal.throwIfAborted()
  const stage = stageModule.createStage3D({ maxDpr: 2 })
  if (stage) o.onQuality(stage.getQuality())
  let stopOnFailure: (() => void) | undefined
  const guarded = guardSolver(solver, () => queueMicrotask(() => {
    if (!signal.aborted) {
      stopOnFailure?.()
      o.onFailure('The solver stopped while reconstructing this session.')
    }
  }))
  const bound = (() => {
    try { return mountPlayer(canvas, script, guarded, stage ?? cutaway) }
    catch (err) { stage?.dispose(); throw err }
  })()
  const { player } = bound
  stopOnFailure = pause
  let audio: AudioEngine | null = null
  let autoQuality = true
  const monitor = qualityMonitor()
  let inView = false
  let wantsPlayback = false
  let frontier = 0
  let pending: { cancelled: boolean } | null = null
  const reduced = matchMedia('(prefers-reduced-motion: reduce)')
  const endTick = totalTicks(script.durationS)
  const render = () => { if (!signal.aborted && !player.playing && inView) player.setOptions({}) }
  const invalidate = pausedRedraw(signal, () => { if (!player.playing) player.setOptions({}) })
  let camera: ReturnType<typeof bindCamera> | null = null
  let offFrame: (() => void) | null = null
  signal.addEventListener('abort', () => {
    if (pending) pending.cancelled = true
    camera?.destroy()
    offFrame?.()
    audio?.destroy()
    player.destroy()
    stage?.dispose()
  }, { once: true })
  camera = stage && bindCamera(canvas, stage, invalidate, o.onManualCamera)
  function cancelSeek() {
    if (pending) pending.cancelled = true
    pending = null
    o.onPending(null)
  }
  function stopPlayback() {
    player.pause()
    cancelSeek()
    monitor.reset()
    o.onFrame(player.time, false)
  }
  function pause() {
    wantsPlayback = false
    stopPlayback()
  }
  function play() {
    if (signal.aborted || stage?.contextLost) return
    wantsPlayback = true
    if (!inView || document.hidden) return
    cancelSeek()
    monitor.reset()
    player.play()
    o.onFrame(player.time, player.playing)
  }
  async function seek(t: number) {
    stopPlayback()
    if (kind === 'kinematic') player.seek(t)
    else {
      const token = { cancelled: false }
      pending = token
      o.onPending(t)
      await slicedSeek(player, t, { frontier, token, yieldFn: yieldToBrowser })
      if (signal.aborted || pending !== token) return
      pending = null
      o.onPending(null)
    }
    if (tickForTime(t, script.durationS) >= endTick) wantsPlayback = false
    if (wantsPlayback) play()
  }

  offFrame = player.onFrame(snap => {
    frontier = Math.max(frontier, snap.t)
    if (player.playing && snap.tick >= endTick) wantsPlayback = false
    o.onFrame(snap.t, player.playing && snap.tick < endTick)
    if (!autoQuality || !stage || !player.playing) return
    const current = stage.getQuality()
    const next = monitor.sample(stage.takeGpuTime(), current)
    if (next !== current) { stage.setQuality(next); o.onQuality(next) }
  })
  function onContext() {
    if (!stage) return
    o.onContext(stage.contextLost)
    if (stage.contextLost) { pause(); camera?.stop() }
    render()
  }
  canvas.addEventListener('stagecontextchange', onContext, { signal })
  const onResize = () => { monitor.reset(); render() }
  reduced.addEventListener('change', () => { if (reduced.matches) { pause(); camera?.stop() } }, { signal })
  await seek(o.initialTime)
  signal.throwIfAborted()
  wantsPlayback = o.autoplay && !reduced.matches
  const host = attachStageHost(canvas, stage, signal, {
    resize: onResize, skin: () => stage ?? cutaway, camera: () => camera?.current ?? 'hero',
    visibility(visible) {
      inView = visible
      monitor.reset()
      if (!visible) {
        stopPlayback()
        camera?.stop()
      } else if (wantsPlayback) {
        play()
      } else render()
    },
  })

  return {
    renderer: stage ? '3d' as const : '2d' as const, play, pause, seek,
    toggle() { if (wantsPlayback) pause(); else play() },
    restart() { void seek(0).then(() => { if (!signal.aborted && !reduced.matches) play() }) },
    setRate: bound.setRate,
    setSound(on: boolean) {
      if (signal.aborted) return
      if (on && !audio) {
        audio = createAudioEngine()
        audio.attach(player)
      }
      audio?.setEnabled(on)
    },
    setCamera(view: CameraPreset) { camera?.preset(view, reduced.matches) },
    setCutaway(value: number) { stage?.setCutaway(value); invalidate() },
    setQuality(q: QualitySetting) {
      autoQuality = q === 'auto'
      const next = q === 'auto' ? stage?.initialQuality ?? 'high' : q
      monitor.reset()
      stage?.setQuality(next); o.onQuality(next); render()
    },
    exportSkin: host.exportSkin,
  }
}

export type ReplayRuntime = Awaited<ReturnType<typeof openReplay>>
