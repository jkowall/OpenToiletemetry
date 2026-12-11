/**
 * Screen-space layer of the cutaway skin: clock, HUD with provenance badges, captions,
 * the burned-in disclaimer and the DEMO watermark.
 */
import { realTimeAt } from '../../contracts/emission.ts'
import type { FlushScript, HudItem } from '../../contracts/script.ts'
import type { Layout, Rect } from './layout.ts'
import { PALETTE, PROVENANCE, provenanceFor } from './palette.ts'
import { REAL_CLOCK_NOT_MEASURED, burnedDisclaimer, displayKind, hudWithProvenance, inputsAreMadeUp, realClockMeasured, withBadge } from '../shared/scene-info.ts'
import { glue, hudPriority, planReadouts, type MeasureFn, type ReadoutPlan } from '../shared/text-fit.ts'

type Ctx = CanvasRenderingContext2D

export const FONT_STACK = 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif'

export function font(size: number, weight = 400): string {
  return `${weight} ${Math.max(6, Math.round(size * 10) / 10)}px ${FONT_STACK}`
}

export function roundRect(ctx: Ctx, x: number, y: number, w: number, h: number, r: number): void {
  const rr = Math.max(0, Math.min(r, w / 2, h / 2))
  ctx.beginPath()
  ctx.moveTo(x + rr, y)
  ctx.lineTo(x + w - rr, y)
  ctx.arcTo(x + w, y, x + w, y + rr, rr)
  ctx.lineTo(x + w, y + h - rr)
  ctx.arcTo(x + w, y + h, x + w - rr, y + h, rr)
  ctx.lineTo(x + rr, y + h)
  ctx.arcTo(x, y + h, x, y + h - rr, rr)
  ctx.lineTo(x, y + rr)
  ctx.arcTo(x, y, x + rr, y, rr)
  ctx.closePath()
}

function card(ctx: Ctx, r: Rect, fs: number): void {
  roundRect(ctx, r.x, r.y, r.w, r.h, fs * 0.5)
  ctx.fillStyle = PALETTE.card
  ctx.fill()
  ctx.strokeStyle = PALETTE.cardEdge
  ctx.lineWidth = 1
  ctx.stroke()
}

/** Greedy word wrap using the context's current font. */
export function wrapText(ctx: Ctx, text: string, maxWidth: number): string[] {
  const words = text.split(/\s+/).filter(Boolean)
  const lines: string[] = []
  let line = ''
  for (const w of words) {
    const next = line ? `${line} ${w}` : w
    if (line && ctx.measureText(next).width > maxWidth) {
      lines.push(line)
      line = w
    } else line = next
  }
  if (line) lines.push(line)
  return lines
}

/** m:ss.s below an hour, h:mm:ss above. */
export function formatClock(seconds: number, tenths = true): string {
  const s = Math.max(0, Number.isFinite(seconds) ? seconds : 0)
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const sec = s % 60
  const secStr = tenths && h === 0 ? sec.toFixed(1).padStart(4, '0') : Math.floor(sec).toString().padStart(2, '0')
  return h > 0 ? `${h}:${m.toString().padStart(2, '0')}:${secStr}` : `${m}:${secStr}`
}

/** Local sim-to-real speed-up at sim time t (1 = real time, 0 = real time held). */
export function compressionAt(script: FlushScript, t: number): number {
  const tl = script.timeline
  for (let i = 1; i < tl.length; i++) {
    const a = tl[i - 1]!
    const b = tl[i]!
    if (t >= a.simT && t < b.simT) return b.simT > a.simT ? (b.realT - a.realT) / (b.simT - a.simT) : 1
  }
  return 1
}

export function drawClock(ctx: Ctx, r: Rect, fs: number, script: FlushScript, t: number): void {
  card(ctx, r, fs)
  const measured = realClockMeasured(script)
  const real = realTimeAt(script, t)
  const rate = compressionAt(script, t)
  // an unknown session length has no real clock to compress against
  const diverged = measured && Math.abs(real - t) > 0.05
  const x = r.x + fs * 0.7
  ctx.textBaseline = 'alphabetic'
  ctx.textAlign = 'left'
  const twoRows = r.h >= fs * 3.6
  const row1 = r.y + fs * 1.45
  ctx.fillStyle = PALETTE.textMuted
  ctx.font = font(fs * 0.72, 600)
  ctx.fillText('REPLAY', x, row1 - fs * 0.05)
  const labelW = ctx.measureText('REPLAY  ').width
  ctx.fillStyle = PALETTE.text
  ctx.font = font(fs * 1.05, 600)
  ctx.fillText(formatClock(t), x + labelW, row1)
  const row2 = twoRows ? row1 + fs * 1.4 : row1
  const x2 = twoRows ? x : r.x + r.w * 0.5
  ctx.fillStyle = PALETTE.textMuted
  ctx.font = font(fs * 0.72, 600)
  ctx.fillText('REAL', x2, row2 - fs * 0.05)
  ctx.fillStyle = PALETTE.text
  ctx.font = font(fs * 1.05, 600)
  if (measured) ctx.fillText(formatClock(real, false), x2 + labelW, row2)
  else {
    // shrink to fit the half or full card width instead of overrunning it
    const room = (twoRows ? r.x + r.w - fs * 0.6 : r.x + r.w - fs * 0.4) - (x2 + labelW)
    let px = fs * 1.05
    ctx.font = font(px, 600)
    while (px > fs * 0.6 && ctx.measureText(REAL_CLOCK_NOT_MEASURED).width > room) {
      px -= 0.5
      ctx.font = font(px, 600)
    }
    ctx.fillStyle = PALETTE.textMuted
    ctx.fillText(REAL_CLOCK_NOT_MEASURED, x2 + labelW, row2)
  }

  if (diverged || (measured && rate > 1.05)) {
    const label = rate > 1.05 ? `time compressed x${rate >= 10 ? Math.round(rate) : rate.toFixed(1)}` : rate < 0.95 ? 'time compressed, outro' : 'time compressed'
    ctx.font = font(fs * 0.72, 600)
    const w = ctx.measureText(label).width + fs * 0.9
    const bx = twoRows ? x : r.x + r.w - w - fs * 0.6
    const by = twoRows ? row2 + fs * 0.5 : r.y + r.h - fs * 1.4
    if (by + fs * 1.2 <= r.y + r.h + 1) {
      roundRect(ctx, bx, by, w, fs * 1.15, fs * 0.55)
      ctx.fillStyle = '#fff4d6'
      ctx.fill()
      ctx.strokeStyle = '#c9a227'
      ctx.lineWidth = 1
      ctx.stroke()
      ctx.fillStyle = '#6b5200'
      ctx.textBaseline = 'middle'
      ctx.fillText(label, bx + fs * 0.45, by + fs * 0.6)
    }
  }
}

export function activeHud(script: FlushScript, t: number): HudItem[] {
  return hudWithProvenance(script).filter(
    (h) => (h.t0 === undefined || t >= h.t0) && (h.t1 === undefined || t <= h.t1),
  )
}

export function drawBadge(ctx: Ctx, kind: string, x: number, yMid: number, fs: number): number {
  const p = provenanceFor(kind)
  ctx.font = font(fs * 0.62, 700)
  const w = ctx.measureText(p.abbr).width + fs * 0.6
  const h = fs * 1.05
  roundRect(ctx, x, yMid - h / 2, w, h, fs * 0.25)
  ctx.fillStyle = p.fill
  ctx.fill()
  ctx.fillStyle = p.text
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillText(p.abbr, x + w / 2, yMid + 0.5)
  ctx.textAlign = 'left'
  return w
}

/** Readout rows for the HUD card. Exported for tests. */
export function hudPlan(ctx: Ctx, items: readonly HudItem[], width: number, height: number, fs: number): ReadoutPlan {
  const labelW: MeasureFn = (text, px) => {
    ctx.font = font(px, 400)
    return ctx.measureText(text).width
  }
  const valueW: MeasureFn = (text, px) => {
    ctx.font = font(px * 1.06, 700)
    return ctx.measureText(text).width
  }
  return planReadouts(
    items.map((item) => ({ label: String(item.label ?? ''), value: glue(hudValue(item)), priority: hudPriority(item) })),
    {
      width,
      height,
      maxFontPx: fs * 0.8,
      minFontPx: Math.min(fs * 0.8, HUD_MIN_FONT_PX),
      lineHeight: 1.25,
      rowGap: 0.5,
      valueGap: 0.8,
      measureLabel: labelW,
      measureValue: valueW,
    },
  )
}

/** Smallest HUD text in CSS px. Below this the panel drops rows instead of shrinking. */
export const HUD_MIN_FONT_PX = 9.5

export function hudValue(item: HudItem): string {
  const value = String(item.value ?? '')
  const unit = typeof item.unit === 'string' ? item.unit.trim() : ''
  return unit ? `${value} ${unit}` : value
}

type LegendKind = 'measured' | 'derived' | 'modeled' | 'input'

/** Legend entries: made-up inputs replace the measured entry. */
function legendKinds(madeUp: boolean): LegendKind[] {
  return [madeUp ? 'input' : 'measured', 'derived', 'modeled']
}

/** Width of the provenance legend at a font size. */
function legendItems(ctx: Ctx, fs: number, madeUp = false): { kind: LegendKind; bw: number; tw: number }[] {
  return legendKinds(madeUp).map((kind) => {
    ctx.font = font(fs * 0.85 * 0.62, 700)
    const bw = ctx.measureText(PROVENANCE[kind].abbr).width + fs * 0.85 * 0.6
    ctx.font = font(fs * 0.68, 400)
    const tw = ctx.measureText(PROVENANCE[kind].label).width
    return { kind, bw, tw }
  })
}

/**
 * Provenance legend: every badge explained in words. Laid out on one line when it fits,
 * otherwise one entry per line; the base size shrinks to fit the width when it must.
 * Returns the height used.
 */
export function drawLegend(ctx: Ctx, x: number, yMid: number, maxW: number, fsIn: number, madeUp = false): number {
  let fs = fsIn
  const total = (f: number) => legendItems(ctx, f, madeUp).reduce((a, it) => a + it.bw + f * 0.25 + it.tw + f * 0.7, 0) - fs * 0.7
  while (fs > 8 && total(fs) > maxW) fs -= 0.5
  const items = legendItems(ctx, fs, madeUp)
  const oneLine = total(fs) <= maxW
  let lx = x
  let ly = yMid
  for (const it of items) {
    drawBadge(ctx, it.kind, lx, ly, fs * 0.85)
    ctx.font = font(fs * 0.68, 400)
    ctx.fillStyle = PALETTE.textMuted
    ctx.textBaseline = 'middle'
    ctx.textAlign = 'left'
    ctx.fillText(PROVENANCE[it.kind].label, lx + it.bw + fs * 0.25, ly)
    if (oneLine) lx += it.bw + fs * 0.25 + it.tw + fs * 0.7
    else ly += fs * 1.2
  }
  return oneLine ? fs * 1.2 : fs * 1.2 * items.length
}

export function drawHud(ctx: Ctx, r: Rect, fs: number, script: FlushScript, t: number): void {
  if (r.w <= 0 || r.h <= fs * 3) return
  card(ctx, r, fs)
  const madeUp = inputsAreMadeUp(script)
  const items = activeHud(script, t).map((h) => withBadge(h, displayKind(h.kind, madeUp, h.value)))
  const x = r.x + fs * 0.7
  const right = r.x + r.w - fs * 0.7
  ctx.textAlign = 'left'
  ctx.textBaseline = 'alphabetic'
  ctx.fillStyle = PALETTE.text
  ctx.font = font(fs * 0.9, 700)
  ctx.fillText('Readouts', x, r.y + fs * 1.5)

  // legend height: one line when it fits the card, else stacked
  const legendTotal = legendItems(ctx, fs, madeUp).reduce((a, it) => a + it.bw + fs * 0.25 + it.tw + fs * 0.7, 0) - fs * 0.7
  const legendH = legendTotal <= right - x ? fs * 1.7 : fs * 1.2 * 3 + fs * 0.5
  const top = r.y + fs * 2.3
  const bottom = r.y + r.h - legendH - fs * 0.3
  ctx.font = font(fs * 0.62, 700)
  const badgeW = Math.max(...legendKinds(madeUp).map((k) => ctx.measureText(PROVENANCE[k].abbr).width)) + fs * 0.6
  const textX = x + badgeW + fs * 0.45
  const plan = hudPlan(ctx, items, right - textX, Math.max(0, bottom - top), fs)
  let y = top
  for (const row of plan.rows) {
    const item = items[row.index]!
    const firstMid = y + plan.lineH / 2
    // a missing value: its reason, no provenance badge
    if (item.badge) drawBadge(ctx, item.kind, x, firstMid, fs)
    ctx.textBaseline = 'middle'
    ctx.textAlign = 'left'
    ctx.font = font(plan.fontPx, 400)
    ctx.fillStyle = PALETTE.textMuted
    row.labelLines.forEach((line, i) => ctx.fillText(line, textX, firstMid + i * plan.lineH))
    ctx.font = font(plan.fontPx * 1.06, 700)
    ctx.fillStyle = PALETTE.text
    ctx.textAlign = 'right'
    const v0 = row.inline ? 0 : row.labelLines.length
    row.valueLines.forEach((line, i) => ctx.fillText(line, right, firstMid + (v0 + i) * plan.lineH))
    ctx.textAlign = 'left'
    y += row.lines * plan.lineH + plan.rowGap
  }
  if (plan.moreLines.length > 0) {
    ctx.font = font(plan.fontPx, 400)
    ctx.fillStyle = PALETTE.textMuted
    ctx.textBaseline = 'middle'
    plan.moreLines.forEach((line, i) => ctx.fillText(line, x, y + plan.lineH * (i + 0.5)))
  }
  if (items.length === 0) {
    ctx.font = font(fs * 0.8, 400)
    ctx.fillStyle = PALETTE.textMuted
    ctx.textBaseline = 'middle'
    ctx.fillText('No readouts yet', x, top + fs * 0.8)
  }
  const ly = legendH > fs * 2 ? r.y + r.h - legendH + fs * 0.4 : r.y + r.h - legendH / 2 - fs * 0.2
  drawLegend(ctx, x, ly, right - x, fs, madeUp)
}

/** The collapsed HUD on a narrow canvas: just the provenance legend in a strip. */
export function drawLegendStrip(ctx: Ctx, r: Rect, fs: number, madeUp = false): void {
  if (r.w <= 0 || r.h <= 0) return
  drawLegend(ctx, r.x + fs * 0.2, r.y + r.h / 2, r.w - fs * 0.4, fs, madeUp)
}

export function drawCaptions(ctx: Ctx, stage: Rect, fs: number, script: FlushScript, t: number): void {
  const active = script.events.filter((e) => e.kind === 'caption' && t >= e.t0 && t < e.t1)
  let y = stage.y + stage.h - fs * 0.6
  for (const ev of active.reverse()) {
    if (ev.kind !== 'caption') continue
    ctx.font = font(fs * 0.95, 600)
    const lines = wrapText(ctx, String(ev.text ?? ''), Math.max(fs * 4, stage.w - fs * 2.6))
    if (lines.length === 0) continue
    const lineH = fs * 1.2
    const w = Math.max(...lines.map((l) => ctx.measureText(l).width)) + fs * 1.4
    const h = fs * 0.6 + lines.length * lineH
    const x = stage.x + (stage.w - w) / 2
    y -= h
    roundRect(ctx, x, y, w, h, Math.min(h / 2, fs * 0.9))
    ctx.globalAlpha = 0.88
    ctx.fillStyle = PALETTE.caption
    ctx.fill()
    ctx.globalAlpha = 1
    ctx.fillStyle = PALETTE.captionText
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    lines.forEach((line, i) => ctx.fillText(line, x + w / 2, y + fs * 0.3 + lineH * (i + 0.5)))
    ctx.textAlign = 'left'
    y -= fs * 0.4
  }
}

export function footerLines(ctx: Ctx, script: FlushScript, width: number, fs: number): string[] {
  ctx.font = font(fs * 0.78, 400)
  const text = burnedDisclaimer(script)
  return wrapText(ctx, text, Math.max(10, width))
}

export function drawFooter(ctx: Ctx, r: Rect, fs: number, lines: string[], demo: boolean): void {
  if (r.h <= 0) return
  ctx.fillStyle = PALETTE.footer
  ctx.fillRect(r.x, r.y, r.w, r.h)
  ctx.fillStyle = PALETTE.cardEdge
  ctx.fillRect(r.x, r.y, r.w, 1)
  ctx.font = font(fs * 0.78, 400)
  ctx.fillStyle = PALETTE.text
  ctx.textAlign = 'left'
  ctx.textBaseline = 'top'
  const x = r.x + fs * 0.8
  lines.forEach((line, i) => ctx.fillText(line, x, r.y + fs * 0.55 + i * fs * 1.25))
  if (demo) {
    ctx.font = font(fs * 0.78, 800)
    ctx.textAlign = 'right'
    ctx.fillStyle = PALETTE.watermark
    ctx.fillText('DEMO DATA', r.x + r.w - fs * 0.8, r.y + fs * 0.55)
    ctx.textAlign = 'left'
  }
}

export function drawWatermark(ctx: Ctx, stage: Rect, fs: number): void {
  const size = Math.max(fs * 2, Math.min(stage.w, stage.h) * 0.26)
  ctx.save()
  ctx.translate(stage.x + stage.w / 2, stage.y + stage.h / 2)
  ctx.rotate(-Math.PI / 9)
  ctx.globalAlpha = 0.13
  ctx.fillStyle = PALETTE.watermark
  ctx.font = font(size, 900)
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillText('DEMO', 0, 0)
  ctx.restore()
  ctx.globalAlpha = 1
}
