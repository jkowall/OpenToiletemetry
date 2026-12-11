/**
 * Blueprint frame composition. Pure drawing: reads the snapshot, geometry and script,
 * never mutates them, uses no randomness and no clock other than snapshot.t.
 *
 * VIEW. `view.width` and `view.height` are CSS pixels; the backing store is assumed to
 * be width * dpr by height * dpr device pixels. The skin sets the transform to
 * (dpr, 0, 0, dpr, 0, 0) and draws in CSS pixels, restoring the caller's context state
 * on exit.
 */
import type { FlushScript } from '../../contracts/script.ts'
import type { RenderOptions, SceneGeometry, SimSnapshot } from '../../contracts/sim.ts'
import { num } from './format.ts'
import { computeFrame, computeLayout, type Layout } from './layout.ts'
import { drawBowlSection, drawFlush, drawWater, drawWaterSurface, cleanOutline } from './layers/bowl.ts'
import { drawPaper, drawStoolBodies, drawStoolCallouts } from './layers/bodies.ts'
import {
  drawCaptions,
  drawCentreLine,
  drawDropHeight,
  drawFlushCallout,
  drawOrigins,
  drawWaterLevel,
} from './layers/annotations.ts'
import { drawFx, drawParticles, drawPoolWater, drawStream, modelStream } from './layers/fluid.ts'
import { drawDemoStamp, drawDisclaimer, drawHud, drawNotes, drawStrip, drawTitleBlock } from './layers/panel.ts'
import { drawBorder, drawGrid, drawPaper as drawSheetPaper } from './layers/sheet.ts'
import { setFont, wrapText, type Pt } from './primitives.ts'
import { activeUrineEvent, hudItemsAt } from './scene.ts'
import { fitBounds, sanitizeBounds, type Bounds, type Rect } from './viewport.ts'
import { readoutsCollapsed } from '../shared/text-fit.ts'
import { burnedDisclaimer, hasParticlePool, inputsAreMadeUp, originsVisible } from '../shared/scene-info.ts'
import { WALL_CM } from './layers/bowl.ts'

export interface View {
  width: number
  height: number
  dpr: number
}

/** Footer disclaimer: the font shrinks until it fits this many lines; it is never truncated. */
const DISCLAIMER_MAX_LINES = 3

function clipTo(ctx: CanvasRenderingContext2D, r: Rect): void {
  ctx.beginPath()
  ctx.rect(r.x, r.y, r.w, r.h)
  ctx.clip()
}

/** Reset the drawing state we rely on, whatever the caller left in the context. */
function resetState(ctx: CanvasRenderingContext2D): void {
  ctx.globalAlpha = 1
  ctx.globalCompositeOperation = 'source-over'
  ctx.setLineDash([])
  ctx.lineDashOffset = 0
  ctx.lineCap = 'butt'
  ctx.lineJoin = 'miter'
  ctx.miterLimit = 4
  ctx.textAlign = 'left'
  ctx.textBaseline = 'alphabetic'
}

export function drawBlueprint(
  ctx: CanvasRenderingContext2D,
  view: View,
  snapshot: SimSnapshot,
  geometry: SceneGeometry,
  script: FlushScript,
  opts: RenderOptions,
): void {
  const w = num(view?.width, 0)
  const h = num(view?.height, 0)
  if (w <= 0 || h <= 0) return
  const rawDpr = num(view?.dpr, 1)
  const dpr = rawDpr > 0 ? rawDpr : 1
  const t = num(snapshot.t, 0)

  ctx.save()
  try {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    resetState(ctx)

    const frame = computeFrame(w, h)
    const u = frame.u
    let disclaimerPx = Math.max(u * 0.72, 7)
    let disclaimer: string[] = []
    if (opts.burnLabels) {
      const text = burnedDisclaimer(script)
      for (;;) {
        setFont(ctx, disclaimerPx, 400)
        disclaimer = wrapText(ctx, text, frame.inner.w - u)
        if (disclaimer.length <= DISCLAIMER_MAX_LINES || disclaimerPx <= 6) break
        disclaimerPx -= 0.5
      }
    }
    const footerH = disclaimer.length > 0 ? disclaimer.length * disclaimerPx * 1.35 + u * 0.7 : 0
    const collapsed = readoutsCollapsed(w)
    const layout = computeLayout(frame, footerH, { collapsed, stripLines: opts.hud ? 2 : 1 })

    drawSheetPaper(ctx, layout)
    drawDrawing(ctx, layout, snapshot, geometry, script, t)
    drawBorder(ctx, layout)
    drawCaptions(ctx, script, t, layout.drawing, u)
    if (layout.collapsed) drawStrip(ctx, layout.strip, script, t, u, opts.hud)
    else {
      const madeUp = inputsAreMadeUp(script)
      if (opts.hud) drawHud(ctx, layout.hud, hudItemsAt(script, t), u, madeUp)
      drawNotes(ctx, layout.notes, u, madeUp)
      drawTitleBlock(ctx, layout.title, script, t, u)
    }
    if (opts.burnLabels) {
      drawDisclaimer(ctx, layout.footer, disclaimer, u, disclaimerPx)
      if (script.demo === true) drawDemoStamp(ctx, layout.drawing, u)
    }
  } finally {
    ctx.restore()
  }
}

/** Everything in world space, clipped to the drawing area. */
function drawDrawing(
  ctx: CanvasRenderingContext2D,
  layout: Layout,
  snapshot: SimSnapshot,
  geometry: SceneGeometry,
  script: FlushScript,
  t: number,
): void {
  const area = layout.drawing
  if (area.w <= 0 || area.h <= 0) return
  const u = layout.u
  const outline = cleanOutline(geometry)
  // frame what is drawn, not the solver's generous bounds; the drop-height dimension
  // needs room on the left and the water-level callout on the right
  const vp = fitBounds(drawingBounds(geometry, outline), area, {
    left: u * 4.6,
    right: u * 6.5,
    top: u * 1.8,
    bottom: u * 1.2,
  })

  ctx.save()
  clipTo(ctx, area)
  drawGrid(ctx, area, vp)
  drawCentreLine(ctx, vp, area, u)
  // a particle pool is the water itself: no flat fill or analytic surface line over it
  const pool = hasParticlePool(snapshot)
  if (pool) drawPoolWater(ctx, vp, snapshot, script, u)
  else drawWater(ctx, vp, outline, geometry, snapshot, u)
  drawBowlSection(ctx, vp, outline, geometry, u)
  if (!pool) drawWaterSurface(ctx, vp, outline, geometry, snapshot, u)
  drawFlush(ctx, vp, outline, geometry, snapshot, u)
  drawOrigins(ctx, vp, geometry, u, originsVisible(script, snapshot))
  drawParticles(ctx, vp, snapshot, script, pool)
  drawPaper(ctx, vp, snapshot.paper, u)
  drawStoolBodies(ctx, vp, snapshot.bodies, script, u, area, { callouts: false })
  drawFx(ctx, vp, snapshot, u)
  drawDropHeight(ctx, vp, outline, geometry, script, u, area)
  drawWaterLevel(ctx, vp, outline, geometry, snapshot, u, area)
  drawFlushCallout(ctx, vp, outline, snapshot, u, area)
  // body labels after the level annotations, so the WL marker never covers them
  drawStoolCallouts(ctx, vp, snapshot.bodies, script, u, area)
  const ev = activeUrineEvent(script, t)
  const stream = modelStream(snapshot, geometry, ev)
  if (stream) drawStream(ctx, vp, stream, t, u, area, ev !== null)
  ctx.restore()

  // Drawing frame line, on top of the clipped content.
  ctx.save()
  ctx.strokeStyle = 'rgba(234, 243, 255, 0.35)'
  ctx.lineWidth = Math.max(0.6, u * 0.06)
  ctx.strokeRect(area.x, area.y, area.w, area.h)
  ctx.restore()
}

/** Seat section width beyond the rim, cm (see drawBowlSection). */
const SEAT_REACH_CM = 4.3

/**
 * World bounds of what the blueprint draws: the hatched wall, the seat sections, and the
 * urine and stool origins (a standing origin far above the rim stays in frame).
 */
export function drawingBounds(geometry: SceneGeometry, outline: readonly Pt[]): Bounds {
  const fallback = sanitizeBounds(geometry.bounds)
  if (outline.length < 2) return fallback
  let minX = Infinity
  let maxX = -Infinity
  let minY = Infinity
  let maxY = -Infinity
  for (const p of outline) {
    minX = Math.min(minX, p.x)
    maxX = Math.max(maxX, p.x)
    minY = Math.min(minY, p.y)
    maxY = Math.max(maxY, p.y)
  }
  minX -= SEAT_REACH_CM + 0.5
  maxX += SEAT_REACH_CM + 0.5
  minY -= WALL_CM + 1
  const rimY = Number.isFinite(geometry.rimY) ? geometry.rimY : maxY
  maxY = Math.max(maxY, rimY + 2.4)
  for (const o of [geometry.urineOrigin, geometry.stoolOrigin]) {
    if (!o || !Number.isFinite(o.x) || !Number.isFinite(o.y)) continue
    minX = Math.min(minX, o.x - 1.5)
    maxX = Math.max(maxX, o.x + 1.5)
    minY = Math.min(minY, o.y - 1.5)
    maxY = Math.max(maxY, o.y + 1.5)
  }
  return sanitizeBounds({ minX, minY, maxX, maxY })
}
