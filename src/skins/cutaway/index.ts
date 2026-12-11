/**
 * 'cutaway': the default skin. A flat, light, infographic side view of the bowl in
 * cross-section with the session happening inside it, a clock, a provenance HUD and
 * burned-in labels for exports. No anatomy, no figure: neutral markers show where the
 * stream and the stool originate.
 */
import type { FlushScript } from '../../contracts/script.ts'
import type { RenderOptions, SceneGeometry, SimSnapshot, Skin } from '../../contracts/sim.ts'
import { computeLayout, worldView } from './layout.ts'
import {
  drawCaptions,
  drawClock,
  drawFooter,
  drawHud,
  drawLegendStrip,
  drawWatermark,
  footerLines,
} from './overlay.ts'
import { PALETTE } from './palette.ts'
import { inputsAreMadeUp } from '../shared/scene-info.ts'
import {
  bowlFeatures,
  displayWaterColour,
  drawBody,
  drawFluid,
  drawOrigins,
  drawPaper,
  drawPoolBody,
  drawSection,
  drawSwirl,
  drawToiletBack,
  drawTrap,
  drawWater,
  hasParticlePool,
  sceneBounds,
} from './scene.ts'

function finite(v: number, fallback: number): number {
  return Number.isFinite(v) && v > 0 ? v : fallback
}

function draw(
  ctx: CanvasRenderingContext2D,
  view: { width: number; height: number; dpr: number },
  snap: SimSnapshot,
  geometry: SceneGeometry,
  script: FlushScript,
  opts: RenderOptions,
): void {
  const width = finite(view.width, 1)
  const height = finite(view.height, 1)
  const dpr = finite(view.dpr, 1)
  ctx.save()
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  ctx.globalAlpha = 1
  ctx.clearRect(0, 0, width, height)
  ctx.fillStyle = PALETTE.background
  ctx.fillRect(0, 0, width, height)

  // footer first: its height shapes the layout
  const pre = computeLayout({ width, height, hud: opts.hud, footerLines: 0 })
  const demo = script.demo === true
  const lines = opts.burnLabels ? footerLines(ctx, script, width - pre.fs * 1.6 - (demo ? pre.fs * 7 : 0), pre.fs) : []
  const layout = computeLayout({ width, height, hud: opts.hud, footerLines: lines.length })
  const { stage, fs } = layout
  const f = bowlFeatures(geometry)
  const v = worldView(geometry, stage, sceneBounds(geometry, f, script), fs * 0.6)
  const dense = hasParticlePool(snap)
  const water = displayWaterColour(snap.bowl.tintHex, snap.bowl.turbidity)

  // world layer, clipped to the stage so nothing spills into the panels
  ctx.save()
  ctx.beginPath()
  ctx.rect(stage.x, stage.y, stage.w, stage.h)
  ctx.clip()
  ctx.fillStyle = PALETTE.stageBackdrop
  ctx.fillRect(stage.x, stage.y, stage.w, stage.h)
  drawToiletBack(ctx, v, f, geometry, script)
  for (const b of snap.bodies) drawBody(ctx, v, b)
  for (const p of snap.paper) if (p.y < snap.bowl.waterLevel - 0.5) drawPaper(ctx, v, p)
  const waterPoly = drawWater(ctx, v, f, snap, water, dense)
  drawPoolBody(ctx, v, snap, script, dense)
  drawSwirl(ctx, v, f, snap, waterPoly)
  for (const p of snap.paper) if (p.y >= snap.bowl.waterLevel - 0.5) drawPaper(ctx, v, p)
  drawSection(ctx, v, f, geometry)
  drawTrap(ctx, v, f, geometry, water)
  drawFluid(ctx, v, snap, script, dense)
  drawOrigins(ctx, v, geometry, script, fs, snap, stage)
  if (opts.burnLabels && demo) drawWatermark(ctx, stage, fs)
  ctx.restore()

  drawCaptions(ctx, stage, fs, script, snap.t)
  drawClock(ctx, layout.clock, fs, script, snap.t)
  if (opts.hud) {
    if (layout.collapsed) drawLegendStrip(ctx, layout.legend, fs, inputsAreMadeUp(script))
    else drawHud(ctx, layout.hud, fs, script, snap.t)
  }
  if (opts.burnLabels) drawFooter(ctx, layout.footer, fs, lines, demo)
  ctx.restore()
}

export const skin: Skin = {
  id: 'cutaway',
  name: 'Cutaway',
  draw,
}
