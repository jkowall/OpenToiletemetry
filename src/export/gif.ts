/**
 * GIF encoding with gifenc. Pure JavaScript, so it also runs in node (tests).
 */
import { GIFEncoder, applyPalette, quantize } from 'gifenc'
import type { ExportRequest } from '../contracts/export.ts'
import { defaultYield, runFrameLoop, throwIfAborted } from './loop.ts'
import type { FramePlan } from './plan.ts'

/** GIFs are capped at this width; taller or wider canvases are scaled down to fit. */
export const GIF_MAX_WIDTH = 480
export const GIF_DEFAULT_FPS = 15
/** GIF delays are in 1/100 s and browsers stretch delays under 2/100 s, so 50 fps is the ceiling. */
export const GIF_MAX_FPS = 50

/**
 * Delay of frame i in milliseconds, a whole number of hundredths of a second. Frame
 * boundaries are rounded from the exact timeline, so 15 fps alternates 7, 7, 6 hundredths
 * and the GIF keeps real time instead of drifting by the rounding of every frame.
 */
export function gifFrameDelayMs(i: number, fps: number): number {
  const rate = Math.min(GIF_MAX_FPS, Math.max(1, fps))
  const cs = Math.round(((i + 1) * 100) / rate) - Math.round((i * 100) / rate)
  return Math.max(2, cs) * 10
}

/** Output size for a source size, preserving aspect ratio and never upscaling. */
export function gifSize(srcW: number, srcH: number, maxW: number = GIF_MAX_WIDTH): { width: number; height: number } {
  const sw = Math.max(1, Math.round(srcW))
  const sh = Math.max(1, Math.round(srcH))
  if (sw <= maxW) return { width: sw, height: sh }
  return { width: maxW, height: Math.max(1, Math.round((sh * maxW) / sw)) }
}

export interface GifWriter {
  /** rgba is width*height*4 bytes */
  addFrame(rgba: Uint8Array | Uint8ClampedArray): void
  finish(): Uint8Array
  /** frames added (the planned frames) */
  readonly frames: number
  /** image blocks written so far; identical consecutive frames share one block */
  readonly written: number
  /** palettes built: 1 for the global palette, plus one per scene-change refresh */
  readonly palettes: number
}

export interface GifWriterOptions {
  /**
   * Frames (rgba, width*height*4 each) the global palette is built from. A spread of
   * frames across the export gives one palette that suits the whole clip. Omitted, the
   * first frame is the sample.
   */
  sample?: readonly (Uint8Array | Uint8ClampedArray)[]
  /**
   * Fraction of pixels allowed to sit far (see GIF_BAD_DISTANCE) from every colour of the
   * current palette before a new one is built for the frame. Default GIF_REFRESH_FRACTION.
   */
  refreshFraction?: number
}

/** A pixel this far (Euclidean RGB) from its palette colour counts as badly matched. */
export const GIF_BAD_DISTANCE = 40
/** Build a new palette when more than this fraction of a frame's pixels is badly matched. */
export const GIF_REFRESH_FRACTION = 0.004
/** Frames sampled across the plan for the global palette. */
export const GIF_PALETTE_SAMPLES = 10
/** Every n-th pixel is checked when measuring how well a palette fits a frame. */
const FIT_STRIDE = 3
/** GIF delays are 16-bit hundredths of a second. */
const MAX_DELAY_MS = 65535 * 10

interface Palette {
  /** colours pixels are mapped to (at most 255) */
  colors: number[][]
  /** colors plus the transparent slot, as written to the file */
  table: number[][]
  /** index of the transparent slot */
  transparent: number
  /** badly matched fraction on the pixels it was built from */
  base: number
}

interface Pending {
  index: Uint8Array
  palette: number[][] | undefined
  transparent: number | null
  delay: number
}

function concatFrames(frames: readonly (Uint8Array | Uint8ClampedArray)[]): Uint8Array {
  if (frames.length === 1) return new Uint8Array(frames[0]!.buffer, frames[0]!.byteOffset, frames[0]!.byteLength)
  const total = frames.reduce((a, f) => a + f.length, 0)
  const out = new Uint8Array(total)
  let at = 0
  for (const f of frames) {
    out.set(f, at)
    at += f.length
  }
  return out
}

/** Fraction of checked pixels whose palette colour is more than GIF_BAD_DISTANCE away. */
export function badlyMatchedFraction(rgba: Uint8Array | Uint8ClampedArray, index: Uint8Array, colors: readonly number[][]): number {
  const limit = GIF_BAD_DISTANCE * GIF_BAD_DISTANCE
  let bad = 0
  let checked = 0
  for (let p = 0; p < index.length; p += FIT_STRIDE) {
    const c = colors[index[p]!]!
    const o = p * 4
    const dr = rgba[o]! - c[0]!
    const dg = rgba[o + 1]! - c[1]!
    const db = rgba[o + 2]! - c[2]!
    if (dr * dr + dg * dg + db * db > limit) bad++
    checked++
  }
  return checked === 0 ? 0 : bad / checked
}

function buildPalette(rgba: Uint8Array | Uint8ClampedArray): Palette {
  // 255 colours leave one slot for the transparent index used by frame differencing.
  const colors = quantize(rgba, 255)
  if (colors.length === 0) colors.push([0, 0, 0])
  const base = badlyMatchedFraction(rgba, applyPalette(rgba, colors), colors)
  return { colors, table: [...colors, [0, 0, 0]], transparent: colors.length, base }
}

/**
 * GIF writer tuned for replays, where most of the picture holds still from frame to frame:
 *
 * - One global palette, quantised from a sample of frames spread across the export. When a
 *   frame no longer fits it (a scene change: more than `refreshFraction` of its pixels far
 *   from every palette colour), a palette is built from that frame and written as a local
 *   colour table on the frames that need it.
 * - Frame differencing: every frame after the first only stores the pixels whose colour
 *   changed; the rest are the transparent index and the previous frame stays visible
 *   (disposal "do not dispose"), so the unchanged background costs almost nothing.
 * - Identical consecutive frames are merged into one image with a longer delay.
 *
 * Delays come from gifFrameDelayMs, so the GIF keeps real time whatever was merged.
 */
export function createGifWriter(width: number, height: number, fps: number, opts: GifWriterOptions = {}): GifWriter {
  const enc = GIFEncoder()
  const pixels = width * height
  const refresh = opts.refreshFraction ?? GIF_REFRESH_FRACTION
  let global: Palette | null = opts.sample && opts.sample.length > 0 ? buildPalette(concatFrames(opts.sample)) : null
  let local: Palette | null = null
  /** colour currently shown at each pixel, as 0x1RRGGBB (0 = nothing drawn yet) */
  const shown = new Uint32Array(pixels)
  let pending: Pending | null = null
  let frames = 0
  let written = 0
  let palettes = global ? 1 : 0

  const limit = (p: Palette) => Math.max(refresh, p.base * 2)
  const write = (f: Pending) => {
    const first = written === 0
    enc.writeFrame(f.index, width, height, {
      palette: first ? (global as Palette).table : f.palette,
      delay: f.delay,
      repeat: 0,
      transparent: f.transparent !== null,
      transparentIndex: f.transparent ?? 0,
      dispose: 1,
    })
    written++
  }

  return {
    addFrame(rgba) {
      if (rgba.length !== pixels * 4) throw new Error(`GIF frame has ${rgba.length} bytes, expected ${pixels * 4}`)
      const delay = gifFrameDelayMs(frames, fps)
      frames++
      if (!global) {
        global = buildPalette(rgba)
        palettes++
      }
      let pal: Palette = global
      let index = applyPalette(rgba, pal.colors)
      if (badlyMatchedFraction(rgba, index, pal.colors) > limit(pal)) {
        // Scene change: try the last refreshed palette, then build one from this frame.
        let fits = false
        if (local) {
          const li = applyPalette(rgba, local.colors)
          if (badlyMatchedFraction(rgba, li, local.colors) <= limit(local)) {
            pal = local
            index = li
            fits = true
          }
        }
        if (!fits) {
          local = buildPalette(rgba)
          palettes++
          pal = local
          index = applyPalette(rgba, pal.colors)
        }
      }

      const firstImage = pending === null && written === 0
      // The first image's palette is the file's global colour table.
      if (firstImage && pal !== global) {
        global = pal
        local = null
      }
      let changed = 0
      for (let p = 0; p < pixels; p++) {
        const c = pal.colors[index[p]!]!
        const packed = 0x1000000 | (c[0]! << 16) | (c[1]! << 8) | c[2]!
        if (!firstImage && shown[p] === packed) index[p] = pal.transparent
        else {
          shown[p] = packed
          changed++
        }
      }

      if (!firstImage && changed === 0 && pending && pending.delay + delay <= MAX_DELAY_MS) {
        pending.delay += delay
        return
      }
      if (pending) write(pending)
      pending = {
        index,
        palette: pal === global ? undefined : pal.table,
        transparent: firstImage ? null : pal.transparent,
        delay,
      }
    },
    finish() {
      if (pending) write(pending)
      pending = null
      enc.finish()
      return enc.bytes()
    },
    get frames() {
      return frames
    },
    get written() {
      return written + (pending ? 1 : 0)
    },
    get palettes() {
      return palettes
    },
  }
}

/** Indices of up to `count` plan frames spread evenly from the first to the last. */
export function paletteSampleFrames(plan: FramePlan, count: number = GIF_PALETTE_SAMPLES): number[] {
  const k = Math.max(1, Math.min(plan.frames, Math.floor(count)))
  if (k === 1) return [plan.first]
  const out: number[] = []
  for (let j = 0; j < k; j++) {
    const n = plan.first + Math.round((j * (plan.frames - 1)) / (k - 1))
    if (out[out.length - 1] !== n) out.push(n)
  }
  return out
}

/** A drawing surface the GIF path scales each frame onto and reads pixels back from. */
export interface GifScratch {
  draw(source: CanvasImageSource, width: number, height: number): void
  read(width: number, height: number): Uint8ClampedArray
}

export function browserScratch(width: number, height: number): GifScratch {
  const canvas: HTMLCanvasElement | OffscreenCanvas =
    typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(width, height) : Object.assign(document.createElement('canvas'), { width, height })
  const ctx = canvas.getContext('2d', { willReadFrequently: true }) as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null
  if (!ctx) throw new Error('A 2D canvas is not available, so the GIF cannot be encoded.')
  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = 'high'
  return {
    draw: (source, w, h) => ctx.drawImage(source, 0, 0, w, h),
    read: (w, h) => ctx.getImageData(0, 0, w, h).data,
  }
}

/**
 * Encode the planned frames as a looping GIF. The canvas is downscaled to at most
 * GIF_MAX_WIDTH pixels wide (GIFs are large); the caller's canvas is left untouched.
 *
 * A few frames spread across the plan are drawn first (through Player.renderFrame, like
 * every other frame) to build the global palette; then every planned frame is drawn in
 * order and written.
 */
export async function encodeGif(
  req: ExportRequest,
  plan: FramePlan,
  makeScratch: (w: number, h: number) => GifScratch = browserScratch,
  yielder?: () => Promise<void>,
): Promise<Blob> {
  const { width, height } = gifSize(req.canvas.width, req.canvas.height)
  const scratch = makeScratch(width, height)
  const sample: Uint8ClampedArray[] = []
  for (const n of paletteSampleFrames(plan)) {
    throwIfAborted(req.signal)
    req.player.renderFrame(n, req.fps)
    scratch.draw(req.canvas, width, height)
    sample.push(scratch.read(width, height).slice())
    await (yielder ?? defaultYield)()
  }
  const writer = createGifWriter(width, height, req.fps, { sample })
  sample.length = 0
  await runFrameLoop(req, plan, {
    yielder,
    onFrame: () => {
      scratch.draw(req.canvas, width, height)
      writer.addFrame(scratch.read(width, height))
    },
  })
  return new Blob([writer.finish() as BlobPart], { type: 'image/gif' })
}
