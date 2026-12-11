/**
 * Information column: readouts (HUD) with provenance tags, general notes, the title
 * block, plus the burned-in disclaimer footer and DEMO DATA stamp.
 */
import { realTimeAt } from '../../../contracts/emission.ts'
import type { FlushScript, HudItem } from '../../../contracts/script.ts'
import { formatClock, isTimeCompressed, provenanceKey, provenanceTag } from '../format.ts'
import { PALETTE, PROVENANCE_COLOUR } from '../palette.ts'
import { setFont } from '../primitives.ts'
import { REAL_CLOCK_NOT_MEASURED, displayKind, inputsAreMadeUp, realClockMeasured, withBadge } from '../../shared/scene-info.ts'
import { fitFontSize, glue, hudPriority, planReadouts, wrapWords, type MeasureFn, type ReadoutPlan } from '../../shared/text-fit.ts'
import type { Rect } from '../viewport.ts'

export const DEMO_STAMP_TEXT = 'DEMO DATA'

function panelBox(ctx: CanvasRenderingContext2D, r: Rect, u: number, title: string): number {
  ctx.fillStyle = 'rgba(8, 28, 58, 0.72)'
  ctx.fillRect(r.x, r.y, r.w, r.h)
  ctx.strokeStyle = PALETTE.ink
  ctx.lineWidth = Math.max(0.8, u * 0.09)
  ctx.strokeRect(r.x, r.y, r.w, r.h)
  const headH = u * 1.7
  setFont(ctx, fitFontSize(title, r.w - u, u * 0.8, Math.min(u * 0.8, 6), monoMeasure(ctx, 700)), 700)
  ctx.fillStyle = PALETTE.cyan
  ctx.textAlign = 'left'
  ctx.textBaseline = 'middle'
  ctx.fillText(title, r.x + u * 0.5, r.y + headH / 2)
  ctx.beginPath()
  ctx.moveTo(r.x, r.y + headH)
  ctx.lineTo(r.x + r.w, r.y + headH)
  ctx.lineWidth = Math.max(0.6, u * 0.05)
  ctx.stroke()
  return r.y + headH
}

/** Unit text for display: dimensionless ('1') and UCUM annotations ('{count}') are omitted. */
export function displayUnit(unit: unknown): string {
  if (typeof unit !== 'string') return ''
  const s = unit.trim()
  return s === '1' || s.startsWith('{') ? '' : s
}

/** A measure function for the mono stack at a weight. */
export function monoMeasure(ctx: CanvasRenderingContext2D, weight: 400 | 500 | 700): MeasureFn {
  return (text, px) => {
    setFont(ctx, px, weight)
    return ctx.measureText(text).width
  }
}

/** Smallest readout text, CSS px. Below this rows are left out instead. */
export const HUD_MIN_FONT_PX = 8

/** Value text of a readout: value plus displayable unit. */
export function hudValueText(item: HudItem): string {
  const unit = displayUnit(item.unit)
  return `${String(item.value ?? '')}${unit ? ` ${unit}` : ''}`
}

/** Readout rows for a panel. Exported for tests. */
export function hudPlan(ctx: CanvasRenderingContext2D, items: readonly HudItem[], width: number, height: number, u: number): ReadoutPlan {
  const maxF = Math.max(u * 0.82, HUD_MIN_FONT_PX + 0.5)
  return planReadouts(
    items.map((item) => ({ label: String(item.label ?? '').toUpperCase(), value: glue(hudValueText(item)), priority: hudPriority(item) })),
    {
      width,
      height,
      maxFontPx: maxF,
      minFontPx: Math.min(maxF, HUD_MIN_FONT_PX),
      lineHeight: 1.3,
      rowGap: 0.45,
      valueGap: 1,
      measureLabel: monoMeasure(ctx, 500),
      measureValue: monoMeasure(ctx, 500),
      moreText: (n) => `+${n} MORE IN THE LIST BELOW`,
    },
  )
}

/** Readouts: one row per active item, '[M] LABEL ....... VALUE UNIT'; long rows wrap, never truncate. */
export function drawHud(ctx: CanvasRenderingContext2D, r: Rect, itemsIn: readonly HudItem[], u: number, madeUp = false): void {
  if (r.w < u * 4 || r.h < u * 3) return
  const items = itemsIn.map((h) => withBadge(h, displayKind(h.kind, madeUp, h.value)))
  ctx.save()
  const top = panelBox(ctx, r, u, 'READOUTS')
  const pad = u * 0.5
  const bodyTop = top + pad * 0.6
  const plan0 = hudPlan(ctx, items, r.w - 2 * pad - u * 2.2, r.y + r.h - bodyTop - pad * 0.5, u)
  setFont(ctx, plan0.fontPx, 500)
  const tagW = ctx.measureText('[~] ').width
  // re-plan with the exact tag column at the chosen size
  const plan = hudPlan(ctx, items, r.w - 2 * pad - tagW, r.y + r.h - bodyTop - pad * 0.5, u)
  setFont(ctx, plan.fontPx, 500)
  ctx.textBaseline = 'middle'
  const labelX = r.x + pad + ctx.measureText('[~] ').width
  const right = r.x + r.w - pad
  let y = bodyTop
  for (const row of plan.rows) {
    const item = items[row.index]!
    const y0 = y + plan.lineH / 2
    setFont(ctx, plan.fontPx, 500)
    ctx.fillStyle = PROVENANCE_COLOUR[provenanceKey(item.kind)]
    ctx.textAlign = 'left'
    // a missing value: its reason, no provenance tag
    if (item.badge) ctx.fillText(provenanceTag(item.kind), r.x + pad, y0)
    ctx.fillStyle = PALETTE.dim
    row.labelLines.forEach((line, i) => ctx.fillText(line, labelX, y0 + i * plan.lineH))
    ctx.textAlign = 'right'
    ctx.fillStyle = PALETTE.ink
    const v0 = row.inline ? 0 : row.labelLines.length
    row.valueLines.forEach((line, i) => ctx.fillText(line, right, y0 + (v0 + i) * plan.lineH))
    if (row.inline && row.labelLines.length === 1 && row.valueLines.length === 1) {
      const leaderStart = labelX + ctx.measureText(row.labelLines[0]!).width + u * 0.4
      const leaderEnd = right - ctx.measureText(row.valueLines[0]!).width - u * 0.4
      if (leaderEnd - leaderStart > u) {
        ctx.save()
        ctx.strokeStyle = PALETTE.dim
        ctx.globalAlpha = 0.5
        ctx.lineWidth = Math.max(0.5, u * 0.05)
        ctx.setLineDash([u * 0.1, u * 0.3])
        ctx.beginPath()
        ctx.moveTo(leaderStart, y0 + plan.fontPx * 0.3)
        ctx.lineTo(leaderEnd, y0 + plan.fontPx * 0.3)
        ctx.stroke()
        ctx.restore()
      }
    }
    y += row.lines * plan.lineH + plan.rowGap
  }
  ctx.textAlign = 'left'
  ctx.fillStyle = PALETTE.dim
  plan.moreLines.forEach((line, i) => ctx.fillText(line, r.x + pad, y + plan.lineH * (i + 0.5)))
  if (items.length === 0 && r.y + r.h - bodyTop > plan.lineH) {
    setFont(ctx, plan.fontPx, 500)
    ctx.fillText('NO ACTIVE READOUTS', r.x + pad, bodyTop + plan.lineH * 0.5)
  }
  ctx.restore()
}

export const GENERAL_NOTES = [
  '1. SIDE SECTION. DIMENSIONS IN CM.',
  '2. [M] MEASURED [D] DERIVED [~] MODELED.',
  '3. MOTION IS A MODELED RECONSTRUCTION.',
] as const

/** Notes for a replay of made-up playground inputs: nothing is called measured. */
export const GENERAL_NOTES_MADE_UP = [
  '1. SIDE SECTION. DIMENSIONS IN CM.',
  '2. [I] MADE-UP INPUT [D] DERIVED [~] MODELED.',
  '3. MOTION IS A MODELED RECONSTRUCTION.',
] as const

export function drawNotes(ctx: CanvasRenderingContext2D, r: Rect, u: number, madeUp = false): void {
  const notes: readonly string[] = madeUp ? GENERAL_NOTES_MADE_UP : GENERAL_NOTES
  if (r.w < u * 4 || r.h < u * 3) return
  ctx.save()
  const top = panelBox(ctx, r, u, 'GENERAL NOTES')
  const measure = monoMeasure(ctx, 400)
  const longest = notes.reduce((a, l) => (l.length > a.length ? l : a), '')
  const px = fitFontSize(longest, r.w - u, u * 0.7, Math.min(u * 0.7, 6), measure)
  const lines = notes.flatMap((line) => wrapWords(line, r.w - u, px, measure))
  setFont(ctx, px, 400)
  ctx.fillStyle = PALETTE.dim
  ctx.textAlign = 'left'
  ctx.textBaseline = 'middle'
  const lineH = Math.min(u * 1.3, (r.y + r.h - top) / (lines.length + 0.4))
  lines.forEach((line, i) => ctx.fillText(line, r.x + u * 0.5, top + lineH * (i + 0.7)))
  ctx.restore()
}

export interface TitleBlockRow {
  label: string
  value: string
  /** draw the value in the highlight colour */
  emphasis?: boolean
}

/**
 * What the replay shows, as a neutral title-block entry. Never a session id, a date or a
 * time of day: exported frames get shared.
 */
export function contentLabel(script: FlushScript): string {
  const events = Array.isArray(script.events) ? script.events : []
  const urine = events.some((e) => e?.kind === 'urine')
  const stool = events.some((e) => e?.kind === 'stool')
  return urine && stool ? 'URINE + STOOL' : urine ? 'URINE' : stool ? 'STOOL' : 'REPLAY'
}

/** Rows of the title block at sim time t. Pure, so tests can check the content directly. */
export function titleBlockRows(script: FlushScript, t: number): TitleBlockRow[] {
  const measured = realClockMeasured(script)
  const real = realTimeAt(script, t)
  const compressed = measured && isTimeCompressed(t, real)
  const posture = typeof script.posture === 'string' ? script.posture.toUpperCase() : 'UNKNOWN'
  return [
    { label: 'CONTENT', value: contentLabel(script) },
    { label: 'POSTURE', value: posture },
    { label: 'SIM T', value: formatClock(t) },
    { label: 'REAL T', value: measured ? formatClock(real) : REAL_CLOCK_NOT_MEASURED.toUpperCase() },
    measured
      ? { label: 'TIMEBASE', value: compressed ? 'TIME COMPRESSED' : 'REAL TIME', emphasis: compressed }
      : { label: 'TIMEBASE', value: 'SESSION LENGTH UNKNOWN', emphasis: true },
    { label: 'DATA', value: inputsAreMadeUp(script) ? 'MADE-UP' : script.demo ? 'DEMO' : 'SYNCED' },
  ]
}

export function drawTitleBlock(ctx: CanvasRenderingContext2D, r: Rect, script: FlushScript, t: number, u: number): void {
  if (r.w < u * 4 || r.h < u * 3) return
  ctx.save()
  ctx.fillStyle = 'rgba(8, 28, 58, 0.85)'
  ctx.fillRect(r.x, r.y, r.w, r.h)
  ctx.strokeStyle = PALETTE.ink
  ctx.lineWidth = Math.max(1.2, u * 0.16)
  ctx.strokeRect(r.x, r.y, r.w, r.h)

  const headH = Math.min(u * 2.9, r.h * 0.3)
  const pad = u * 0.5
  ctx.textAlign = 'left'
  ctx.textBaseline = 'alphabetic'
  const bold = monoMeasure(ctx, 700)
  const mid = monoMeasure(ctx, 500)
  setFont(ctx, fitFontSize('OPENTOILETEMETRY', r.w - 2 * pad, u * 1.05, Math.min(u * 1.05, 6), bold), 700)
  ctx.fillStyle = PALETTE.ink
  ctx.fillText('OPENTOILETEMETRY', r.x + pad, r.y + headH * 0.5)
  setFont(ctx, fitFontSize('REPLAY / SIDE SECTION', r.w - 2 * pad, u * 0.62, Math.min(u * 0.62, 5), mid), 500)
  ctx.fillStyle = PALETTE.cyan
  ctx.fillText('REPLAY / SIDE SECTION', r.x + pad, r.y + headH * 0.85)

  const rows = titleBlockRows(script, t)
  const rowH = Math.max(u * 1.1, Math.min(u * 1.6, (r.h - headH) / rows.length))
  const divX = r.x + Math.min(r.w * 0.36, u * 7.5)
  ctx.lineWidth = Math.max(0.6, u * 0.06)
  ctx.beginPath()
  ctx.moveTo(r.x, r.y + headH)
  ctx.lineTo(r.x + r.w, r.y + headH)
  ctx.stroke()
  ctx.textBaseline = 'middle'
  rows.forEach((row, i) => {
    const y0 = r.y + headH + rowH * i
    if (y0 + rowH > r.y + r.h + 0.5) return
    if (i > 0) {
      ctx.beginPath()
      ctx.moveTo(r.x, y0)
      ctx.lineTo(r.x + r.w, y0)
      ctx.globalAlpha = 0.5
      ctx.stroke()
      ctx.globalAlpha = 1
    }
    ctx.beginPath()
    ctx.moveTo(divX, y0)
    ctx.lineTo(divX, y0 + rowH)
    ctx.stroke()
    setFont(ctx, fitFontSize(row.label, divX - r.x - pad, u * 0.62, Math.min(u * 0.62, 5), mid), 500)
    ctx.fillStyle = PALETTE.dim
    ctx.fillText(row.label, r.x + pad, y0 + rowH / 2)
    setFont(ctx, fitFontSize(row.value, r.x + r.w - divX - 2 * pad, u * 0.85, Math.min(u * 0.85, 5), bold), 700)
    ctx.fillStyle = row.emphasis ? PALETTE.amber : PALETTE.ink
    ctx.fillText(row.value, divX + pad, y0 + rowH / 2)
  })
  ctx.restore()
}

/**
 * Collapsed information column for narrow canvases: the sim and real clocks with the
 * timebase, and (with the HUD on) the provenance legend. Readout values are listed by
 * the page under the canvas. Text shrinks to fit, then wraps; it is never truncated.
 */
export function drawStrip(ctx: CanvasRenderingContext2D, r: Rect, script: FlushScript, t: number, u: number, legend: boolean): void {
  if (r.w < u * 2 || r.h < u) return
  const measured = realClockMeasured(script)
  const real = realTimeAt(script, t)
  const compressed = measured && isTimeCompressed(t, real)
  const realText = measured ? formatClock(real) : REAL_CLOCK_NOT_MEASURED.toUpperCase()
  const clock = `SIM ${formatClock(t)}  REAL ${realText}${compressed ? '  TIME COMPRESSED' : ''}`
  const legendText = inputsAreMadeUp(script) ? '[I] MADE-UP INPUT  [D] DERIVED  [~] MODELED' : '[M] MEASURED  [D] DERIVED  [~] MODELED'
  const measure = monoMeasure(ctx, 700)
  const maxW = r.w - u
  ctx.save()
  ctx.fillStyle = 'rgba(8, 28, 58, 0.85)'
  ctx.fillRect(r.x, r.y, r.w, r.h)
  ctx.strokeStyle = PALETTE.ink
  ctx.lineWidth = Math.max(0.8, u * 0.09)
  ctx.strokeRect(r.x, r.y, r.w, r.h)
  ctx.textAlign = 'left'
  ctx.textBaseline = 'middle'
  const lines: { text: string; color: string }[] = []
  const px = fitFontSize(legend ? (clock.length > legendText.length ? clock : legendText) : clock, maxW, u * 0.85, Math.min(u * 0.85, 7), measure)
  for (const l of wrapWords(clock, maxW, px, measure)) lines.push({ text: l, color: compressed ? PALETTE.amber : PALETTE.ink })
  if (legend) for (const l of wrapWords(legendText, maxW, px, measure)) lines.push({ text: l, color: PALETTE.dim })
  const lineH = Math.min(u * 1.35, (r.h - u * 0.3) / Math.max(1, lines.length))
  setFont(ctx, px, 700)
  lines.forEach((l, i) => {
    ctx.fillStyle = l.color
    ctx.fillText(l.text, r.x + u * 0.5, r.y + u * 0.15 + lineH * (i + 0.5))
  })
  ctx.restore()
}

/** Disclaimer lines in the footer strip, with a rule above. */
export function drawDisclaimer(ctx: CanvasRenderingContext2D, r: Rect, lines: readonly string[], u: number, fontPx: number): void {
  if (lines.length === 0 || r.h <= 0) return
  ctx.save()
  ctx.strokeStyle = PALETTE.ink
  ctx.globalAlpha = 0.6
  ctx.lineWidth = Math.max(0.6, u * 0.06)
  ctx.beginPath()
  ctx.moveTo(r.x, r.y)
  ctx.lineTo(r.x + r.w, r.y)
  ctx.stroke()
  ctx.globalAlpha = 1
  setFont(ctx, fontPx, 400)
  ctx.fillStyle = PALETTE.dim
  ctx.textAlign = 'left'
  ctx.textBaseline = 'middle'
  const lineH = fontPx * 1.35
  lines.forEach((line, i) => ctx.fillText(line, r.x + u * 0.5, r.y + u * 0.35 + lineH * (i + 0.5)))
  ctx.restore()
}

/** Rubber-stamp watermark across the drawing. */
export function drawDemoStamp(ctx: CanvasRenderingContext2D, area: Rect, u: number): void {
  if (area.w <= 0 || area.h <= 0) return
  const size = Math.max(u, Math.min(area.w / 11, area.h / 7))
  ctx.save()
  ctx.translate(area.x + area.w / 2, area.y + area.h / 2)
  ctx.rotate(-0.2)
  setFont(ctx, size, 700)
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  const w = ctx.measureText(DEMO_STAMP_TEXT).width + size * 0.8
  const h = size * 1.9
  ctx.globalAlpha = 0.5
  ctx.strokeStyle = PALETTE.stamp
  ctx.fillStyle = PALETTE.stamp
  ctx.lineWidth = Math.max(1.5, size * 0.07)
  ctx.strokeRect(-w / 2, -h / 2, w, h)
  ctx.lineWidth = Math.max(0.8, size * 0.025)
  const inset = size * 0.14
  ctx.strokeRect(-w / 2 + inset, -h / 2 + inset, w - 2 * inset, h - 2 * inset)
  ctx.fillText(DEMO_STAMP_TEXT, 0, -size * 0.12)
  setFont(ctx, size * 0.24, 700)
  ctx.fillText('SYNTHETIC SESSION', 0, size * 0.58)
  ctx.restore()
}
