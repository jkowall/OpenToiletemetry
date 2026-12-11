/**
 * The static-ish set: backdrop, the chunky clay toilet and the bowl water.
 * Drawn in CSS px through a ViewTransform; geometry is read, never written.
 */
import { FluidKind, type SceneGeometry, type SimSnapshot } from '../../contracts/sim.ts'
import { isPooledParticle, poolLevel, poolSurface, traceUnion, POOLED_CLOUD_GROW } from '../shared/scene-info.ts'
import { mix, parseHex, rgba, shade, clamp01, type Rgb } from './color.ts'
import { PALETTE } from './palette.ts'
import { circlePath, fillEllipse, finite, roundedRectPath, smoothPath } from './shapes.ts'
import { sl, sx, sy, type Bounds, type ViewTransform } from './transform.ts'
import { surfaceOffset } from './wobble.ts'

type Ctx = CanvasRenderingContext2D

export interface Pt {
  x: number
  y: number
}

/** Bowl outline in world cm, cleaned and with handy extents. */
export interface BowlShape {
  pts: Pt[]
  left: Pt
  right: Pt
  bottomY: number
  bottomX: number
  minX: number
  maxX: number
  rimY: number
}

/** Ceramic wall thickness in world cm. */
const WALL_CM = 2.6

/**
 * Reads the bowl from geometry. A missing or broken outline is replaced by a simple
 * rounded bowl so a half-built geometry still renders something recognisable.
 */
export function bowlShape(geometry: SceneGeometry, bounds: Bounds): BowlShape {
  const raw = Array.isArray(geometry.bowlOutline) ? geometry.bowlOutline : []
  let pts: Pt[] = raw.filter((p) => p && finite(p.x, p.y)).map((p) => ({ x: p.x, y: p.y }))
  const rimY = Number.isFinite(geometry.rimY) ? geometry.rimY : Math.max(0, ...pts.map((p) => p.y), 12)
  if (pts.length < 3) {
    const half = Number.isFinite(geometry.waterHalfWidth) && geometry.waterHalfWidth > 0 ? geometry.waterHalfWidth * 1.5 : 18
    const depth = Math.max(6, Math.min(16, -bounds.minY - 2))
    pts = []
    for (let i = 0; i <= 16; i++) {
      const u = i / 16
      pts.push({ x: -half * Math.cos(Math.PI * u), y: rimY - (rimY + depth) * Math.sin(Math.PI * u) })
    }
  }
  let bottom = pts[0]!
  let minX = Infinity
  let maxX = -Infinity
  for (const p of pts) {
    if (p.y < bottom.y) bottom = p
    minX = Math.min(minX, p.x)
    maxX = Math.max(maxX, p.x)
  }
  return {
    pts,
    left: pts[0]!,
    right: pts[pts.length - 1]!,
    bottomY: bottom.y,
    bottomX: bottom.x,
    minX,
    maxX,
    rimY,
  }
}

export function screenPts(tf: ViewTransform, pts: readonly Pt[]): Pt[] {
  return pts.map((p) => ({ x: sx(tf, p.x), y: sy(tf, p.y) }))
}

/** Adds the closed interior of the bowl (outline plus a lid line across the rims) as a path. */
export function bowlInteriorPath(ctx: Ctx, tf: ViewTransform, bowl: BowlShape): void {
  const s = screenPts(tf, bowl.pts)
  ctx.moveTo(s[0]!.x, s[0]!.y)
  for (let i = 1; i < s.length; i++) ctx.lineTo(s[i]!.x, s[i]!.y)
  ctx.closePath()
}

export function drawBackdrop(ctx: Ctx, tf: ViewTransform, bounds: Bounds): void {
  const g = ctx.createLinearGradient(0, 0, 0, tf.height)
  g.addColorStop(0, PALETTE.backdropTop)
  g.addColorStop(1, PALETTE.backdropBottom)
  ctx.fillStyle = g
  ctx.fillRect(0, 0, tf.width, tf.height)
  // soft clay floor at the bottom of the framed world
  const floorY = sy(tf, bounds.minY + (bounds.maxY - bounds.minY) * 0.04)
  ctx.fillStyle = rgba(parseHex(PALETTE.floor, { r: 231, g: 169, b: 127 }), 0.55)
  ctx.beginPath()
  roundedRectPath(ctx, -20, floorY, tf.width + 40, tf.height - floorY + 40, 18)
  ctx.fill()
  // a few cheerful polka dots on the wall, fixed positions
  const dot = rgba({ r: 255, g: 255, b: 255 }, 0.28)
  const step = Math.max(24, Math.min(tf.width, tf.height) / 7)
  let row = 0
  for (let y = step * 0.6; y < floorY - step * 0.3; y += step, row++) {
    for (let x = (row % 2) * step * 0.5 + step * 0.3; x < tf.width; x += step) {
      ctx.beginPath()
      circlePath(ctx, x, y, step * 0.09)
      ctx.fillStyle = dot
      ctx.fill()
    }
  }
}

/** Everything of the toilet that sits behind the water: lid, pedestal, inner wall. */
export function drawBowlBack(ctx: Ctx, tf: ViewTransform, bowl: BowlShape, bounds: Bounds): void {
  const o = Math.max(1.5, sl(tf, 0.35))
  ctx.lineJoin = 'round'
  ctx.lineCap = 'round'

  // raised lid behind the right rim
  const lidH = Math.min(30, bounds.maxY - bowl.rimY - 3)
  if (lidH > 5) {
    const lx = sx(tf, bowl.right.x + 1.2)
    const ly = sy(tf, bowl.rimY + 2.2)
    ctx.save()
    ctx.translate(lx, ly)
    ctx.rotate(0.12)
    ctx.beginPath()
    roundedRectPath(ctx, 0, -sl(tf, lidH), sl(tf, 3), sl(tf, lidH), sl(tf, 1.4))
    ctx.fillStyle = PALETTE.lid
    ctx.fill()
    ctx.lineWidth = o * 1.4
    ctx.strokeStyle = PALETTE.outline
    ctx.stroke()
    ctx.beginPath()
    roundedRectPath(ctx, sl(tf, 0.6), -sl(tf, lidH - 1.5), sl(tf, 0.8), sl(tf, lidH * 0.55), sl(tf, 0.4))
    ctx.fillStyle = rgba({ r: 255, g: 255, b: 255 }, 0.55)
    ctx.fill()
    ctx.restore()
  }

  // pedestal from the bowl bottom down to the floor
  const floorY = bounds.minY + (bounds.maxY - bounds.minY) * 0.04
  const topY = bowl.bottomY + 1
  if (topY > floorY + 1) {
    const w = bowl.maxX - bowl.minX
    const cx = bowl.bottomX
    const topHalf = w * 0.22
    const footHalf = w * 0.32
    fillEllipse(ctx, sx(tf, cx), sy(tf, floorY), sl(tf, footHalf * 1.25), sl(tf, 1.4), 0, rgba({ r: 120, g: 70, b: 40 }, 0.25))
    ctx.beginPath()
    ctx.moveTo(sx(tf, cx - topHalf), sy(tf, topY))
    ctx.quadraticCurveTo(sx(tf, cx - topHalf * 0.8), sy(tf, (topY + floorY) / 2), sx(tf, cx - footHalf), sy(tf, floorY + 0.6))
    ctx.quadraticCurveTo(sx(tf, cx), sy(tf, floorY - 0.6), sx(tf, cx + footHalf), sy(tf, floorY + 0.6))
    ctx.quadraticCurveTo(sx(tf, cx + topHalf * 0.8), sy(tf, (topY + floorY) / 2), sx(tf, cx + topHalf), sy(tf, topY))
    ctx.closePath()
    const g = ctx.createLinearGradient(sx(tf, cx - footHalf), 0, sx(tf, cx + footHalf), 0)
    g.addColorStop(0, PALETTE.ceramic)
    g.addColorStop(1, PALETTE.ceramicShade)
    ctx.fillStyle = g
    ctx.fill()
    ctx.lineWidth = o * 2
    ctx.strokeStyle = PALETTE.outline
    ctx.stroke()
  }

  // the inner back wall of the cutaway, gently shaded
  ctx.beginPath()
  bowlInteriorPath(ctx, tf, bowl)
  const g = ctx.createLinearGradient(0, sy(tf, bowl.rimY), 0, sy(tf, bowl.bottomY))
  g.addColorStop(0, PALETTE.ceramicShade)
  g.addColorStop(1, PALETTE.ceramicInside)
  ctx.fillStyle = g
  ctx.fill()
}

/** Water surface amplitude in cm: a calm idle wobble, livelier with flow and flush. */
export function waterAmplitude(snapshot: SimSnapshot): number {
  const rate = Number.isFinite(snapshot.urineRate) ? Math.max(0, snapshot.urineRate) : 0
  return 0.22 + 0.55 * clamp01(snapshot.bowl.flush) + 0.3 * clamp01(rate / 25)
}

/** Clamped water level in world cm. */
export function waterLevel(snapshot: SimSnapshot, bowl: BowlShape): number {
  const lvl = snapshot.bowl.waterLevel
  const v = Number.isFinite(lvl) ? lvl : 0
  return Math.max(bowl.bottomY - 1, Math.min(bowl.rimY - 0.5, v))
}

/** Translucent water: tinted by the bowl mix and clouded by turbidity, with a wobbly top. */
export function drawWater(ctx: Ctx, tf: ViewTransform, bowl: BowlShape, snapshot: SimSnapshot): void {
  const t = Number.isFinite(snapshot.t) ? snapshot.t : 0
  const level = waterLevel(snapshot, bowl)
  const amp = waterAmplitude(snapshot)
  const turb = clamp01(snapshot.bowl.turbidity)
  const tint = parseHex(snapshot.bowl.tintHex, PALETTE.waterBase)
  const body = mix(PALETTE.waterBase, tint, 0.35 + 0.45 * turb)
  const alpha = 0.42 + 0.43 * turb

  const x0 = bowl.minX - 2
  const x1 = bowl.maxX + 2
  const n = Math.max(8, Math.min(160, Math.ceil(sl(tf, x1 - x0) / 6)))
  const surface: Pt[] = []
  for (let i = 0; i <= n; i++) {
    const x = x0 + ((x1 - x0) * i) / n
    surface.push({ x: sx(tf, x), y: sy(tf, level + surfaceOffset(t, x, amp)) })
  }

  ctx.save()
  ctx.beginPath()
  bowlInteriorPath(ctx, tf, bowl)
  ctx.clip()

  ctx.beginPath()
  smoothPath(ctx, surface)
  const bottom = sy(tf, bowl.bottomY - 3)
  ctx.lineTo(surface[surface.length - 1]!.x, bottom)
  ctx.lineTo(surface[0]!.x, bottom)
  ctx.closePath()
  const g = ctx.createLinearGradient(0, sy(tf, level + amp), 0, bottom)
  g.addColorStop(0, rgba(shade(body, 0.25), alpha * 0.85))
  g.addColorStop(1, rgba(shade(body, -0.15), Math.min(0.92, alpha + 0.12)))
  ctx.fillStyle = g
  ctx.fill()

  // the wobbly surface line, chunky and outlined like clay
  ctx.lineJoin = 'round'
  ctx.lineCap = 'round'
  ctx.beginPath()
  smoothPath(ctx, surface)
  ctx.lineWidth = Math.max(2, sl(tf, 0.45))
  ctx.strokeStyle = rgba(shade(body, -0.45), 0.9)
  ctx.stroke()
  ctx.beginPath()
  smoothPath(
    ctx,
    surface.map((p) => ({ x: p.x, y: p.y + Math.max(2.5, sl(tf, 0.5)) })),
  )
  ctx.lineWidth = Math.max(1.5, sl(tf, 0.25))
  ctx.strokeStyle = rgba({ r: 255, g: 255, b: 255 }, 0.55)
  ctx.stroke()

  // a glossy highlight blob riding the surface on the left
  const hx = bowl.minX + (bowl.maxX - bowl.minX) * 0.28
  fillEllipse(
    ctx,
    sx(tf, hx),
    sy(tf, level - 1.4 + surfaceOffset(t, hx, amp) * 0.5),
    sl(tf, 2.2),
    sl(tf, 0.55),
    -0.1,
    rgba({ r: 255, g: 255, b: 255 }, 0.45),
  )
  ctx.restore()
}

/**
 * A particle-resolved pool in clay: the pooled particles merged into one soft body (one
 * union fill so the alpha is uniform), shaded with the same tint, turbidity and depth
 * gradient as the flat water, a glossy highlight on its upper left, and urine or liquid
 * stool that has reached the water as a faint coloured cloud inside it. Drawn instead of
 * the flat fill at bowl.waterLevel, so no surface line is drawn over the particles.
 */
export function drawPoolWater(ctx: Ctx, tf: ViewTransform, bowl: BowlShape, snapshot: SimSnapshot, cloudColour: (kind: number, src: number) => Rgb): void {
  const f = snapshot.fluid
  if (!f) return
  const count = Math.max(0, Math.min(f.count | 0, f.x.length, f.y.length, f.r.length, f.kind.length, f.src.length))
  const level = poolLevel(snapshot)
  const body: number[] = []
  const clouds = new Map<string, { color: Rgb; idx: number[] }>()
  let top = Infinity
  let bottom = -Infinity
  for (let i = 0; i < count; i++) {
    const kind = f.kind[i] ?? FluidKind.water
    const y = f.y[i] ?? NaN
    const x = f.x[i] ?? NaN
    if (!finite(x, y) || !isPooledParticle(kind, y, level)) continue
    body.push(i)
    const py = sy(tf, y)
    top = Math.min(top, py)
    bottom = Math.max(bottom, py)
    if (kind === FluidKind.water) continue
    const color = cloudColour(kind, f.src[i] ?? -1)
    const key = `${color.r},${color.g},${color.b}`
    let c = clouds.get(key)
    if (!c) clouds.set(key, (c = { color, idx: [] }))
    c.idx.push(i)
  }
  if (body.length === 0) return
  const turb = clamp01(snapshot.bowl.turbidity)
  const tint = parseHex(snapshot.bowl.tintHex, PALETTE.waterBase)
  const tone = mix(PALETTE.waterBase, tint, 0.35 + 0.45 * turb)
  const alpha = 0.42 + 0.43 * turb
  const map = { x: (cm: number) => sx(tf, cm), y: (cm: number) => sy(tf, cm), len: (cm: number) => sl(tf, cm) }

  ctx.save()
  ctx.beginPath()
  traceUnion(ctx, f, body, map, 1.8, 1.2)
  const g = ctx.createLinearGradient(0, top, 0, Math.max(bottom, top + 1))
  g.addColorStop(0, rgba(shade(tone, 0.25), alpha * 0.85))
  g.addColorStop(1, rgba(shade(tone, -0.15), Math.min(0.92, alpha + 0.12)))
  ctx.fillStyle = g
  ctx.fill()
  ctx.clip()
  for (const { color, idx } of clouds.values()) {
    ctx.beginPath()
    traceUnion(ctx, f, idx, map, POOLED_CLOUD_GROW, 1.2)
    ctx.fillStyle = rgba(color, 0.35)
    ctx.fill()
  }
  ctx.restore()

  // the pool's own surface, chunky and outlined like the flat water's, with a sheen
  // under it; never a line at bowl.waterLevel
  ctx.save()
  ctx.beginPath()
  bowlInteriorPath(ctx, tf, bowl)
  ctx.clip()
  ctx.lineJoin = 'round'
  ctx.lineCap = 'round'
  const runs = poolSurface(f, body, map, 1.8, 1.2, Math.max(3, sl(tf, 0.6))).filter((r) => r.length >= 2)
  for (const run of runs) {
    ctx.beginPath()
    smoothPath(ctx, run)
    ctx.lineWidth = Math.max(2, sl(tf, 0.45))
    ctx.strokeStyle = rgba(shade(tone, -0.45), 0.9)
    ctx.stroke()
    ctx.beginPath()
    smoothPath(ctx, run.map((p) => ({ x: p.x, y: p.y + Math.max(2.5, sl(tf, 0.5)) })))
    ctx.lineWidth = Math.max(1.5, sl(tf, 0.25))
    ctx.strokeStyle = rgba({ r: 255, g: 255, b: 255 }, 0.55)
    ctx.stroke()
  }
  ctx.restore()
}

/** Ceramic wall stroked over the water so the outline stays crisp, plus the seat. */
export function drawBowlFront(ctx: Ctx, tf: ViewTransform, bowl: BowlShape): void {
  const s = screenPts(tf, bowl.pts)
  const wall = Math.max(4, sl(tf, WALL_CM))
  const o = Math.max(1.5, sl(tf, 0.35))
  ctx.lineJoin = 'round'
  ctx.lineCap = 'round'
  const trace = (dx: number, dy: number) => {
    ctx.beginPath()
    smoothPath(
      ctx,
      s.map((p) => ({ x: p.x + dx, y: p.y + dy })),
    )
  }
  trace(0, 0)
  ctx.lineWidth = wall + 2 * o
  ctx.strokeStyle = PALETTE.outline
  ctx.stroke()
  ctx.lineWidth = wall
  ctx.strokeStyle = PALETTE.ceramic
  ctx.stroke()
  // inner shading and a highlight streak give the soft, puffy volume
  trace(wall * 0.18, wall * 0.18)
  ctx.lineWidth = wall * 0.35
  ctx.strokeStyle = rgba(parseHex(PALETTE.ceramicShade, { r: 234, g: 223, b: 205 }), 0.9)
  ctx.stroke()
  trace(-wall * 0.2, -wall * 0.2)
  ctx.lineWidth = wall * 0.22
  ctx.strokeStyle = rgba({ r: 255, g: 255, b: 255 }, 0.9)
  ctx.stroke()

  drawSeatPill(ctx, tf, bowl.left.x - 4.2, bowl.left.x + 3.2, bowl.rimY, o)
  drawSeatPill(ctx, tf, bowl.right.x - 3.2, bowl.right.x + 4.2, bowl.rimY, o)
}

function drawSeatPill(ctx: Ctx, tf: ViewTransform, x0: number, x1: number, rimY: number, o: number): void {
  const x = sx(tf, x0)
  const y = sy(tf, rimY + 2.4)
  const w = sl(tf, x1 - x0)
  const h = sl(tf, 2.2)
  if (!finite(x, y, w, h) || w <= 0 || h <= 0) return
  ctx.beginPath()
  roundedRectPath(ctx, x, y, w, h, h / 2)
  const g = ctx.createLinearGradient(0, y, 0, y + h)
  g.addColorStop(0, PALETTE.seat)
  g.addColorStop(1, PALETTE.seatShade)
  ctx.fillStyle = g
  ctx.fill()
  ctx.lineWidth = o * 1.6
  ctx.strokeStyle = PALETTE.outline
  ctx.stroke()
  fillEllipse(ctx, x + w * 0.35, y + h * 0.3, w * 0.22, h * 0.14, 0, rgba({ r: 255, g: 255, b: 255 }, 0.6))
}
