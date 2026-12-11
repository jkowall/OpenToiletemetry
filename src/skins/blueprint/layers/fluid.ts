/**
 * Fluid: particles coloured by their source event, the urine stream as a dashed
 * ballistic trajectory with flow-rate and exit-speed callouts, and one-tick impact
 * markers from snapshot.fx.
 */
import { urineSpeedCmS } from '../../../contracts/emission.ts'
import type { FlushScript, UrineEvent } from '../../../contracts/script.ts'
import { FluidKind, type SceneGeometry, type SimSnapshot } from '../../../contracts/sim.ts'
import { liftForNavy, parseHex, rgba } from '../color.ts'
import { formatQuantity, num } from '../format.ts'
import { PALETTE, PROVENANCE_COLOUR } from '../palette.ts'
import { callout, crosshair, type Pt } from '../primitives.ts'
import { eventAt } from '../scene.ts'
import type { Rect, Viewport } from '../viewport.ts'
import { DEFAULT_URINE_HEX } from '../../../contracts/models.ts'
import { isPooledParticle, poolLevel, poolSurface, traceUnion, POOLED_CLOUD_GROW } from '../../shared/scene-info.ts'
import { liquidHatch, waterTint } from './bowl.ts'

/** Standard gravity, cm/s^2. */
export const GRAVITY_CMS2 = 981

const DEFAULT_URINE_RGB = parseHex(DEFAULT_URINE_HEX, { r: 232, g: 216, b: 122 })

/** Fill colour for a particle, from its kind and source event. */
export function particleColour(script: FlushScript, kind: number, src: number): string {
  if (kind === FluidKind.urine) {
    const ev = eventAt(script, src)
    const hex = ev?.kind === 'urine' ? ev.colorHex : undefined
    return rgba(liftForNavy(parseHex(hex, DEFAULT_URINE_RGB)), 0.95)
  }
  if (kind === FluidKind.liquidStool) return PALETTE.liquidStool
  return PALETTE.waterParticle
}

/**
 * Draws all valid particles, one path per colour. Non-finite particles are skipped. With
 * a particle pool (`pool`) the pooled particles are left to drawPoolWater, so only the
 * stream, splash and droplets are drawn here.
 */
export function drawParticles(
  ctx: CanvasRenderingContext2D,
  vp: Viewport,
  snapshot: SimSnapshot,
  script: FlushScript,
  pool = false,
): void {
  const f = snapshot.fluid
  if (!f) return
  const count = Math.max(0, Math.min(num(f.count, 0), f.x?.length ?? 0, f.y?.length ?? 0))
  const level = pool ? poolLevel(snapshot) : num(snapshot.bowl?.waterLevel, 0)
  const groups = new Map<string, number[]>()
  for (let i = 0; i < count; i++) {
    if (pool && isPooledParticle(f.kind?.[i] ?? FluidKind.water, f.y[i] ?? NaN, level)) continue
    const colour = particleColour(script, f.kind?.[i] ?? FluidKind.water, f.src?.[i] ?? -1)
    let list = groups.get(colour)
    if (!list) {
      list = []
      groups.set(colour, list)
    }
    list.push(i)
  }
  ctx.save()
  for (const [colour, idx] of groups) {
    ctx.fillStyle = colour
    ctx.beginPath()
    for (const i of idx) {
      const x = f.x[i] ?? NaN
      const y = f.y[i] ?? NaN
      const r = f.r?.[i] ?? 0.2
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue
      const sx = vp.toX(x)
      const sy = vp.toY(y)
      const sr = Math.max(0.7, vp.len(Number.isFinite(r) && r > 0 ? r : 0.2))
      ctx.moveTo(sx + sr, sy)
      ctx.arc(sx, sy, sr, 0, Math.PI * 2)
    }
    ctx.fill()
  }
  ctx.restore()
}

/**
 * The particle-resolved pool in the drawing's liquid convention: the pooled particles
 * merged into one tinted body (one union fill, uniform alpha), the dashed liquid hatch
 * clipped to that body, and urine or liquid stool that has reached the water as a faint
 * tinted cloud inside it. Used instead of the flat fill at bowl.waterLevel.
 */
export function drawPoolWater(
  ctx: CanvasRenderingContext2D,
  vp: Viewport,
  snapshot: SimSnapshot,
  script: FlushScript,
  u: number,
): void {
  const f = snapshot.fluid
  if (!f) return
  const count = Math.max(0, Math.min(num(f.count, 0), f.x?.length ?? 0, f.y?.length ?? 0, f.r?.length ?? 0, f.kind?.length ?? 0))
  const level = poolLevel(snapshot)
  const body: number[] = []
  const tinted = new Map<string, number[]>()
  for (let i = 0; i < count; i++) {
    const kind = f.kind[i] ?? FluidKind.water
    if (!isPooledParticle(kind, f.y[i] ?? NaN, level)) continue
    body.push(i)
    if (kind === FluidKind.water) continue
    const colour = particleColour(script, kind, f.src?.[i] ?? -1)
    let list = tinted.get(colour)
    if (!list) tinted.set(colour, (list = []))
    list.push(i)
  }
  if (body.length === 0) return
  const map = { x: vp.toX, y: vp.toY, len: vp.len }
  const { turbidity, tint } = waterTint(snapshot)
  let x0 = Infinity
  let x1 = -Infinity
  let y0 = Infinity
  let y1 = -Infinity
  for (const i of body) {
    const sx = vp.toX(f.x[i]!)
    const sy = vp.toY(f.y[i]!)
    if (!Number.isFinite(sx) || !Number.isFinite(sy)) continue
    x0 = Math.min(x0, sx)
    x1 = Math.max(x1, sx)
    y0 = Math.min(y0, sy)
    y1 = Math.max(y1, sy)
  }
  if (!Number.isFinite(x0)) return
  const pad = u * 2
  ctx.save()
  ctx.beginPath()
  traceUnion(ctx, f, body, map, 1.7, 1)
  ctx.fillStyle = rgba(tint, 0.2 + 0.45 * turbidity)
  ctx.fill()
  ctx.clip()
  liquidHatch(ctx, x0 - pad, x1 + pad, y0 - pad, y1 + pad, tint, turbidity, u)
  for (const [colour, idx] of tinted) {
    ctx.globalAlpha = 0.35
    ctx.fillStyle = colour
    ctx.beginPath()
    traceUnion(ctx, f, idx, map, POOLED_CLOUD_GROW, 1)
    ctx.fill()
  }
  ctx.restore()

  // the pool's own surface in the drawing's cyan line, never a line at bowl.waterLevel
  ctx.save()
  ctx.strokeStyle = PALETTE.cyan
  ctx.lineWidth = Math.max(0.9, u * 0.1)
  ctx.lineJoin = 'round'
  for (const run of poolSurface(f, body, map, 1.7, 1, Math.max(3, u * 0.4))) {
    if (run.length < 2) continue
    ctx.beginPath()
    run.forEach((p, k) => (k === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)))
    ctx.stroke()
  }
  ctx.restore()
}

export interface StreamModel {
  /** world points from the origin to the water surface */
  path: Pt[]
  /** modeled exit speed, cm/s */
  speedCmS: number
  /** flow rate from the snapshot, mL/s */
  rateMlS: number
}

/**
 * Ballistic stream model. Speed comes from urineSpeedCmS(rate, exit area) when an event
 * is active; direction from the mean velocity of urine particles near the origin, or,
 * when none are airborne yet, straight at the bowl centre.
 */
export function modelStream(
  snapshot: SimSnapshot,
  geometry: SceneGeometry,
  ev: UrineEvent | null,
): StreamModel | null {
  const rate = num(snapshot.urineRate, 0)
  if (rate <= 0) return null
  const ox = num(geometry.urineOrigin?.x, NaN)
  const oy = num(geometry.urineOrigin?.y, NaN)
  if (!Number.isFinite(ox) || !Number.isFinite(oy)) return null
  const level = num(snapshot.bowl?.waterLevel, 0)

  const f = snapshot.fluid
  let svx = 0
  let svy = 0
  let n = 0
  const count = f ? Math.max(0, Math.min(num(f.count, 0), f.x?.length ?? 0)) : 0
  for (let i = 0; i < count; i++) {
    if (f!.kind?.[i] !== FluidKind.urine) continue
    const dx = (f!.x[i] ?? NaN) - ox
    const dy = (f!.y[i] ?? NaN) - oy
    if (!(dx * dx + dy * dy <= 16)) continue
    const vx = f!.vx?.[i] ?? NaN
    const vy = f!.vy?.[i] ?? NaN
    if (!Number.isFinite(vx) || !Number.isFinite(vy)) continue
    svx += vx
    svy += vy
    n++
  }
  let dirX = n > 0 ? svx / n : -ox
  let dirY = n > 0 ? svy / n : level - oy
  const dirLen = Math.hypot(dirX, dirY)
  if (dirLen < 1e-9) {
    dirX = 0
    dirY = -1
  } else {
    dirX /= dirLen
    dirY /= dirLen
  }
  const modeled = ev ? urineSpeedCmS(rate, num(ev.exitAreaMm2, 0)) : 0
  const speed = modeled > 0 ? modeled : n > 0 ? Math.hypot(svx / n, svy / n) : 0
  const vx = dirX * speed
  const vy = dirY * speed

  // Time to reach the surface: oy + vy t - g t^2 / 2 = level.
  const drop = oy - level
  const half = GRAVITY_CMS2 / 2
  const disc = vy * vy + 4 * half * drop
  const tHit = drop > 0 && disc >= 0 ? (vy + Math.sqrt(disc)) / (2 * half) : 0
  if (!(tHit > 0) || !Number.isFinite(tHit)) return { path: [], speedCmS: speed, rateMlS: rate }
  const steps = 32
  const path: Pt[] = []
  for (let i = 0; i <= steps; i++) {
    const s = (tHit * i) / steps
    path.push({ x: ox + vx * s, y: oy + vy * s - half * s * s })
  }
  return { path, speedCmS: speed, rateMlS: rate }
}

/** Dashed trajectory with flowing dashes, impact crosshair, and the Q / v0 callout. */
export function drawStream(
  ctx: CanvasRenderingContext2D,
  vp: Viewport,
  model: StreamModel,
  t: number,
  u: number,
  area: Rect,
  hasEvent: boolean,
): void {
  const pts = model.path.map((p) => ({ x: vp.toX(p.x), y: vp.toY(p.y) }))
  ctx.save()
  if (pts.length >= 2) {
    ctx.strokeStyle = PALETTE.cyan
    ctx.lineWidth = Math.max(1, u * 0.12)
    ctx.setLineDash([u * 0.75, u * 0.45])
    ctx.lineDashOffset = -t * u * 8
    ctx.beginPath()
    pts.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)))
    ctx.stroke()
    ctx.setLineDash([])
    const hit = pts[pts.length - 1]!
    crosshair(ctx, hit.x, hit.y, Math.max(2, u * 0.45), PALETTE.cyan)
  }
  const anchor = pts[Math.floor(pts.length * 0.3)] ?? pts[0]
  if (anchor) {
    const tag = { text: ' [~]', color: PROVENANCE_COLOUR.modeled }
    const lines = [[{ text: `Q  ${formatQuantity(model.rateMlS)} mL/s`, color: PALETTE.ink }, tag]]
    if (hasEvent && model.speedCmS > 0) {
      lines.push([{ text: `V0 ${model.speedCmS.toFixed(0)} cm/s`, color: PALETTE.ink }, tag])
    }
    const side = anchor.x < area.x + area.w / 2 ? 'left' : 'right'
    callout(ctx, anchor, lines, u, { side, rise: u * 2.2, within: area, color: PALETTE.cyan })
  }
  ctx.restore()
}

/** One-tick effects: dashed impact rings sized by strength. */
export function drawFx(ctx: CanvasRenderingContext2D, vp: Viewport, snapshot: SimSnapshot, u: number): void {
  const fx = Array.isArray(snapshot.fx) ? snapshot.fx : []
  if (fx.length === 0) return
  ctx.save()
  ctx.strokeStyle = PALETTE.ink
  ctx.lineWidth = Math.max(0.75, u * 0.08)
  ctx.setLineDash([u * 0.3, u * 0.3])
  for (const e of fx) {
    if (!e || (e.type !== 'plop' && e.type !== 'splash' && e.type !== 'stream-hit')) continue
    const x = num(e.x, NaN)
    const y = num(e.y, NaN)
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue
    const strength = Math.max(0, Math.min(1, num(e.strength, 0.5)))
    const r = vp.len(0.8 + 2.4 * strength)
    for (const k of [1, 1.6]) {
      ctx.beginPath()
      ctx.ellipse(vp.toX(x), vp.toY(y), Math.max(1, r * k), Math.max(0.5, r * k * 0.35), 0, 0, Math.PI * 2)
      ctx.stroke()
    }
  }
  ctx.restore()
}
