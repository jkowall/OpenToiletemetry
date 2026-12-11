/**
 * CONTRACT: replay export. Implemented by src/export, called by the replay UI.
 *
 * Every exported frame comes from Player.renderFrame(n, fps), which always burns the
 * disclaimer and (for demo scripts) the DEMO watermark into the pixels. An exporter must
 * never draw frames any other way, and must never upload anything: the result is a Blob
 * handed back to the caller, which offers it as a local download.
 */
import type { FlushScript } from './script.ts'
import type { Player, TickFx } from './sim.ts'

export type ExportFormat = 'mp4' | 'webm' | 'gif' | 'png'

export interface ExportRequest {
  /** a player bound to an offscreen or visible canvas of the export size */
  player: Player
  canvas: HTMLCanvasElement
  script: FlushScript
  format: ExportFormat
  /** frames per second; 30 for video, 15 for gif by default */
  fps: number
  /** sim-time range to export; defaults to the whole script */
  range?: { t0: number; t1: number }
  /** for 'png': the sim time of the single frame */
  at?: number
  /**
   * Effects for the audio track (from collectFx). Omit or pass null for a silent file.
   * Ignored for gif and png.
   */
  fx?: TickFx[] | null
  onProgress?: (done: number, total: number) => void
  signal?: AbortSignal
}

export interface ExportResult {
  blob: Blob
  /** suggested file name, never containing a session id or a date from real data */
  fileName: string
  mimeType: string
  frames: number
  /** true when an audio track was muxed in */
  audio: boolean
}

/** Rejects with an Error whose message is safe to show when a format is unsupported. */
export type ExportReplayFn = (req: ExportRequest) => Promise<ExportResult>

/** Which formats this browser can produce (WebCodecs availability and so on). */
export type SupportedFormatsFn = () => Promise<ExportFormat[]>
