/**
 * The bowl as an engineering cross-section: hatched ceramic wall, seat sections at the
 * rim, the water body (level, tint, turbidity), its surface, and the flush swirl.
 */
import type { SceneGeometry, SimSnapshot } from '../../../contracts/sim.ts'
import { mix, parseHex, rgba, type Rgb } from '../color.ts'
import { num } from '../format.ts'
import { PALETTE } from '../palette.ts'
import { arrowHead, hatch, type Pt } from '../primitives.ts'
import type { Viewport } from '../viewport.ts'

/** Modeled ceramic wall thickness for the section drawing, cm. */
export const WALL_CM = 1.6
/** Seat section size, cm. */
const SEAT_W_CM = 5.5
const SEAT_H_CM = 1.8

const CLEAR_WATER: Rgb = { r: 150, g: 205, b: 255 }

/** Bowl outline with non-finite points removed. */
export function cleanOutline(geometry: SceneGeometry): Pt[] {
  const raw = Array.isArray(geometry.bowlOutline) ? geometry.bowlOutline : []
  return raw.filter((p) => p && Number.isFinite(p.x) && Number.isFinite(p.y)).map((p) => ({ x: p.x, y: p.y }))
}

/** Signed area of the polygon closed by joining the last point back to the first (y up). */
export function signedArea(pts: readonly Pt[]): number {
  let a = 0
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i]!
    const q = pts[(i + 1) % pts.length]!
    a += p.x * q.y - q.x * p.y
  }
  return a / 2
}

/**
 * Offset an open polyline away from the bowl interior by `d` cm. The interior side is
 * found from the winding of the closed outline, so either tracing direction works.
 */
export function offsetOutward(pts: readonly Pt[], d: number): Pt[] {
  const n = pts.length
  if (n < 2) return pts.map((p) => ({ ...p }))
  const sign = signedArea(pts) >= 0 ? 1 : -1
  const segNormal = (i: number): Pt => {
    const a = pts[i]!
    const b = pts[i + 1]!
    const dx = b.x - a.x
    const dy = b.y - a.y
    const len = Math.hypot(dx, dy)
    return len < 1e-9 ? { x: 0, y: 0 } : { x: (sign * dy) / len, y: (-sign * dx) / len }
  }
  return pts.map((p, i) => {
    const prev = i > 0 ? segNormal(i - 1) : null
    const next = i < n - 1 ? segNormal(i) : null
    let nx = (prev?.x ?? 0) + (next?.x ?? 0)
    let ny = (prev?.y ?? 0) + (next?.y ?? 0)
    const len = Math.hypot(nx, ny)
    if (len < 1e-9) return { ...p }
    nx /= len
    ny /= len
    // Miter: keep the wall thickness constant at corners, capped for sharp turns.
    const ref = next ?? prev!
    const cos = Math.max(0.5, nx * ref.x + ny * ref.y)
    return { x: p.x + (nx * d) / cos, y: p.y + (ny * d) / cos }
  })
}

/** Leftmost and rightmost crossings of y = level with the outline, or the resting half-width. */
export function surfaceSpan(pts: readonly Pt[], level: number, halfWidth: number): { left: number; right: number } {
  let left = Infinity
  let right = -Infinity
  for (let i = 0; i + 1 < pts.length; i++) {
    const a = pts[i]!
    const b = pts[i + 1]!
    if ((a.y - level) * (b.y - level) > 0 || a.y === b.y) continue
    const x = a.x + ((level - a.y) / (b.y - a.y)) * (b.x - a.x)
    left = Math.min(left, x)
    right = Math.max(right, x)
  }
  if (Number.isFinite(left) && Number.isFinite(right) && right > left) return { left, right }
  const hw = Math.abs(num(halfWidth, 10)) || 10
  return { left: -hw, right: hw }
}

function tracePath(ctx: CanvasRenderingContext2D, vp: Viewport, pts: readonly Pt[], close: boolean): void {
  ctx.beginPath()
  pts.forEach((p, i) => {
    if (i === 0) ctx.moveTo(vp.toX(p.x), vp.toY(p.y))
    else ctx.lineTo(vp.toX(p.x), vp.toY(p.y))
  })
  if (close) ctx.closePath()
}

/** Bowl water colour and cloudiness from the snapshot, shared by the flat and particle pools. */
export function waterTint(snapshot: Pick<SimSnapshot, 'bowl'>): { turbidity: number; tint: Rgb } {
  const turbidity = Math.max(0, Math.min(1, num(snapshot.bowl?.turbidity, 0)))
  const tint = mix(CLEAR_WATER, parseHex(snapshot.bowl?.tintHex, CLEAR_WATER), 0.85)
  return { turbidity, tint }
}

/**
 * Liquid convention: short dashed horizontal strokes over [x0, x1] x [top, bottom],
 * denser for cloudier water. The caller sets the clip.
 */
export function liquidHatch(ctx: CanvasRenderingContext2D, x0: number, x1: number, top: number, bottom: number, tint: Rgb, turbidity: number, u: number): void {
  const pitch = Math.max(3, u * (1.4 - 0.7 * turbidity))
  ctx.strokeStyle = rgba(tint, 0.12 + 0.35 * turbidity)
  ctx.lineWidth = Math.max(0.5, u * 0.05)
  ctx.setLineDash([u * 0.9, u * 1.3])
  ctx.beginPath()
  let row = 0
  for (let y = top + pitch; y < bottom && row < 400; y += pitch, row++) {
    const shift = (row % 2) * u * 1.1
    ctx.moveTo(x0 - shift, y)
    ctx.lineTo(x1, y)
  }
  ctx.stroke()
  ctx.setLineDash([])
}

/** Water body: tinted fill clipped to the bowl, a surface sheen, and liquid hatch lines whose density follows turbidity. */
export function drawWater(
  ctx: CanvasRenderingContext2D,
  vp: Viewport,
  outline: readonly Pt[],
  geometry: SceneGeometry,
  snapshot: SimSnapshot,
  u: number,
): void {
  const level = num(snapshot.bowl?.waterLevel, 0)
  const { turbidity, tint } = waterTint(snapshot)
  const span = surfaceSpan(outline, level, geometry.waterHalfWidth)
  const bottom = outline.length >= 3 ? Math.min(...outline.map((p) => p.y)) : level - 6
  if (bottom >= level) return

  const sx0 = vp.toX(Math.min(span.left, ...outline.map((p) => p.x)))
  const sx1 = vp.toX(Math.max(span.right, ...outline.map((p) => p.x)))
  const sTop = vp.toY(level)
  const sBottom = vp.toY(bottom) + 2

  ctx.save()
  if (outline.length >= 3) {
    tracePath(ctx, vp, outline, true)
    ctx.clip()
  } else {
    ctx.beginPath()
    ctx.rect(vp.toX(span.left), sTop, vp.len(span.right - span.left), sBottom - sTop)
    ctx.clip()
  }
  ctx.fillStyle = rgba(tint, 0.2 + 0.45 * turbidity)
  ctx.fillRect(sx0, sTop, sx1 - sx0, sBottom - sTop)

  const sheenDepth = Math.max(2, Math.min(u * 3, sBottom - sTop))
  const sheen = ctx.createLinearGradient(0, sTop, 0, sTop + sheenDepth)
  sheen.addColorStop(0, rgba(tint, 0.35))
  sheen.addColorStop(1, rgba(tint, 0))
  ctx.fillStyle = sheen
  ctx.fillRect(sx0, sTop, sx1 - sx0, sheenDepth)

  // Liquid convention: short horizontal strokes; cloudier water draws more of them.
  liquidHatch(ctx, sx0, sx1, sTop, sBottom, tint, turbidity, u)
  ctx.restore()
}

/** Water surface line, gently disturbed during a flush. */
export function drawWaterSurface(
  ctx: CanvasRenderingContext2D,
  vp: Viewport,
  outline: readonly Pt[],
  geometry: SceneGeometry,
  snapshot: SimSnapshot,
  u: number,
): void {
  const level = num(snapshot.bowl?.waterLevel, 0)
  const flush = Math.max(0, Math.min(1, num(snapshot.bowl?.flush, 0)))
  const t = num(snapshot.t, 0)
  const span = surfaceSpan(outline, level, geometry.waterHalfWidth)
  const steps = 48
  const amp = 0.6 * flush
  ctx.save()
  ctx.strokeStyle = PALETTE.cyan
  ctx.lineWidth = Math.max(0.9, u * 0.1)
  ctx.beginPath()
  for (let i = 0; i <= steps; i++) {
    const x = span.left + ((span.right - span.left) * i) / steps
    const y = level + amp * Math.sin(x * 0.7 + t * 9) * Math.sin((Math.PI * i) / steps)
    if (i === 0) ctx.moveTo(vp.toX(x), vp.toY(y))
    else ctx.lineTo(vp.toX(x), vp.toY(y))
  }
  ctx.stroke()
  ctx.restore()
}

/** Ceramic wall in section: inner and outer lines with 45 degree hatching between, plus seat sections. */
export function drawBowlSection(
  ctx: CanvasRenderingContext2D,
  vp: Viewport,
  outline: readonly Pt[],
  geometry: SceneGeometry,
  u: number,
): void {
  if (outline.length < 2) return
  const outer = offsetOutward(outline, WALL_CM)
  const wall = [...outline, ...[...outer].reverse()]
  const xs = wall.map((p) => vp.toX(p.x))
  const ys = wall.map((p) => vp.toY(p.y))
  const box = {
    x: Math.min(...xs),
    y: Math.min(...ys),
    w: Math.max(...xs) - Math.min(...xs),
    h: Math.max(...ys) - Math.min(...ys),
  }

  ctx.save()
  tracePath(ctx, vp, wall, true)
  ctx.fillStyle = 'rgba(12, 40, 80, 0.85)'
  ctx.fill()
  ctx.save()
  ctx.clip()
  ctx.strokeStyle = PALETTE.hatch
  ctx.lineWidth = Math.max(0.5, u * 0.05)
  hatch(ctx, box, Math.max(3, u * 0.5))
  ctx.restore()

  ctx.lineJoin = 'round'
  ctx.strokeStyle = PALETTE.cyan
  ctx.lineWidth = Math.max(0.75, u * 0.07)
  tracePath(ctx, vp, outer, false)
  ctx.stroke()
  ctx.strokeStyle = PALETTE.ink
  ctx.lineWidth = Math.max(1.1, u * 0.13)
  tracePath(ctx, vp, outline, false)
  ctx.stroke()

  // Seat sections sitting on the rim plane at each end of the outline.
  const rimY = num(geometry.rimY, Math.max(outline[0]!.y, outline[outline.length - 1]!.y))
  const ends = [outline[0]!, outline[outline.length - 1]!]
  const centreX = (ends[0]!.x + ends[1]!.x) / 2
  for (const end of ends) {
    const outward = end.x <= centreX ? -1 : 1
    const x0 = end.x - outward * 1.2
    const x1 = end.x + outward * (SEAT_W_CM - 1.2)
    const left = Math.min(x0, x1)
    const sx = vp.toX(left)
    const sy = vp.toY(rimY + SEAT_H_CM)
    const sw = vp.len(SEAT_W_CM)
    const sh = vp.len(SEAT_H_CM)
    const r = Math.min(sh / 2, sw / 2)
    ctx.beginPath()
    roundedRect(ctx, sx, sy, sw, sh, r)
    ctx.fillStyle = 'rgba(12, 40, 80, 0.9)'
    ctx.fill()
    ctx.save()
    ctx.clip()
    ctx.strokeStyle = PALETTE.hatch
    ctx.lineWidth = Math.max(0.5, u * 0.05)
    hatch(ctx, { x: sx, y: sy, w: sw, h: sh }, Math.max(3, u * 0.5))
    ctx.restore()
    ctx.beginPath()
    roundedRect(ctx, sx, sy, sw, sh, r)
    ctx.strokeStyle = PALETTE.ink
    ctx.lineWidth = Math.max(1, u * 0.11)
    ctx.stroke()
  }
  ctx.restore()
}

function roundedRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  const rr = Math.max(0, Math.min(r, w / 2, h / 2))
  ctx.moveTo(x + rr, y)
  ctx.lineTo(x + w - rr, y)
  ctx.arcTo(x + w, y, x + w, y + rr, rr)
  ctx.lineTo(x + w, y + h - rr)
  ctx.arcTo(x + w, y + h, x + w - rr, y + h, rr)
  ctx.lineTo(x + rr, y + h)
  ctx.arcTo(x, y + h, x, y + h - rr, rr)
  ctx.lineTo(x, y + rr)
  ctx.arcTo(x, y, x + rr, y, rr)
  ctx.closePath()
}

/** Flush: rotating dashed swirl arcs in the bowl and rim jets, both scaled by flush progress. */
export function drawFlush(
  ctx: CanvasRenderingContext2D,
  vp: Viewport,
  outline: readonly Pt[],
  geometry: SceneGeometry,
  snapshot: SimSnapshot,
  u: number,
): void {
  const flush = Math.max(0, Math.min(1, num(snapshot.bowl?.flush, 0)))
  if (flush < 0.002) return
  const t = num(snapshot.t, 0)
  const level = num(snapshot.bowl?.waterLevel, 0)
  const span = surfaceSpan(outline, level, geometry.waterHalfWidth)
  const bottom = outline.length >= 3 ? Math.min(...outline.map((p) => p.y)) : level - 6
  const cx = vp.toX((span.left + span.right) / 2)
  const cy = vp.toY((level + bottom) / 2)
  const rx = Math.max(2, vp.len((span.right - span.left) * 0.36))
  const ry = Math.max(1, rx * 0.32)

  ctx.save()
  ctx.globalAlpha = 0.35 + 0.65 * flush
  ctx.strokeStyle = PALETTE.cyan
  ctx.fillStyle = PALETTE.cyan
  ctx.lineWidth = Math.max(0.9, u * 0.1)
  ctx.setLineDash([u * 0.7, u * 0.45])
  ctx.lineDashOffset = -t * u * 6
  const sweep = 1.1 + 1.2 * flush
  for (let k = 0; k < 3; k++) {
    const scale = 1 - k * 0.24
    const a0 = t * (3 + k) + (k * Math.PI * 2) / 3
    ctx.beginPath()
    ctx.ellipse(cx, cy, rx * scale, ry * scale, 0, a0, a0 + sweep)
    ctx.stroke()
    const end = a0 + sweep
    const ex = cx + rx * scale * Math.cos(end)
    const ey = cy + ry * scale * Math.sin(end)
    const tangent = Math.atan2(ry * scale * Math.cos(end), -rx * scale * Math.sin(end))
    arrowHead(ctx, ex, ey, tangent, u * 0.7)
  }

  // Rim jets: short arrows running down the inner wall from each rim end.
  ctx.setLineDash([])
  if (outline.length >= 2) {
    for (const [a, b] of [
      [outline[0]!, outline[1]!],
      [outline[outline.length - 1]!, outline[outline.length - 2]!],
    ] as const) {
      const ax = vp.toX(a.x)
      const ay = vp.toY(a.y)
      const bx = vp.toX(b.x)
      const by = vp.toY(b.y)
      const len = Math.hypot(bx - ax, by - ay)
      if (len < 1) continue
      const reach = Math.min(len, u * (1.5 + 3 * flush))
      const tx = ax + ((bx - ax) / len) * reach
      const ty = ay + ((by - ay) / len) * reach
      ctx.beginPath()
      ctx.moveTo(ax, ay)
      ctx.lineTo(tx, ty)
      ctx.stroke()
      arrowHead(ctx, tx, ty, Math.atan2(by - ay, bx - ax), u * 0.6)
    }
  }
  ctx.restore()
}
