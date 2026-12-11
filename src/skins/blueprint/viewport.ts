/**
 * World (cm, y up) to screen (CSS px, y down) mapping. The world bounds are letterboxed
 * into a screen rectangle: uniform scale, centred, aspect preserved.
 */
import type { SceneGeometry } from '../../contracts/sim.ts'
import { num } from './format.ts'

export interface Rect {
  x: number
  y: number
  w: number
  h: number
}

export interface Bounds {
  minX: number
  minY: number
  maxX: number
  maxY: number
}

export interface Viewport {
  /** screen px per world cm */
  readonly scale: number
  /** the world bounds actually framed (sanitised) */
  readonly bounds: Bounds
  toX(wx: number): number
  toY(wy: number): number
  fromX(sx: number): number
  fromY(sy: number): number
  /** a world length in screen px */
  len(cm: number): number
}

/** Used when the geometry gives no usable bounds: a generic bowl-sized frame. */
export const FALLBACK_BOUNDS: Bounds = { minX: -30, minY: -20, maxX: 30, maxY: 40 }

/** Finite, ordered, non-empty bounds; degenerate axes are widened around their centre. */
export function sanitizeBounds(b: Partial<Bounds> | null | undefined): Bounds {
  if (!b) return FALLBACK_BOUNDS
  let minX = num(b.minX, NaN)
  let maxX = num(b.maxX, NaN)
  let minY = num(b.minY, NaN)
  let maxY = num(b.maxY, NaN)
  if (!Number.isFinite(minX) || !Number.isFinite(maxX)) {
    minX = FALLBACK_BOUNDS.minX
    maxX = FALLBACK_BOUNDS.maxX
  }
  if (!Number.isFinite(minY) || !Number.isFinite(maxY)) {
    minY = FALLBACK_BOUNDS.minY
    maxY = FALLBACK_BOUNDS.maxY
  }
  if (minX > maxX) [minX, maxX] = [maxX, minX]
  if (minY > maxY) [minY, maxY] = [maxY, minY]
  if (maxX - minX < 1e-6) {
    minX -= 1
    maxX += 1
  }
  if (maxY - minY < 1e-6) {
    minY -= 1
    maxY += 1
  }
  return { minX, minY, maxX, maxY }
}

/** Screen padding per side, px. */
export interface Padding {
  left: number
  right: number
  top: number
  bottom: number
}

/**
 * Fit `bounds` inside `rect` minus `pad` px (one number for every side, or per side).
 * The unused axis is centred within the padded box (letterbox or pillarbox). A rect too
 * small for its padding still yields a valid, positive scale.
 */
export function fitBounds(bounds: SceneGeometry['bounds'] | null | undefined, rect: Rect, pad: number | Padding): Viewport {
  const b = sanitizeBounds(bounds)
  const rw = num(rect.w, 1)
  const rh = num(rect.h, 1)
  const one = typeof pad === 'number' ? Math.max(0, num(pad, 0)) : 0
  const raw: Padding = typeof pad === 'number' ? { left: one, right: one, top: one, bottom: one } : pad
  // never let padding eat more than 40% of an axis
  const shrinkX = Math.min(1, (rw * 0.4) / Math.max(1e-9, num(raw.left, 0) + num(raw.right, 0)))
  const shrinkY = Math.min(1, (rh * 0.4) / Math.max(1e-9, num(raw.top, 0) + num(raw.bottom, 0)))
  const p: Padding =
    typeof pad === 'number'
      ? raw
      : {
          left: Math.max(0, num(raw.left, 0)) * shrinkX,
          right: Math.max(0, num(raw.right, 0)) * shrinkX,
          top: Math.max(0, num(raw.top, 0)) * shrinkY,
          bottom: Math.max(0, num(raw.bottom, 0)) * shrinkY,
        }
  const availW = Math.max(1, rw - p.left - p.right)
  const availH = Math.max(1, rh - p.top - p.bottom)
  const worldW = b.maxX - b.minX
  const worldH = b.maxY - b.minY
  const scale = Math.max(1e-6, Math.min(availW / worldW, availH / worldH))
  const ox = num(rect.x, 0) + p.left + (rw - p.left - p.right - worldW * scale) / 2
  const oy = num(rect.y, 0) + p.top + (rh - p.top - p.bottom - worldH * scale) / 2
  return {
    scale,
    bounds: b,
    toX: (wx) => ox + (wx - b.minX) * scale,
    toY: (wy) => oy + (b.maxY - wy) * scale,
    fromX: (sx) => b.minX + (sx - ox) / scale,
    fromY: (sy) => b.maxY - (sy - oy) / scale,
    len: (cm) => cm * scale,
  }
}
