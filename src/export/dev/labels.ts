/**
 * Dev page: renders export frames in all three skins at the smallest export width and
 * reports where the burned-in disclaimer landed, so a headless browser can check with real
 * fonts that it is drawn in full, inside the frame, and clear of the DEMO stamp (HON-06,
 * MARK-01). Also renders the share card and reports the footer and disclaimer lines, and
 * exports short MP4 and WebM files for the container-metadata check (export-01).
 * Run with: npx vite src/export/dev --port <port> --strictPort, open /labels.html and call
 * window.runLabelChecks() or window.runContainerExports().
 */
import type { FlushScript } from '../../contracts/script.ts'
import type { Skin } from '../../contracts/sim.ts'
import { skin as blueprint } from '../../skins/blueprint/index.ts'
import { skin as clay } from '../../skins/clay/index.ts'
import { skin as cutaway } from '../../skins/cutaway/index.ts'
import { DISCLAIMER } from '../../script/index.ts'
import { FIXTURE_SCRIPTS, createKinematicSolver, createPlayer } from '../../sim/index.ts'
import { ATTRIBUTION, exportReplay, renderShareCard, shareCardDisclaimer } from '../index.ts'

interface Drawn {
  text: string
  font: string
  x0: number
  x1: number
  y: number
}

/** Records every fillText on a 2D context with its device-space horizontal extent. */
function record(ctx: CanvasRenderingContext2D): Drawn[] {
  const drawn: Drawn[] = []
  const fill = ctx.fillText.bind(ctx)
  ctx.fillText = (text: string, x: number, y: number, maxWidth?: number) => {
    const w = ctx.measureText(text).width
    const align = ctx.textAlign
    const left = align === 'center' ? x - w / 2 : align === 'right' || align === 'end' ? x - w : x
    const m = ctx.getTransform()
    // the label layers draw axis-aligned text; a rotated stamp is reported as is
    drawn.push({ text, font: ctx.font, x0: m.a * left + m.e, x1: m.a * (left + w) + m.e, y: m.d * y + m.f })
    if (maxWidth === undefined) fill(text, x, y)
    else fill(text, x, y, maxWidth)
  }
  return drawn
}

/** The consecutive fillText run that spells `text` (whitespace-normalised), or null. */
function findRun(drawn: Drawn[], text: string): Drawn[] | null {
  const want = text.replace(/\s+/g, ' ').trim()
  for (let i = 0; i < drawn.length; i++) {
    let acc = ''
    for (let j = i; j < drawn.length; j++) {
      acc = (acc ? `${acc} ` : '') + drawn[j]!.text.trim()
      if (acc === want) return drawn.slice(i, j + 1)
      if (!want.startsWith(acc)) break
    }
  }
  return null
}

const SKINS: Skin[] = [cutaway, blueprint, clay]
const SIZES = [
  { width: 320, height: 180 },
  { width: 320, height: 240 },
  { width: 320, height: 568 },
]

function scriptFor(demo: boolean): FlushScript {
  const base = FIXTURE_SCRIPTS.find((s) => s.events.some((e) => e.kind === 'urine')) ?? FIXTURE_SCRIPTS[0]!
  return { ...base, disclaimer: DISCLAIMER, demo }
}

async function runLabelChecks(): Promise<unknown[]> {
  const out: unknown[] = []
  for (const skin of SKINS) {
    for (const size of SIZES) {
      for (const demo of [false, true]) {
        const canvas = document.createElement('canvas')
        canvas.width = size.width
        canvas.height = size.height
        const ctx = canvas.getContext('2d')!
        const drawn = record(ctx)
        const script = scriptFor(demo)
        const player = createPlayer(canvas, script, { solver: createKinematicSolver(), skin })
        drawn.length = 0
        player.renderFrame(30, 30)
        player.destroy()
        const run = findRun(drawn, DISCLAIMER)
        const stamp = drawn.filter((d) => d.text === 'DEMO DATA' || d.text === 'DEMO')
        out.push({
          skin: skin.id,
          ...size,
          demo,
          found: run !== null,
          lines: run?.map((d) => d.text) ?? [],
          fonts: [...new Set(run?.map((d) => d.font) ?? [])],
          minX: run ? Math.min(...run.map((d) => d.x0)) : null,
          maxX: run ? Math.max(...run.map((d) => d.x1)) : null,
          stamps: stamp.map((d) => ({ text: d.text, x0: d.x0, x1: d.x1, y: d.y })),
          lineBoxes: run?.map((d) => ({ x0: d.x0, x1: d.x1, y: d.y })) ?? [],
        })
      }
    }
  }
  // Share card, as the replay UI makes it (1200 x 630), from a 320-wide frame.
  const frame = document.createElement('canvas')
  frame.width = 320
  frame.height = 180
  const player = createPlayer(frame, scriptFor(true), { solver: createKinematicSolver(), skin: cutaway })
  player.renderFrame(30, 30)
  player.destroy()
  const proto = HTMLCanvasElement.prototype
  const getContext = proto.getContext
  let cardDrawn: Drawn[] = []
  proto.getContext = function (this: HTMLCanvasElement, type: string, opts?: unknown) {
    const ctx = getContext.call(this, type as '2d', opts as CanvasRenderingContext2DSettings) as CanvasRenderingContext2D | null
    if (ctx && type === '2d' && this !== frame) cardDrawn = record(ctx)
    return ctx
  } as typeof proto.getContext
  let card: HTMLCanvasElement
  try {
    card = renderShareCard({ script: scriptFor(true), frame })
  } finally {
    proto.getContext = getContext
  }
  const footer = findRun(cardDrawn, ATTRIBUTION)
  const disc = findRun(cardDrawn, shareCardDisclaimer(DISCLAIMER))
  out.push({
    skin: 'sharecard',
    width: card.width,
    height: card.height,
    found: footer !== null && disc !== null,
    footerLines: footer?.map((d) => d.text) ?? [],
    footerMaxX: footer ? Math.max(...footer.map((d) => d.x1)) : null,
    disclaimerLines: disc?.map((d) => d.text) ?? [],
    disclaimerMaxX: disc ? Math.max(...disc.map((d) => d.x1)) : null,
  })
  return out
}

/** Exports 1 s of MP4 and WebM at 320 x 180 and returns the bytes as base64. */
async function runContainerExports(): Promise<Record<string, string | { error: string }>> {
  const canvas = document.createElement('canvas')
  canvas.width = 320
  canvas.height = 180
  const script = scriptFor(true)
  const player = createPlayer(canvas, script, { solver: createKinematicSolver(), skin: cutaway })
  const out: Record<string, string | { error: string }> = {}
  for (const format of ['mp4', 'webm'] as const) {
    try {
      const r = await exportReplay({ player, canvas, script, format, fps: 30, range: { t0: 0, t1: 1 } })
      const bytes = new Uint8Array(await r.blob.arrayBuffer())
      let bin = ''
      for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
      out[format] = btoa(bin)
    } catch (e) {
      out[format] = { error: e instanceof Error ? e.message : String(e) }
    }
  }
  player.destroy()
  return out
}

Object.assign(window, { runLabelChecks, runContainerExports })
document.getElementById('out')!.textContent = 'ready'
