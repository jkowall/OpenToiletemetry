/**
 * Things that move: fluid particles as glossy blobs, stool bodies as squishy clay,
 * toilet paper as a floppy square, and little pop bursts for the step's effects.
 */
import type { FlushScript } from '../../contracts/script.ts'
import { FluidKind, type PaperBody, type SimFx, type SimSnapshot, type StoolBody } from '../../contracts/sim.ts'
import { parseHex, rgba, shade, toHex, clamp01, type Rgb } from './color.ts'
import { PALETTE, bristolType, stoolColor } from './palette.ts'
import { circlePath, fillCircle, fillEllipse, finite } from './shapes.ts'
import { sl, sx, sy, type ViewTransform } from './transform.ts'
import { squish, wobble } from './wobble.ts'
import { isPooledParticle, poolLevel } from '../shared/scene-info.ts'

type Ctx = CanvasRenderingContext2D

const WHITE: Rgb = { r: 255, g: 255, b: 255 }

// ---------------------------------------------------------------- fluid

/**
 * Colour of a fluid particle: urine uses its event's colorHex, liquid stool its event's
 * clay brown, water and splash a neutral pale blue. Bad indices fall back gracefully.
 */
export function particleColor(script: FlushScript, kind: number, src: number): Rgb {
  if (kind === FluidKind.water || kind === FluidKind.splash) return PALETTE.neutralFluid
  const ev = src >= 0 ? script.events[src] : undefined
  if (kind === FluidKind.urine) {
    return ev && ev.kind === 'urine' ? parseHex(ev.colorHex, PALETTE.urineFallback) : PALETTE.urineFallback
  }
  if (kind === FluidKind.liquidStool) {
    const bristol = ev && ev.kind === 'stool' ? ev.bristol : 7
    return parseHex(stoolColor(bristol), { r: 180, g: 138, b: 88 })
  }
  return PALETTE.neutralFluid
}

/**
 * Overlapping glossy blobs. With `pool` the particles that make up a particle pool are
 * skipped (drawn as one body by drawPoolWater); the stream and splashes stay blobs.
 * Particles are grouped by colour so each group is drawn in
 * three passes (rim, body, highlight), which makes neighbours merge into a gooey stream.
 */
export function drawFluid(ctx: Ctx, tf: ViewTransform, snapshot: SimSnapshot, script: FlushScript, pool = false): void {
  const f = snapshot.fluid
  if (!f) return
  const count = Math.max(0, Math.min(f.count | 0, f.x.length, f.y.length, f.r.length, f.kind.length, f.src.length))
  if (count === 0) return
  const level = pool ? poolLevel(snapshot) : 0
  const groups = new Map<string, { color: Rgb; idx: number[] }>()
  for (let i = 0; i < count; i++) {
    const x = f.x[i] ?? NaN
    const y = f.y[i] ?? NaN
    const r = f.r[i] ?? NaN
    if (!finite(x, y, r) || r <= 0) continue
    // with a particle pool the pooled particles are one body (scene.drawPoolWater)
    if (pool && isPooledParticle(f.kind[i] ?? FluidKind.water, y, level)) continue
    const color = particleColor(script, f.kind[i] ?? FluidKind.water, f.src[i] ?? -1)
    const key = toHex(color)
    let g = groups.get(key)
    if (!g) {
      g = { color, idx: [] }
      groups.set(key, g)
    }
    g.idx.push(i)
  }
  const blobR = (i: number) => Math.max(1.2, sl(tf, (f.r[i] ?? 0) * 1.45))
  const rimPx = Math.max(1, sl(tf, 0.12))
  for (const { color, idx } of groups.values()) {
    ctx.beginPath()
    for (const i of idx) circlePath(ctx, sx(tf, f.x[i]!), sy(tf, f.y[i]!), blobR(i) + rimPx)
    ctx.fillStyle = rgba(shade(color, -0.35), 0.85)
    ctx.fill()
    ctx.beginPath()
    for (const i of idx) circlePath(ctx, sx(tf, f.x[i]!), sy(tf, f.y[i]!), blobR(i))
    ctx.fillStyle = rgba(color, 0.95)
    ctx.fill()
    ctx.beginPath()
    for (const i of idx) {
      const r = blobR(i)
      circlePath(ctx, sx(tf, f.x[i]!) - r * 0.35, sy(tf, f.y[i]!) - r * 0.35, r * 0.38)
    }
    ctx.fillStyle = rgba(WHITE, 0.6)
    ctx.fill()
  }
}

// ---------------------------------------------------------------- stool

interface Seg {
  /** screen px */
  x: number
  y: number
  r: number
  /** world cm, used for wobble so it does not depend on canvas size */
  wx: number
  wy: number
}

function bodySegments(tf: ViewTransform, b: StoolBody): Seg[] {
  const n = Math.max(0, Math.min(b.segments | 0, b.x.length, b.y.length, b.r.length))
  const out: Seg[] = []
  for (let i = 0; i < n; i++) {
    const x = b.x[i] ?? NaN
    const y = b.y[i] ?? NaN
    const r = b.r[i] ?? NaN
    if (!finite(x, y, r) || r <= 0) continue
    out.push({ x: sx(tf, x), y: sy(tf, y), r: Math.max(1.5, sl(tf, r)), wx: x, wy: y })
  }
  return out
}

/** Thick round-capped chain through segment centres plus a circle at each centre. */
function chainPath(ctx: Ctx, segs: readonly Seg[], grow: number, fill: string): void {
  if (segs.length > 1) {
    ctx.beginPath()
    ctx.moveTo(segs[0]!.x, segs[0]!.y)
    for (let i = 1; i < segs.length; i++) ctx.lineTo(segs[i]!.x, segs[i]!.y)
    let avg = 0
    for (const s of segs) avg += s.r
    avg /= segs.length
    ctx.lineWidth = 2 * (avg * 0.92 + grow)
    ctx.strokeStyle = fill
    ctx.stroke()
  }
  ctx.beginPath()
  for (const s of segs) circlePath(ctx, s.x, s.y, s.r + grow)
  ctx.fillStyle = fill
  ctx.fill()
}

function centroid(segs: readonly Seg[]): { x: number; y: number; wx: number; wy: number } {
  let x = 0
  let y = 0
  let wx = 0
  let wy = 0
  for (const s of segs) {
    x += s.x
    y += s.y
    wx += s.wx
    wy += s.wy
  }
  const n = segs.length
  return { x: x / n, y: y / n, wx: wx / n, wy: wy / n }
}

/** Draws one clay body with its Bristol-specific texture hint. */
export function drawStoolBody(ctx: Ctx, tf: ViewTransform, body: StoolBody, t: number): void {
  const segs = bodySegments(tf, body)
  if (segs.length === 0) return
  const type = bristolType(body.bristol)
  const base = parseHex(stoolColor(type), { r: 139, g: 90, b: 52 })
  const fill = toHex(base)
  const outline = toHex(shade(base, -0.55))
  const o = Math.max(1.2, sl(tf, 0.25))
  const c = centroid(segs)

  ctx.save()
  ctx.lineJoin = 'round'
  ctx.lineCap = 'round'
  // free bodies breathe a tiny squash, anchored at their centroid
  if (!body.attached) {
    const k = squish(t, c.wx, c.wy)
    ctx.translate(c.x, c.y)
    ctx.scale(1 + (1 - k) * 0.6, k)
    ctx.translate(-c.x, -c.y)
  }

  switch (type) {
    case 1:
      drawPellets(ctx, segs, base, outline, o)
      break
    case 2:
      drawLumpy(ctx, segs, base, fill, outline, o)
      break
    case 3:
    case 4:
      drawLog(ctx, segs, base, fill, outline, o, type === 3)
      break
    case 5:
      drawSoftBlobs(ctx, segs, base, outline, o, t)
      break
    case 6:
      drawMushy(ctx, segs, base, fill, outline, o, t)
      break
    default:
      drawPuddle(ctx, segs, base, outline, o, t)
  }
  ctx.restore()
}

/** Bristol 1: little separate clay spheres with a shine and two dimples each. */
function drawPellets(ctx: Ctx, segs: readonly Seg[], base: Rgb, outline: string, o: number): void {
  for (const s of segs) {
    fillCircle(ctx, s.x, s.y, s.r + o, outline)
    const g = ctx.createRadialGradient(s.x - s.r * 0.35, s.y - s.r * 0.35, s.r * 0.1, s.x, s.y, s.r)
    g.addColorStop(0, toHex(shade(base, 0.3)))
    g.addColorStop(1, toHex(shade(base, -0.15)))
    ctx.beginPath()
    circlePath(ctx, s.x, s.y, s.r)
    ctx.fillStyle = g
    ctx.fill()
    fillCircle(ctx, s.x + s.r * 0.3, s.y + s.r * 0.2, s.r * 0.12, rgba(shade(base, -0.5), 0.6))
    fillCircle(ctx, s.x - s.r * 0.1, s.y + s.r * 0.45, s.r * 0.09, rgba(shade(base, -0.5), 0.6))
    fillEllipse(ctx, s.x - s.r * 0.35, s.y - s.r * 0.4, s.r * 0.3, s.r * 0.18, -0.6, rgba(WHITE, 0.7))
  }
}

/** Bristol 2: a sausage with bulging lumps and crease marks between them. */
function drawLumpy(ctx: Ctx, segs: readonly Seg[], base: Rgb, fill: string, outline: string, o: number): void {
  const lumpy = segs.map((s, i) => ({ ...s, r: s.r * (1 + 0.16 * Math.sin(i * 2.1 + 0.4)) }))
  chainPath(ctx, lumpy, o, outline)
  chainPath(ctx, lumpy, 0, fill)
  ctx.strokeStyle = rgba(shade(base, -0.45), 0.7)
  ctx.lineWidth = Math.max(1, o * 0.8)
  for (let i = 1; i < lumpy.length; i++) {
    const a = lumpy[i - 1]!
    const b = lumpy[i]!
    const mx = (a.x + b.x) / 2
    const my = (a.y + b.y) / 2
    const r = Math.min(a.r, b.r) * 0.55
    ctx.beginPath()
    ctx.arc(mx, my, Math.max(0.5, r), Math.PI * 1.15, Math.PI * 1.55)
    ctx.stroke()
  }
  for (const s of lumpy) fillEllipse(ctx, s.x - s.r * 0.3, s.y - s.r * 0.45, s.r * 0.32, s.r * 0.15, -0.3, rgba(WHITE, 0.45))
}

/** Bristol 3 and 4: a smooth clay log; type 3 adds surface cracks, type 4 a long shine. */
function drawLog(
  ctx: Ctx,
  segs: readonly Seg[],
  base: Rgb,
  fill: string,
  outline: string,
  o: number,
  cracked: boolean,
): void {
  chainPath(ctx, segs, o, outline)
  chainPath(ctx, segs, 0, fill)
  // soft underside shading
  ctx.beginPath()
  for (const s of segs) circlePath(ctx, s.x + s.r * 0.15, s.y + s.r * 0.3, s.r * 0.65)
  ctx.fillStyle = rgba(shade(base, -0.25), 0.35)
  ctx.fill()
  if (cracked) {
    ctx.strokeStyle = rgba(shade(base, -0.5), 0.75)
    ctx.lineWidth = Math.max(1, o * 0.7)
    for (let i = 0; i < segs.length; i += 2) {
      const s = segs[i]!
      ctx.beginPath()
      ctx.moveTo(s.x - s.r * 0.25, s.y - s.r * 0.85)
      ctx.lineTo(s.x, s.y - s.r * 0.45)
      ctx.lineTo(s.x + s.r * 0.2, s.y - s.r * 0.7)
      ctx.stroke()
    }
  }
  // highlight streak along the top of the log
  ctx.lineCap = 'round'
  ctx.strokeStyle = rgba(WHITE, cracked ? 0.35 : 0.55)
  ctx.lineWidth = Math.max(1.5, (segs[0]?.r ?? 2) * 0.28)
  ctx.beginPath()
  segs.forEach((s, i) => {
    const px = s.x - s.r * 0.25
    const py = s.y - s.r * 0.5
    if (i === 0) ctx.moveTo(px, py)
    else ctx.lineTo(px, py)
  })
  if (segs.length === 1) ctx.lineTo(segs[0]!.x + 0.1, segs[0]!.y - segs[0]!.r * 0.5)
  ctx.stroke()
}

/** Bristol 5: soft rounded blobs, each with its own outline and shine. */
function drawSoftBlobs(ctx: Ctx, segs: readonly Seg[], base: Rgb, outline: string, o: number, t: number): void {
  for (const s of segs) {
    const w = 1 + 0.08 * wobble(t, s.wx, s.wy)
    fillEllipse(ctx, s.x, s.y, s.r * 1.15 * w + o, s.r * 0.92 / w + o, 0, outline)
    fillEllipse(ctx, s.x, s.y, s.r * 1.15 * w, s.r * 0.92 / w, 0, toHex(shade(base, 0.05)))
    fillEllipse(ctx, s.x - s.r * 0.35, s.y - s.r * 0.35, s.r * 0.35, s.r * 0.18, -0.4, rgba(WHITE, 0.55))
  }
}

/** Bristol 6: fluffy, ragged-edged clay made of small puffs around each segment. */
function drawMushy(ctx: Ctx, segs: readonly Seg[], base: Rgb, fill: string, outline: string, o: number, t: number): void {
  const puffs: Seg[] = []
  for (let i = 0; i < segs.length; i++) {
    const s = segs[i]!
    puffs.push(s)
    for (let k = 0; k < 6; k++) {
      const a = (k / 6) * Math.PI * 2 + i * 0.7
      const d = s.r * (0.7 + 0.12 * wobble(t, s.wx + k, s.wy, 0.6))
      puffs.push({ x: s.x + Math.cos(a) * d, y: s.y + Math.sin(a) * d, r: s.r * 0.45, wx: s.wx, wy: s.wy })
    }
  }
  ctx.beginPath()
  for (const p of puffs) circlePath(ctx, p.x, p.y, p.r + o)
  ctx.fillStyle = outline
  ctx.fill()
  ctx.beginPath()
  for (const p of puffs) circlePath(ctx, p.x, p.y, p.r)
  ctx.fillStyle = fill
  ctx.fill()
  for (const s of segs) fillEllipse(ctx, s.x - s.r * 0.3, s.y - s.r * 0.4, s.r * 0.28, s.r * 0.14, -0.3, rgba(shade(base, 0.6), 0.5))
}

/** Bristol 7: a flat glossy puddle spanning the body. */
function drawPuddle(ctx: Ctx, segs: readonly Seg[], base: Rgb, outline: string, o: number, t: number): void {
  let minX = Infinity
  let maxX = -Infinity
  let maxR = 0
  for (const s of segs) {
    minX = Math.min(minX, s.x - s.r)
    maxX = Math.max(maxX, s.x + s.r)
    maxR = Math.max(maxR, s.r)
  }
  const c = centroid(segs)
  const rx = Math.max(2, (maxX - minX) / 2 + maxR * 0.4)
  const ry = Math.max(1.5, maxR * 0.45 * (1 + 0.1 * wobble(t, c.wx, c.wy)))
  fillEllipse(ctx, c.x, c.y, rx + o, ry + o, 0, outline)
  fillEllipse(ctx, c.x, c.y, rx, ry, 0, rgba(base, 0.92))
  fillEllipse(ctx, c.x - rx * 0.3, c.y - ry * 0.35, rx * 0.3, ry * 0.25, 0, rgba(WHITE, 0.5))
}

// ---------------------------------------------------------------- paper

/** Side of a toilet paper square in world cm. */
const PAPER_CM = 10

/** A floppy square: edges sag more as the sheet soaks, with quilted dimples. */
export function drawPaper(ctx: Ctx, tf: ViewTransform, p: PaperBody, t: number): void {
  if (!finite(p.x, p.y)) return
  const angle = Number.isFinite(p.angle) ? p.angle : 0
  const soaked = clamp01(p.soaked)
  const h = sl(tf, PAPER_CM / 2)
  const flop = h * (0.12 + 0.35 * soaked) * (1 + 0.25 * wobble(t, p.x, p.y, 0.7))
  ctx.save()
  ctx.translate(sx(tf, p.x), sy(tf, p.y))
  ctx.rotate(-angle)
  const path = () => {
    ctx.beginPath()
    ctx.moveTo(-h, -h)
    ctx.quadraticCurveTo(0, -h + flop, h, -h)
    ctx.quadraticCurveTo(h - flop * 0.6, 0, h, h)
    ctx.quadraticCurveTo(0, h + flop, -h, h)
    ctx.quadraticCurveTo(-h + flop * 0.6, 0, -h, -h)
    ctx.closePath()
  }
  path()
  ctx.fillStyle = rgba(parseHex(PALETTE.paper, WHITE), 1 - 0.35 * soaked)
  ctx.fill()
  ctx.lineJoin = 'round'
  ctx.lineWidth = Math.max(1.2, sl(tf, 0.22))
  ctx.strokeStyle = PALETTE.paperEdge
  ctx.stroke()
  const dot = rgba(parseHex(PALETTE.paperEdge, { r: 200, g: 184, b: 156 }), 0.6)
  for (const dx of [-0.5, 0, 0.5]) {
    for (const dy of [-0.5, 0, 0.5]) fillCircle(ctx, dx * h, dy * h + flop * 0.3, Math.max(0.8, h * 0.05), dot)
  }
  ctx.restore()
}

// ---------------------------------------------------------------- fx

/** Cartoon pop lines for the most recent step's effects (plop, splash, stream hit). */
export function drawFx(ctx: Ctx, tf: ViewTransform, fx: readonly SimFx[]): void {
  ctx.lineCap = 'round'
  for (const e of fx) {
    if (!e || !finite(e.x, e.y)) continue
    if (e.type !== 'plop' && e.type !== 'splash' && e.type !== 'stream-hit') continue
    const k = clamp01(e.strength)
    if (k <= 0) continue
    const cx = sx(tf, e.x)
    const cy = sy(tf, e.y)
    const r0 = sl(tf, 1 + 1.5 * k)
    const r1 = r0 + sl(tf, 1 + 2 * k)
    ctx.strokeStyle = rgba(WHITE, 0.85)
    ctx.lineWidth = Math.max(1.5, sl(tf, 0.3))
    const rays = e.type === 'stream-hit' ? 3 : 5
    for (let i = 0; i < rays; i++) {
      const a = Math.PI * (1.1 + (0.8 * i) / Math.max(1, rays - 1))
      ctx.beginPath()
      ctx.moveTo(cx + Math.cos(a) * r0, cy + Math.sin(a) * r0)
      ctx.lineTo(cx + Math.cos(a) * r1, cy + Math.sin(a) * r1)
      ctx.stroke()
    }
  }
}
