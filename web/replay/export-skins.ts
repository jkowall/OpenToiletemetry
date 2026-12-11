import type { FlushScript } from '../../src/contracts/script.ts'
import type { Skin } from '../../src/contracts/sim.ts'
import { SHARE_CARD_HEIGHT, SHARE_CARD_WIDTH, selectHeadlines } from '../../src/export/sharecard.ts'
import { displayKind, inputsAreMadeUp } from '../../src/skins/shared/scene-info.ts'
import { wrapWords } from '../../src/skins/shared/text-fit.ts'
import { exportScript } from '../lib/export-script.ts'
import { liveScript } from '../lib/live-skin.ts'
import { replayHud } from '../lib/hud.ts'
import { stagePieceReadouts } from '../stage/piece-readouts.ts'
import { createLabels } from '../stage/labels.ts'
import { demoPlate, line, monoFont, muted, paper, provenanceInk, text } from '../stage/export-style.ts'

export function fallbackExportSkin(cutaway: Skin): Skin {
  const labels = createLabels()
  const frame = { width: 0, height: 0, dpr: 1 }
  const sceneOptions = { hud: false, burnLabels: false }
  let previousScript: FlushScript | undefined
  let sanitized: FlushScript
  return { ...cutaway, draw(ctx, view, snap, geometry, script, options) {
    if (!options.burnLabels) return cutaway.draw(ctx, view, snap, geometry, liveScript(script), options)
    if (previousScript !== script) {
      sanitized = exportScript(script)
      previousScript = script
    }
    ctx.save()
    try {
      const { width, height, dpr } = view
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      labels.prepare(ctx, width, height, sanitized, snap.t, options.hud, dpr)
      frame.width = labels.width
      frame.height = labels.height
      frame.dpr = dpr
      cutaway.draw(ctx, frame, snap, geometry, liveScript(sanitized), sceneOptions)
      labels.paint(ctx, width, height, sanitized.demo)
    } finally { ctx.restore() }
  } }
}

export function cardCanvas(): HTMLCanvasElement {
  const canvas = document.createElement('canvas')
  canvas.width = SHARE_CARD_WIDTH
  canvas.height = SHARE_CARD_HEIGHT
  return canvas
}

/** Compose at the card's native resolution inside renderFrame, with one scene and one set of labels. */
export function shareCardSkin(stage: Skin): Skin {
  return { id: 'share-card', name: 'Share card', draw(ctx, view, snap, geometry, script) {
    const { width, height, dpr } = view
    const pad = 20
    script = exportScript(stage.id === 'stage3d' ? stagePieceReadouts(script).script : script)
    const readouts = replayHud(script).flatMap(h => h.kind === 'unavailable' ? [] : [{ ...h, kind: h.kind }])
    const headlines = selectHeadlines(readouts.filter(h =>
      (h.t0 === undefined || h.t0 <= snap.t) && (h.t1 === undefined || h.t1 >= snap.t)), 3)
    ctx.save()
    try {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      ctx.textAlign = 'left'
      ctx.textBaseline = 'top'
      const columnW = (width - 2 * pad) / Math.max(1, headlines.length)
      const measure = (s: string) => ctx.measureText(s).width
      ctx.font = '16px system-ui, sans-serif'
      const footer = wrapWords(script.disclaimer, width - 2 * pad, 16, measure)
      const footerH = 2 * pad + footer.length * 21
      const rows = headlines.map(h => {
        ctx.font = '16px system-ui, sans-serif'
        const labels = wrapWords(h.label, columnW - pad, 16, measure)
        ctx.font = monoFont(26)
        const values = wrapWords(h.text, columnW - pad, 26, measure)
        const kind = displayKind(h.tag, inputsAreMadeUp(script))
        return { labels, values, kind, height: 19 * labels.length + 34 * values.length + 24 }
      })
      const railH = rows.length ? Math.max(...rows.map(r => r.height)) + pad : 0
      const imageH = Math.max(1, height - railH - footerH)
      ctx.fillStyle = paper
      ctx.fillRect(0, 0, width, height)
      stage.draw(ctx, { width, height: imageH, dpr }, snap, geometry, script, { burnLabels: false, hud: false })
      const brandX = script.demo ? 110 : pad
      if (script.demo) demoPlate(ctx, pad, pad, 17)
      ctx.font = '600 17px system-ui, sans-serif'
      ctx.fillStyle = paper
      ctx.fillRect(brandX, pad, measure('OpenToiletemetry') + 20, 31)
      ctx.fillStyle = text
      ctx.fillText('OpenToiletemetry', brandX + 10, pad + 6)
      rows.forEach((r, i) => {
        const x = pad + i * columnW
        let y = imageH + 12
        ctx.font = '16px system-ui, sans-serif'
        ctx.fillStyle = muted
        for (const label of r.labels) { ctx.fillText(label, x, y); y += 19 }
        ctx.fillStyle = text
        ctx.font = monoFont(26)
        for (const value of r.values) { ctx.fillText(value, x, y); y += 34 }
        ctx.fillStyle = provenanceInk[r.kind]
        ctx.font = monoFont(14)
        ctx.fillText(r.kind === 'input' ? 'Made-up input' : r.kind, x, y)
      })
      const footerY = height - footerH
      ctx.fillStyle = line
      ctx.fillRect(0, footerY, width, 1)
      ctx.font = '16px system-ui, sans-serif'
      ctx.fillStyle = text
      footer.forEach((s, i) => ctx.fillText(s, pad, footerY + pad + i * 21))
    } finally { ctx.restore() }
  } }
}
