/**
 * Claymation skin: a soft, warm, rounded cartoon renderer for the session replay.
 *
 * Chunky ceramic toilet with thick soft outlines, a wobbly translucent water line,
 * glossy blob streams, squishy clay stool bodies with a per-Bristol texture hint, a
 * floppy paper square, a swirling flush, bouncy speech-bubble captions and a sticker HUD.
 *
 * VIEW. `view.width` and `view.height` are CSS pixels; the backing store is assumed to be
 * width * dpr by height * dpr device pixels. The skin clears the whole backing store,
 * scales by dpr once, and draws in CSS pixels. geometry.bounds is letterboxed (uniform
 * scale, centred) into the view at any size and dpr.
 *
 * PURITY. Drawing reads its inputs and never writes them. All motion that the skin adds
 * (wobble, bounce, swirl) is a pure function of snapshot.t and positions.
 */
import type { FlushScript, HudItem } from '../../contracts/script.ts'
import type { RenderOptions, SceneGeometry, SimSnapshot, Skin } from '../../contracts/sim.ts'
import { drawFlush } from './flush.ts'
import { drawFluid, drawFx, drawPaper, drawStoolBody, particleColor } from './matter.ts'
import {
  activeHudItems,
  clockMaxWidth,
  chipPlanHeight,
  clockBlock,
  disclaimerBlock,
  drawCaptions,
  drawClock,
  drawDemoSticker,
  drawDisclaimer,
  drawHud,
  drawLegend,
  overlayLayout,
  planChips,
  type ChipPlan,
} from './overlay.ts'
import { readoutsCollapsed } from '../shared/text-fit.ts'
import { displayKind, hasParticlePool, inputsAreMadeUp, withBadge } from '../shared/scene-info.ts'
import { bowlShape, drawBackdrop, drawBowlBack, drawBowlFront, drawPoolWater, drawWater } from './scene.ts'
import { computeTransform, positive, sanitizeBounds } from './transform.ts'

function drawClay(
  ctx: CanvasRenderingContext2D,
  view: { width: number; height: number; dpr: number },
  snapshot: SimSnapshot,
  geometry: SceneGeometry,
  script: FlushScript,
  opts: RenderOptions,
): void {
  const dpr = positive(view.dpr, 1)
  const width = positive(view.width, 0)
  const height = positive(view.height, 0)
  if (width <= 0 || height <= 0) return
  const t = Number.isFinite(snapshot.t) ? snapshot.t : 0
  const bounds = sanitizeBounds(geometry.bounds)
  const size = { width, height }

  ctx.save()
  ctx.setTransform(1, 0, 0, 1, 0, 0)
  ctx.clearRect(0, 0, width * dpr, height * dpr)
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  ctx.globalAlpha = 1
  ctx.setLineDash([])

  // ---- screen layout first: the readout chips get their own column or band so they
  // never cover the bowl; on narrow canvases they collapse to a provenance legend
  const lay = overlayLayout(size)
  const collapsed = readoutsCollapsed(width)
  const disc = opts.burnLabels ? disclaimerBlock(ctx, size, lay, script) : null
  const discH = disc ? disc.h + lay.m : 0
  const legendH = opts.hud && collapsed ? lay.fs * 0.92 * 0.68 * 1.6 + lay.m : 0
  const bottomReserved = discH + legendH
  const clock = clockBlock(ctx, size, lay, script, t)
  const topRow = Math.max(clock.h, opts.burnLabels && script.demo === true ? lay.fs * 1.45 * 1.9 + lay.fs * 0.3 : 0) + lay.m
  const madeUp = inputsAreMadeUp(script)
  const items = (opts.hud && !collapsed ? activeHudItems(script, t) : []).map((h) => withBadge(h, displayKind(h.kind, madeUp, h.value)))
  // the top row (clock, DEMO sticker) is screen furniture: the world starts below it
  let world = { x: 0, y: topRow, w: width, h: Math.max(1, height - bottomReserved - topRow) }
  let hudArea: { x: number; y: number; w: number; h: number } | null = null
  let chips: ChipPlan | null = null
  if (opts.hud && !collapsed) {
    if (width >= height * 1.15) {
      const colW = Math.min(Math.max(width * 0.3, 220), 400, width * 0.45)
      hudArea = { x: lay.m, y: lay.m, w: colW, h: height - bottomReserved - 2 * lay.m }
      chips = planChips(ctx, items, hudArea.w, hudArea.h, lay)
      world = { x: colW + lay.m, y: topRow, w: width - colW - lay.m, h: Math.max(1, height - bottomReserved - topRow) }
    } else {
      const bandMax = (height - bottomReserved - topRow) * 0.45
      hudArea = { x: lay.m, y: topRow + lay.m * 0.5, w: width - 2 * lay.m, h: bandMax }
      chips = planChips(ctx, items, hudArea.w, hudArea.h, lay)
      const used = chipPlanHeight(chips)
      const y0 = used > 0 ? hudArea.y + used + lay.m : topRow
      world = { x: 0, y: y0, w: width, h: height - bottomReserved - y0 }
    }
  }
  const tf = computeTransform(size, bounds, undefined, world)
  const bowl = bowlShape(geometry, bounds)

  // ---- world layer, back to front
  drawBackdrop(ctx, tf, bounds)
  drawBowlBack(ctx, tf, bowl, bounds)
  // bodies and paper sit under the translucent water, so submerged parts read as wet
  for (const p of snapshot.paper ?? []) if (p) drawPaper(ctx, tf, p, t)
  for (const b of snapshot.bodies ?? []) if (b) drawStoolBody(ctx, tf, b, t)
  // a particle pool is the water itself: one blended body, no flat fill at waterLevel
  const pool = hasParticlePool(snapshot)
  drawFluid(ctx, tf, snapshot, script, pool)
  if (pool) drawPoolWater(ctx, tf, bowl, snapshot, (kind, src) => particleColor(script, kind, src))
  else drawWater(ctx, tf, bowl, snapshot)
  drawFlush(ctx, tf, bowl, snapshot)
  drawBowlFront(ctx, tf, bowl)
  drawFx(ctx, tf, snapshot.fx ?? [])

  // ---- screen layer
  if (opts.burnLabels) {
    drawDisclaimer(ctx, size, lay, script)
    if (script.demo === true) {
      // keep the sticker clear of the clock at its widest (the clock grows a note while
      // time is squished), so neither jumps nor overlaps the other
      const clockLeft = width - lay.m - clockMaxWidth(ctx, size, lay) - lay.m * 0.5
      drawDemoSticker(ctx, size, lay, world.x + world.w / 2, clockLeft)
    }
  }
  if (opts.hud && collapsed) drawLegend(ctx, width / 2, height - discH - lay.m * 0.5, width - 2 * lay.m, lay, madeUp)
  drawCaptions(ctx, size, lay, script, t, bottomReserved)
  drawClock(ctx, size, lay, script, t)
  if (hudArea && chips) drawHud(ctx, hudArea, items, chips)
  ctx.restore()
}

export const skin: Skin = {
  id: 'clay',
  name: 'Claymation',
  draw: drawClay,
}
