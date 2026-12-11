/// <reference types="vite/client" />

/**
 * Export menu logic: which choices to offer, at which size and frame rate, and how to
 * load the exporter (src/export, contract src/contracts/export.ts) without letting a
 * missing or broken module take the replay down with it.
 *
 * Everything stays on the device: the exporter hands back a Blob and the UI offers it
 * as a local download. Nothing here makes a network call.
 */
import type { ExportFormat, ExportReplayFn, SupportedFormatsFn } from '../../contracts/export.ts'
import type { FlushScript } from '../../contracts/script.ts'

/** The share card renderer src/export offers (renderShareCard). Optional: older modules lack it. */
export type RenderShareCardFn = (opts: { script: FlushScript; frame: HTMLCanvasElement | ImageBitmap }) => HTMLCanvasElement

export type ExportChoiceId = 'png' | 'gif' | 'video'

export interface ExportChoice {
  id: ExportChoiceId
  label: string
  /** the format to request, null when this browser cannot produce it */
  format: ExportFormat | null
  /** whether this choice can carry the sound track */
  audio: boolean
}

export interface ExportModule {
  exportReplay: ExportReplayFn
  supportedFormats: SupportedFormatsFn
  /** present when the module can paint the share card (APP-7) */
  renderShareCard?: RenderShareCardFn
}

export const SHARE_CARD_LABEL = 'Share card (PNG), this frame'

/** True when the share card can be offered: the module paints it and PNG works here. */
export function canShareCard(mod: ExportModule | null, supported: readonly ExportFormat[]): boolean {
  return !!mod && typeof mod.renderShareCard === 'function' && supported.includes('png')
}

export const UNAVAILABLE_MESSAGE = 'Export is not available in this browser.'

/** Pixel size of the offscreen export canvas per format (dpr 1). */
export function exportSize(format: ExportFormat): { width: number; height: number } {
  switch (format) {
    case 'png':
      return { width: 1600, height: 1000 }
    case 'gif':
      return { width: 640, height: 400 }
    default:
      return { width: 1280, height: 800 }
  }
}

/** Contract defaults: 30 fps for video, 15 for gif. */
export function exportFps(format: ExportFormat): number {
  return format === 'gif' ? 15 : 30
}

/** mp4 when available (widest playback support), else webm, else null. */
export function pickVideoFormat(supported: readonly ExportFormat[]): ExportFormat | null {
  if (supported.includes('mp4')) return 'mp4'
  if (supported.includes('webm')) return 'webm'
  return null
}

export function exportChoices(supported: readonly ExportFormat[]): ExportChoice[] {
  const video = pickVideoFormat(supported)
  return [
    { id: 'png', label: 'PNG, this frame', format: supported.includes('png') ? 'png' : null, audio: false },
    { id: 'gif', label: `GIF, current ${GIF_WINDOW_S} seconds`, format: supported.includes('gif') ? 'gif' : null, audio: false },
    { id: 'video', label: video ? `Video (${video.toUpperCase()}), whole replay` : 'Video, whole replay', format: video, audio: video !== null },
  ]
}

/** Length of the default GIF: a short clip around the current time keeps the file small. */
export const GIF_WINDOW_S = 10

export type GifScope = 'window' | 'whole'

/**
 * The sim-time range of a GIF. 'window' is GIF_WINDOW_S seconds around `time`
 * (starting a little before it, shifted to stay inside the replay); 'whole' is the
 * entire replay. A replay shorter than the window is exported whole either way.
 */
export function gifRange(scope: GifScope, time: number, durationS: number): { t0: number; t1: number } {
  const dur = Number.isFinite(durationS) && durationS > 0 ? durationS : 0
  if (scope === 'whole' || dur <= GIF_WINDOW_S) return { t0: 0, t1: dur }
  const t = Number.isFinite(time) ? Math.max(0, Math.min(dur, time)) : 0
  const t0 = Math.max(0, Math.min(dur - GIF_WINDOW_S, t - 2))
  return { t0, t1: t0 + GIF_WINDOW_S }
}

/**
 * Bytes per GIF frame at exportSize('gif'), measured on the demo replays: a 54 s replay
 * at 15 fps (810 frames) came to 16.9 MB. Only an order-of-magnitude estimate; frames
 * with more motion compress worse.
 */
export const GIF_BYTES_PER_FRAME = 21_000

/** Estimated GIF size for `seconds` of replay at the GIF frame rate. */
export function estimateGifBytes(seconds: number): number {
  const s = Number.isFinite(seconds) && seconds > 0 ? seconds : 0
  return Math.round(s * exportFps('gif')) * GIF_BYTES_PER_FRAME
}

/** Human-readable byte size. */
export function fmtBytes(n: number): string {
  if (!Number.isFinite(n) || n < 0) return '?'
  if (n < 1024) return `${Math.round(n)} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`
  return `${(n / (1024 * 1024)).toFixed(1)} MB`
}

const EXT: Record<ExportFormat, string> = { png: 'png', gif: 'gif', mp4: 'mp4', webm: 'webm' }

/**
 * A safe download name: the exporter's suggestion stripped of path separators and odd
 * characters, or a generic name when it gave none. Never contains a session id.
 */
export function safeFileName(suggested: unknown, format: ExportFormat): string {
  const ext = EXT[format]
  const raw = typeof suggested === 'string' ? suggested : ''
  const base = raw.split(/[\\/]/).pop() ?? ''
  const clean = base.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^[-.]+/, '').slice(0, 80)
  if (!clean) return `opentoiletemetry-replay.${ext}`
  return clean.toLowerCase().endsWith(`.${ext}`) ? clean : `${clean}.${ext}`
}

/** Validate a dynamically imported module against the export contract. */
export function asExportModule(mod: unknown): ExportModule | null {
  if (typeof mod !== 'object' || mod === null) return null
  const m = mod as Partial<ExportModule>
  if (typeof m.exportReplay !== 'function' || typeof m.supportedFormats !== 'function') return null
  const out: ExportModule = { exportReplay: m.exportReplay, supportedFormats: m.supportedFormats }
  if (typeof m.renderShareCard === 'function') out.renderShareCard = m.renderShareCard
  return out
}

/**
 * Load src/export lazily. import.meta.glob resolves to an empty record when the module
 * does not exist, so a build without the exporter still compiles and runs; any failure
 * while loading or validating resolves to null.
 */
const candidates = import.meta.glob('../../export/index.ts')

export async function loadExporter(
  loaders: Record<string, () => Promise<unknown>> = candidates,
): Promise<ExportModule | null> {
  const load = Object.values(loaders)[0]
  if (!load) return null
  try {
    return asExportModule(await load())
  } catch {
    return null
  }
}

/** Formats the loaded exporter can produce here; empty on any failure. */
export async function supportedFormatsOf(mod: ExportModule | null): Promise<ExportFormat[]> {
  if (!mod) return []
  try {
    const list = await mod.supportedFormats()
    return Array.isArray(list) ? list.filter((f): f is ExportFormat => typeof f === 'string' && Object.hasOwn(EXT, f)) : []
  } catch {
    return []
  }
}
