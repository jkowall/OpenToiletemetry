/**
 * Drafting primitives in screen space (CSS px): monospace type, arrowheads, dimension
 * lines, leader callouts and crosshairs. Each helper saves and restores the context
 * state it changes.
 */
import { clamp } from './layout.ts'
import { MONO_STACK, PALETTE } from './palette.ts'
import type { Rect } from './viewport.ts'
import { wrapWords } from '../shared/text-fit.ts'

export interface Pt {
  x: number
  y: number
}

export interface TextRun {
  text: string
  color: string
}

export function setFont(ctx: CanvasRenderingContext2D, sizePx: number, weight: 400 | 500 | 700 = 400): void {
  const size = Math.max(1, Math.round(sizePx * 10) / 10)
  ctx.font = `${weight} ${size}px ${MONO_STACK}`
}

/**
 * Greedy word wrap under the current font. Never truncates: every character of the input
 * is on some line (a word wider than the line is broken between characters).
 */
export function wrapText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const font = ctx.font
  return wrapWords(text, maxWidth, 0, (t) => {
    ctx.font = font
    return ctx.measureText(t).width
  })
}

export function strokeSegment(ctx: CanvasRenderingContext2D, a: Pt, b: Pt): void {
  ctx.beginPath()
  ctx.moveTo(a.x, a.y)
  ctx.lineTo(b.x, b.y)
  ctx.stroke()
}

/** Filled, slender drafting arrowhead with its tip at (x, y) pointing along `angle`. */
export function arrowHead(ctx: CanvasRenderingContext2D, x: number, y: number, angle: number, size: number): void {
  const back = size
  const half = size * 0.28
  const cos = Math.cos(angle)
  const sin = Math.sin(angle)
  ctx.beginPath()
  ctx.moveTo(x, y)
  ctx.lineTo(x - back * cos + half * sin, y - back * sin - half * cos)
  ctx.lineTo(x - back * cos - half * sin, y - back * sin + half * cos)
  ctx.closePath()
  ctx.fill()
}

/** Text on an opaque label plate, centred at (x, y). */
export function plateText(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  u: number,
  color: string,
  rotation = 0,
): void {
  ctx.save()
  ctx.translate(x, y)
  if (rotation !== 0) ctx.rotate(rotation)
  const w = ctx.measureText(text).width
  const padX = u * 0.35
  const h = u * 1.25
  ctx.fillStyle = PALETTE.labelFill
  ctx.fillRect(-w / 2 - padX, -h / 2, w + 2 * padX, h)
  ctx.fillStyle = color
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillText(text, 0, 0)
  ctx.restore()
}

/**
 * Dimension line from a to b with arrowheads at both ends and a label plate in the
 * middle. Labels on steep lines are rotated to read bottom-to-top.
 */
export function dimensionLine(
  ctx: CanvasRenderingContext2D,
  a: Pt,
  b: Pt,
  label: string,
  u: number,
  color: string,
): void {
  const dx = b.x - a.x
  const dy = b.y - a.y
  const len = Math.hypot(dx, dy)
  if (len < 1) return
  const angle = Math.atan2(dy, dx)
  ctx.save()
  ctx.strokeStyle = color
  ctx.fillStyle = color
  ctx.lineWidth = Math.max(0.75, u * 0.07)
  strokeSegment(ctx, a, b)
  const head = Math.min(u * 0.8, len / 3)
  arrowHead(ctx, b.x, b.y, angle, head)
  arrowHead(ctx, a.x, a.y, angle + Math.PI, head)
  setFont(ctx, u * 0.85, 500)
  const steep = Math.abs(Math.sin(angle)) > 0.7
  plateText(ctx, label, (a.x + b.x) / 2, (a.y + b.y) / 2, u, color, steep ? -Math.PI / 2 : 0)
  ctx.restore()
}

/** Thin extension line used with dimension lines, with a small gap at the object end. */
export function extensionLine(ctx: CanvasRenderingContext2D, from: Pt, to: Pt, u: number, color: string): void {
  const dx = to.x - from.x
  const dy = to.y - from.y
  const len = Math.hypot(dx, dy)
  if (len < 1) return
  const gap = Math.min(u * 0.3, len / 4)
  const overshoot = u * 0.4
  const ux = dx / len
  const uy = dy / len
  ctx.save()
  ctx.strokeStyle = color
  ctx.globalAlpha = 0.7
  ctx.lineWidth = Math.max(0.5, u * 0.05)
  strokeSegment(ctx, { x: from.x + ux * gap, y: from.y + uy * gap }, { x: to.x + ux * overshoot, y: to.y + uy * overshoot })
  ctx.restore()
}

export interface CalloutOptions {
  /** which side the label sits on relative to the anchor */
  side: 'left' | 'right'
  /** vertical rise of the leader elbow in px (positive = up) */
  rise: number
  /** the box is kept inside this rectangle */
  within: Rect
  /** leader and border colour */
  color: string
}

/**
 * Leader callout: dot on the anchor, angled leader to an elbow, short shelf, and a boxed
 * multi-line label. Each line is a list of coloured runs so tags can carry their own
 * colour.
 */
export function callout(
  ctx: CanvasRenderingContext2D,
  anchor: Pt,
  lines: TextRun[][],
  u: number,
  opts: CalloutOptions,
): void {
  if (lines.length === 0) return
  ctx.save()
  setFont(ctx, u * 0.9, 500)
  const lineH = u * 1.25
  const pad = u * 0.45
  const widths = lines.map((runs) => runs.reduce((acc, r) => acc + ctx.measureText(r.text).width, 0))
  const boxW = Math.max(...widths) + 2 * pad
  const boxH = lines.length * lineH + pad
  const dir = opts.side === 'right' ? 1 : -1
  const elbow = { x: anchor.x + dir * u * 2.2, y: anchor.y - opts.rise }
  const shelfEnd = elbow.x + dir * u * 1.2
  let bx = dir > 0 ? shelfEnd : shelfEnd - boxW
  let by = elbow.y - boxH / 2
  const w = opts.within
  bx = clamp(bx, w.x + 2, Math.max(w.x + 2, w.x + w.w - boxW - 2))
  by = clamp(by, w.y + 2, Math.max(w.y + 2, w.y + w.h - boxH - 2))
  const attachX = Math.abs(bx - elbow.x) < Math.abs(bx + boxW - elbow.x) ? bx : bx + boxW
  const attachY = clamp(elbow.y, by, by + boxH)

  ctx.strokeStyle = opts.color
  ctx.fillStyle = opts.color
  ctx.lineWidth = Math.max(0.75, u * 0.07)
  ctx.beginPath()
  ctx.moveTo(anchor.x, anchor.y)
  ctx.lineTo(elbow.x, elbow.y)
  ctx.lineTo(attachX, attachY)
  ctx.stroke()
  ctx.beginPath()
  ctx.arc(anchor.x, anchor.y, Math.max(1.2, u * 0.18), 0, Math.PI * 2)
  ctx.fill()

  ctx.fillStyle = PALETTE.labelFill
  ctx.fillRect(bx, by, boxW, boxH)
  ctx.strokeRect(bx, by, boxW, boxH)
  ctx.textAlign = 'left'
  ctx.textBaseline = 'middle'
  lines.forEach((runs, i) => {
    let x = bx + pad
    const y = by + pad / 2 + lineH * (i + 0.5)
    for (const run of runs) {
      ctx.fillStyle = run.color
      ctx.fillText(run.text, x, y)
      x += ctx.measureText(run.text).width
    }
  })
  ctx.restore()
}

/** Datum crosshair: a circle with a cross through it. */
export function crosshair(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, color: string): void {
  ctx.save()
  ctx.strokeStyle = color
  ctx.lineWidth = Math.max(0.6, r * 0.12)
  ctx.beginPath()
  ctx.arc(x, y, r, 0, Math.PI * 2)
  ctx.moveTo(x - r * 1.6, y)
  ctx.lineTo(x + r * 1.6, y)
  ctx.moveTo(x, y - r * 1.6)
  ctx.lineTo(x, y + r * 1.6)
  ctx.stroke()
  ctx.restore()
}

/** Diagonal section hatching across a rectangle; the caller sets the clip. */
export function hatch(ctx: CanvasRenderingContext2D, box: Rect, spacing: number): void {
  const step = Math.max(2, spacing)
  const span = box.w + box.h
  const n = Math.min(2000, Math.ceil(span / step))
  ctx.beginPath()
  for (let i = 0; i <= n; i++) {
    const d = i * step
    ctx.moveTo(box.x + d, box.y)
    ctx.lineTo(box.x + d - box.h, box.y + box.h)
  }
  ctx.stroke()
}
