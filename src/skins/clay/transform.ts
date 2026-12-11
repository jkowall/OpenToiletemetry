/**
 * World (cm, y up, origin at the resting water surface) to screen (CSS px, y down).
 *
 * The skin works in CSS pixels: the context transform is set to scale by dpr once per
 * frame, so line widths and font sizes stay crisp at any device pixel ratio. The world
 * bounds are letterboxed: uniformly scaled to fit inside the view minus a margin and
 * centred on both axes.
 */
import type { SceneGeometry } from '../../contracts/sim.ts'

export interface ViewTransform {
  /** CSS px per world cm */
  scale: number
  /** screen x of world x = 0 */
  originX: number
  /** screen y of world y = 0 */
  originY: number
  /** view size in CSS px */
  width: number
  height: number
  /** the letterboxed rectangle that holds the world bounds, in CSS px */
  frame: { x: number; y: number; w: number; h: number }
}

export type Bounds = SceneGeometry['bounds']

/** Used when the geometry bounds are missing, inverted or not finite. */
export const FALLBACK_BOUNDS: Bounds = { minX: -30, minY: -25, maxX: 30, maxY: 45 }

export function sanitizeBounds(b: Bounds | undefined): Bounds {
  if (!b) return { ...FALLBACK_BOUNDS }
  const { minX, minY, maxX, maxY } = b
  const ok =
    Number.isFinite(minX) &&
    Number.isFinite(minY) &&
    Number.isFinite(maxX) &&
    Number.isFinite(maxY) &&
    maxX > minX &&
    maxY > minY
  return ok ? { minX, minY, maxX, maxY } : { ...FALLBACK_BOUNDS }
}

/** Positive finite number, or the fallback. */
export function positive(v: number, fallback: number): number {
  return Number.isFinite(v) && v > 0 ? v : fallback
}

export function computeTransform(
  view: { width: number; height: number },
  bounds: Bounds | undefined,
  marginPx?: number,
  /** fit the world into this part of the view (default: the whole view) */
  area?: { x: number; y: number; w: number; h: number },
): ViewTransform {
  const width = positive(view.width, 1)
  const height = positive(view.height, 1)
  const ax = area && Number.isFinite(area.x) ? area.x : 0
  const ay = area && Number.isFinite(area.y) ? area.y : 0
  const aw = area ? positive(area.w, width) : width
  const ah = area ? positive(area.h, height) : height
  const b = sanitizeBounds(bounds)
  const wantMargin = marginPx ?? Math.max(6, Math.min(width, height) * 0.04)
  // never let the margin eat the whole view on tiny canvases
  const margin = Math.min(wantMargin, aw * 0.25, ah * 0.25)
  const availW = aw - 2 * margin
  const availH = ah - 2 * margin
  const bw = b.maxX - b.minX
  const bh = b.maxY - b.minY
  const scale = positive(Math.min(availW / bw, availH / bh), 1e-3)
  const fw = bw * scale
  const fh = bh * scale
  const fx = ax + (aw - fw) / 2
  const fy = ay + (ah - fh) / 2
  return {
    scale,
    originX: fx - b.minX * scale,
    originY: fy + b.maxY * scale,
    width,
    height,
    frame: { x: fx, y: fy, w: fw, h: fh },
  }
}

export function sx(tf: ViewTransform, x: number): number {
  return tf.originX + x * tf.scale
}

export function sy(tf: ViewTransform, y: number): number {
  return tf.originY - y * tf.scale
}

/** A world length (cm) in CSS px. */
export function sl(tf: ViewTransform, cm: number): number {
  return cm * tf.scale
}
