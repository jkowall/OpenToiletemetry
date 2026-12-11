/** The drawing sheet: navy wash, world-aligned grid, and the bordered frame with zone markers. */
import type { Layout } from '../layout.ts'
import { PALETTE } from '../palette.ts'
import { setFont } from '../primitives.ts'
import type { Rect, Viewport } from '../viewport.ts'

export function drawPaper(ctx: CanvasRenderingContext2D, layout: Layout): void {
  const { w, h } = layout
  const cx = w * 0.42
  const cy = h * 0.4
  const radius = Math.max(1, Math.hypot(w, h) * 0.75)
  const wash = ctx.createRadialGradient(cx, cy, 0, cx, cy, radius)
  wash.addColorStop(0, PALETTE.paperCentre)
  wash.addColorStop(1, PALETTE.paperEdge)
  ctx.fillStyle = wash
  ctx.fillRect(0, 0, w, h)
}

/** Choose a grid pitch in cm so minor lines are at least ~7 px apart. */
export function gridPitchCm(scale: number): number {
  for (const pitch of [1, 2, 5, 10, 20, 50, 100]) {
    if (pitch * scale >= 7) return pitch
  }
  return 100
}

/** Grid aligned to world centimetres, so it doubles as a scale reference. */
export function drawGrid(ctx: CanvasRenderingContext2D, area: Rect, vp: Viewport): void {
  if (area.w <= 0 || area.h <= 0) return
  const pitch = gridPitchCm(vp.scale)
  const x0 = vp.fromX(area.x)
  const x1 = vp.fromX(area.x + area.w)
  const y0 = vp.fromY(area.y + area.h)
  const y1 = vp.fromY(area.y)
  const maxLines = 600
  const minor = new SegmentBatch()
  const major = new SegmentBatch()
  const first = (v: number): number => Math.ceil(v / pitch)
  for (let k = first(x0), n = 0; k * pitch <= x1 && n < maxLines; k++, n++) {
    const sx = Math.round(vp.toX(k * pitch)) + 0.5
    ;(k % 5 === 0 ? major : minor).add(sx, area.y, sx, area.y + area.h)
  }
  for (let k = first(y0), n = 0; k * pitch <= y1 && n < maxLines; k++, n++) {
    const sy = Math.round(vp.toY(k * pitch)) + 0.5
    ;(k % 5 === 0 ? major : minor).add(area.x, sy, area.x + area.w, sy)
  }
  ctx.save()
  ctx.lineWidth = 1
  ctx.strokeStyle = PALETTE.gridMinor
  minor.stroke(ctx)
  ctx.strokeStyle = PALETTE.gridMajor
  major.stroke(ctx)
  ctx.restore()
}

/** Collects line segments and strokes them as one path. */
class SegmentBatch {
  private readonly segs: number[] = []
  add(x1: number, y1: number, x2: number, y2: number): void {
    this.segs.push(x1, y1, x2, y2)
  }
  stroke(ctx: CanvasRenderingContext2D): void {
    if (this.segs.length === 0) return
    ctx.beginPath()
    for (let i = 0; i + 3 < this.segs.length; i += 4) {
      ctx.moveTo(this.segs[i]!, this.segs[i + 1]!)
      ctx.lineTo(this.segs[i + 2]!, this.segs[i + 3]!)
    }
    ctx.stroke()
  }
}

/** Sheet border: heavy outer line, fine inner line, zone numbers and letters in the band. */
export function drawBorder(ctx: CanvasRenderingContext2D, layout: Layout): void {
  const { outer, inner, u } = layout
  if (outer.w <= 0 || outer.h <= 0) return
  ctx.save()
  ctx.strokeStyle = PALETTE.ink
  ctx.lineWidth = Math.max(1, u * 0.14)
  ctx.strokeRect(outer.x, outer.y, outer.w, outer.h)
  ctx.lineWidth = Math.max(0.6, u * 0.06)
  ctx.globalAlpha = 0.8
  ctx.strokeRect(inner.x, inner.y, inner.w, inner.h)

  const cols = Math.max(2, Math.min(8, Math.round(inner.w / (u * 14))))
  const rows = Math.max(2, Math.min(6, Math.round(inner.h / (u * 14))))
  setFont(ctx, u * 0.6, 500)
  ctx.fillStyle = PALETTE.dim
  ctx.strokeStyle = PALETTE.dim
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  const bandTop = (outer.y + inner.y) / 2
  const bandBottom = (inner.y + inner.h + outer.y + outer.h) / 2
  const bandLeft = (outer.x + inner.x) / 2
  const bandRight = (inner.x + inner.w + outer.x + outer.w) / 2
  ctx.beginPath()
  for (let i = 0; i < cols; i++) {
    const cx = inner.x + (inner.w * (i + 0.5)) / cols
    ctx.fillText(String(i + 1), cx, bandTop)
    ctx.fillText(String(i + 1), cx, bandBottom)
    if (i > 0) {
      const x = inner.x + (inner.w * i) / cols
      ctx.moveTo(x, outer.y)
      ctx.lineTo(x, inner.y)
      ctx.moveTo(x, inner.y + inner.h)
      ctx.lineTo(x, outer.y + outer.h)
    }
  }
  for (let j = 0; j < rows; j++) {
    const cy = inner.y + (inner.h * (j + 0.5)) / rows
    const letter = String.fromCharCode(65 + j)
    ctx.fillText(letter, bandLeft, cy)
    ctx.fillText(letter, bandRight, cy)
    if (j > 0) {
      const y = inner.y + (inner.h * j) / rows
      ctx.moveTo(outer.x, y)
      ctx.lineTo(inner.x, y)
      ctx.moveTo(inner.x + inner.w, y)
      ctx.lineTo(outer.x + outer.w, y)
    }
  }
  ctx.stroke()
  ctx.restore()
}
