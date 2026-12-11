/**
 * Screen-space overlays: bouncy caption bubbles, the sticker clock, the provenance HUD,
 * and the burned-in disclaimer and DEMO DATA sticker. Selection logic is exported as
 * pure helpers so it can be tested without a canvas.
 */
import type { CaptionEvent, FlushScript, HudItem } from '../../contracts/script.ts'
import { realTimeAt } from '../../contracts/emission.ts'
import { clamp01, mix, parseHex, rgba } from './color.ts'
import { PALETTE, font, provenanceStyle, type ProvenanceStyle } from './palette.ts'
import { circlePath, roundedRectPath, wrapText } from './shapes.ts'
import { fitFontSize, glue, hudPriority, planReadouts, wrapWords, type MeasureFn, type ReadoutPlan } from '../shared/text-fit.ts'
import type { ViewTransform } from './transform.ts'
import { FALLBACK_DISCLAIMER as SHARED_FALLBACK_DISCLAIMER, REAL_CLOCK_NOT_MEASURED, burnedDisclaimer, hudWithProvenance, realClockMeasured } from '../shared/scene-info.ts'
import { popScale } from './wobble.ts'

type Ctx = CanvasRenderingContext2D

/** Shown only if a script arrives without a disclaimer; burned labels must never be blank. */
export const FALLBACK_DISCLAIMER = SHARED_FALLBACK_DISCLAIMER

export const DEMO_TEXT = 'DEMO DATA'

/** Real and sim clocks further apart than this (seconds) count as diverged. */
export const DIVERGENCE_S = 0.5

// ---------------------------------------------------------------- pure selection

export function activeCaptions(script: FlushScript, t: number): CaptionEvent[] {
  const events = Array.isArray(script.events) ? script.events : []
  return events.filter(
    (e): e is CaptionEvent =>
      !!e && e.kind === 'caption' && Number.isFinite(e.t0) && Number.isFinite(e.t1) && t >= e.t0 && t < e.t1,
  )
}

/** HUD items whose window contains t; a missing t0 or t1 means open-ended on that side. */
export function activeHudItems(script: FlushScript, t: number): HudItem[] {
  const hud = hudWithProvenance(script)
  return hud.filter((h) => {
    if (!h) return false
    const t0 = typeof h.t0 === 'number' && Number.isFinite(h.t0) ? h.t0 : -Infinity
    const t1 = typeof h.t1 === 'number' && Number.isFinite(h.t1) ? h.t1 : Infinity
    return t >= t0 && t <= t1
  })
}

export function formatSimTime(s: number): string {
  const v = Number.isFinite(s) && s > 0 ? s : 0
  const m = Math.floor(v / 60)
  const sec = v - m * 60
  return `${m}:${sec.toFixed(1).padStart(4, '0')}`
}

export function formatRealTime(s: number): string {
  const v = Number.isFinite(s) && s > 0 ? Math.floor(s) : 0
  const h = Math.floor(v / 3600)
  const m = Math.floor((v % 3600) / 60)
  const sec = v % 60
  const ss = String(sec).padStart(2, '0')
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`
}

export interface ClockReadout {
  sim: string
  real: string
  /** null when sim and real time agree */
  note: string | null
}

/**
 * Sim and real clocks. When they diverge the note says how: real time racing ahead of
 * the replay (compressed idle stretch), real time held (synthetic outro), or an earlier
 * squish that the clocks are still carrying.
 */
export function clockReadout(script: FlushScript, t: number): ClockReadout {
  const simT = Number.isFinite(t) ? t : 0
  const realT = realTimeAt(script, simT)
  const sim = formatSimTime(simT)
  if (!realClockMeasured(script)) return { sim, real: REAL_CLOCK_NOT_MEASURED, note: null }
  const real = formatRealTime(realT)
  if (!Number.isFinite(realT) || Math.abs(realT - simT) < DIVERGENCE_S) return { sim, real, note: null }
  const dt = 0.05
  const slope = (realTimeAt(script, simT + dt) - realTimeAt(script, Math.max(0, simT - dt))) / (simT + dt - Math.max(0, simT - dt))
  let note = 'time squished'
  if (slope > 1.05) note = `time squished (x${Math.round(slope)} fast-forward)`
  else if (slope < 0.05) note = 'time squished (real clock paused)'
  return { sim, real, note }
}

// ---------------------------------------------------------------- layout

export interface OverlayLayout {
  /** base font size, CSS px */
  fs: number
  /** outer margin, CSS px */
  m: number
}

export function overlayLayout(tf: { width: number; height: number }): OverlayLayout {
  const fs = Math.max(9, Math.min(16, Math.min(tf.width, tf.height) * 0.028))
  return { fs, m: Math.max(4, fs * 0.6) }
}

/** Sticker panel: offset drop shadow, cream fill, chunky outline. */
function stickerPanel(ctx: Ctx, x: number, y: number, w: number, h: number, r: number, fill: string, lw: number): void {
  ctx.beginPath()
  roundedRectPath(ctx, x + lw, y + lw * 1.4, w, h, r)
  ctx.fillStyle = rgba({ r: 90, g: 50, b: 30 }, 0.22)
  ctx.fill()
  ctx.beginPath()
  roundedRectPath(ctx, x, y, w, h, r)
  ctx.fillStyle = fill
  ctx.fill()
  ctx.lineWidth = lw
  ctx.strokeStyle = PALETTE.outline
  ctx.stroke()
}

// ---------------------------------------------------------------- burned labels

export interface DisclaimerBlock {
  lines: string[]
  fs: number
  /** panel height, without the outer margin */
  h: number
}

/** Disclaimer text set to fit: the font shrinks until it takes at most three lines; never truncated. */
export function disclaimerBlock(ctx: Ctx, view: { width: number; height: number }, lay: OverlayLayout, script: FlushScript): DisclaimerBlock {
  const text = burnedDisclaimer(script)
  let fs = Math.max(8, lay.fs * 0.78)
  let lines: string[] = []
  for (;;) {
    const pad = fs * 0.6
    const maxW = Math.max(10, view.width - 2 * lay.m - 2 * pad)
    ctx.font = font(fs, 700)
    lines = wrapText(ctx, text, maxW)
    if (lines.length <= 3 || fs <= 6.5) break
    fs -= 0.5
  }
  return { lines, fs, h: lines.length * fs * 1.25 + 2 * fs * 0.6 }
}

/** Draws the disclaimer strip at the bottom and returns the height it occupies (incl. margin). */
export function drawDisclaimer(ctx: Ctx, tf: { width: number; height: number }, lay: OverlayLayout, script: FlushScript): number {
  const { lines, fs, h } = disclaimerBlock(ctx, tf, lay, script)
  const pad = fs * 0.6
  const lineH = fs * 1.25
  const y = tf.height - lay.m - h
  stickerPanel(ctx, lay.m, y, tf.width - 2 * lay.m, h, Math.min(h / 2, fs), rgba({ r: 255, g: 250, b: 240 }, 0.94), Math.max(1.5, fs * 0.15))
  ctx.font = font(fs, 700)
  ctx.fillStyle = PALETTE.ink
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  lines.forEach((line, i) => ctx.fillText(line, tf.width / 2, y + pad + lineH * (i + 0.5)))
  return h + lay.m
}

/** A tilted coral sticker reading DEMO DATA, top centre (of the view, or at centreX). */
export function drawDemoSticker(ctx: Ctx, tf: { width: number; height: number }, lay: OverlayLayout, centreX?: number, rightLimit?: number): void {
  const fs = lay.fs * 1.45
  ctx.save()
  ctx.font = font(fs, 900)
  const w = ctx.measureText(DEMO_TEXT).width + fs * 1.4
  const h = fs * 1.9
  let cx = Number.isFinite(centreX) ? centreX! : tf.width / 2
  // stay left of rightLimit (the clock), but never off the left edge
  if (rightLimit !== undefined && Number.isFinite(rightLimit)) cx = Math.min(cx, rightLimit - w / 2 - fs * 0.2)
  cx = Math.max(cx, lay.m + w / 2 + fs * 0.2)
  ctx.translate(cx, lay.m + h / 2 + fs * 0.2)
  ctx.rotate(-0.07)
  stickerPanel(ctx, -w / 2, -h / 2, w, h, h * 0.3, PALETTE.demo, Math.max(2, fs * 0.14))
  ctx.setLineDash([fs * 0.3, fs * 0.22])
  ctx.beginPath()
  roundedRectPath(ctx, -w / 2 + fs * 0.25, -h / 2 + fs * 0.25, w - fs * 0.5, h - fs * 0.5, h * 0.2)
  ctx.lineWidth = Math.max(1, fs * 0.07)
  ctx.strokeStyle = PALETTE.demoInk
  ctx.stroke()
  ctx.setLineDash([])
  ctx.fillStyle = PALETTE.demoInk
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillText(DEMO_TEXT, 0, fs * 0.05)
  ctx.restore()
}

// ---------------------------------------------------------------- captions

export function drawCaptions(
  ctx: Ctx,
  tf: { width: number; height: number },
  lay: OverlayLayout,
  script: FlushScript,
  t: number,
  bottomReserved: number,
): void {
  const caps = activeCaptions(script, t)
  if (caps.length === 0) return
  const fs = lay.fs * 1.05
  const pad = fs * 0.7
  const maxW = Math.min(tf.width * 0.72, 520)
  let bottom = tf.height - bottomReserved - lay.m - fs * 0.8
  ctx.font = font(fs, 800)
  for (let j = caps.length - 1; j >= 0; j--) {
    const c = caps[j]!
    const text = typeof c.text === 'string' ? c.text : ''
    if (!text.trim()) continue
    const lines = wrapText(ctx, text, Math.max(10, maxW - 2 * pad))
    let textW = 0
    for (const l of lines) textW = Math.max(textW, ctx.measureText(l).width)
    const w = textW + 2 * pad
    const lineH = fs * 1.25
    const h = lines.length * lineH + 2 * pad * 0.8
    const age = t - c.t0
    const alpha = clamp01(Math.min(age / 0.12, (c.t1 - t) / 0.3))
    const scale = popScale(age)
    const bob = fs * 0.15 * Math.sin(t * 2.2 + j * 1.7)
    const cx = tf.width / 2
    const cy = bottom - h / 2 + bob
    ctx.save()
    ctx.globalAlpha = alpha
    ctx.translate(cx, cy)
    ctx.scale(scale, scale)
    // speech-bubble tail pointing down toward the bowl
    const tail = fs * 0.7
    ctx.beginPath()
    ctx.moveTo(-w * 0.18, h / 2 - 2)
    ctx.quadraticCurveTo(-w * 0.2, h / 2 + tail * 0.6, -w * 0.28, h / 2 + tail)
    ctx.quadraticCurveTo(-w * 0.08, h / 2 + tail * 0.4, -w * 0.04, h / 2 - 2)
    ctx.closePath()
    ctx.fillStyle = PALETTE.bubble
    ctx.fill()
    ctx.lineWidth = Math.max(2, fs * 0.14)
    ctx.strokeStyle = PALETTE.outline
    ctx.stroke()
    stickerPanel(ctx, -w / 2, -h / 2, w, h, Math.min(h / 2, fs * 1.1), PALETTE.bubble, Math.max(2, fs * 0.14))
    // cover the seam between tail and bubble
    ctx.beginPath()
    roundedRectPath(ctx, -w * 0.18 + 1, h / 2 - fs * 0.2, Math.max(0, w * 0.14 - 2), fs * 0.3, 0)
    ctx.fillStyle = PALETTE.bubble
    ctx.fill()
    ctx.fillStyle = PALETTE.ink
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    lines.forEach((l, i) => ctx.fillText(l, 0, -h / 2 + pad * 0.8 + lineH * (i + 0.5)))
    ctx.restore()
    bottom -= h + tail + lay.m
  }
}

// ---------------------------------------------------------------- clock

export interface ClockBlock {
  lines: { text: string; px: number; weight: number; color: string }[]
  w: number
  h: number
  pad: number
  lineH: number
}

function clockTextMaxWidth(view: { width: number }): number {
  return Math.max(60, view.width * 0.4)
}

/**
 * The widest the clock sticker gets on this view over the whole replay, px: its longest
 * possible lines at their sizes, capped at the wrap width, plus padding. Lets the DEMO
 * sticker keep clear of the clock without jumping when the clock grows a note.
 */
export function clockMaxWidth(ctx: Ctx, view: { width: number; height: number }, lay: OverlayLayout): number {
  const fs = lay.fs
  const lines: [string, number, number][] = [
    ['sim 0:00:00.0', fs * 1.05, 900],
    [`real ${REAL_CLOCK_NOT_MEASURED}`, fs * 0.9, 800],
    ['real 0:00:00', fs * 0.9, 800],
    ['time squished (real clock paused)', fs * 0.78, 800],
    ['time squished (x999 fast-forward)', fs * 0.78, 800],
  ]
  let w = 0
  for (const [text, px, weight] of lines) {
    ctx.font = font(px, weight)
    w = Math.max(w, ctx.measureText(text).width)
  }
  return Math.min(w, clockTextMaxWidth(view)) + 2 * fs * 0.6
}

/** Clock sticker content sized to fit; text shrinks, then wraps, and is never truncated. */
export function clockBlock(ctx: Ctx, view: { width: number; height: number }, lay: OverlayLayout, script: FlushScript, t: number): ClockBlock {
  const c = clockReadout(script, t)
  const fs = lay.fs
  const pad = fs * 0.6
  const spec: { text: string; px: number; weight: number; color: string }[] = [
    { text: `sim ${c.sim}`, px: fs * 1.05, weight: 900, color: PALETTE.ink },
    { text: `real ${c.real}`, px: fs * 0.9, weight: 800, color: '#7a5340' },
  ]
  if (c.note) spec.push({ text: c.note, px: fs * 0.78, weight: 800, color: '#c0752f' })
  const maxW = clockTextMaxWidth(view)
  const lines: ClockBlock['lines'] = []
  for (const l of spec) {
    const measure: MeasureFn = (text, px) => {
      ctx.font = font(px, l.weight)
      return ctx.measureText(text).width
    }
    const px = fitFontSize(l.text, maxW, l.px, Math.min(l.px, 7), measure)
    for (const part of wrapWords(l.text, maxW, px, measure)) lines.push({ ...l, text: part, px })
  }
  let w = 0
  for (const l of lines) {
    ctx.font = font(l.px, l.weight)
    w = Math.max(w, ctx.measureText(l.text).width)
  }
  w += 2 * pad
  const lineH = fs * 1.3
  return { lines, w, h: lines.length * lineH + pad, pad, lineH }
}

export function drawClock(ctx: Ctx, tf: { width: number; height: number }, lay: OverlayLayout, script: FlushScript, t: number): void {
  const { lines, w, h, pad, lineH } = clockBlock(ctx, tf, lay, script, t)
  const fs = lay.fs
  const x = tf.width - lay.m - w
  const y = lay.m
  ctx.save()
  ctx.translate(x + w / 2, y + h / 2)
  ctx.rotate(0.025)
  stickerPanel(ctx, -w / 2, -h / 2, w, h, fs * 0.8, PALETTE.sticker, Math.max(1.5, fs * 0.13))
  ctx.textAlign = 'left'
  ctx.textBaseline = 'middle'
  lines.forEach((l, i) => {
    ctx.font = font(l.px, l.weight)
    ctx.fillStyle = l.color
    ctx.fillText(l.text, -w / 2 + pad, -h / 2 + pad / 2 + lineH * (i + 0.5))
  })
  ctx.restore()
}

// ---------------------------------------------------------------- HUD

/** Text shown in a HUD chip, without the provenance tag. */
export function hudChipText(item: HudItem): string {
  const label = typeof item.label === 'string' ? item.label : String(item.id ?? '')
  const value = typeof item.value === 'string' ? item.value : String(item.value ?? '')
  const unit = typeof item.unit === 'string' && item.unit.trim() ? ` ${item.unit.trim()}` : ''
  return `${label}: ${value}${unit}`
}

function chipTextGlued(item: HudItem): string {
  const label = typeof item.label === 'string' ? item.label : String(item.id ?? '')
  const value = typeof item.value === 'string' ? item.value : String(item.value ?? '')
  const unit = typeof item.unit === 'string' && item.unit.trim() ? ` ${item.unit.trim()}` : ''
  return `${label}: ${glue(`${value}${unit}`)}`
}

/** Shape glyph: solid dot (measured), diamond (derived), dashed ring (modeled). */
function provenanceGlyph(ctx: Ctx, style: ProvenanceStyle, x: number, y: number, r: number, onFill: string): void {
  ctx.beginPath()
  if (style.shape === 'dot') {
    circlePath(ctx, x, y, r)
    ctx.fillStyle = onFill
    ctx.fill()
  } else if (style.shape === 'diamond') {
    ctx.moveTo(x, y - r * 1.2)
    ctx.lineTo(x + r * 1.2, y)
    ctx.lineTo(x, y + r * 1.2)
    ctx.lineTo(x - r * 1.2, y)
    ctx.closePath()
    ctx.fillStyle = onFill
    ctx.fill()
  } else {
    circlePath(ctx, x, y, r)
    ctx.setLineDash([Math.max(1, r * 0.6), Math.max(1, r * 0.5)])
    ctx.lineWidth = Math.max(1, r * 0.45)
    ctx.strokeStyle = onFill
    ctx.stroke()
    ctx.setLineDash([])
  }
}

/**
 * Provenance badge. Distinguishable without colour three ways: the word, the glyph, and
 * the pill treatment (solid for measured, outlined for derived, dashed for modeled).
 */
function badgeMetrics(ctx: Ctx, style: ProvenanceStyle, fs: number): { bfs: number; glyphR: number; w: number } {
  const bfs = fs * 0.68
  ctx.font = font(bfs, 900)
  const glyphR = bfs * 0.38
  return { bfs, glyphR, w: ctx.measureText(style.tag).width + bfs * 1.2 + glyphR * 2.4 }
}

function drawBadge(ctx: Ctx, style: ProvenanceStyle, x: number, cy: number, fs: number): number {
  const { bfs, glyphR, w } = badgeMetrics(ctx, style, fs)
  const h = bfs * 1.6
  const y = cy - h / 2
  const color = parseHex(style.color, { r: 120, g: 120, b: 120 })
  ctx.beginPath()
  roundedRectPath(ctx, x, y, w, h, h / 2)
  let ink: string
  if (style.shape === 'dot') {
    ctx.fillStyle = style.color
    ctx.fill()
    ink = '#ffffff'
  } else if (style.shape === 'diamond') {
    ctx.fillStyle = rgba(mix(color, { r: 255, g: 255, b: 255 }, 0.8), 1)
    ctx.fill()
    ctx.lineWidth = Math.max(1, bfs * 0.14)
    ctx.strokeStyle = style.color
    ctx.stroke()
    ink = style.color
  } else {
    ctx.fillStyle = '#ffffff'
    ctx.fill()
    ctx.setLineDash([bfs * 0.35, bfs * 0.25])
    ctx.lineWidth = Math.max(1, bfs * 0.14)
    ctx.strokeStyle = style.color
    ctx.stroke()
    ctx.setLineDash([])
    ink = style.color
  }
  provenanceGlyph(ctx, style, x + bfs * 0.5 + glyphR, cy, glyphR, ink)
  ctx.fillStyle = ink
  ctx.textAlign = 'left'
  ctx.textBaseline = 'middle'
  ctx.fillText(style.tag, x + bfs * 0.6 + glyphR * 2.4, cy + bfs * 0.04)
  return w
}

/** Smallest chip text, CSS px. Below this chips are left out instead. */
export const HUD_MIN_FONT_PX = 9

export interface ChipPlan {
  plan: ReadoutPlan
  /** chip padding, px */
  pad: number
  /** vertical padding inside a chip at the largest font, px */
  vpad: number
  /** the largest font tried, px */
  maxF: number
  /** badge width per item at the plan size */
  badgeW: number[]
}

/** Vertical chip padding at the plan's font size (paddings scale with the font). */
function chipVpad(p: ChipPlan): number {
  return p.vpad * (p.plan.fontPx / Math.max(1e-9, p.maxF))
}

/** Lay out HUD chips in a box of width w and height h. Never truncates a chip's text. */
export function planChips(ctx: Ctx, items: readonly (HudItem & { badge?: boolean })[], w: number, h: number, lay: OverlayLayout): ChipPlan {
  const maxF = Math.max(lay.fs * 0.92, HUD_MIN_FONT_PX)
  const measure: MeasureFn = (text, px) => {
    ctx.font = font(px, 800)
    return ctx.measureText(text).width
  }
  // the badge and paddings scale with the font; size them at the largest font (safe)
  const widest = Math.max(...(['measured', 'derived', 'modeled'] as const).map((k) => badgeMetrics(ctx, provenanceStyle(k), maxF).w))
  const pad = maxF * 0.5
  const vpad = maxF * 0.42
  const gap = maxF * 0.45
  const plan = planReadouts(
    // the value and its unit (or both ends of a band) stay together on one line
    items.map((item) => ({ label: chipTextGlued(item), value: '', priority: hudPriority(item) })),
    {
      width: Math.max(10, w - widest - 3 * pad),
      height: Math.max(0, h - 2 * vpad),
      maxFontPx: maxF,
      minFontPx: Math.min(maxF, HUD_MIN_FONT_PX),
      lineHeight: 1.2,
      rowGap: (2 * vpad + gap) / maxF,
      valueGap: 0.5,
      measureLabel: measure,
      measureValue: measure,
    },
  )
  // a missing value (badge false) is drawn with its reason and no badge
  const badgeW = items.map((item) => (item.badge === false ? 0 : badgeMetrics(ctx, provenanceStyle(item.kind), plan.fontPx).w))
  return { plan, pad, vpad, maxF, badgeW }
}

/** Height a chip plan takes on screen, px. */
export function chipPlanHeight(p: ChipPlan): number {
  return p.plan.height > 0 ? p.plan.height + 2 * chipVpad(p) : 0
}

/** Draws HUD chips into area (top-left anchored) following a plan. */
export function drawHud(ctx: Ctx, area: { x: number; y: number; w: number; h: number }, items: readonly (HudItem & { badge?: boolean })[], p: ChipPlan): void {
  const { plan } = p
  const vpad = chipVpad(p)
  const pad = p.pad * (plan.fontPx / Math.max(1e-9, p.maxF))
  const fs = plan.fontPx
  let y = area.y
  plan.rows.forEach((row, k) => {
    const item = items[row.index]!
    const style = provenanceStyle(item.kind)
    const badgeW = p.badgeW[row.index] ?? 0
    const chipH = row.lines * plan.lineH + 2 * vpad
    ctx.save()
    ctx.translate(area.x, y)
    ctx.font = font(fs, 800)
    let textW = 0
    for (const l of row.labelLines) textW = Math.max(textW, ctx.measureText(l).width)
    const w = badgeW + textW + 3 * pad
    // the playful tilt may lift a chip's far end by at most a fifth of the gap between
    // chips, so long chips never touch their neighbours
    const gapPx = plan.rowGap - 2 * vpad
    ctx.rotate(((k % 3) - 1) * Math.min(0.012, (gapPx * 0.2) / Math.max(1, w)))
    stickerPanel(ctx, 0, 0, w, chipH, Math.min(chipH / 2, fs), PALETTE.sticker, Math.max(1.5, fs * 0.13))
    if (item.badge !== false) drawBadge(ctx, style, pad, vpad + plan.lineH / 2, fs)
    ctx.font = font(fs, 800)
    ctx.fillStyle = PALETTE.ink
    ctx.textAlign = 'left'
    ctx.textBaseline = 'middle'
    row.labelLines.forEach((l, i) => ctx.fillText(l, pad * 2 + badgeW, vpad + plan.lineH * (i + 0.5) + fs * 0.04))
    ctx.restore()
    y += chipH + plan.rowGap - 2 * vpad
  })
  if (plan.moreLines.length > 0) drawMoreChip(ctx, area.x, y, plan.moreLines, fs, plan.lineH, vpad)
}

/** The collapsed HUD on narrow canvases: the three provenance badges, centred. Returns its height. */
export function drawLegend(ctx: Ctx, cx: number, bottomY: number, maxW: number, lay: OverlayLayout, madeUp = false): number {
  let fs = lay.fs * 0.92
  const kinds = [madeUp ? 'input' : 'measured', 'derived', 'modeled'] as const
  const total = (f: number) => kinds.reduce((a, k) => a + badgeMetrics(ctx, provenanceStyle(k), f).w, 0) + f * 0.6 * 2
  while (fs > 7 && total(fs) > maxW) fs -= 0.5
  const h = fs * 0.68 * 1.6
  let x = cx - total(fs) / 2
  const cy = bottomY - h / 2
  for (const k of kinds) {
    x += drawBadge(ctx, provenanceStyle(k), x, cy, fs) + fs * 0.6
  }
  return h
}

function drawMoreChip(ctx: Ctx, x: number, y: number, lines: readonly string[], fs: number, lineH: number, vpad: number): void {
  ctx.font = font(fs, 800)
  let tw = 0
  for (const l of lines) tw = Math.max(tw, ctx.measureText(l).width)
  const w = tw + fs
  const h = lines.length * lineH + 2 * vpad
  stickerPanel(ctx, x, y, w, h, Math.min(h / 2, fs), PALETTE.sticker, Math.max(1.5, fs * 0.13))
  ctx.fillStyle = PALETTE.ink
  ctx.textAlign = 'left'
  ctx.textBaseline = 'middle'
  lines.forEach((l, i) => ctx.fillText(l, x + fs / 2, y + vpad + lineH * (i + 0.5)))
}
