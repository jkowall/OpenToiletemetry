import { describe, expect, it } from 'vitest'
import { GIF_MAX_FPS, createGifWriter, encodeGif, gifFrameDelayMs, gifSize, paletteSampleFrames } from './gif.ts'
import type { GifScratch } from './gif.ts'
import { planFrames } from './plan.ts'
import { decodeGif, fakeRequest, fakeScript, noYield } from './testing.ts'

function solid(w: number, h: number, rgb: [number, number, number]): Uint8ClampedArray {
  const a = new Uint8ClampedArray(w * h * 4)
  for (let i = 0; i < w * h; i++) a.set([rgb[0], rgb[1], rgb[2], 255], i * 4)
  return a
}

/** Counts image descriptors (0x2C) by walking the GIF blocks, so pixel data cannot fake a match. */
function countFrames(bytes: Uint8Array): number {
  let p = 13
  const flags = bytes[10]!
  if (flags & 0x80) p += 3 * (1 << ((flags & 7) + 1))
  let frames = 0
  const skipSub = () => {
    while (bytes[p] !== 0) p += bytes[p]! + 1
    p++
  }
  while (p < bytes.length) {
    const b = bytes[p]!
    if (b === 0x3b) break
    if (b === 0x21) {
      p += 2
      skipSub()
    } else if (b === 0x2c) {
      frames++
      const lf = bytes[p + 9]!
      p += 10
      if (lf & 0x80) p += 3 * (1 << ((lf & 7) + 1))
      p++ // LZW min code size
      skipSub()
    } else throw new Error(`unexpected block 0x${b.toString(16)} at ${p}`)
  }
  return frames
}

describe('gifSize', () => {
  it('caps width at 480 and keeps the aspect ratio', () => {
    expect(gifSize(960, 540)).toEqual({ width: 480, height: 270 })
    expect(gifSize(1200, 630)).toEqual({ width: 480, height: 252 })
  })
  it('never upscales', () => {
    expect(gifSize(320, 200)).toEqual({ width: 320, height: 200 })
  })
})

describe('gifFrameDelayMs', () => {
  it('uses whole hundredths that add up to real time', () => {
    for (const fps of [15, 30, 24, 50]) {
      let total = 0
      for (let i = 0; i < fps * 4; i++) {
        const d = gifFrameDelayMs(i, fps)
        expect(d % 10).toBe(0)
        total += d
      }
      expect(total).toBe(4000)
    }
    expect([0, 1, 2].map((i) => gifFrameDelayMs(i, 15))).toEqual([70, 60, 70])
  })
  it('never goes under 2/100 s', () => {
    expect(gifFrameDelayMs(0, 120)).toBeGreaterThanOrEqual(20)
    expect(GIF_MAX_FPS).toBe(50)
  })
})

/** Delay (hundredths) of every Graphic Control Extension, in order. */
function delays(bytes: Uint8Array): number[] {
  const out: number[] = []
  for (let p = 0; p < bytes.length - 5; p++) {
    if (bytes[p] === 0x21 && bytes[p + 1] === 0xf9 && bytes[p + 2] === 4) out.push(bytes[p + 4]! | (bytes[p + 5]! << 8))
  }
  return out
}

describe('createGifWriter', () => {
  it('writes a valid GIF89a with the right size and frame count', () => {
    const w = createGifWriter(16, 12, 15)
    w.addFrame(solid(16, 12, [255, 0, 0]))
    w.addFrame(solid(16, 12, [0, 255, 0]))
    w.addFrame(solid(16, 12, [0, 0, 255]))
    const bytes = w.finish()
    expect(new TextDecoder().decode(bytes.slice(0, 6))).toBe('GIF89a')
    expect(bytes[6]! | (bytes[7]! << 8)).toBe(16)
    expect(bytes[8]! | (bytes[9]! << 8)).toBe(12)
    expect(bytes[bytes.length - 1]).toBe(0x3b)
    expect(w.frames).toBe(3)
    expect(countFrames(bytes)).toBe(3)
    expect(delays(bytes)).toEqual([7, 6, 7])
  })

  it('rejects a frame of the wrong size', () => {
    const w = createGifWriter(4, 4, 15)
    expect(() => w.addFrame(new Uint8ClampedArray(10))).toThrow(/expected 64/)
  })
})

describe('encodeGif', () => {
  it('draws every planned frame through the player, scaled to 480 wide', async () => {
    const script = fakeScript({ durationS: 1 })
    const req = fakeRequest({ script, format: 'gif', fps: 15 })
    const plan = planFrames(script, 15)
    const sizes: [number, number][] = []
    const scratch = (w: number, h: number): GifScratch => ({
      draw: (_src, dw, dh) => sizes.push([dw, dh]),
      read: () => scene(w, h, sizes.length),
    })
    const blob = await encodeGif(req, plan, scratch, noYield)
    const bytes = new Uint8Array(await blob.arrayBuffer())
    expect(blob.type).toBe('image/gif')
    expect(plan.frames).toBe(16)
    // Palette sample frames first (spread over the plan), then every planned frame in order.
    const sampled = paletteSampleFrames(plan)
    expect(req.player.calls.map((c) => c.n)).toEqual([...sampled, ...Array.from({ length: 16 }, (_, i) => i)])
    expect(req.player.calls.every((c) => c.fps === 15)).toBe(true)
    expect(sizes[0]).toEqual([480, 270])
    expect(countFrames(bytes)).toBe(16)
  })
})

/** A replay-like frame: a dark gradient background, a light text band and a moving block. */
function scene(w: number, h: number, t: number, extra?: { color: [number, number, number]; size: number }): Uint8ClampedArray {
  const a = new Uint8ClampedArray(w * h * 4)
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 4
      a[o] = 20 + Math.round((x / w) * 40)
      a[o + 1] = 30 + Math.round((y / h) * 40)
      a[o + 2] = 60
      a[o + 3] = 255
      // "disclaimer" band: a light stripe with dark glyph-like dots
      if (y >= h - 8 && y < h - 2) {
        const ink = (x * 7 + y * 3) % 5 === 0
        a[o] = ink ? 30 : 230
        a[o + 1] = ink ? 30 : 230
        a[o + 2] = ink ? 30 : 235
      }
    }
  const bx = (t * 3) % (w - 8)
  for (let y = 4; y < 12; y++)
    for (let x = bx; x < bx + 8; x++) a.set([240, 210, 60, 255], (y * w + x) * 4)
  if (extra) {
    for (let y = 14; y < 14 + extra.size; y++)
      for (let x = 10; x < 10 + extra.size; x++) a.set([...extra.color, 255], (y * w + x) * 4)
  }
  return a
}

function maxError(a: Uint8ClampedArray, b: Uint8ClampedArray): number {
  let m = 0
  for (let i = 0; i < a.length; i += 4) {
    const d = Math.hypot(a[i]! - b[i]!, a[i + 1]! - b[i + 1]!, a[i + 2]! - b[i + 2]!)
    if (d > m) m = d
  }
  return m
}

describe('createGifWriter size reduction', () => {
  const W = 96
  const H = 54

  it('composites back to every input frame (frame differencing with transparency is lossless over the palette)', () => {
    const input = Array.from({ length: 12 }, (_, t) => scene(W, H, t))
    const w = createGifWriter(W, H, 15, { sample: [input[0]!, input[11]!] })
    for (const f of input) w.addFrame(f)
    const gif = decodeGif(w.finish())
    expect(gif.frames).toHaveLength(12)
    expect(gif.globalPalette).toBeLessThanOrEqual(256)
    gif.frames.forEach((f, i) => {
      expect(maxError(f.rgba, input[i]!)).toBeLessThan(20)
      expect(f.dispose).toBe(1)
      expect(f.transparent).toBe(i > 0)
      expect(f.localPalette).toBe(false)
    })
  })

  it('stores only changed pixels, so a mostly static clip is far smaller than full frames', () => {
    const input = Array.from({ length: 30 }, (_, t) => scene(W, H, t))
    const w = createGifWriter(W, H, 15, { sample: [input[0]!] })
    for (const f of input) w.addFrame(f)
    const diffed = w.finish().length
    // reference: the same frames written whole, each with its own palette (the old writer)
    let whole = 0
    for (const f of input) {
      const one = createGifWriter(W, H, 15)
      one.addFrame(f)
      whole += one.finish().length
    }
    expect(diffed).toBeLessThan(whole / 3)
  })

  it('merges identical consecutive frames into one image with the summed delay', () => {
    const a = scene(W, H, 0)
    const b = scene(W, H, 5)
    const w = createGifWriter(W, H, 15)
    for (const f of [a, a, a, a, b, b, a]) w.addFrame(f)
    const bytes = w.finish()
    expect(w.frames).toBe(7)
    expect(w.written).toBe(3)
    const gif = decodeGif(bytes)
    expect(gif.frames.map((f) => f.delayCs)).toEqual([7 + 6 + 7 + 7, 6 + 7, 7])
    // real time is kept: 7 frames at 15 fps
    expect(gif.frames.reduce((s, f) => s + f.delayCs, 0)).toBe(Math.round((7 * 100) / 15))
    expect(maxError(gif.frames[2]!.rgba, a)).toBeLessThan(20)
  })

  it('refreshes the palette on a scene change the global palette cannot show', () => {
    const calm = Array.from({ length: 4 }, (_, t) => scene(W, H, t))
    const flash = Array.from({ length: 3 }, (_, t) => scene(W, H, 4 + t, { color: [200, 30, 220], size: 20 }))
    const w = createGifWriter(W, H, 15, { sample: [calm[0]!] })
    for (const f of [...calm, ...flash, calm[0]!]) w.addFrame(f)
    const gif = decodeGif(w.finish())
    expect(w.palettes).toBe(2)
    const magenta = (f: Uint8ClampedArray) => {
      const o = (20 * W + 20) * 4
      return Math.hypot(f[o]! - 200, f[o + 1]! - 30, f[o + 2]! - 220)
    }
    for (let i = 4; i < 7; i++) {
      expect(gif.frames[i]!.localPalette).toBe(true)
      expect(magenta(gif.frames[i]!.rgba)).toBeLessThan(20)
    }
    // back on the global palette afterwards, and the picture is right again
    expect(gif.frames[7]!.localPalette).toBe(false)
    expect(maxError(gif.frames[7]!.rgba, calm[0]!)).toBeLessThan(20)
  })

  it('keeps a light text band legible: glyph and background stay far apart after quantisation', () => {
    const input = Array.from({ length: 5 }, (_, t) => scene(W, H, t))
    const w = createGifWriter(W, H, 15, { sample: input })
    for (const f of input) w.addFrame(f)
    const last = decodeGif(w.finish()).frames[4]!.rgba
    for (let y = H - 8; y < H - 2; y++)
      for (let x = 0; x < W; x++) {
        const o = (y * W + x) * 4
        const ink = (x * 7 + y * 3) % 5 === 0
        expect(Math.abs(last[o]! - (ink ? 30 : 230))).toBeLessThan(20)
      }
  })

  it('uses a palette from the first frame when no sample is given', () => {
    const w = createGifWriter(W, H, 15)
    w.addFrame(scene(W, H, 0))
    expect(w.palettes).toBe(1)
    expect(decodeGif(w.finish()).frames).toHaveLength(1)
  })
})

describe('paletteSampleFrames', () => {
  it('spreads up to ten frames from the first to the last planned frame', () => {
    expect(paletteSampleFrames({ frames: 151, first: 0, last: 150 })).toEqual([0, 17, 33, 50, 67, 83, 100, 117, 133, 150])
    expect(paletteSampleFrames({ frames: 3, first: 40, last: 42 })).toEqual([40, 41, 42])
    expect(paletteSampleFrames({ frames: 1, first: 9, last: 9 })).toEqual([9])
  })
})
