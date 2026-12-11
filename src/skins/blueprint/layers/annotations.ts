/**
 * Drafting annotations on the drawing: bowl centre line, emission datums, drop-height
 * dimension, water-level symbol and callout, flush callout, and active captions.
 */
import type { FlushScript } from '../../../contracts/script.ts'
import type { SceneGeometry, SimSnapshot } from '../../../contracts/sim.ts'
import { formatSigned, num } from '../format.ts'
import { clamp } from '../layout.ts'
import { PALETTE, PROVENANCE_COLOUR } from '../palette.ts'
import { callout, crosshair, dimensionLine, extensionLine, setFont, wrapText, type Pt } from '../primitives.ts'
import { captionsAt } from '../scene.ts'
import type { Rect, Viewport } from '../viewport.ts'
import { surfaceSpan, WALL_CM } from './bowl.ts'

/** Vertical dash-dot centre line through x = 0. */
export function drawCentreLine(ctx: CanvasRenderingContext2D, vp: Viewport, area: Rect, u: number): void {
  const x = vp.toX(0)
  if (x < area.x || x > area.x + area.w) return
  ctx.save()
  ctx.strokeStyle = PALETTE.cyan
  ctx.globalAlpha = 0.55
  ctx.lineWidth = Math.max(0.6, u * 0.06)
  ctx.setLineDash([u * 1.6, u * 0.4, u * 0.25, u * 0.4])
  ctx.beginPath()
  ctx.moveTo(x, area.y + u)
  ctx.lineTo(x, area.y + area.h - u)
  ctx.stroke()
  ctx.setLineDash([])
  setFont(ctx, u * 0.75, 700)
  ctx.fillStyle = PALETTE.cyan
  ctx.textAlign = 'center'
  ctx.textBaseline = 'top'
  ctx.fillText('CL', x, area.y + u * 0.1)
  ctx.restore()
}

/** Small datum crosshairs where urine and stool leave the body. */
export function drawOrigins(
  ctx: CanvasRenderingContext2D,
  vp: Viewport,
  geometry: SceneGeometry,
  u: number,
  show: { urine: boolean; stool: boolean } = { urine: true, stool: true },
): void {
  const marks: [Pt | undefined, string][] = []
  if (show.urine) marks.push([geometry.urineOrigin, 'U'])
  if (show.stool) marks.push([geometry.stoolOrigin, 'S'])
  ctx.save()
  setFont(ctx, u * 0.65, 700)
  ctx.fillStyle = PALETTE.dim
  ctx.textAlign = 'left'
  ctx.textBaseline = 'bottom'
  for (const [p, label] of marks) {
    const x = num(p?.x, NaN)
    const y = num(p?.y, NaN)
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue
    const sx = vp.toX(x)
    const sy = vp.toY(y)
    crosshair(ctx, sx, sy, Math.max(1.5, u * 0.3), PALETTE.dim)
    ctx.fillText(label, sx + u * 0.45, sy - u * 0.2)
  }
  ctx.restore()
}

/** Drop height: from resting water (y = 0) up to the rim plane, left of the bowl. */
export function drawDropHeight(
  ctx: CanvasRenderingContext2D,
  vp: Viewport,
  outline: readonly Pt[],
  geometry: SceneGeometry,
  script: FlushScript,
  u: number,
  area: Rect,
): void {
  const rimY = num(geometry.rimY, num(script.dropHeightCm, NaN))
  if (!Number.isFinite(rimY) || Math.abs(vp.len(rimY)) < u * 1.5) return
  const minX = outline.length > 0 ? Math.min(...outline.map((p) => p.x)) : -num(geometry.waterHalfWidth, 10)
  const wallX = vp.toX(minX - WALL_CM)
  const dimX = clamp(wallX - u * 3.2, area.x + u * 1.2, Math.max(area.x + u * 1.2, wallX - u))
  const y0 = vp.toY(0)
  const y1 = vp.toY(rimY)
  const span = surfaceSpan(outline, 0, geometry.waterHalfWidth)
  const rimLeft = outline.length > 0 ? outline[0]! : { x: minX, y: rimY }
  extensionLine(ctx, { x: vp.toX(span.left), y: y0 }, { x: dimX, y: y0 }, u, PALETTE.cyan)
  extensionLine(ctx, { x: vp.toX(Math.min(rimLeft.x, minX)) - u * 0.2, y: y1 }, { x: dimX, y: y1 }, u, PALETTE.cyan)
  const h = num(script.dropHeightCm, rimY)
  dimensionLine(ctx, { x: dimX, y: y0 }, { x: dimX, y: y1 }, `DROP ${h.toFixed(1)} cm [~]`, u, PALETTE.cyan)
}

/** Water-level symbol (inverted triangle over two ticks) and a WL callout relative to rest. */
export function drawWaterLevel(
  ctx: CanvasRenderingContext2D,
  vp: Viewport,
  outline: readonly Pt[],
  geometry: SceneGeometry,
  snapshot: SimSnapshot,
  u: number,
  area: Rect,
): void {
  const level = num(snapshot.bowl?.waterLevel, 0)
  const span = surfaceSpan(outline, level, geometry.waterHalfWidth)
  const x = vp.toX(span.right) - u * 2.2
  const y = vp.toY(level)
  const s = u * 0.55
  ctx.save()
  ctx.strokeStyle = PALETTE.cyan
  ctx.fillStyle = PALETTE.cyan
  ctx.lineWidth = Math.max(0.75, u * 0.07)
  ctx.beginPath()
  ctx.moveTo(x - s, y - s * 1.6)
  ctx.lineTo(x + s, y - s * 1.6)
  ctx.lineTo(x, y - s * 0.1)
  ctx.closePath()
  ctx.stroke()
  ctx.beginPath()
  ctx.moveTo(x - s * 0.9, y + s * 0.6)
  ctx.lineTo(x + s * 0.9, y + s * 0.6)
  ctx.moveTo(x - s * 0.5, y + s * 1.1)
  ctx.lineTo(x + s * 0.5, y + s * 1.1)
  ctx.stroke()
  ctx.restore()

  callout(
    ctx,
    { x: vp.toX(span.right), y },
    [[{ text: `WL ${formatSigned(level)} cm`, color: PALETTE.ink }, { text: ' [~]', color: PROVENANCE_COLOUR.modeled }]],
    u,
    { side: 'right', rise: -u * 2.4, within: area, color: PALETTE.cyan },
  )
}

/** Flush progress callout near the bowl floor. */
export function drawFlushCallout(
  ctx: CanvasRenderingContext2D,
  vp: Viewport,
  outline: readonly Pt[],
  snapshot: SimSnapshot,
  u: number,
  area: Rect,
): void {
  const flush = Math.max(0, Math.min(1, num(snapshot.bowl?.flush, 0)))
  if (flush < 0.002) return
  const bottom = outline.length > 0 ? outline.reduce((lo, p) => (p.y < lo.y ? p : lo), outline[0]!) : { x: 0, y: -6 }
  callout(
    ctx,
    { x: vp.toX(bottom.x), y: vp.toY(bottom.y) },
    [[{ text: `FLUSH ${Math.round(flush * 100)}%`, color: PALETTE.ink }, { text: ' [~]', color: PROVENANCE_COLOUR.modeled }]],
    u,
    { side: 'left', rise: -u * 1.5, within: area, color: PALETTE.cyan },
  )
}

/** Active captions, stacked at the top of the drawing in bracketed plates. */
export function drawCaptions(ctx: CanvasRenderingContext2D, script: FlushScript, t: number, area: Rect, u: number): void {
  const captions = captionsAt(script, t)
  if (captions.length === 0 || area.w <= 0) return
  ctx.save()
  setFont(ctx, u * 1.05, 500)
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  const lineH = u * 1.35
  let top = area.y + u * 1.2
  for (const c of captions) {
    const lines = wrapText(ctx, String(c.text ?? '').toUpperCase(), Math.max(u * 4, area.w - u * 4))
    if (lines.length === 0) continue
    const w = Math.max(...lines.map((l) => ctx.measureText(l).width)) + u * 1.6
    const h = lines.length * lineH + u * 0.65
    const cx = area.x + area.w / 2
    const x0 = cx - w / 2
    const y0 = top
    ctx.fillStyle = PALETTE.labelFill
    ctx.fillRect(x0, y0, w, h)
    // Corner brackets rather than a full box.
    const k = u * 0.6
    ctx.strokeStyle = PALETTE.cyan
    ctx.lineWidth = Math.max(0.9, u * 0.1)
    ctx.beginPath()
    ctx.moveTo(x0, y0 + k)
    ctx.lineTo(x0, y0)
    ctx.lineTo(x0 + k, y0)
    ctx.moveTo(x0 + w - k, y0)
    ctx.lineTo(x0 + w, y0)
    ctx.lineTo(x0 + w, y0 + k)
    ctx.moveTo(x0 + w, y0 + h - k)
    ctx.lineTo(x0 + w, y0 + h)
    ctx.lineTo(x0 + w - k, y0 + h)
    ctx.moveTo(x0 + k, y0 + h)
    ctx.lineTo(x0, y0 + h)
    ctx.lineTo(x0, y0 + h - k)
    ctx.stroke()
    ctx.fillStyle = PALETTE.ink
    lines.forEach((l, i) => ctx.fillText(l, cx, y0 + u * 0.325 + lineH * (i + 0.5)))
    top += h + u * 0.4
  }
  ctx.restore()
}
