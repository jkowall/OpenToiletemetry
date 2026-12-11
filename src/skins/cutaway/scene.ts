/**
 * World layer of the cutaway skin: porcelain cross-section, trap, water, contents and
 * the stream. Everything is derived from SceneGeometry and the snapshot only, so the
 * skin works with any solver that honours the contract.
 */
import type { FlushScript } from '../../contracts/script.ts'
import { FluidKind, type SceneGeometry, type SimSnapshot, type StoolBody } from '../../contracts/sim.ts'
import { mixHex, parseHex, toHex } from '../../sim/color.ts'
import type { WorldView } from './layout.ts'
import { BRISTOL_FILL, PALETTE, bristolFill } from './palette.ts'
import { DENSE_POOL_MIN_PARTICLES, hasParticlePool, isPooledParticle, originsVisible, poolLevel, POOLED_CLOUD_GROW, traceUnion } from '../shared/scene-info.ts'

type Ctx = CanvasRenderingContext2D
type Pt = { x: number; y: number }

const WALL_CM = 2.4
const RIM_TOP_CM = 4

/** Features of the bowl recovered from the outline polyline alone. */
export interface BowlFeatures {
  outline: Pt[]
  rimLeft: Pt
  rimRight: Pt
  floorY: number
  drain: Pt
}

export function bowlFeatures(g: SceneGeometry): BowlFeatures {
  const outline = g.bowlOutline.length >= 2 ? g.bowlOutline : [{ x: -10, y: g.rimY }, { x: 0, y: -8 }, { x: 10, y: g.rimY }]
  let floorY = Infinity
  for (const p of outline) floorY = Math.min(floorY, p.y)
  const bottom = outline.filter((p) => p.y <= floorY + 0.05)
  const drainX = bottom.reduce((a, p) => a + p.x, 0) / Math.max(1, bottom.length)
  return {
    outline,
    rimLeft: outline[0]!,
    rimRight: outline[outline.length - 1]!,
    floorY,
    drain: { x: drainX, y: floorY },
  }
}

/** Interior below `level`: the outline clipped to y <= level, closed by the surface. */
export function waterPolygon(outline: readonly Pt[], level: number): Pt[] {
  const out: Pt[] = []
  for (let i = 0; i < outline.length; i++) {
    const p = outline[i]!
    const prev = i > 0 ? outline[i - 1]! : null
    if (prev && (prev.y - level) * (p.y - level) < 0) {
      const f = (level - prev.y) / (p.y - prev.y)
      out.push({ x: prev.x + (p.x - prev.x) * f, y: level })
    }
    if (p.y <= level) out.push(p)
  }
  return out
}

/** Offset a polyline to its right-hand side (outside of the bowl) by d. */
function offsetOutward(pts: readonly Pt[], d: number): Pt[] {
  return pts.map((p, i) => {
    const a = pts[Math.max(0, i - 1)]!
    const b = pts[Math.min(pts.length - 1, i + 1)]!
    const dx = b.x - a.x
    const dy = b.y - a.y
    const n = Math.hypot(dx, dy) || 1
    return { x: p.x + (dy / n) * d, y: p.y - (dx / n) * d }
  })
}

function pathPoly(ctx: Ctx, v: WorldView, pts: readonly Pt[], close = true): void {
  ctx.beginPath()
  pts.forEach((p, i) => (i === 0 ? ctx.moveTo(v.sx(p.x), v.sy(p.y)) : ctx.lineTo(v.sx(p.x), v.sy(p.y))))
  if (close) ctx.closePath()
}

/** Amplify the tint's departure from clear water so a modest mix still reads on screen. */
export function displayWaterColour(tintHex: string, turbidity: number): string {
  const clear = parseHex('#dcecf4')
  const tint = parseHex(tintHex, clear)
  const base = parseHex(PALETTE.waterClear)
  const out = [0, 1, 2].map((i) => base[i]! + (tint[i]! - clear[i]!) * 2.2)
  const murky = mixHex(toHex(out), '#8a6a48', Math.min(0.7, turbidity * 0.8))
  return murky
}

// ------------------------------------------------------------------ toilet

export function drawToiletBack(ctx: Ctx, v: WorldView, f: BowlFeatures, g: SceneGeometry, script: FlushScript): void {
  const floorBase = g.bounds.minY + 1
  // floor line across the whole stage
  ctx.strokeStyle = PALETTE.floor
  ctx.lineWidth = Math.max(1, v.len(0.4))
  ctx.beginPath()
  ctx.moveTo(v.sx(g.bounds.minX), v.sy(floorBase))
  ctx.lineTo(v.sx(g.bounds.maxX), v.sy(floorBase))
  ctx.stroke()

  // porcelain body silhouette behind the section: an outer shell following the bowl,
  // then a pedestal down to the floor
  const l = f.rimLeft.x - RIM_TOP_CM
  const r = f.rimRight.x + RIM_TOP_CM
  const shell = offsetOutward(f.outline, WALL_CM + 1.6)
  const half = Math.floor(shell.length / 2)
  const leftShell = shell.slice(0, half).filter((p) => p.y > f.floorY + 1)
  const pedestalL = f.drain.x - 7
  const pedestalR = r + 5
  const body: Pt[] = [
    { x: l, y: g.rimY },
    ...leftShell,
    { x: pedestalL, y: f.floorY - 1 },
    { x: pedestalL - 1.5, y: floorBase },
    { x: pedestalR + 1, y: floorBase },
    { x: pedestalR, y: f.floorY },
    { x: r + 1.5, y: g.rimY - 3 },
    { x: r, y: g.rimY },
  ]
  pathPoly(ctx, v, body)
  ctx.fillStyle = PALETTE.porcelain
  ctx.fill()
  ctx.strokeStyle = PALETTE.porcelainEdge
  ctx.lineWidth = Math.max(1, v.len(0.25))
  ctx.lineJoin = 'round'
  ctx.stroke()

  // seat ring on the rim plane, cut by the section plane: one piece at the front rim and
  // one at the back. A seated session shows it down, standing shows it raised.
  const seatH = 1.4
  ctx.fillStyle = PALETTE.seat
  ctx.strokeStyle = PALETTE.porcelainEdge
  if (script.posture === 'standing') {
    const x0 = r - 0.5
    ctx.beginPath()
    ctx.rect(v.sx(x0), v.sy(g.rimY + 14), v.len(seatH), v.len(14))
    ctx.fill()
    ctx.stroke()
  } else {
    for (const [x0, x1] of seatPieces(f)) {
      ctx.beginPath()
      ctx.rect(v.sx(x0), v.sy(g.rimY + seatH), v.len(x1 - x0), v.len(seatH))
      ctx.fill()
      ctx.stroke()
    }
  }
}

/** The two cut pieces of a lowered seat, as [x0, x1] world spans. */
export function seatPieces(f: BowlFeatures): [number, number][] {
  return [
    [f.rimLeft.x - RIM_TOP_CM, f.rimLeft.x + 1.2],
    [f.rimRight.x - 1.2, f.rimRight.x + RIM_TOP_CM],
  ]
}

/**
 * World bounds of everything the cutaway draws (porcelain body, seat, trap, floor line
 * and the origin markers), so the scene can be framed tightly instead of letterboxing
 * the solver's generous bounds. Always contains the urine and stool origins.
 */
export function sceneBounds(g: SceneGeometry, f: BowlFeatures, script: Pick<FlushScript, 'posture'>): { minX: number; minY: number; maxX: number; maxY: number } {
  let minOx = Infinity
  let maxOx = -Infinity
  for (const p of f.outline) {
    minOx = Math.min(minOx, p.x)
    maxOx = Math.max(maxOx, p.x)
  }
  const floorBase = g.bounds.minY + 1
  const { wet } = trapPath(f, g)
  let trapMinY = Infinity
  for (const p of wet) trapMinY = Math.min(trapMinY, p.y)
  const ok = (n: number, fb: number) => (Number.isFinite(n) ? n : fb)
  const uo = g.urineOrigin
  const so = g.stoolOrigin
  const minX = Math.min(minOx - WALL_CM - 2, f.rimLeft.x - RIM_TOP_CM, ok(uo.x, 0) - 2, ok(so.x, 0) - 2) - 0.5
  const maxX = Math.max(maxOx, f.rimRight.x) + RIM_TOP_CM + 6.5
  const minY = Math.min(floorBase, trapMinY - 2.2) - 0.6
  const seatTop = script.posture === 'standing' ? g.rimY + 14 : g.rimY + 1.4
  const maxY = Math.max(seatTop, ok(uo.y, g.rimY) + 2, ok(so.y, g.rimY) + 2) + 0.6
  if (![minX, minY, maxX, maxY].every(Number.isFinite) || maxX <= minX || maxY <= minY) return g.bounds
  return { minX, minY, maxX, maxY }
}

/**
 * Trap path behind the back wall: down from the inlet, round the U-bend, up the back to
 * the weir crest (which sets the resting level) and down the outlet. `wet` holds the
 * standing water, `dry` is the outlet leg.
 */
function trapPath(f: BowlFeatures, g: SceneGeometry): { wet: Pt[]; dry: Pt[] } {
  const d = f.drain
  const backX = f.rimRight.x + 0.5
  const weirY = 2.5
  const base = g.bounds.minY + 1
  const bendY = Math.max(base + 2.5, d.y - 4.5)
  const wet: Pt[] = [
    { x: d.x, y: d.y + 0.5 },
    { x: d.x + 0.6, y: bendY + 1.5 },
    { x: d.x + 3, y: bendY },
    { x: backX - 4, y: bendY },
    { x: backX - 1.2, y: bendY + 2 },
    { x: backX - 0.6, y: d.y + 4 },
    { x: backX - 0.2, y: weirY - 1.5 },
    { x: backX + 1, y: weirY },
  ]
  const dry: Pt[] = [
    { x: backX + 1, y: weirY },
    { x: backX + 3, y: weirY - 1 },
    { x: backX + 4, y: d.y },
    { x: backX + 4, y: base },
  ]
  return { wet, dry }
}

export function drawTrap(ctx: Ctx, v: WorldView, f: BowlFeatures, g: SceneGeometry, water: string): void {
  const { wet, dry } = trapPath(f, g)
  const outer = v.len(4)
  const inner = v.len(2.6)
  // the trap leaves through the floor: never paint it over the bowl interior, where it
  // would cover whatever rests at the drain
  ctx.save()
  ctx.beginPath()
  ctx.rect(v.sx(g.bounds.minX) - 1e4, v.sy(g.bounds.maxY) - 1e4, 2e4 + v.len(g.bounds.maxX - g.bounds.minX), 2e4 + v.len(g.bounds.maxY - g.bounds.minY))
  f.outline.forEach((p, i) => (i === 0 ? ctx.moveTo(v.sx(p.x), v.sy(p.y)) : ctx.lineTo(v.sx(p.x), v.sy(p.y))))
  ctx.closePath()
  ctx.clip('evenodd')
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'
  const layers: [Pt[], number, string][] = [
    [dry, outer, PALETTE.sectionEdge],
    [wet, outer, PALETTE.sectionEdge],
    [dry, outer - 2, PALETTE.section],
    [wet, outer - 2, PALETTE.section],
    [dry, inner, PALETTE.trapAir],
    [wet, inner, water],
  ]
  for (const [pts, w, colour] of layers) {
    pathPoly(ctx, v, pts, false)
    ctx.strokeStyle = colour
    ctx.lineWidth = Math.max(1, w)
    ctx.stroke()
  }
  ctx.restore()
}

/** The cut face of the porcelain wall, drawn over the contents so it frames them. */
export function drawSection(ctx: Ctx, v: WorldView, f: BowlFeatures, g: SceneGeometry): void {
  const inner = f.outline
  const outer = offsetOutward(inner, WALL_CM)
  const band: Pt[] = [
    { x: f.rimLeft.x - RIM_TOP_CM, y: g.rimY },
    ...inner,
    { x: f.rimRight.x + RIM_TOP_CM, y: g.rimY },
    { x: f.rimRight.x + RIM_TOP_CM, y: g.rimY - 1 },
    ...outer.slice().reverse(),
    { x: f.rimLeft.x - RIM_TOP_CM, y: g.rimY - 1 },
  ]
  pathPoly(ctx, v, band)
  ctx.fillStyle = PALETTE.section
  ctx.fill()
  ctx.strokeStyle = PALETTE.sectionEdge
  ctx.lineWidth = Math.max(1, v.len(0.22))
  ctx.lineJoin = 'round'
  ctx.stroke()
  // glaze highlight on the inner wall
  pathPoly(ctx, v, inner, false)
  ctx.strokeStyle = '#ffffff'
  ctx.lineWidth = Math.max(1, v.len(0.35))
  ctx.stroke()
}

// ------------------------------------------------------------------ water

/**
 * The analytic pool: a flat fill up to bowl.waterLevel with a rippled surface line.
 * With a particle pool (`dense`) nothing is drawn, because the particles are the water
 * (drawPoolBody); the polygon is still returned so the flush swirl has a region.
 */
export function drawWater(ctx: Ctx, v: WorldView, f: BowlFeatures, snap: SimSnapshot, colour: string, dense = false): Pt[] {
  const level = Math.min(snap.bowl.waterLevel, f.rimLeft.y, f.rimRight.y)
  const poly = waterPolygon(f.outline, level)
  if (poly.length < 3 || dense) return poly
  pathPoly(ctx, v, poly)
  ctx.globalAlpha = 0.48 + Math.min(0.45, snap.bowl.turbidity * 0.6)
  ctx.fillStyle = colour
  ctx.fill()
  ctx.globalAlpha = 1

  // surface line with a small deterministic ripple driven by the inflow and the flush
  const a = poly[0]!
  const b = poly[poly.length - 1]!
  const amp = Math.min(0.45, snap.urineRate / 60) + snap.bowl.flush * 0.8
  const n = 24
  ctx.beginPath()
  for (let k = 0; k <= n; k++) {
    const u = k / n
    const x = b.x + (a.x - b.x) * u
    const y = level + amp * Math.sin(u * Math.PI * 6 + snap.t * 9) * Math.sin(u * Math.PI)
    if (k === 0) ctx.moveTo(v.sx(x), v.sy(y))
    else ctx.lineTo(v.sx(x), v.sy(y))
  }
  ctx.strokeStyle = PALETTE.waterSurface
  ctx.lineWidth = Math.max(1, v.len(0.3))
  ctx.stroke()
  return poly
}

export function drawSwirl(ctx: Ctx, v: WorldView, f: BowlFeatures, snap: SimSnapshot, waterPoly: Pt[]): void {
  const s = snap.bowl.flush
  if (s <= 0.01 || waterPoly.length < 3) return
  ctx.save()
  pathPoly(ctx, v, waterPoly)
  ctx.clip()
  const cx = f.drain.x - 2
  const cy = f.floorY + 4
  ctx.strokeStyle = PALETTE.swirl
  ctx.lineCap = 'round'
  for (let k = 0; k < 4; k++) {
    const rad = v.len(2.5 + k * 3.2)
    const start = -snap.t * (5 - k * 0.6) + k * 1.7
    ctx.globalAlpha = 0.75 * s * (1 - k * 0.15)
    ctx.lineWidth = Math.max(1, v.len(0.6 - k * 0.08))
    ctx.beginPath()
    ctx.arc(v.sx(cx), v.sy(cy), rad, start, start + Math.PI * 1.3)
    ctx.stroke()
  }
  ctx.restore()
  ctx.globalAlpha = 1
}

// ------------------------------------------------------------------ contents

function shade(hex: string, f: number): string {
  return mixHex(hex, f < 0 ? '#000000' : '#ffffff', Math.abs(f))
}

export function drawBody(ctx: Ctx, v: WorldView, b: StoolBody): void {
  const n = Math.min(b.segments, b.x.length, b.y.length, b.r.length)
  if (n <= 0) return
  const fill = bristolFill(b.bristol)
  const edge = shade(fill, -0.35)
  const shine = shade(fill, 0.3)
  let avgR = 0
  for (let i = 0; i < n; i++) avgR += b.r[i]!
  avgR /= n

  const circles = (extra: number, colour: string) => {
    ctx.fillStyle = colour
    for (let i = 0; i < n; i++) {
      ctx.beginPath()
      ctx.arc(v.sx(b.x[i]!), v.sy(b.y[i]!), Math.max(0.5, v.len(b.r[i]! + extra)), 0, Math.PI * 2)
      ctx.fill()
    }
  }
  const spine = (width: number, colour: string) => {
    if (n < 2) return
    ctx.beginPath()
    for (let i = 0; i < n; i++) {
      const x = v.sx(b.x[i]!)
      const y = v.sy(b.y[i]!)
      if (i === 0) ctx.moveTo(x, y)
      else ctx.lineTo(x, y)
    }
    ctx.lineCap = 'round'
    ctx.lineJoin = 'round'
    ctx.strokeStyle = colour
    ctx.lineWidth = Math.max(1, width)
    ctx.stroke()
  }

  const outline = Math.max(0.8, v.len(0.18))
  const lumpy = b.bristol <= 2 || b.bristol >= 6
  // outline then body: circles carry the lumps, the spine smooths a log
  circles(outline / v.scale, edge)
  if (!lumpy) spine(v.len(avgR * 2) + outline * 2, edge)
  circles(0, fill)
  if (!lumpy) spine(v.len(avgR * 2), fill)

  // a soft highlight along the top edge
  ctx.globalAlpha = 0.45
  if (n >= 2 && !lumpy) {
    ctx.beginPath()
    for (let i = 0; i < n; i++) {
      const x = v.sx(b.x[i]!)
      const y = v.sy(b.y[i]! + b.r[i]! * 0.45)
      if (i === 0) ctx.moveTo(x, y)
      else ctx.lineTo(x, y)
    }
    ctx.strokeStyle = shine
    ctx.lineWidth = Math.max(1, v.len(avgR * 0.35))
    ctx.stroke()
  } else {
    ctx.fillStyle = shine
    for (let i = 0; i < n; i++) {
      ctx.beginPath()
      ctx.arc(v.sx(b.x[i]! - b.r[i]! * 0.3), v.sy(b.y[i]! + b.r[i]! * 0.35), Math.max(0.5, v.len(b.r[i]! * 0.3)), 0, Math.PI * 2)
      ctx.fill()
    }
  }
  ctx.globalAlpha = 1
}

export function drawPaper(ctx: Ctx, v: WorldView, p: { x: number; y: number; angle: number; soaked: number }): void {
  const soak = Math.max(0, Math.min(1, p.soaked))
  const half = v.len(3.4)
  const thick = Math.max(1.5, v.len(0.55))
  ctx.save()
  ctx.translate(v.sx(p.x), v.sy(p.y))
  ctx.rotate(-p.angle)
  ctx.globalAlpha = 1 - soak * 0.35
  ctx.beginPath()
  // a gently waved strip, seen edge-on
  const n = 10
  for (let k = 0; k <= n; k++) {
    const x = -half + (2 * half * k) / n
    const y = Math.sin((k / n) * Math.PI * 2) * thick * 0.6 * (1 - soak * 0.7)
    if (k === 0) ctx.moveTo(x, y)
    else ctx.lineTo(x, y)
  }
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'
  ctx.strokeStyle = PALETTE.paperEdge
  ctx.lineWidth = thick + 2
  ctx.stroke()
  ctx.strokeStyle = mixHex(PALETTE.paper, PALETTE.paperSoaked, soak)
  ctx.lineWidth = thick
  ctx.stroke()
  ctx.restore()
  ctx.globalAlpha = 1
}

/** Colour per source event for urine; falls back to straw for unknown sources. */
function sourceColour(script: FlushScript, src: number, cache: Map<number, string>): string {
  let c = cache.get(src)
  if (c) return c
  const ev = src >= 0 ? script.events[src] : undefined
  c = ev && ev.kind === 'urine' && typeof ev.colorHex === 'string' ? toHex(parseHex(ev.colorHex, [232, 216, 122])) : '#e8d87a'
  cache.set(src, c)
  return c
}

/** Re-exported for existing callers; the decision lives in shared/scene-info.ts. */
export { DENSE_POOL_MIN_PARTICLES, hasParticlePool }

/** One path of circles filled once: overlaps merge into a single smooth body. */
function fillUnion(ctx: Ctx, v: WorldView, f: SimSnapshot['fluid'], idx: readonly number[], grow: number, minPx: number): void {
  ctx.beginPath()
  traceUnion(ctx, f, idx, { x: v.sx, y: v.sy, len: v.len }, grow, minPx)
  ctx.fill()
}

/**
 * The particle-resolved pool as blended bodies (see drawFluid). Call where the flat water
 * fill would go, before the porcelain section so the walls frame it. Does nothing
 * without a pool.
 */
export function drawPoolBody(ctx: Ctx, v: WorldView, snap: SimSnapshot, script: FlushScript, dense = hasParticlePool(snap)): void {
  if (!dense) return
  const f = snap.fluid
  const n = Math.min(f.count, f.x.length, f.y.length, f.r.length, f.kind.length, f.src.length)
  const cache = new Map<number, string>()
  const level = poolLevel(snap)
  const water: number[] = []
  const splash: number[] = []
  const pooled = new Map<string, number[]>()
  for (let i = 0; i < n; i++) {
    const kind = f.kind[i]!
    if (!Number.isFinite(f.x[i]!) || !Number.isFinite(f.y[i]!)) continue
    if (kind === FluidKind.water) water.push(i)
    else if (kind === FluidKind.splash) splash.push(i)
    else if (isPooledParticle(kind, f.y[i]!, level)) {
      const c = kind === FluidKind.urine ? sourceColour(script, f.src[i]!, cache) : PALETTE.liquidStool
      let list = pooled.get(c)
      if (!list) pooled.set(c, (list = []))
      list.push(i)
    }
  }
  const waterColour = displayWaterColour(snap.bowl.tintHex, snap.bowl.turbidity)
  ctx.globalAlpha = 0.48 + Math.min(0.45, snap.bowl.turbidity * 0.6)
  ctx.fillStyle = waterColour
  fillUnion(ctx, v, f, water, 1.7, 1)
  for (const [c, idx] of pooled) {
    ctx.globalAlpha = 0.32
    ctx.fillStyle = c
    fillUnion(ctx, v, f, idx, POOLED_CLOUD_GROW, 1)
  }
  ctx.globalAlpha = 0.85
  ctx.fillStyle = PALETTE.splash
  fillUnion(ctx, v, f, splash, 1.2, 0.8)
  ctx.globalAlpha = 1
}

/**
 * Fluid particles. Consecutive urine particles from the same event are neighbours along
 * the stream, so joining them gives a continuous ribbon whose width follows the particle
 * radius; isolated drops are drawn as blobs.
 *
 * With a particle-resolved pool (thousands of particles) outlining each one reads as
 * stringy noise, so the pool is drawn as blended bodies instead: every group is one
 * union fill (one path, one fill call, cheap at 60 fps for 3000 particles), urine that
 * has reached the pool is a faint cloud over the tinted water, and only urine still in
 * the air keeps the outlined ribbon.
 */
export function drawFluid(ctx: Ctx, v: WorldView, snap: SimSnapshot, script: FlushScript, dense = hasParticlePool(snap)): void {
  const f = snap.fluid
  const n = Math.min(f.count, f.x.length, f.y.length, f.r.length, f.kind.length, f.src.length)
  const cache = new Map<number, string>()
  const linkCm = 3
  const level = dense ? poolLevel(snap) : snap.bowl.waterLevel

  // pass 1: dark outline, pass 2: colour. Keeps a pale stream legible on white.
  for (const pass of [0, 1] as const) {
    ctx.lineCap = 'round'
    for (let i = 0; i < n; i++) {
      const kind = f.kind[i]!
      if (kind !== FluidKind.urine && kind !== FluidKind.liquidStool) continue
      if (dense && isPooledParticle(kind, f.y[i]!, level)) continue
      const base = kind === FluidKind.urine ? sourceColour(script, f.src[i]!, cache) : PALETTE.liquidStool
      const colour = pass === 0 ? shade(base, -0.45) : base
      const extra = pass === 0 ? Math.max(0.6, v.len(0.07)) : 0
      const r = Math.max(0.6, v.len(f.r[i]!)) + extra
      // next particle of the same stream; splash drops may be interleaved between them
      let j = -1
      for (let k = i + 1; k < n && k <= i + 12; k++) {
        if (f.kind[k] === kind && f.src[k] === f.src[i]) {
          j = k
          break
        }
      }
      const linked = j >= 0 && Math.hypot(f.x[j]! - f.x[i]!, f.y[j]! - f.y[i]!) < linkCm && !(dense && isPooledParticle(kind, f.y[j]!, level))
      ctx.fillStyle = colour
      ctx.beginPath()
      ctx.arc(v.sx(f.x[i]!), v.sy(f.y[i]!), r, 0, Math.PI * 2)
      ctx.fill()
      if (linked) {
        ctx.strokeStyle = colour
        ctx.lineWidth = r * 2
        ctx.beginPath()
        ctx.moveTo(v.sx(f.x[i]!), v.sy(f.y[i]!))
        ctx.lineTo(v.sx(f.x[j]!), v.sy(f.y[j]!))
        ctx.stroke()
      }
    }
  }
  if (dense) return

  for (let i = 0; i < n; i++) {
    const kind = f.kind[i]!
    if (kind !== FluidKind.splash && kind !== FluidKind.water) continue
    ctx.fillStyle = kind === FluidKind.splash ? PALETTE.splash : PALETTE.rinse
    ctx.beginPath()
    ctx.arc(v.sx(f.x[i]!), v.sy(f.y[i]!), Math.max(0.8, v.len(f.r[i]!)), 0, Math.PI * 2)
    ctx.fill()
  }
}

// ------------------------------------------------------------------ markers

export function drawOrigins(
  ctx: Ctx,
  v: WorldView,
  g: SceneGeometry,
  script: FlushScript,
  fs: number,
  snap?: Pick<SimSnapshot, 't' | 'bodies'>,
  stage?: { x: number; w: number },
): void {
  const show = snap ? originsVisible(script, snap) : { urine: script.events.some((e) => e.kind === 'urine'), stool: script.events.some((e) => e.kind === 'stool') }
  const font = `500 ${Math.round(Math.max(8, fs * 0.7))}px system-ui, -apple-system, "Segoe UI", sans-serif`
  const mark = (p: Pt, label: string, dir: Pt, prefer: 'left' | 'right') => {
    const x = v.sx(p.x)
    const y = v.sy(p.y)
    if (!Number.isFinite(x) || !Number.isFinite(y)) return
    const r = Math.max(3, fs * 0.38)
    ctx.strokeStyle = PALETTE.marker
    ctx.fillStyle = PALETTE.stageBackdrop
    ctx.lineWidth = 1.5
    ctx.beginPath()
    ctx.arc(x, y, r, 0, Math.PI * 2)
    ctx.fill()
    ctx.stroke()
    ctx.fillStyle = PALETTE.marker
    ctx.beginPath()
    ctx.arc(x, y, r * 0.35, 0, Math.PI * 2)
    ctx.fill()
    // direction tick
    ctx.setLineDash([3, 3])
    ctx.beginPath()
    ctx.moveTo(x + dir.x * r * 1.4, y - dir.y * r * 1.4)
    ctx.lineTo(x + dir.x * r * 3.4, y - dir.y * r * 3.4)
    ctx.stroke()
    ctx.setLineDash([])
    ctx.font = font
    ctx.textBaseline = 'middle'
    // put the label on the preferred side, unless it would leave the stage there
    const tw = ctx.measureText(label).width
    const leftX = x - r * 1.8 - tw
    const rightEnd = x + r * 1.8 + tw
    let side = prefer
    if (stage) {
      if (side === 'left' && leftX < stage.x + 2) side = 'right'
      else if (side === 'right' && rightEnd > stage.x + stage.w - 2) side = 'left'
    }
    ctx.textAlign = side === 'left' ? 'right' : 'left'
    ctx.fillStyle = PALETTE.textMuted
    ctx.fillText(label, side === 'left' ? x - r * 1.8 : x + r * 1.8, y)
    ctx.textAlign = 'left'
  }
  if (show.urine) {
    const standing = script.posture === 'standing'
    const a = standing ? (-38 * Math.PI) / 180 : (-84 * Math.PI) / 180
    // urine leaves in front (left) of the stool origin: label it on the outside
    mark(g.urineOrigin, 'urine origin', { x: Math.cos(a), y: Math.sin(a) }, 'left')
  }
  if (show.stool) mark(g.stoolOrigin, 'stool origin', { x: 0.08, y: -1 }, 'right')
}

export { BRISTOL_FILL }
