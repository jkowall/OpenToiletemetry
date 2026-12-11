import type { FlushScript } from '../../src/contracts/script.ts'
import type { Player, Skin, Solver } from '../../src/contracts/sim.ts'
import { liveScript } from './live-skin.ts'
import { narrativeSkin, narrativeSolver } from './narrative-playback.ts'
import { createPlayerEngine } from '../../src/sim/index.ts'

/** Continuous virtual milliseconds for the Player's injected playback clock. */
export function playbackClock(now: () => number) {
  let wall = now()
  let virtual = 0
  let rate = 1
  const read = () => virtual + (now() - wall) * rate
  return {
    read,
    setRate(next: number) {
      if (!Number.isFinite(next) || next <= 0) return
      const at = now()
      virtual += (at - wall) * rate
      wall = at
      rate = next
    },
  }
}

/** Same engine as createPlayer with a rate-adjustable clock and capped display buffer. */
export function mountPlayer(canvas: HTMLCanvasElement, script: FlushScript, solver: Solver, skin: Skin): {
  player: Player
  setRate(rate: number): void
} {
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('A drawing surface is unavailable.')
  const clock = playbackClock(() => performance.now())
  const view = { width: 1, height: 1, dpr: 1 }
  let previous = skin, drawing = narrativeSkin(skin, liveScript)
  const player = createPlayerEngine({
    script, solver: narrativeSolver(solver, script), skin, render: { hud: false, burnLabels: false },
    now: clock.read,
    schedule: callback => requestAnimationFrame(callback),
    cancel: handle => cancelAnimationFrame(handle as number),
    draw(active, snap, geometry, script, opts) {
      view.width = Math.max(1, canvas.clientWidth)
      view.height = Math.max(1, canvas.clientHeight)
      view.dpr = Math.min(2, window.devicePixelRatio || 1)
      const w = Math.round(view.width * view.dpr)
      const h = Math.round(view.height * view.dpr)
      if (canvas.width !== w) canvas.width = w
      if (canvas.height !== h) canvas.height = h
      if (active !== previous) { previous = active; drawing = narrativeSkin(active, liveScript) }
      drawing.draw(ctx, view, snap, geometry, script, opts)
    },
  })
  return { player, setRate: clock.setRate }
}
