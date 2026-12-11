/**
 * An export aborted while the muxer finalises must never hand back a Blob. mediabunny is
 * replaced by a minimal fake (node has no WebCodecs); the fake's finalize() aborts the
 * request, which is the last await before the Blob is built.
 */
import { describe, expect, it, vi } from 'vitest'

const state = { abortDuringFinalize: null as AbortController | null, cancelled: 0 }

vi.mock('mediabunny', () => {
  class BufferTarget {
    buffer: ArrayBuffer | null = null
  }
  class Fmt {
    getSupportedVideoCodecs(): string[] {
      return ['avc', 'vp9']
    }
    getSupportedAudioCodecs(): string[] {
      return ['aac', 'opus']
    }
  }
  class Output {
    target: BufferTarget
    constructor(opts: { target: BufferTarget }) {
      this.target = opts.target
    }
    setMetadataTags(): void {}
    addVideoTrack(): void {}
    addAudioTrack(): void {}
    async start(): Promise<void> {}
    async finalize(): Promise<void> {
      this.target.buffer = new Uint8Array([1, 2, 3, 4]).buffer
      state.abortDuringFinalize?.abort()
    }
    async cancel(): Promise<void> {
      state.cancelled++
    }
  }
  class CanvasSource {
    async add(): Promise<void> {}
    close(): void {}
  }
  return {
    BufferTarget,
    Output,
    Mp4OutputFormat: Fmt,
    WebMOutputFormat: Fmt,
    CanvasSource,
    AudioSampleSource: CanvasSource,
    QUALITY_HIGH: 1,
    QUALITY_MEDIUM: 1,
    getFirstEncodableVideoCodec: async (codecs: string[]) => codecs[0] ?? null,
    getFirstEncodableAudioCodec: async (codecs: string[]) => codecs[0] ?? null,
  }
})

const { encodeVideo } = await import('./video.ts')
const { fakeRequest, noYield } = await import('./testing.ts')

describe('encodeVideo: abort after finalize', () => {
  it('returns a Blob when nothing aborts (the fake muxer works)', async () => {
    state.abortDuringFinalize = null
    const r = await encodeVideo(fakeRequest(), 'mp4', { frames: 2, first: 0, last: 1 }, null, noYield)
    expect(r.blob).toBeInstanceOf(Blob)
  })

  it('an abort that lands during output.finalize() rejects with AbortError and returns no Blob', async () => {
    const ac = new AbortController()
    state.abortDuringFinalize = ac
    const done = encodeVideo(fakeRequest({ signal: ac.signal }), 'mp4', { frames: 2, first: 0, last: 1 }, null, noYield)
    await expect(done).rejects.toMatchObject({ name: 'AbortError' })
    state.abortDuringFinalize = null
  })
})
