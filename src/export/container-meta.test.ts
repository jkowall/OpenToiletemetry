/**
 * export-01: an exported MP4 or WebM must not record when the export was made, nor the
 * muxer's version. The files are muxed here with the same Output setup and post-processing
 * encodeVideo uses (fake VP9 packets, so no WebCodecs encoder is needed), then the container
 * metadata is parsed.
 */
import { describe, expect, it } from 'vitest'
import * as mb from 'mediabunny'
import { createMuxerFormat, createMuxerOutput, scrubMuxerVersion } from './video.ts'

async function mux(format: 'mp4' | 'webm', opts: { reproducible: boolean }): Promise<Uint8Array> {
  const target = new mb.BufferTarget()
  const output = opts.reproducible
    ? // The same four arguments encodeVideo passes.
      createMuxerOutput(mb, format, target, createMuxerFormat(mb, format))
    : new mb.Output({ format: format === 'mp4' ? new mb.Mp4OutputFormat({ fastStart: 'in-memory' }) : new mb.WebMOutputFormat(), target })
  const src = new mb.EncodedVideoPacketSource('vp9')
  output.addVideoTrack(src, { frameRate: 30 })
  await output.start()
  for (let i = 0; i < 3; i++) {
    const pkt = new mb.EncodedPacket(new Uint8Array([0x82, 0x49, 0x83, 0x42, 0, 1, 2, 3]), i === 0 ? 'key' : 'delta', i / 30, 1 / 30)
    await src.add(pkt, i === 0 ? { decoderConfig: { codec: 'vp09.00.10.08', codedWidth: 320, codedHeight: 180 } } : undefined)
  }
  await output.finalize()
  const bytes = new Uint8Array(target.buffer!)
  return opts.reproducible ? scrubMuxerVersion(bytes) : bytes
}

// ------------------------------------------------------------------ ISO BMFF (MP4)

interface Box {
  type: string
  start: number
  end: number
  body: number
}

const CONTAINERS = new Set(['moov', 'trak', 'mdia', 'minf', 'stbl', 'udta'])

function boxes(b: Uint8Array, start = 0, end = b.length, out: Box[] = []): Box[] {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength)
  let p = start
  while (p + 8 <= end) {
    let size = dv.getUint32(p)
    const type = String.fromCharCode(...b.subarray(p + 4, p + 8))
    let body = p + 8
    if (size === 1) {
      size = Number(dv.getBigUint64(p + 8))
      body = p + 16
    } else if (size === 0) size = end - p
    if (size < 8 || p + size > end) break
    out.push({ type, start: p, end: p + size, body })
    if (CONTAINERS.has(type)) boxes(b, body, p + size, out)
    p += size
  }
  return out
}

/** creation and modification time (seconds since 1904) of an mvhd, tkhd or mdhd box. */
function times(b: Uint8Array, box: Box): { creation: number; modification: number } {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength)
  const version = b[box.body]!
  const at = box.body + 4
  return version === 1
    ? { creation: Number(dv.getBigUint64(at)), modification: Number(dv.getBigUint64(at + 8)) }
    : { creation: dv.getUint32(at), modification: dv.getUint32(at + 4) }
}

function latin1(b: Uint8Array): string {
  return Array.from(b, (c) => String.fromCharCode(c)).join('')
}

// ------------------------------------------------------------------ EBML (WebM)

function vint(b: Uint8Array, p: number, keepMarker: boolean): { value: number; len: number } {
  const first = b[p]!
  let len = 1
  while (len <= 8 && !(first & (0x80 >> (len - 1)))) len++
  let value = keepMarker ? first : first & (0xff >> len)
  for (let i = 1; i < len; i++) value = value * 256 + b[p + i]!
  return { value, len }
}

const EBML_SEGMENT = 0x18538067
const EBML_INFO = 0x1549a966
const DATE_UTC = 0x4461
const MUXING_APP = 0x4d80
const WRITING_APP = 0x5741

/** The children of the Segment Info element: id to raw bytes. */
function webmInfo(b: Uint8Array): Map<number, Uint8Array> {
  let p = 0
  // EBML header
  const h = vint(b, p, true)
  const hs = vint(b, p + h.len, false)
  p += h.len + hs.len + hs.value
  const seg = vint(b, p, true)
  expect(seg.value).toBe(EBML_SEGMENT)
  const segSize = vint(b, p + seg.len, false)
  p += seg.len + segSize.len
  for (;;) {
    const id = vint(b, p, true)
    const size = vint(b, p + id.len, false)
    const body = p + id.len + size.len
    if (id.value === EBML_INFO) {
      const out = new Map<number, Uint8Array>()
      let q = body
      while (q < body + size.value) {
        const cid = vint(b, q, true)
        const cs = vint(b, q + cid.len, false)
        const cb = q + cid.len + cs.len
        out.set(cid.value, b.subarray(cb, cb + cs.value))
        q = cb + cs.value
      }
      return out
    }
    p = body + size.value
    if (p >= b.length) throw new Error('no Info element')
  }
}

const VERSION_RE = /v?\d+\.\d+\.\d+/

describe('export-01: container metadata carries no export time and no muxer version', () => {
  it('reproduces the finding without the fix: an MP4 records the wall clock and the version', async () => {
    const b = await mux('mp4', { reproducible: false })
    const mvhd = boxes(b).find((x) => x.type === 'mvhd')!
    expect(times(b, mvhd).creation).toBeGreaterThan(0)
    expect(latin1(b)).toMatch(/Mediabunny v\d+\.\d+\.\d+/)
  })

  it('MP4: mvhd, tkhd and mdhd creation and modification times are the fixed value 0', async () => {
    const b = await mux('mp4', { reproducible: true })
    const all = boxes(b)
    const timed = all.filter((x) => x.type === 'mvhd' || x.type === 'tkhd' || x.type === 'mdhd')
    expect(timed.map((x) => x.type).sort()).toEqual(['mdhd', 'mvhd', 'tkhd'])
    for (const box of timed) expect(times(b, box)).toEqual({ creation: 0, modification: 0 })
  })

  it('MP4: the compressor name names no muxer version; the file is the same on every run', async () => {
    const b = await mux('mp4', { reproducible: true })
    const moov = all(b, 'moov')
    expect(latin1(b.subarray(moov.start, moov.end))).not.toMatch(VERSION_RE)
    // Same input, two runs, identical bytes: nothing time- or run-dependent is embedded.
    const again = await mux('mp4', { reproducible: true })
    expect(Buffer.from(again).equals(Buffer.from(b))).toBe(true)
  })

  it('WebM: no DateUTC element; MuxingApp and WritingApp carry no version', async () => {
    const b = await mux('webm', { reproducible: true })
    const info = webmInfo(b)
    expect(info.has(DATE_UTC)).toBe(false)
    for (const id of [MUXING_APP, WRITING_APP]) {
      const text = latin1(info.get(id)!).replace(/\0+$/, '')
      expect(text).toBe('Mediabunny')
      expect(text).not.toMatch(VERSION_RE)
    }
    const again = await mux('webm', { reproducible: true })
    expect(Buffer.from(again).equals(Buffer.from(b))).toBe(true)
  })

  it('WebM without the fix writes DateUTC (the finding)', async () => {
    const info = webmInfo(await mux('webm', { reproducible: false }))
    expect(info.has(DATE_UTC)).toBe(true)
  })

  it('scrubMuxerVersion leaves other bytes alone', () => {
    const b = new TextEncoder().encode('abc\u0012Mediabunny v1.66.6xyz')
    const out = latin1(scrubMuxerVersion(b))
    expect(out).toBe('abc\u000aMediabunny\0\0\0\0\0\0\0\0xyz')
    expect(latin1(scrubMuxerVersion(new TextEncoder().encode('nothing here')))).toBe('nothing here')
  })
})

function all(b: Uint8Array, type: string): Box {
  const box = boxes(b).find((x) => x.type === type)
  if (!box) throw new Error(`no ${type}`)
  return box
}
