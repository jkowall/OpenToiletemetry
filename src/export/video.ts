/**
 * mp4 / webm encoding with WebCodecs, muxed by mediabunny. Frames are read from req.canvas
 * after Player.renderFrame has drawn them, encoded through mediabunny's CanvasSource and
 * written to an in-memory BufferTarget.
 *
 * mediabunny is imported lazily so the gif and png paths, and node tests, never load it.
 */
import type { ExportRequest } from '../contracts/export.ts'
import { isAbortError, runFrameLoop, throwIfAborted } from './loop.ts'
import type { FramePlan } from './plan.ts'

export type VideoFormat = 'mp4' | 'webm'

/** Raised when the audio track failed while muxing; the caller retries without audio. */
export class AudioMuxError extends Error {
  override name = 'AudioMuxError'
}

export interface VideoAudio {
  samples: Float32Array
  sampleRate: number
}

export interface VideoEncodeResult {
  blob: Blob
  /** true when the audio track made it into the file */
  audio: boolean
}

/** One second of audio per encoder call keeps memory flat and lets the loop stay responsive. */
const AUDIO_CHUNK_S = 1

export async function encodeVideo(
  req: ExportRequest,
  format: VideoFormat,
  plan: FramePlan,
  audio: VideoAudio | null,
  yielder?: () => Promise<void>,
): Promise<VideoEncodeResult> {
  const mb = await import('mediabunny')
  const { width, height } = evenSize(req.canvas.width, req.canvas.height)
  if (width < 2 || height < 2) throw new Error('The export canvas has no size, so there is nothing to encode.')
  // H.264 with 4:2:0 chroma needs even dimensions. An odd-sized canvas is scaled (not
  // cropped, so the burned-in labels stay whole) onto an even-sized copy for encoding.
  const scaled = width === req.canvas.width && height === req.canvas.height ? null : evenScratch(width, height)
  const outFormat = createMuxerFormat(mb, format)

  const videoCodec = await mb.getFirstEncodableVideoCodec(
    outFormat.getSupportedVideoCodecs().filter((c) => (format === 'mp4' ? c === 'avc' : c === 'vp9' || c === 'vp8')),
    { width, height, frameRate: req.fps },
  )
  if (!videoCodec) {
    throw new Error(`This browser cannot encode ${format} video at ${width}x${height}. Try gif or png instead.`)
  }
  const audioCodec = audio
    ? await mb.getFirstEncodableAudioCodec(
        outFormat.getSupportedAudioCodecs().filter((c) => (format === 'mp4' ? c === 'aac' : c === 'opus')),
        { numberOfChannels: 1, sampleRate: audio.sampleRate },
      )
    : null

  const target = new mb.BufferTarget()
  const output = createMuxerOutput(mb, format, target, outFormat)
  const videoSource = new mb.CanvasSource(scaled ? scaled.canvas : req.canvas, { codec: videoCodec, bitrate: mb.QUALITY_HIGH })
  output.addVideoTrack(videoSource, { frameRate: req.fps })
  const audioSource = audio && audioCodec ? new mb.AudioSampleSource({ codec: audioCodec, bitrate: mb.QUALITY_MEDIUM }) : null
  if (audioSource) output.addAudioTrack(audioSource)

  try {
    await output.start()
    // Audio is fed concurrently with video so the muxer's interleaving never stalls either track.
    let audioError: unknown = null
    const audioDone =
      audioSource && audio
        ? feedAudio(mb, audioSource, { ...audio, samples: audio.samples.subarray(0, audioFeedLength(audioCodec, audio.samples.length)) }, req.signal).catch((e: unknown) => {
            audioError = e
          })
        : Promise.resolve()

    // Frame i is shown at i / fps (container time 0 is the first exported frame), the same
    // clock the audio track uses, so picture and sound cannot drift apart.
    const dt = 1 / req.fps
    await runFrameLoop(req, plan, {
      yielder,
      onFrame: async (i) => {
        if (audioError && !isAbortError(audioError)) throw new AudioMuxError(describe(audioError))
        scaled?.copy(req.canvas)
        await videoSource.add(i / req.fps, dt)
      },
    })
    videoSource.close()
    await audioDone
    if (audioError) {
      if (isAbortError(audioError)) throw audioError
      throw new AudioMuxError(describe(audioError))
    }
    audioSource?.close()
    throwIfAborted(req.signal)
    await output.finalize()
    // An abort that lands while the muxer finalises must not hand back a file.
    throwIfAborted(req.signal)
    const buffer = target.buffer
    if (!buffer) throw new Error('The encoder produced no data.')
    const bytes = scrubMuxerVersion(new Uint8Array(buffer))
    return { blob: new Blob([bytes as Uint8Array<ArrayBuffer>], { type: format === 'mp4' ? 'video/mp4' : 'video/webm' }), audio: audioSource !== null }
  } catch (e) {
    // Release the encoders and any buffered output.
    await output.cancel().catch(() => undefined)
    throw e
  }
}

type Mediabunny = typeof import('mediabunny')

/** The container format encodeVideo muxes into (fast-start MP4, or WebM). */
export function createMuxerFormat(mb: Mediabunny, format: VideoFormat) {
  return format === 'mp4' ? new mb.Mp4OutputFormat({ fastStart: 'in-memory' }) : new mb.WebMOutputFormat()
}

/**
 * The muxer Output for an export, set up so the file records nothing about when it was
 * made (export-01). mediabunny writes the current time when creationTime is left
 * undefined; null makes it write 0 instead in the MP4 mvhd, tkhd and mdhd boxes (that is
 * 1904-01-01T00:00:00Z, the format's epoch; the fields themselves are mandatory) and leave
 * the optional DateUTC element out of a WebM. No other metadata tag is set.
 */
export function createMuxerOutput(
  mb: Mediabunny,
  format: VideoFormat,
  target: InstanceType<Mediabunny['BufferTarget']>,
  outFormat: ReturnType<typeof createMuxerFormat> = createMuxerFormat(mb, format),
): InstanceType<Mediabunny['Output']> {
  const output = new mb.Output({ format: outFormat, target })
  output.setMetadataTags({ creationTime: null })
  return output
}

const MUXER_NAME = 'Mediabunny'
/** How far into the file the muxer writes its name: the MP4 moov (fast start) or the WebM Info. */
const SCRUB_WINDOW = 1 << 20

/**
 * Remove the muxer version mediabunny writes and its API cannot turn off: the MP4 video
 * sample entry's compressor name and the WebM MuxingApp and WritingApp elements read
 * "Mediabunny vX.Y.Z". The bytes after "Mediabunny" are zeroed in place, so no box or
 * element changes size: an MP4 compressor name is a fixed 32-byte Pascal string (its length
 * byte is set to the shorter name) and an EBML string may be zero-padded (RFC 8794). The
 * name stays, since the WebM elements are mandatory and must say something. Works in place
 * and returns the same array.
 */
export function scrubMuxerVersion(bytes: Uint8Array): Uint8Array {
  const name = Array.from(MUXER_NAME, (c) => c.charCodeAt(0))
  const end = Math.min(bytes.length, SCRUB_WINDOW)
  const isDigit = (c: number | undefined) => c !== undefined && c >= 0x30 && c <= 0x39
  for (let i = 0; i + name.length + 3 < end; i++) {
    if (bytes[i] !== name[0]) continue
    let match = true
    for (let k = 1; k < name.length && match; k++) if (bytes[i + k] !== name[k]) match = false
    if (!match) continue
    const v = i + name.length
    if (bytes[v] !== 0x20 || bytes[v + 1] !== 0x76 || !isDigit(bytes[v + 2])) continue
    let stop = v + 2
    while (stop < bytes.length && (isDigit(bytes[stop]) || bytes[stop] === 0x2e)) stop++
    const fullLength = stop - i
    // MP4 Pascal string: the byte before holds the length.
    if (i > 0 && bytes[i - 1] === fullLength) bytes[i - 1] = name.length
    bytes.fill(0, v, stop)
    i = stop - 1
  }
  return bytes
}

/** Samples per AAC frame. */
const AAC_FRAME = 1024

/**
 * How many of `n` audio samples to feed the encoder so the audio track never ends after
 * the video. AAC encodes whole 1024-sample frames and Chromium's encoder appends about one
 * more frame of padding, which made the container about one video frame longer than the
 * plan (2.559 s for a 2.533 s plan). Feeding whole frames minus one keeps the audio
 * 1 to 23 ms short of the last video frame instead; the start, and so the sync, is
 * unchanged. Opus (webm) tracks already end on time and are fed whole.
 */
export function audioFeedLength(codec: string | null, n: number): number {
  if (codec !== 'aac') return n
  const whole = n - (n % AAC_FRAME) - AAC_FRAME
  return whole >= AAC_FRAME ? whole : n
}

/** Largest even size not above the given one. */
export function evenSize(width: number, height: number): { width: number; height: number } {
  const even = (v: number) => Math.max(0, Math.floor(v / 2) * 2)
  return { width: even(width), height: even(height) }
}

function evenScratch(width: number, height: number): { canvas: HTMLCanvasElement | OffscreenCanvas; copy(from: HTMLCanvasElement): void } {
  const canvas: HTMLCanvasElement | OffscreenCanvas =
    typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(width, height) : Object.assign(document.createElement('canvas'), { width, height })
  const ctx = canvas.getContext('2d') as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null
  if (!ctx) throw new Error('A 2D canvas is not available, so the video cannot be encoded.')
  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = 'high'
  return { canvas, copy: (from) => ctx.drawImage(from, 0, 0, width, height) }
}

async function feedAudio(
  mb: typeof import('mediabunny'),
  source: InstanceType<typeof import('mediabunny').AudioSampleSource>,
  audio: VideoAudio,
  signal: AbortSignal | undefined,
): Promise<void> {
  const chunk = Math.max(1, Math.round(AUDIO_CHUNK_S * audio.sampleRate))
  for (let at = 0; at < audio.samples.length; at += chunk) {
    throwIfAborted(signal)
    const slice = audio.samples.slice(at, at + chunk)
    const sample = new mb.AudioSample({
      data: slice,
      format: 'f32',
      numberOfChannels: 1,
      sampleRate: audio.sampleRate,
      timestamp: at / audio.sampleRate,
    })
    try {
      await source.add(sample)
    } finally {
      sample.close()
    }
  }
}

function describe(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}
