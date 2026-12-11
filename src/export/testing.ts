/** Test helpers: a fake Player, a fake canvas and a minimal script. Not part of the public API. */
import { tickForFrame } from '../contracts/emission.ts'
import type { ExportRequest } from '../contracts/export.ts'
import type { FlushScript } from '../contracts/script.ts'
import type { Player, SimSnapshot } from '../contracts/sim.ts'

export function fakeScript(over: Partial<FlushScript> = {}): FlushScript {
  return {
    version: 1,
    sessionId: 'synthetic-session-id',
    seed: 7,
    posture: 'seated',
    dropHeightCm: 40,
    durationS: 10,
    realDurationS: 10,
    timeline: [
      { simT: 0, realT: 0 },
      { simT: 10, realT: 10 },
    ],
    events: [
      { kind: 'urine', t0: 1, t1: 3, curve: [{ t: 1, q: 0 }, { t: 2, q: 20 }, { t: 3, q: 0 }], colorHex: '#e8d44d', volumeMl: 40 },
    ] as unknown as FlushScript['events'],
    hud: [],
    disclaimer: 'Illustration built from your own data. Modeled parts are marked.',
    demo: false,
    ...over,
  } as FlushScript
}

export interface FakePlayer extends Player {
  calls: { n: number; fps: number }[]
}

export function fakePlayer(script: FlushScript, onRender?: (n: number, fps: number) => void): FakePlayer {
  const calls: { n: number; fps: number }[] = []
  const player = {
    script,
    durationS: script.durationS,
    time: 0,
    playing: false,
    calls,
    play() {},
    pause() {},
    seek() {},
    setSkin() {},
    setOptions() {},
    onFrame: () => () => {},
    renderFrame(n: number, fps: number): SimSnapshot {
      calls.push({ n, fps })
      onRender?.(n, fps)
      const tick = tickForFrame(n, fps, script.durationS)
      return { t: tick / 120, tick } as unknown as SimSnapshot
    },
    destroy() {},
  }
  return player as unknown as FakePlayer
}

export function fakeRequest(over: Partial<ExportRequest> = {}): ExportRequest & { player: FakePlayer } {
  const script = over.script ?? fakeScript()
  const player = (over.player as FakePlayer | undefined) ?? fakePlayer(script)
  return {
    player,
    canvas: { width: 960, height: 540 } as unknown as HTMLCanvasElement,
    script,
    format: 'mp4',
    fps: 30,
    ...over,
  } as ExportRequest & { player: FakePlayer }
}

export const noYield = async (): Promise<void> => {}

export interface DecodedGifFrame {
  /** composited RGBA of the whole canvas after this image was drawn */
  rgba: Uint8ClampedArray
  delayCs: number
  transparent: boolean
  dispose: number
  localPalette: boolean
}

/**
 * Minimal GIF89a decoder for tests: walks the blocks, LZW-decodes every image and
 * composites it (disposal 0/1 keep the canvas, 2 clears the image area), so tests can
 * check what a viewer would actually show. Interlaced images are not supported.
 */
export function decodeGif(bytes: Uint8Array): { width: number; height: number; globalPalette: number; frames: DecodedGifFrame[] } {
  const u16 = (p: number) => bytes[p]! | (bytes[p + 1]! << 8)
  const width = u16(6)
  const height = u16(8)
  let p = 13
  const flags = bytes[10]!
  let gct: number[][] = []
  const readTable = (size: number) => {
    const t: number[][] = []
    for (let i = 0; i < size; i++) t.push([bytes[p + i * 3]!, bytes[p + i * 3 + 1]!, bytes[p + i * 3 + 2]!])
    p += size * 3
    return t
  }
  if (flags & 0x80) gct = readTable(1 << ((flags & 7) + 1))
  const canvas = new Uint8ClampedArray(width * height * 4)
  const frames: DecodedGifFrame[] = []
  let gce = { delay: 0, transparent: false, tIndex: 0, dispose: 0 }
  const subBlocks = (): Uint8Array => {
    const parts: number[] = []
    while (bytes[p] !== 0) {
      const n = bytes[p]!
      for (let i = 1; i <= n; i++) parts.push(bytes[p + i]!)
      p += n + 1
    }
    p++
    return Uint8Array.from(parts)
  }
  while (p < bytes.length) {
    const b = bytes[p]!
    if (b === 0x3b) break
    if (b === 0x21) {
      const label = bytes[p + 1]!
      p += 2
      const data = subBlocks()
      if (label === 0xf9) {
        gce = { dispose: (data[0]! >> 2) & 7, transparent: (data[0]! & 1) === 1, delay: data[1]! | (data[2]! << 8), tIndex: data[3]! }
      }
    } else if (b === 0x2c) {
      const x = u16(p + 1)
      const y = u16(p + 3)
      const w = u16(p + 5)
      const h = u16(p + 7)
      const lf = bytes[p + 9]!
      p += 10
      const table = lf & 0x80 ? readTable(1 << ((lf & 7) + 1)) : gct
      const minCode = bytes[p++]!
      const index = lzwDecode(subBlocks(), minCode, w * h)
      for (let j = 0; j < w * h; j++) {
        const ci = index[j]!
        if (gce.transparent && ci === gce.tIndex) continue
        const c = table[ci] ?? [0, 0, 0]
        const o = ((y + Math.floor(j / w)) * width + x + (j % w)) * 4
        canvas[o] = c[0]!
        canvas[o + 1] = c[1]!
        canvas[o + 2] = c[2]!
        canvas[o + 3] = 255
      }
      frames.push({ rgba: canvas.slice(), delayCs: gce.delay, transparent: gce.transparent, dispose: gce.dispose, localPalette: (lf & 0x80) !== 0 })
      if (gce.dispose === 2) {
        for (let j = 0; j < w * h; j++) canvas.fill(0, ((y + Math.floor(j / w)) * width + x + (j % w)) * 4, ((y + Math.floor(j / w)) * width + x + (j % w)) * 4 + 4)
      }
      gce = { delay: 0, transparent: false, tIndex: 0, dispose: 0 }
    } else throw new Error(`unexpected GIF block 0x${b.toString(16)} at ${p}`)
  }
  return { width, height, globalPalette: gct.length, frames }
}

function lzwDecode(data: Uint8Array, minCode: number, pixels: number): Uint8Array {
  const out = new Uint8Array(pixels)
  const clear = 1 << minCode
  const eoi = clear + 1
  let size = minCode + 1
  let dict: number[][] = []
  const reset = () => {
    dict = []
    for (let i = 0; i < clear; i++) dict.push([i])
    dict.push([], [])
    size = minCode + 1
  }
  reset()
  let bit = 0
  let at = 0
  let prev: number[] | null = null
  const read = () => {
    let v = 0
    for (let i = 0; i < size; i++) {
      const byte = data[(bit + i) >> 3] ?? 0
      v |= ((byte >> ((bit + i) & 7)) & 1) << i
    }
    bit += size
    return v
  }
  while (bit + size <= data.length * 8) {
    const code = read()
    if (code === clear) {
      reset()
      prev = null
      continue
    }
    if (code === eoi) break
    let entry: number[]
    if (code < dict.length) entry = dict[code]!
    else if (prev) entry = [...prev, prev[0]!]
    else throw new Error('bad LZW stream')
    for (const v of entry) if (at < pixels) out[at++] = v
    if (prev) dict.push([...prev, entry[0]!])
    prev = entry
    if (dict.length === 1 << size && size < 12) size++
  }
  if (at !== pixels) throw new Error(`LZW decoded ${at} of ${pixels} pixels`)
  return out
}
