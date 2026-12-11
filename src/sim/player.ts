/**
 * Canvas wrapper around the headless player engine: supplies the wall clock,
 * requestAnimationFrame scheduling and the 2D context, and keeps the backing store sharp.
 */
import type { CreatePlayerFn, RenderOptions } from '../contracts/sim.ts'
import { createPlayerEngine } from './player-core.ts'

/**
 * View size for a canvas. A canvas laid out on the page (clientWidth > 0) gets its
 * backing store resized to CSS size times devicePixelRatio, so lines stay crisp. A
 * detached or offscreen canvas (export) keeps the pixel size its owner set, at dpr 1.
 */
export function fitCanvas(canvas: HTMLCanvasElement): { width: number; height: number; dpr: number } {
  const cssW = canvas.clientWidth
  const cssH = canvas.clientHeight
  if (cssW > 0 && cssH > 0) {
    const dprRaw = (globalThis as { devicePixelRatio?: number }).devicePixelRatio
    const dpr = typeof dprRaw === 'number' && dprRaw > 0 ? dprRaw : 1
    const w = Math.max(1, Math.round(cssW * dpr))
    const h = Math.max(1, Math.round(cssH * dpr))
    if (canvas.width !== w) canvas.width = w
    if (canvas.height !== h) canvas.height = h
    return { width: cssW, height: cssH, dpr }
  }
  return { width: Math.max(1, canvas.width), height: Math.max(1, canvas.height), dpr: 1 }
}

export const createPlayer: CreatePlayerFn = (canvas, script, opts) => {
  const ctx = canvas.getContext('2d')
  const g = globalThis as {
    requestAnimationFrame?: (cb: (t: number) => void) => number
    cancelAnimationFrame?: (id: number) => void
    performance?: { now(): number }
  }
  const hasRaf = typeof g.requestAnimationFrame === 'function'
  return createPlayerEngine({
    script,
    solver: opts.solver,
    skin: opts.skin,
    render: opts.render as Partial<RenderOptions> | undefined,
    now: () => (g.performance ? g.performance.now() : Date.now()),
    schedule: (cb) => (hasRaf ? g.requestAnimationFrame!(() => cb()) : setTimeout(cb, 16)),
    cancel: (handle) => {
      if (hasRaf) g.cancelAnimationFrame?.(handle as number)
      else clearTimeout(handle as ReturnType<typeof setTimeout>)
    },
    draw: (skin, snapshot, geometry, s, renderOpts) => {
      if (!ctx) return
      const view = fitCanvas(canvas)
      skin.draw(ctx, view, snapshot, geometry, s, renderOpts)
    },
  })
}
