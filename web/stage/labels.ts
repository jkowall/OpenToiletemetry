import { LOOSE_STOOL_REASON } from '../../src/script/index.ts'
import { M } from '../../src/contracts/metric-ids.ts'
import type { FlushScript } from '../../src/contracts/script.ts'
import { stagePieceReadouts } from './piece-readouts.ts'
import { exportScript } from '../lib/export-script.ts'
import { activeCaptions } from '../lib/narrative.ts'
import { replayHud, intervalNote } from '../lib/hud.ts'
import { KIND_LETTER } from '#source/ui-core/lib/format.ts'
import { displayKind, inputsAreMadeUp } from '../../src/skins/shared/scene-info.ts'
import { glue, hudPriority, planReadouts, wrapWords } from '../../src/skins/shared/text-fit.ts'

import { demoPlate, line, monoFont, muted, paper, provenanceInk, text } from './export-style.ts'

const exportPriority = new Map<string, number>([
  [M.stoolBristol, 6], [M.urineVolume, 5], [M.sessionDuration, 4],
  [M.stoolActiveEvacuationTime, 3], [M.urineFlowTime, 3], [M.urineFlowAvg, 3],
])

const looseDimensions = 'Length and extrusion speed: not modeled for Bristol 6 to 7'
const badgeMarker = '\uE010'
const sans = 'system-ui, sans-serif'
const font = (px: number, bold = false) => `${bold ? 600 : 400} ${px}px ${sans}`

/** Label layout is constant between HUD/caption boundaries. Reuse it while encoding
 * a clip, but draw each word onto the actual export canvas at its output resolution. */
export function createLabels(renderer: '2d' | '3d' = '2d') {
  let previousScript: FlushScript | undefined
  let safeScript: FlushScript
  let previousWidth = 0, previousHeight = 0, previousHud = false, previousDpr = 0
  let interval = -1
  let bounds: number[] = []
  let rows: ReturnType<typeof replayHud> = []
  let sceneW = 0, sceneH = 0
  let fs = 0
  let footer: string[] = []
  let activeWords: ReturnType<typeof activeCaptions> | undefined
  let captions: { text: string; line: number; badge?: { text: string; x: number; width: number; color: string } }[] = []
  let captionInset = 0
  let readouts: { text: string; x: number; y: number; font: string; color: string; plate?: { width: number; height: number } }[] = []
  let dividers: number[] = []

  function prepare(ctx: CanvasRenderingContext2D, width: number, height: number, script: FlushScript, t: number, hud: boolean, dpr = 1) {
    const changedScript = previousScript !== script
    if (changedScript) {
      safeScript = exportScript(renderer === '3d' ? stagePieceReadouts(script).script : script)
      rows = replayHud(safeScript)
      const limits = new Set<number>()
      for (const h of rows) {
        if (h.t0 !== undefined) limits.add(h.t0)
        if (h.t1 !== undefined) limits.add(h.t1)
      }
      bounds = [...limits].sort((a, b) => a - b)
      previousScript = script
    }
    script = safeScript
    let active = 0
    while (active < bounds.length && t > bounds[active]!) active++
    // HUD ends are inclusive; caption ends are exclusive. An exact boundary has
    // its own cache entry, independent of seek direction and floating-point time.
    active = 2 * active + Number(t === bounds[active])
    const words = activeCaptions(script, t)
    if (!changedScript && active === interval && words === activeWords && width === previousWidth && height === previousHeight && hud === previousHud && dpr === previousDpr) return
    activeWords = words
    previousDpr = dpr; previousWidth = width; previousHeight = height; previousHud = hud; interval = active
    fs = Math.max(10, Math.min(20, height / 36))
    const pad = fs * .9
    const measure = (s: string, px: number) => { ctx.font = font(px); return ctx.measureText(s).width }
    const measureBold = (s: string, px: number) => { ctx.font = monoFont(px, 600); return ctx.measureText(s).width }
    footer = wrapWords(script.disclaimer, width - 2 * pad, fs, measure)
    const align = (v: number) => Math.round(v * dpr) / dpr
    sceneH = align(Math.max(1, height - (footer.length * 1.37 + 1.4) * fs))
    const isLooseLength = (h: typeof rows[number]) => h.kind === 'unavailable' && h.value === LOOSE_STOOL_REASON &&
      (h.id === M.stoolLength || h.id === M.stoolExtrusionSpeed)
    const hasBoth = (list: typeof rows) => list.some(h => isLooseLength(h) && h.id === M.stoolLength) &&
      list.some(h => isLooseLength(h) && h.id === M.stoolExtrusionSpeed)
    // Use the same rail across caption changes so the camera stays still
    // in an encoded clip. Only a permanently dense HUD needs extra width.
    let contentWidth = measure('Session readouts', fs)
    const madeUp = inputsAreMadeUp(script)
    for (const row of rows) {
      const kind = row.kind === 'unavailable' ? row.kind : displayKind(row.kind, madeUp)
      const badge = kind === 'unavailable' ? '' : kind === 'input' ? 'I  Made-up input' : KIND_LETTER[kind] + '  ' + kind
      const value = [row.value, row.unit, intervalNote(row)].filter(Boolean).join(' ')
      contentWidth = Math.max(contentWidth, measure(row.label, fs),
        measureBold(value, fs) + (badge ? measureBold(badge, fs * .86) + fs * 1.3 : 0))
    }
    const alwaysDense = rows.filter(row => (row.t0 ?? 0) <= 0 && (row.t1 ?? script.durationS) >= script.durationS).length > 4
    const compact = width < 1200 && alwaysDense
    const maxPanel = width * (compact ? .34 : .22)
    const reasonWidth = hasBoth(rows) ? measure(looseDimensions, 10) + 2 * pad + 1 : 0
    const panel = Math.min(contentWidth + 2 * pad + 1, maxPanel)
    sceneW = hud && rows.length ? align(Math.max(1, width - Math.max(panel, alwaysDense ? reasonWidth : 0))) : width
    captions = []
    let captionLines = 0
    for (const c of words) {
      const lines = wrapWords(c.text, sceneW - 2 * pad, fs, measure)
      for (const text of lines) captions.push({ text, line: captionLines++ })
      if (!c.kind) continue
      const badge = c.kind === 'input' ? 'I  Made-up input' : KIND_LETTER[c.kind] + '  ' + c.kind
      const badgeWidth = measureBold(badge, fs * .86) + fs
      let last = captions.at(-1)
      let x = last ? pad + measure(last.text, fs) + fs * .7 : pad
      if (!last || x + badgeWidth > sceneW - pad) {
        captions.push({ text: '', line: captionLines++ })
        last = captions.at(-1)!
        x = pad
      }
      last.badge = { text: badge, x, width: badgeWidth, color: provenanceInk[c.kind] }
    }
    captionInset = captionLines ? fs * (captionLines * 1.45 + .85) : 0
    readouts = []
    dividers = []
    if (!hud) return
    const x = sceneW + pad
    const right = width - pad
    const items = rows.filter(h => (h.t0 === undefined || h.t0 <= t) && (h.t1 === undefined || h.t1 >= t))
    const panelWidth = Math.max(1, right - x)
    const reasonLabels = new Set<string>()
    const paired = hasBoth(items)
    const entries = items.filter(h => !(paired && isLooseLength(h))).map(h => {
      const kind = h.kind === 'unavailable' ? h.kind : displayKind(h.kind, madeUp)
      const note = intervalNote(h)
      const reason = kind === 'unavailable' && h.value.split(/\s+/).length > 3
      if (reason) reasonLabels.add(h.label)
      const value = reason ? h.value.replace(/\b6 to 7\b/g, glue('6 to 7')) : glue([h.value, h.unit].filter(Boolean).join(' '))
      const priority = exportPriority.get(h.id) ?? (kind === 'unavailable' ? 0 : hudPriority(h) + 1)
      const badge = kind === 'unavailable' ? '' : kind === 'input' ? 'I  Made-up input' : KIND_LETTER[kind] + '  ' + kind
      const detail = note ? `${value} (${note})` : value
      return { kind, label: h.label, value: detail + (badge ? ' ' + badgeMarker + glue(badge) : ''), reason, priority }
    }).sort((a, b) => b.priority - a.priority)
    const badgeWidth = (s: string, px: number) => measureBold(s, px * .86) + px * .8
    const valueWidth = (s: string, px: number) => {
      const [value, badge] = s.split(badgeMarker)
      return measureBold(value?.trimEnd() ?? '', px) + (badge ? (value?.trim() ? px * .5 : 0) + badgeWidth(badge, px) : 0)
    }
    let y = fs * 2.2
    if (paired) {
      let px = fs
      while (px > 10 && measure(looseDimensions, px) > panelWidth) px = Math.max(10, px - .5)
      for (const line of wrapWords(looseDimensions, panelWidth, px, measure)) {
        readouts.push({ text: line, x, y, font: font(px), color: muted })
        y += px * 1.35
      }
      y += fs
    }
    const plan = planReadouts(entries, {
      width: panelWidth, height: Math.max(0, sceneH - y - .65 * fs),
      minFontPx: Math.min(fs, 10), maxFontPx: fs, lineHeight: 1.3, rowGap: 1.15, valueGap: .6,
      // Reserving the label's whole line gives the explanation its own block.
      measureLabel: (s, px) => Math.max(reasonLabels.has(s) ? panelWidth : 0, measure(s, px)),
      measureValue: valueWidth, moreText: n => `+${n} additional readouts`,
    })
    for (const row of plan.rows) {
      const h = entries[row.index]!
      if (readouts.length) dividers.push(align(y - .50 * plan.rowGap))
      for (let i = 0; i < row.labelLines.length; i++) readouts.push({
        text: row.labelLines[i]!, x, y: y + i * plan.lineH, font: font(plan.fontPx), color: '#bdcdca',
      })
      const offset = row.inline ? 0 : row.labelLines.length
      for (let i = 0; i < row.valueLines.length; i++) {
        const s = row.valueLines[i]!, [raw, badge] = s.split(badgeMarker)
        const value = raw!.trimEnd(), top = y + (offset + i) * plan.lineH
        if (value) readouts.push({
          text: h.reason ? value.replace(/\b6 to 7\b/g, '6\u00a0to\u00a07') : value,
          x: h.reason ? x : right - valueWidth(s, plan.fontPx),
          y: top, font: monoFont(plan.fontPx, 600), color: h.kind === 'unavailable' ? muted : text,
        })
        if (badge && h.kind !== 'unavailable') readouts.push({
          text: badge, x: right - badgeWidth(badge, plan.fontPx), y: top,
          font: monoFont(plan.fontPx * .86, 600), color: provenanceInk[h.kind],
          plate: { width: badgeWidth(badge, plan.fontPx), height: plan.lineH },
        })
      }
      y += row.lines * plan.lineH + plan.rowGap
    }
    for (const s of plan.moreLines) {
      readouts.push({ text: s, x, y, font: font(plan.fontPx), color: '#bdcdca' })
      y += plan.lineH
    }
  }
  function paint(ctx: CanvasRenderingContext2D, width: number, height: number, demo: boolean, drawCaptions = true) {
    const pad = fs * .9
    ctx.textBaseline = 'top'
    ctx.textAlign = 'left'
    if (sceneW < width) {
      ctx.fillStyle = paper; ctx.fillRect(sceneW, 0, width - sceneW, sceneH)
      ctx.fillStyle = line; ctx.fillRect(sceneW, 0, 1, sceneH)
      for (const y of dividers) ctx.fillRect(sceneW + pad, y, width - sceneW - 2 * pad, 1)
      ctx.fillStyle = text; ctx.font = font(fs, true)
      ctx.fillText('Session readouts', sceneW + pad, fs * .55)
      for (const r of readouts) {
        if (r.plate) {
          ctx.fillStyle = '#293238'
          ctx.fillRect(r.x, r.y - .06 * r.plate.height, r.plate.width, r.plate.height)
        }
        ctx.fillStyle = r.color; ctx.font = r.font
        ctx.fillText(r.text, r.x + (r.plate?.height ?? 0) * .30, r.y + (r.plate?.height ?? 0) * .05)
      }
    }
    if (demo) demoPlate(ctx, pad, pad, fs * .92)
    if (drawCaptions && captions.length) {
      const y = sceneH - captionInset
      ctx.fillStyle = 'rgba(13,22,24,.88)'; ctx.fillRect(0, y, sceneW, sceneH - y)
      for (const c of captions) {
        const top = y + fs * (.42 + 1.45 * c.line)
        ctx.font = font(fs); ctx.fillStyle = text
        if (c.text) ctx.fillText(c.text, pad, top)
        if (c.badge) {
          ctx.fillStyle = '#293238'
          ctx.fillRect(c.badge.x, top - .11 * fs, c.badge.width, fs * 1.3)
          ctx.fillStyle = c.badge.color; ctx.font = monoFont(fs * .86, 600)
          ctx.fillText(c.badge.text, c.badge.x + fs * .5, top + fs * .04)
        }
      }
    }
    ctx.fillStyle = '#10191c'; ctx.fillRect(0, sceneH, width, height - sceneH)
    ctx.fillStyle = line; ctx.fillRect(0, sceneH, width, 1)
    ctx.fillStyle = '#e6efeb'; ctx.font = font(fs)
    for (let i = 0; i < footer.length; i++) ctx.fillText(footer[i]!, pad, sceneH + fs * (.66 + 1.37 * i))
  }
  return { prepare, paint, get width() { return sceneW }, get height() { return sceneH }, get captionInset() { return captionInset } }
}
