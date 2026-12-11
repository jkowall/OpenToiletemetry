/** The swirling flush: spiral clay ribbons and bubbles inside the bowl, plus a "whoosh!" sticker. */
import type { SimSnapshot } from '../../contracts/sim.ts'
import { clamp01, rgba } from './color.ts'
import { PALETTE, font } from './palette.ts'
import { bowlInteriorPath, waterLevel, type BowlShape, type Pt } from './scene.ts'
import { circlePath, roundedRectPath, smoothPath } from './shapes.ts'
import { sl, sx, sy, type ViewTransform } from './transform.ts'
import { popScale } from './wobble.ts'

type Ctx = CanvasRenderingContext2D

const ARMS = 3

/** Spiral arm points in world cm; pure function of time, flush amount and bowl size. */
export function swirlArm(bowl: BowlShape, level: number, t: number, flush: number, arm: number): Pt[] {
  const cx = bowl.bottomX
  const cy = (level + bowl.bottomY) / 2
  const radius = Math.max(2, (bowl.maxX - bowl.minX) * 0.36)
  const spin = t * (3 + 4 * flush)
  const pts: Pt[] = []
  const n = 28
  for (let i = 0; i <= n; i++) {
    const u = i / n
    const theta = spin + (arm * 2 * Math.PI) / ARMS + u * 2.4 * Math.PI
    const r = radius * (1 - 0.85 * u)
    pts.push({ x: cx + r * Math.cos(theta), y: cy + r * Math.sin(theta) * 0.5 })
  }
  return pts
}

export function drawFlush(ctx: Ctx, tf: ViewTransform, bowl: BowlShape, snapshot: SimSnapshot): void {
  const flush = clamp01(snapshot.bowl.flush)
  if (flush <= 0.001) return
  const t = Number.isFinite(snapshot.t) ? snapshot.t : 0
  const level = waterLevel(snapshot, bowl)

  ctx.save()
  ctx.beginPath()
  bowlInteriorPath(ctx, tf, bowl)
  ctx.clip()
  ctx.lineJoin = 'round'
  ctx.lineCap = 'round'
  for (let a = 0; a < ARMS; a++) {
    const pts = swirlArm(bowl, level, t, flush, a).map((p) => ({ x: sx(tf, p.x), y: sy(tf, p.y) }))
    ctx.beginPath()
    smoothPath(ctx, pts)
    ctx.lineWidth = Math.max(2, sl(tf, 1.1))
    ctx.strokeStyle = rgba({ r: 90, g: 150, b: 180 }, 0.35 * flush)
    ctx.stroke()
    ctx.lineWidth = Math.max(1.2, sl(tf, 0.6))
    ctx.strokeStyle = rgba(PALETTE.swirl, 0.8 * flush)
    ctx.stroke()
    // bubbles riding the arm
    ctx.beginPath()
    for (let i = 3; i < pts.length; i += 5) {
      const p = pts[i]!
      circlePath(ctx, p.x, p.y, Math.max(1, sl(tf, 0.35 + 0.25 * Math.sin(i + t * 6 + a))))
    }
    ctx.fillStyle = rgba(PALETTE.swirl, 0.75 * flush)
    ctx.fill()
  }
  ctx.restore()

  if (flush > 0.25) drawWhoosh(ctx, tf, bowl, flush, t)
}

function drawWhoosh(ctx: Ctx, tf: ViewTransform, bowl: BowlShape, flush: number, t: number): void {
  const fs = Math.max(10, Math.min(28, sl(tf, 2.4)))
  const scale = popScale(Math.max(0, (flush - 0.25) * 3)) * (1 + 0.04 * Math.sin(t * 9))
  const text = 'whoosh!'
  ctx.save()
  ctx.translate(sx(tf, bowl.maxX - 2), sy(tf, bowl.rimY + 6))
  ctx.rotate(-0.15)
  ctx.scale(scale, scale)
  ctx.font = font(fs, 900)
  const w = ctx.measureText(text).width + fs
  const h = fs * 1.6
  ctx.beginPath()
  roundedRectPath(ctx, -w / 2, -h / 2, w, h, h / 2)
  ctx.globalAlpha = Math.min(1, flush * 1.5)
  ctx.fillStyle = PALETTE.sticker
  ctx.fill()
  ctx.lineWidth = Math.max(2, fs * 0.14)
  ctx.strokeStyle = PALETTE.outline
  ctx.stroke()
  ctx.fillStyle = '#3f8fb5'
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillText(text, 0, fs * 0.05)
  ctx.restore()
}
