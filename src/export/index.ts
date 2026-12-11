/**
 * Replay export (contract: src/contracts/export.ts).
 *
 * Every frame is drawn by req.player.renderFrame(n, fps), which burns the disclaimer and
 * the DEMO watermark in, and is then read from req.canvas. Nothing is uploaded: the
 * result is a Blob for the caller to offer as a local download.
 */
import type { ExportFormat, ExportReplayFn, ExportRequest, ExportResult, SupportedFormatsFn } from '../contracts/export.ts'
import { EXPORT_SAMPLE_RATE, renderExportAudio } from './audio.ts'
import { GIF_DEFAULT_FPS, GIF_MAX_FPS, encodeGif } from './gif.ts'
import { isAbortError, throwIfAborted } from './loop.ts'
import { exportFileName, mimeTypeFor, planFrames, stillFrame } from './plan.ts'
import type { FramePlan } from './plan.ts'
import { encodeVideo } from './video.ts'
import type { VideoAudio, VideoEncodeResult, VideoFormat } from './video.ts'

export { planFrames, exportFileName, stillFrame } from './plan.ts'
export type { FramePlan } from './plan.ts'
export { ATTRIBUTION, renderShareCard, shareCardDisclaimer } from './sharecard.ts'
export type { ShareCardOptions } from './sharecard.ts'
export { GIF_DEFAULT_FPS, GIF_MAX_FPS, GIF_MAX_WIDTH } from './gif.ts'

/** Seams for tests: the real implementations are the defaults. */
export interface ExportDeps {
  encodeVideo: (req: ExportRequest, format: VideoFormat, plan: FramePlan, audio: VideoAudio | null) => Promise<VideoEncodeResult>
  encodeGif: (req: ExportRequest, plan: FramePlan) => Promise<Blob>
  encodePng: (req: ExportRequest) => Promise<Blob>
  renderAudio: (req: ExportRequest, plan: FramePlan) => VideoAudio | null
}

function renderAudio(req: ExportRequest, plan: FramePlan): VideoAudio | null {
  // null or omitted means a silent file. An empty fx list still has the urine trickle,
  // which comes from the script, not from the solver's effects.
  if (req.fx == null) return null
  const samples = renderExportAudio(req.script, req.fx, { first: plan.first, frames: plan.frames, fps: req.fps })
  return samples.length > 0 ? { samples, sampleRate: EXPORT_SAMPLE_RATE } : null
}

/**
 * The frame a png export draws. req.at wins; without it the end of req.range (the last
 * moment the caller asked for), and without a range the end of the script, the settled
 * final state. Tick-accurate (see stillFrame).
 */
export function pngFrame(req: Pick<ExportRequest, 'script' | 'at' | 'range'>): { n: number; fps: number } {
  const t = req.at ?? (req.range && Number.isFinite(req.range.t1) ? req.range.t1 : req.script.durationS)
  return stillFrame(req.script, t)
}

async function encodePng(req: ExportRequest): Promise<Blob> {
  const { n, fps } = pngFrame(req)
  // Same rule as every other frame: Player.renderFrame, never a hand-drawn canvas.
  req.player.renderFrame(n, fps)
  const blob = await canvasToBlob(req.canvas, 'image/png')
  throwIfAborted(req.signal)
  req.onProgress?.(1, 1)
  return blob
}

function canvasToBlob(canvas: HTMLCanvasElement, type: string): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('The canvas could not be turned into an image.'))), type)
  })
}

const defaultDeps: ExportDeps = {
  encodeVideo: (req, format, plan, audio) => encodeVideo(req, format, plan, audio),
  encodeGif: (req, plan) => encodeGif(req, plan),
  encodePng: (req) => encodePng(req),
  renderAudio,
}

/** exportReplay with injectable seams. Exported for tests. */
export async function runExport(req: ExportRequest, over: Partial<ExportDeps> = {}): Promise<ExportResult> {
  const deps: ExportDeps = { ...defaultDeps, ...over }
  throwIfAborted(req.signal)
  const fileName = exportFileName(req.script, req.format)
  const mimeType = mimeTypeFor(req.format)

  if (req.format === 'png') {
    const blob = await deps.encodePng(req)
    return { blob, fileName, mimeType, frames: 1, audio: false }
  }

  const fps = effectiveFps(req.format, req.fps)
  const sized: ExportRequest = fps === req.fps ? req : { ...req, fps }
  const plan = planFrames(req.script, fps, req.range)

  if (req.format === 'gif') {
    const blob = await deps.encodeGif(sized, plan)
    return { blob, fileName, mimeType, frames: plan.frames, audio: false }
  }

  // mp4 / webm. Audio is best effort: any failure other than an abort gives a silent file.
  let audio: VideoAudio | null = null
  try {
    audio = deps.renderAudio(sized, plan)
  } catch {
    audio = null
  }
  const format: VideoFormat = req.format
  try {
    const out = await deps.encodeVideo(sized, format, plan, audio)
    return { blob: out.blob, fileName, mimeType, frames: plan.frames, audio: out.audio }
  } catch (e) {
    if (!audio || isAbortError(e)) throw e
    throwIfAborted(req.signal)
    // Audio must never sink the export. Whatever failed (the audio track while muxing,
    // or an encoder setup that only broke with audio attached), render the frames
    // again without it. If the silent pass fails too, that error is the real one.
    const out = await deps.encodeVideo(sized, format, plan, null)
    return { blob: out.blob, fileName, mimeType, frames: plan.frames, audio: false }
  }
}

/**
 * The fps actually used. A missing or invalid fps takes the format default (30 for
 * video, 15 for gif). GIF frame delays are whole hundredths of a second and browsers
 * slow anything under 2/100 s down to 1/10 s, so gif is capped at GIF_MAX_FPS.
 */
export function effectiveFps(format: ExportFormat, fps: number): number {
  const valid = Number.isFinite(fps) && fps > 0
  if (format === 'gif') return valid ? Math.min(fps, GIF_MAX_FPS) : GIF_DEFAULT_FPS
  return valid ? fps : 30
}

export const exportReplay: ExportReplayFn = (req) => runExport(req)

/** Formats this browser can produce right now. */
export const supportedFormats: SupportedFormatsFn = async () => {
  const out: ExportFormat[] = []
  const g = globalThis as {
    VideoEncoder?: { isConfigSupported(c: VideoEncoderConfig): Promise<{ supported?: boolean }> }
    document?: Document
    OffscreenCanvas?: unknown
  }
  const probe = async (codec: string): Promise<boolean> => {
    if (!g.VideoEncoder) return false
    try {
      const r = await g.VideoEncoder.isConfigSupported({ codec, width: 640, height: 360, framerate: 30, bitrate: 1_000_000 })
      return r.supported === true
    } catch {
      return false
    }
  }
  if (await probe('avc1.42001f')) out.push('mp4')
  if ((await probe('vp09.00.10.08')) || (await probe('vp8'))) out.push('webm')
  const canvasWorks = (() => {
    try {
      return !!g.document?.createElement('canvas').getContext('2d')
    } catch {
      return false
    }
  })()
  if (canvasWorks || g.OffscreenCanvas !== undefined) out.push('gif', 'png')
  return out
}
