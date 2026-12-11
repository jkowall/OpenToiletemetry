/** Path helpers in screen space. Radii are clamped so the canvas never throws. */

import { wrapWords } from '../shared/text-fit.ts'

type Ctx = CanvasRenderingContext2D

export function finite(...vals: number[]): boolean {
  for (const v of vals) if (!Number.isFinite(v)) return false
  return true
}

/** Adds a rounded rectangle sub-path. Works without ctx.roundRect. */
export function roundedRectPath(ctx: Ctx, x: number, y: number, w: number, h: number, r: number): void {
  const ww = Math.max(0, w)
  const hh = Math.max(0, h)
  const rr = Math.max(0, Math.min(r, ww / 2, hh / 2))
  ctx.moveTo(x + rr, y)
  ctx.lineTo(x + ww - rr, y)
  ctx.arcTo(x + ww, y, x + ww, y + rr, rr)
  ctx.lineTo(x + ww, y + hh - rr)
  ctx.arcTo(x + ww, y + hh, x + ww - rr, y + hh, rr)
  ctx.lineTo(x + rr, y + hh)
  ctx.arcTo(x, y + hh, x, y + hh - rr, rr)
  ctx.lineTo(x, y + rr)
  ctx.arcTo(x, y, x + rr, y, rr)
  ctx.closePath()
}

export function circlePath(ctx: Ctx, x: number, y: number, r: number): void {
  const rr = Math.max(0, r)
  ctx.moveTo(x + rr, y)
  ctx.arc(x, y, rr, 0, Math.PI * 2)
}

export function fillCircle(ctx: Ctx, x: number, y: number, r: number, style: string): void {
  if (!finite(x, y, r) || r <= 0) return
  ctx.beginPath()
  circlePath(ctx, x, y, r)
  ctx.fillStyle = style
  ctx.fill()
}

export function fillEllipse(
  ctx: Ctx,
  x: number,
  y: number,
  rx: number,
  ry: number,
  rotation: number,
  style: string,
): void {
  if (!finite(x, y, rx, ry, rotation) || rx <= 0 || ry <= 0) return
  ctx.beginPath()
  ctx.ellipse(x, y, rx, ry, rotation, 0, Math.PI * 2)
  ctx.fillStyle = style
  ctx.fill()
}

/** Smooth open path through points using midpoint quadratic curves. */
export function smoothPath(ctx: Ctx, pts: readonly { x: number; y: number }[]): void {
  const n = pts.length
  if (n === 0) return
  const p0 = pts[0]!
  ctx.moveTo(p0.x, p0.y)
  if (n === 1) return
  if (n === 2) {
    ctx.lineTo(pts[1]!.x, pts[1]!.y)
    return
  }
  for (let i = 1; i < n - 1; i++) {
    const p = pts[i]!
    const q = pts[i + 1]!
    ctx.quadraticCurveTo(p.x, p.y, (p.x + q.x) / 2, (p.y + q.y) / 2)
  }
  const last = pts[n - 1]!
  ctx.lineTo(last.x, last.y)
}

/**
 * Greedy word wrap using the current font. Never truncates: every character of the input
 * ends up on some line (a word wider than maxWidth is broken between characters).
 */
export function wrapText(ctx: Ctx, text: string, maxWidth: number): string[] {
  const font = ctx.font
  return wrapWords(text, maxWidth, 0, (t) => {
    ctx.font = font
    return ctx.measureText(t).width
  })
}
