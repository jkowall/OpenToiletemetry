import type { Skin } from '../../src/contracts/sim.ts'
import type { CameraPose, CameraPreset, Stage3D } from '../../src/contracts/stage3d.ts'
import { fallbackExportSkin } from './export-skins.ts'
import { observeReplayVisibility } from './visibility.ts'

type CapturableStage = Stage3D & { capture(view: CameraPreset | CameraPose): Skin }

/** Explicit view changes must reach the backing canvas even if its controls
 * have scrolled the paused stage offscreen. Coalesce changes to the same frame. */
export function pausedRedraw(signal: AbortSignal, draw: () => void) {
  let frame: number | undefined
  signal.addEventListener('abort', () => {
    if (frame !== undefined) cancelAnimationFrame(frame)
  }, { once: true })
  return () => {
    if (signal.aborted || frame !== undefined) return
    frame = requestAnimationFrame(() => {
      frame = undefined
      if (!signal.aborted) draw()
    })
  }
}

/** Common canvas lifetime for session and editable replays. The player can change
 * independently of the canvas, so read the active presentation when capturing. */
export function attachStageHost(canvas: HTMLCanvasElement, stage: CapturableStage | null, signal: AbortSignal, hooks: {
  visibility(visible: boolean): void
  resize(): void
  skin(): Skin
  camera(): CameraPreset | CameraPose
}) {
  let visible = false
  observeReplayVisibility(canvas, signal, next => {
    visible = next
    hooks.visibility(next)
  })
  const resize = () => { if (visible) hooks.resize() }
  const observer = new ResizeObserver(resize)
  observer.observe(canvas)
  window.addEventListener('resize', resize, { signal })
  signal.addEventListener('abort', () => observer.disconnect(), { once: true })
  return {
    get visible() { return visible },
    exportSkin() {
      signal.throwIfAborted()
      const active = hooks.skin()
      const skin = stage && active === stage ? stage.capture(hooks.camera()) : fallbackExportSkin(active)
      return { skin, dispose() {} }
    },
  }
}
