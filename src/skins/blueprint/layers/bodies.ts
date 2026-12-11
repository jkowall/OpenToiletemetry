/**
 * Solid bodies: stool as outlined capsules (union of segment circles and tangent quads)
 * with a dash-dot centre line and a Bristol type tag; paper as a crossed rectangle.
 */
import type { FlushScript } from '../../../contracts/script.ts'
import type { PaperBody, StoolBody } from '../../../contracts/sim.ts'
import { mix, parseHex, rgba } from '../color.ts'
import { num } from '../format.ts'
import { PALETTE, PROVENANCE_COLOUR } from '../palette.ts'
import { callout, setFont, type Pt, type TextRun } from '../primitives.ts'
import { stoolEventAt } from '../scene.ts'
import type { Rect, Viewport } from '../viewport.ts'

/** Paper wad footprint in the side view, cm. */
const PAPER_W_CM = 6
const PAPER_H_CM = 2.4

const STOOL_INK = parseHex(PALETTE.stoolInk, { r: 255, g: 217, b: 166 })
const STOOL_FILL = parseHex(PALETTE.stoolFill, { r: 13, g: 42, b: 82 })

interface Circle {
  x: number
  y: number
  r: number
}

/** Valid segments of a body in screen space. */
export function bodyCircles(body: StoolBody, vp: Viewport): Circle[] {
  const n = Math.max(0, Math.min(num(body.segments, 0), body.x?.length ?? 0, body.y?.length ?? 0, body.r?.length ?? 0))
  const out: Circle[] = []
  for (let i = 0; i < n; i++) {
    const x = body.x[i] ?? NaN
    const y = body.y[i] ?? NaN
    const r = body.r[i] ?? NaN
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(r) || r <= 0) continue
    out.push({ x: vp.toX(x), y: vp.toY(y), r: Math.max(0.8, vp.len(r)) })
  }
  return out
}

/** Modeled length along the chain, cm: centre-to-centre distances plus the end radii. */
export function bodyLengthCm(body: StoolBody): number {
  const n = Math.max(0, Math.min(num(body.segments, 0), body.x?.length ?? 0, body.y?.length ?? 0, body.r?.length ?? 0))
  if (n === 0) return 0
  let len = 0
  for (let i = 1; i < n; i++) {
    const d = Math.hypot((body.x[i] ?? 0) - (body.x[i - 1] ?? 0), (body.y[i] ?? 0) - (body.y[i - 1] ?? 0))
    if (Number.isFinite(d)) len += d
  }
  const ends = num(body.r[0], 0) + num(body.r[n - 1], 0)
  return len + ends
}

/** Fill the union of circles grown by `grow` px. Each piece is filled alone so winding never cuts holes. */
function fillCapsule(ctx: CanvasRenderingContext2D, cs: readonly Circle[], grow: number): void {
  for (let i = 0; i < cs.length; i++) {
    const a = cs[i]!
    ctx.beginPath()
    ctx.arc(a.x, a.y, a.r + grow, 0, Math.PI * 2)
    ctx.fill()
    const b = cs[i + 1]
    if (!b) continue
    const dx = b.x - a.x
    const dy = b.y - a.y
    const len = Math.hypot(dx, dy)
    if (len < 1e-6) continue
    const nx = -dy / len
    const ny = dx / len
    const ra = a.r + grow
    const rb = b.r + grow
    ctx.beginPath()
    ctx.moveTo(a.x + nx * ra, a.y + ny * ra)
    ctx.lineTo(b.x + nx * rb, b.y + ny * rb)
    ctx.lineTo(b.x - nx * rb, b.y - ny * rb)
    ctx.lineTo(a.x - nx * ra, a.y - ny * ra)
    ctx.closePath()
    ctx.fill()
  }
}

export function drawStoolBodies(
  ctx: CanvasRenderingContext2D,
  vp: Viewport,
  bodies: readonly StoolBody[],
  script: FlushScript,
  u: number,
  area: Rect,
  opts: { callouts?: boolean } = {},
): void {
  const list = Array.isArray(bodies) ? bodies : []
  const outline = Math.max(1, u * 0.12)
  for (const body of list) {
    if (!body) continue
    const cs = bodyCircles(body, vp)
    if (cs.length === 0) continue
    const submerged = Math.max(0, Math.min(1, num(body.submerged, 0)))
    ctx.save()
    // Below the surface the outline fades toward the fill, like a hidden line seen
    // through water. Opaque colours, not globalAlpha: the capsule pieces overlap, and
    // translucent overlaps would show seams.
    ctx.fillStyle = rgba(mix(STOOL_INK, STOOL_FILL, 0.45 * submerged), 1)
    fillCapsule(ctx, cs, outline)
    ctx.fillStyle = PALETTE.stoolFill
    fillCapsule(ctx, cs, 0)

    // Dash-dot centre line through the segment centres.
    if (cs.length >= 2) {
      ctx.strokeStyle = PALETTE.amber
      ctx.lineWidth = Math.max(0.6, u * 0.06)
      ctx.setLineDash([u * 0.8, u * 0.25, u * 0.15, u * 0.25])
      ctx.beginPath()
      cs.forEach((c, i) => (i === 0 ? ctx.moveTo(c.x, c.y) : ctx.lineTo(c.x, c.y)))
      ctx.stroke()
      ctx.setLineDash([])
    }
    ctx.restore()
  }
  if (opts.callouts !== false) drawStoolCallouts(ctx, vp, list, script, u, area)
}

/**
 * One callout per stool event (Bristol type, and the modeled length while attached),
 * anchored at the body's topmost point so it rises clear of the water surface and its
 * water-level marker. Draw it after the level annotations so nothing covers the text.
 */
export function drawStoolCallouts(
  ctx: CanvasRenderingContext2D,
  vp: Viewport,
  bodies: readonly StoolBody[],
  script: FlushScript,
  u: number,
  area: Rect,
): void {
  const list = Array.isArray(bodies) ? bodies : []
  const tagged = new Set<number>()
  for (const body of list) {
    if (!body) continue
    const cs = bodyCircles(body, vp)
    if (cs.length === 0) continue
    const key = num(body.eventIndex, -1)
    if (tagged.has(key)) continue
    tagged.add(key)
    const ev = stoolEventAt(script, key)
    const bristol = Math.round(num(body.bristol, num(ev?.bristol, NaN)))
    const typeText = Number.isFinite(bristol) ? `B${bristol}` : 'B?'
    const lines: TextRun[][] = [
      [
        { text: typeText, color: PALETTE.stoolInk },
        ...(ev?.bristolAssumed ? [{ text: ' ASSUMED', color: PALETTE.dim }] : []),
      ],
    ]
    if (body.attached) {
      lines.push([
        { text: `L ${bodyLengthCm(body).toFixed(1)} cm`, color: PALETTE.ink },
        { text: ' [~]', color: PROVENANCE_COLOUR.modeled },
      ])
    }
    let top = cs[0]!
    for (const c of cs) if (c.y - c.r < top.y - top.r) top = c
    const anchor: Pt = { x: top.x + top.r * 0.7, y: top.y - top.r * 0.7 }
    const side = top.x < vp.toX(0) ? 'left' : 'right'
    callout(ctx, side === 'left' ? { x: top.x - top.r * 0.7, y: anchor.y } : anchor, lines, u, { side, rise: u * 1.2, within: area, color: PALETTE.stoolInk })
  }
}

export function drawPaper(ctx: CanvasRenderingContext2D, vp: Viewport, paper: readonly PaperBody[], u: number): void {
  const list = Array.isArray(paper) ? paper : []
  for (const p of list) {
    if (!p) continue
    const x = num(p.x, NaN)
    const y = num(p.y, NaN)
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue
    const soaked = Math.max(0, Math.min(1, num(p.soaked, 0)))
    const w = Math.max(2, vp.len(PAPER_W_CM))
    const h = Math.max(1, vp.len(PAPER_H_CM * (1 - 0.4 * soaked)))
    ctx.save()
    ctx.translate(vp.toX(x), vp.toY(y))
    ctx.rotate(-num(p.angle, 0))
    ctx.fillStyle = 'rgba(234, 243, 255, 0.12)'
    ctx.fillRect(-w / 2, -h / 2, w, h)
    ctx.strokeStyle = PALETTE.ink
    ctx.globalAlpha = 1 - 0.45 * soaked
    ctx.lineWidth = Math.max(0.8, u * 0.09)
    if (soaked > 0.5) ctx.setLineDash([u * 0.4, u * 0.25])
    ctx.strokeRect(-w / 2, -h / 2, w, h)
    ctx.beginPath()
    ctx.moveTo(-w / 2, -h / 2)
    ctx.lineTo(w / 2, h / 2)
    ctx.moveTo(-w / 2, h / 2)
    ctx.lineTo(w / 2, -h / 2)
    ctx.lineWidth = Math.max(0.5, u * 0.05)
    ctx.stroke()
    ctx.setLineDash([])
    setFont(ctx, u * 0.6, 500)
    ctx.fillStyle = PALETTE.dim
    ctx.textAlign = 'center'
    ctx.textBaseline = 'bottom'
    ctx.fillText('PAPER', 0, -h / 2 - u * 0.2)
    ctx.restore()
  }
}
