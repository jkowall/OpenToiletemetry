/**
 * Dev page for src/export: exports a 2 second slice of a fixture script in every format
 * and shows the sizes. Run with: npx vite src/export/dev --port 5184 --strictPort
 * Playwright-driven checks call window.runExportChecks().
 */
import type { ExportFormat, ExportRequest } from '../../contracts/export.ts'
import { skin } from '../../skins/cutaway/index.ts'
import { FIXTURE_SCRIPTS, collectFx, createKinematicSolver, createPlayer } from '../../sim/index.ts'
import { exportReplay, renderShareCard, supportedFormats } from '../index.ts'

const canvas = document.getElementById('view') as HTMLCanvasElement
const log = document.getElementById('log') as HTMLPreElement

interface Row {
  format: string
  ok: boolean
  bytes?: number
  frames?: number
  audio?: boolean
  fileName?: string
  mime?: string
  ms?: number
  error?: string
  url?: string
}

async function runExportChecks(): Promise<{ supported: ExportFormat[]; rows: Row[]; shareCard?: { width: number; height: number; bytes: number; alt: string } }> {
  const script = FIXTURE_SCRIPTS.find((s) => s.events.some((e) => e.kind === 'urine')) ?? FIXTURE_SCRIPTS[0]!
  const player = createPlayer(canvas, script, { solver: createKinematicSolver(), skin })
  const fx = collectFx(createKinematicSolver(), script)
  const supported = await supportedFormats()
  const rows: Row[] = []
  const base = { player, canvas, script, fx, range: { t0: 0, t1: 2 } }
  const jobs: ExportRequest[] = [
    { ...base, format: 'mp4', fps: 30 },
    { ...base, format: 'webm', fps: 30 },
    { ...base, format: 'gif', fps: 15 },
    { ...base, format: 'png', fps: 30, at: 1 },
  ]
  for (const job of jobs) {
    const t = performance.now()
    try {
      const r = await exportReplay(job)
      rows.push({ format: job.format, ok: true, bytes: r.blob.size, frames: r.frames, audio: r.audio, fileName: r.fileName, mime: r.blob.type, ms: Math.round(performance.now() - t), url: URL.createObjectURL(r.blob) })
    } catch (e) {
      rows.push({ format: job.format, ok: false, error: e instanceof Error ? `${e.name}: ${e.message}` : String(e) })
    }
  }
  player.renderFrame(60, 30)
  const card = renderShareCard({ script: { ...script, demo: true }, frame: canvas })
  const png = await new Promise<Blob | null>((r) => card.toBlob(r, 'image/png'))
  document.body.appendChild(card).style.maxWidth = '600px'
  player.destroy()
  return { supported, rows, shareCard: { width: card.width, height: card.height, bytes: png?.size ?? 0, alt: card.getAttribute('aria-label') ?? '' } }
}

/** Aborts an mp4 export after 10 frames; resolves with the error name and how many frames were drawn. */
async function runAbortCheck(): Promise<{ error: string; framesDrawn: number }> {
  const script = FIXTURE_SCRIPTS[0]!
  const player = createPlayer(canvas, script, { solver: createKinematicSolver(), skin })
  let drawn = 0
  const real = player.renderFrame.bind(player)
  player.renderFrame = (n, fps) => {
    drawn++
    return real(n, fps)
  }
  const ctl = new AbortController()
  const p = exportReplay({ player, canvas, script, format: 'mp4', fps: 30, signal: ctl.signal, onProgress: (d) => d === 10 && ctl.abort() })
  const error = await p.then(() => 'none', (e: Error) => e.name)
  player.destroy()
  return { error, framesDrawn: drawn }
}

/** mp4 from an odd-sized canvas (H.264 needs even sizes) with an empty fx list (urine trickle only). */
async function runOddSizeCheck(): Promise<Row> {
  const odd = document.createElement('canvas')
  odd.width = 481
  odd.height = 271
  const script = FIXTURE_SCRIPTS.find((s) => s.events.some((e) => e.kind === 'urine')) ?? FIXTURE_SCRIPTS[0]!
  const player = createPlayer(odd, script, { solver: createKinematicSolver(), skin })
  try {
    const r = await exportReplay({ player, canvas: odd, script, format: 'mp4', fps: 30, fx: [], range: { t0: 0, t1: 1 } })
    return { format: 'mp4-odd', ok: true, bytes: r.blob.size, frames: r.frames, audio: r.audio, fileName: r.fileName, mime: r.blob.type, url: URL.createObjectURL(r.blob) }
  } catch (e) {
    return { format: 'mp4-odd', ok: false, error: e instanceof Error ? `${e.name}: ${e.message}` : String(e) }
  } finally {
    player.destroy()
  }
}

;(window as unknown as { runOddSizeCheck: typeof runOddSizeCheck }).runOddSizeCheck = runOddSizeCheck
;(window as unknown as { runAbortCheck: typeof runAbortCheck }).runAbortCheck = runAbortCheck
;(window as unknown as { runExportChecks: typeof runExportChecks }).runExportChecks = runExportChecks
document.getElementById('run')!.addEventListener('click', async () => {
  const res = await runExportChecks()
  log.textContent = JSON.stringify(res, null, 2)
})

// ---------------------------------------------------------------------------------------
// Full verification run (window.runVerify): real exports decoded back in the page.

interface Decoded {
  format: string
  ok: boolean
  bytes?: number
  frames?: number
  plannedS?: number
  audioFlag?: boolean
  durationS?: number
  width?: number
  height?: number
  audioTracks?: number
  firstNonBlank?: boolean
  lastNonBlank?: boolean
  footerFirst?: number
  footerLast?: number
  footerMae?: number
  videoElement?: string
  error?: string
}

/** Luminance spread (standard deviation) of the bottom 8% of a canvas: text gives a high value. */
function footerContrast(c: HTMLCanvasElement | OffscreenCanvas): number {
  const ctx = c.getContext('2d') as CanvasRenderingContext2D
  const h = Math.max(1, Math.round(c.height * 0.08))
  const d = ctx.getImageData(0, c.height - h, c.width, h).data
  let s = 0
  let s2 = 0
  const n = d.length / 4
  for (let i = 0; i < d.length; i += 4) {
    const y = 0.2126 * d[i]! + 0.7152 * d[i + 1]! + 0.0722 * d[i + 2]!
    s += y
    s2 += y * y
  }
  return Math.sqrt(Math.max(0, s2 / n - (s / n) ** 2))
}

function nonBlank(c: HTMLCanvasElement | OffscreenCanvas): boolean {
  const ctx = c.getContext('2d') as CanvasRenderingContext2D
  const d = ctx.getImageData(0, 0, c.width, c.height).data
  const r0 = d[0]
  const g0 = d[1]
  const b0 = d[2]
  let differ = 0
  for (let i = 0; i < d.length; i += 4) if (d[i] !== r0 || d[i + 1] !== g0 || d[i + 2] !== b0) differ++
  return differ > d.length / 4 / 100
}

function toCanvas(src: CanvasImageSource, w: number, h: number): HTMLCanvasElement {
  const c = Object.assign(document.createElement('canvas'), { width: w, height: h })
  ;(c.getContext('2d', { willReadFrequently: true }) as CanvasRenderingContext2D).drawImage(src, 0, 0, w, h)
  return c
}

/** Mean absolute RGB error between two same-sized canvases over the bottom 8% (the disclaimer strip). */
function footerMae(a: HTMLCanvasElement, b: HTMLCanvasElement): number {
  const h = Math.max(1, Math.round(a.height * 0.08))
  const da = (a.getContext('2d') as CanvasRenderingContext2D).getImageData(0, a.height - h, a.width, h).data
  const db = (b.getContext('2d') as CanvasRenderingContext2D).getImageData(0, b.height - h, b.width, h).data
  let e = 0
  for (let i = 0; i < da.length; i += 4) e += Math.abs(da[i]! - db[i]!) + Math.abs(da[i + 1]! - db[i + 1]!) + Math.abs(da[i + 2]! - db[i + 2]!)
  return e / (da.length / 4) / 3
}

async function decodeVideoBlob(blob: Blob): Promise<Partial<Decoded>> {
  const mb = await import('mediabunny')
  const input = new mb.Input({ source: new mb.BlobSource(blob), formats: mb.ALL_FORMATS })
  const durationS = await input.computeDuration()
  const video = await input.getPrimaryVideoTrack()
  const audioTracks = (await input.getAudioTracks()).length
  const out: Partial<Decoded> = { durationS, audioTracks }
  if (video) {
    out.width = video.displayWidth
    out.height = video.displayHeight
    if (await video.canDecode()) {
      const sink = new mb.CanvasSink(video, { poolSize: 0 })
      const first = await sink.getCanvas(0)
      const last = await sink.getCanvas(Math.max(0, durationS - 0.001))
      if (first) {
        out.firstNonBlank = nonBlank(first.canvas)
        out.footerFirst = footerContrast(first.canvas)
      }
      if (last) {
        out.lastNonBlank = nonBlank(last.canvas)
        out.footerLast = footerContrast(last.canvas)
      }
    }
  }
  // Also ask a <video> element, the way a person would open the file.
  const url = URL.createObjectURL(blob)
  const el = document.createElement('video')
  el.muted = true
  out.videoElement = await new Promise<string>((resolve) => {
    const t = setTimeout(() => resolve('timeout'), 5000)
    el.onloadedmetadata = () => (clearTimeout(t), resolve(`duration=${el.duration.toFixed(3)} size=${el.videoWidth}x${el.videoHeight}`))
    el.onerror = () => (clearTimeout(t), resolve(`error ${el.error?.code ?? '?'}`))
    el.src = url
  })
  URL.revokeObjectURL(url)
  return out
}

async function decodeGifBlob(blob: Blob, reference: (n: 'first' | 'last', w: number, h: number) => HTMLCanvasElement): Promise<Partial<Decoded>> {
  const Dec = (globalThis as unknown as { ImageDecoder?: new (init: { data: ReadableStream | ArrayBuffer; type: string }) => {
    tracks: { ready: Promise<void>; selectedTrack: { frameCount: number } | null }
    completed: Promise<void>
    decode(o: { frameIndex: number }): Promise<{ image: VideoFrame }>
    close(): void
  } }).ImageDecoder
  if (!Dec) return { error: 'no ImageDecoder' }
  const dec = new Dec({ data: await blob.arrayBuffer(), type: 'image/gif' })
  await dec.tracks.ready
  await dec.completed
  const count = dec.tracks.selectedTrack?.frameCount ?? 0
  const grab = async (i: number) => {
    const { image } = await dec.decode({ frameIndex: i })
    const c = toCanvas(image, image.displayWidth, image.displayHeight)
    image.close()
    return c
  }
  const first = await grab(0)
  const last = await grab(count - 1)
  let us = 0
  for (let i = 0; i < count; i++) {
    const { image } = await dec.decode({ frameIndex: i })
    us += image.duration ?? 0
    image.close()
  }
  dec.close()
  ;(window as unknown as { lastGifFrames?: string[] }).lastGifFrames = [first.toDataURL('image/png'), last.toDataURL('image/png')]
  return {
    durationS: us / 1e6,
    width: first.width,
    height: first.height,
    frames: count,
    firstNonBlank: nonBlank(first),
    lastNonBlank: nonBlank(last),
    footerFirst: footerContrast(first),
    footerLast: footerContrast(last),
    footerMae: footerMae(last, reference('last', first.width, first.height)),
  }
}

/** The old writer (one palette per frame, full frames), kept here only to measure the size gain. */
async function legacyGifBytes(req: ExportRequest): Promise<number> {
  const { GIFEncoder, applyPalette, quantize } = await import('gifenc')
  const { gifSize, gifFrameDelayMs } = await import('../gif.ts')
  const { planFrames } = await import('../plan.ts')
  const plan = planFrames(req.script, req.fps, req.range)
  const { width, height } = gifSize(req.canvas.width, req.canvas.height)
  const s = Object.assign(document.createElement('canvas'), { width, height })
  const ctx = s.getContext('2d', { willReadFrequently: true }) as CanvasRenderingContext2D
  ctx.imageSmoothingQuality = 'high'
  const enc = GIFEncoder()
  for (let i = 0; i < plan.frames; i++) {
    req.player.renderFrame(plan.first + i, req.fps)
    ctx.drawImage(req.canvas, 0, 0, width, height)
    const rgba = ctx.getImageData(0, 0, width, height).data
    const palette = quantize(rgba, 256)
    enc.writeFrame(applyPalette(rgba, palette), width, height, { palette, delay: gifFrameDelayMs(i, req.fps), repeat: 0 })
  }
  enc.finish()
  return enc.bytes().length
}

async function runVerify(): Promise<Record<string, unknown>> {
  const combined = FIXTURE_SCRIPTS.find((s) => s.events.some((e) => e.kind === 'stool') && s.events.some((e) => e.kind === 'urine'))!
  const c = document.createElement('canvas')
  c.width = 960
  c.height = 540
  const script = combined
  const player = createPlayer(c, script, { solver: createKinematicSolver(), skin })
  const fx = collectFx(createKinematicSolver(), script)
  const range = { t0: 20, t1: 22.5 }
  const results: Decoded[] = []
  const { planFrames } = await import('../plan.ts')
  const run = async (label: string, req: ExportRequest, decode: (b: Blob) => Promise<Partial<Decoded>>) => {
    try {
      const r = await exportReplay(req)
      const plan = planFrames(req.script, req.format === 'gif' ? Math.min(req.fps, 50) : req.fps, req.range)
      const d = await decode(r.blob)
      results.push({ format: label, ok: true, bytes: r.blob.size, frames: r.frames, plannedS: plan.frames / req.fps, audioFlag: r.audio, ...d })
    } catch (e) {
      results.push({ format: label, ok: false, error: e instanceof Error ? `${e.name}: ${e.message}` : String(e) })
    }
  }
  const supported = await supportedFormats()
  await run('mp4+audio', { player, canvas: c, script, format: 'mp4', fps: 30, fx, range }, decodeVideoBlob)
  await run('mp4 silent', { player, canvas: c, script, format: 'mp4', fps: 30, fx: null, range }, decodeVideoBlob)
  await run('mp4+audio 48fps', { player, canvas: c, script, format: 'mp4', fps: 48, fx, range }, decodeVideoBlob)
  if (supported.includes('webm')) await run('webm+audio', { player, canvas: c, script, format: 'webm', fps: 30, fx, range }, decodeVideoBlob)

  // Forced audio failure: AudioEncoder throws, the export must still succeed, silent.
  const g = globalThis as unknown as { AudioEncoder: unknown }
  const realAudioEncoder = g.AudioEncoder
  g.AudioEncoder = class {
    static isConfigSupported(): Promise<{ supported: boolean }> {
      return Promise.resolve({ supported: true })
    }
    constructor() {
      throw new Error('stubbed AudioEncoder failure')
    }
  }
  try {
    await run('mp4 audio-encoder-throws', { player, canvas: c, script, format: 'mp4', fps: 30, fx, range }, decodeVideoBlob)
  } finally {
    g.AudioEncoder = realAudioEncoder
  }

  // GIF: a 10 s range (what the UI defaults to), compared with the old per-frame-palette writer.
  const gifReq: ExportRequest = { player, canvas: c, script, format: 'gif', fps: 15, range: { t0: 18, t1: 28 } }
  const reference = (which: 'first' | 'last', w: number, h: number) => {
    const p = planFrames(script, 15, gifReq.range)
    player.renderFrame(which === 'first' ? p.first : p.last, 15)
    return toCanvas(c, w, h)
  }
  let t = performance.now()
  await run('gif 10s', gifReq, (b) => decodeGifBlob(b, reference))
  const gifMs = Math.round(performance.now() - t)
  t = performance.now()
  const legacyBytes = await legacyGifBytes(gifReq)
  const legacyMs = Math.round(performance.now() - t)
  t = performance.now()
  const whole = await exportReplay({ player, canvas: c, script, format: 'gif', fps: 15 })
  const wholeMs = Math.round(performance.now() - t)

  await run('png', { player, canvas: c, script, format: 'png', fps: 30, at: 26 }, async (b) => {
    const bmp = await createImageBitmap(b)
    const cc = toCanvas(bmp, bmp.width, bmp.height)
    return { width: bmp.width, height: bmp.height, firstNonBlank: nonBlank(cc), footerFirst: footerContrast(cc) }
  })
  player.destroy()
  return { supported, results, gifSizes: { newBytes: results.find((r) => r.format === 'gif 10s')?.bytes, newMs: gifMs, legacyBytes, legacyMs, wholeScriptS: script.durationS, wholeBytes: whole.blob.size, wholeFrames: whole.frames, wholeMs } }
}

/** Share cards for a urine-only and a combined script, demo and not, as PNG data URLs. */
async function runShareCards(): Promise<{ name: string; png: string; alt: string }[]> {
  const urineOnly = FIXTURE_SCRIPTS.find((s) => s.events.every((e) => e.kind !== 'stool') && s.events.some((e) => e.kind === 'urine'))!
  const combined = FIXTURE_SCRIPTS.find((s) => s.events.some((e) => e.kind === 'stool') && s.events.some((e) => e.kind === 'urine'))!
  const out: { name: string; png: string; alt: string }[] = []
  for (const [name, script, at] of [
    ['urine-demo', urineOnly, 12],
    ['combined-demo', combined, 30],
    ['urine-real', { ...urineOnly, demo: false }, 12],
    ['combined-real', { ...combined, demo: false }, 30],
  ] as const) {
    const c = Object.assign(document.createElement('canvas'), { width: 960, height: 540 })
    const player = createPlayer(c, script, { solver: createKinematicSolver(), skin })
    player.renderFrame(Math.round(at * 30), 30)
    const card = renderShareCard({ script, frame: c })
    out.push({ name, png: card.toDataURL('image/png'), alt: card.getAttribute('aria-label') ?? '' })
    player.destroy()
  }
  return out
}

;(window as unknown as { runVerify: typeof runVerify }).runVerify = runVerify
;(window as unknown as { runShareCards: typeof runShareCards }).runShareCards = runShareCards
