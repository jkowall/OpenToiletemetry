/**
 * Screen layout for the cutaway skin, in CSS pixels. The world is fitted into the stage;
 * the clock and HUD get their own column (landscape) or bands (portrait) so they never
 * cover the scene; the burned-in disclaimer gets a footer strip.
 *
 * Below READOUT_PANEL_MIN_WIDTH of canvas width the readout panel collapses: the stage
 * takes the full width and only a one-line provenance legend is kept (the page lists
 * every value under the canvas).
 */
import type { SceneGeometry } from '../../contracts/sim.ts'
import { readoutsCollapsed } from '../shared/text-fit.ts'

export interface Rect {
  x: number
  y: number
  w: number
  h: number
}

export interface Layout {
  w: number
  h: number
  /** base font size; every size derives from it */
  fs: number
  pad: number
  landscape: boolean
  /** true when the readout panel is not drawn (narrow canvas) */
  collapsed: boolean
  stage: Rect
  clock: Rect
  /** zero-size when the HUD is off or collapsed */
  hud: Rect
  /** provenance legend strip when the HUD is collapsed; zero-size otherwise */
  legend: Rect
  /** zero-size when nothing is burned in */
  footer: Rect
}

export interface LayoutInput {
  width: number
  height: number
  hud: boolean
  /** number of footer text lines needed (0 when not burning labels) */
  footerLines: number
}

export function baseFontSize(width: number, height: number): number {
  const m = Math.min(width, height)
  return Math.max(9, Math.min(20, m / 34))
}

const ZERO = (x: number, y: number): Rect => ({ x, y, w: 0, h: 0 })

export function computeLayout(input: LayoutInput): Layout {
  const w = Math.max(1, input.width)
  const h = Math.max(1, input.height)
  const fs = baseFontSize(w, h)
  const pad = Math.round(fs * 0.8)
  const footerH = input.footerLines > 0 ? input.footerLines * fs * 1.25 + pad * 1.2 : 0
  const footer: Rect = { x: 0, y: h - footerH, w, h: footerH }
  const bodyH = h - footerH
  const collapsed = readoutsCollapsed(w)
  const landscape = !collapsed && w >= h * 1.15
  if (landscape) {
    const colW = Math.min(Math.max(w * 0.32, fs * 15), fs * 24, w * 0.45)
    const colX = w - colW - pad
    const clock: Rect = { x: colX, y: pad, w: colW, h: fs * 4.6 }
    const hudY = clock.y + clock.h + pad
    const hud: Rect = input.hud ? { x: colX, y: hudY, w: colW, h: Math.max(0, bodyH - hudY - pad) } : ZERO(colX, hudY)
    const stage: Rect = { x: pad, y: pad, w: Math.max(1, colX - pad * 2), h: Math.max(1, bodyH - pad * 2) }
    return { w, h, fs, pad, landscape, collapsed, stage, clock, hud, legend: ZERO(0, 0), footer }
  }
  const clock: Rect = { x: pad, y: pad, w: w - pad * 2, h: fs * 2.8 }
  const stageY = clock.y + clock.h + pad * 0.5
  if (collapsed) {
    const legendH = input.hud ? fs * 1.7 : 0
    const legend: Rect = input.hud ? { x: pad, y: bodyH - legendH - pad * 0.5, w: w - pad * 2, h: legendH } : ZERO(0, 0)
    const stageBottom = input.hud ? legend.y - pad * 0.25 : bodyH - pad
    const stage: Rect = { x: pad, y: stageY, w: Math.max(1, w - pad * 2), h: Math.max(1, stageBottom - stageY) }
    return { w, h, fs, pad, landscape: false, collapsed, stage, clock, hud: ZERO(pad, stageBottom), legend, footer }
  }
  const hudH = input.hud ? Math.min(bodyH * 0.45, fs * 20) : 0
  const hud: Rect = { x: pad, y: bodyH - hudH - pad, w: input.hud ? w - pad * 2 : 0, h: hudH }
  const stageBottom = input.hud ? hud.y - pad * 0.5 : bodyH - pad
  const stage: Rect = { x: pad, y: stageY, w: Math.max(1, w - pad * 2), h: Math.max(1, stageBottom - stageY) }
  return { w, h, fs, pad, landscape, collapsed, stage, clock, hud, legend: ZERO(0, 0), footer }
}

/** World (cm, y up) to screen (CSS px, y down), letterboxed to preserve aspect. */
export interface WorldView {
  scale: number
  sx(x: number): number
  sy(y: number): number
  /** a world length in screen px */
  len(cm: number): number
}

export type Bounds = SceneGeometry['bounds']

/**
 * Fit `bounds` (default: geometry.bounds) into the stage, uniform scale, centred.
 * `marginPx` keeps a screen-space margin inside the stage on every side.
 */
export function worldView(geometry: SceneGeometry, stage: Rect, bounds?: Bounds, marginPx = 0): WorldView {
  const b = bounds ?? geometry.bounds
  const bw = Math.max(1e-3, b.maxX - b.minX)
  const bh = Math.max(1e-3, b.maxY - b.minY)
  const m = Math.max(0, Math.min(marginPx, stage.w * 0.2, stage.h * 0.2))
  const scale = Math.max(1e-6, Math.min((stage.w - 2 * m) / bw, (stage.h - 2 * m) / bh))
  const ox = stage.x + (stage.w - bw * scale) / 2
  const oy = stage.y + (stage.h - bh * scale) / 2
  return {
    scale,
    sx: (x) => ox + (x - b.minX) * scale,
    sy: (y) => oy + (b.maxY - y) * scale,
    len: (cm) => cm * scale,
  }
}
