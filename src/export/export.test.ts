import { describe, expect, it } from 'vitest'
import { tickForFrame } from '../contracts/emission.ts'
import { effectiveFps, pngFrame, runExport } from './index.ts'
import type { ExportDeps } from './index.ts'
import { planFrames } from './plan.ts'
import { AudioMuxError } from './video.ts'
import { fakeRequest, fakeScript } from './testing.ts'

const blob = (t: string) => new Blob(['x'], { type: t })

function deps(over: Partial<ExportDeps> = {}): ExportDeps {
  return {
    encodeVideo: async () => ({ blob: blob('video/mp4'), audio: false }),
    encodeGif: async () => blob('image/gif'),
    encodePng: async () => blob('image/png'),
    renderAudio: () => null,
    ...over,
  }
}

describe('effectiveFps', () => {
  it('uses format defaults for missing fps and caps gif at 50', () => {
    expect(effectiveFps('mp4', 0)).toBe(30)
    expect(effectiveFps('webm', Number.NaN)).toBe(30)
    expect(effectiveFps('gif', -1)).toBe(15)
    expect(effectiveFps('gif', 60)).toBe(50)
    expect(effectiveFps('mp4', 60)).toBe(60)
  })
})

describe('runExport', () => {
  it('plans a 60 fps gif request at the 50 fps gif ceiling', async () => {
    let fps = 0
    const res = await runExport(
      fakeRequest({ script: fakeScript({ durationS: 2 }), format: 'gif', fps: 60 }),
      deps({ encodeGif: async (r) => ((fps = r.fps), blob('image/gif')) }),
    )
    expect(fps).toBe(50)
    expect(res.frames).toBe(101)
  })

  it('renders the urine trickle when fx is an empty list, and stays silent for null or omitted fx', async () => {
    const script = fakeScript({ durationS: 4 })
    const got: (Float32Array | null)[] = []
    // Only the encoder is faked: the default renderAudio (src/audio) runs for real.
    const encodeVideo: ExportDeps['encodeVideo'] = async (_r, _f, _p, a) => (got.push(a?.samples ?? null), { blob: blob('video/mp4'), audio: a !== null })
    const empty = await runExport(fakeRequest({ script, fx: [] }), { encodeVideo })
    expect(empty.audio).toBe(true)
    expect(got[0]!.length).toBe(Math.round((121 / 30) * 48000))
    expect(got[0]!.some((v) => v !== 0)).toBe(true)
    const none = await runExport(fakeRequest({ script, fx: null }), { encodeVideo })
    const omitted = await runExport(fakeRequest({ script }), { encodeVideo })
    expect([none.audio, omitted.audio]).toEqual([false, false])
    expect(got.slice(1)).toEqual([null, null])
  })

  it('names, types and counts a demo mp4', async () => {
    const script = fakeScript({ demo: true, durationS: 2 })
    const res = await runExport(fakeRequest({ script, format: 'mp4', fps: 30 }), deps())
    expect(res.fileName).toBe('opentoiletemetry-demo-replay.mp4')
    expect(res.mimeType).toBe('video/mp4')
    expect(res.frames).toBe(61)
    expect(res.fileName).not.toContain(script.sessionId)
  })

  it('passes the planned range to the encoder', async () => {
    let plan: unknown
    await runExport(
      fakeRequest({ format: 'webm', fps: 30, range: { t0: 1, t1: 2 } }),
      deps({ encodeVideo: async (_r, _f, p) => ((plan = p), { blob: blob('video/webm'), audio: false }) }),
    )
    expect(plan).toEqual(planFrames(fakeScript(), 30, { t0: 1, t1: 2 }))
  })

  it('exports one frame for png', async () => {
    const res = await runExport(fakeRequest({ format: 'png', fps: 30, at: 3 }), deps())
    expect(res).toMatchObject({ frames: 1, audio: false, fileName: 'opentoiletemetry-replay.png', mimeType: 'image/png' })
  })

  it('reports audio true only when the encoder muxed it', async () => {
    const audio = { samples: new Float32Array(10), sampleRate: 48000 }
    const ok = await runExport(
      fakeRequest({ fx: [] }),
      deps({ renderAudio: () => audio, encodeVideo: async (_r, _f, _p, a) => ({ blob: blob('video/mp4'), audio: a !== null }) }),
    )
    expect(ok.audio).toBe(true)
  })

  it('falls back to a silent file when rendering the audio throws', async () => {
    const audios: unknown[] = []
    const res = await runExport(
      fakeRequest(),
      deps({
        renderAudio: () => {
          throw new Error('dsp exploded')
        },
        encodeVideo: async (_r, _f, _p, a) => (audios.push(a), { blob: blob('video/mp4'), audio: a !== null }),
      }),
    )
    expect(res.audio).toBe(false)
    expect(audios).toEqual([null])
  })

  it('retries silent when the audio track fails while muxing', async () => {
    const audio = { samples: new Float32Array(10), sampleRate: 48000 }
    const seen: (unknown | null)[] = []
    const res = await runExport(
      fakeRequest(),
      deps({
        renderAudio: () => audio,
        encodeVideo: async (_r, _f, _p, a) => {
          seen.push(a)
          if (a) throw new AudioMuxError('aac unsupported')
          return { blob: blob('video/mp4'), audio: false }
        },
      }),
    )
    expect(res.audio).toBe(false)
    expect(seen).toEqual([audio, null])
  })

  it('retries silent when the encoder fails for any reason with audio attached', async () => {
    const audio = { samples: new Float32Array(10), sampleRate: 48000 }
    const seen: (unknown | null)[] = []
    const res = await runExport(
      fakeRequest(),
      deps({
        renderAudio: () => audio,
        encodeVideo: async (_r, _f, _p, a) => {
          seen.push(a)
          if (a) throw new Error('encoder configure failed')
          return { blob: blob('video/mp4'), audio: false }
        },
      }),
    )
    expect(res.audio).toBe(false)
    expect(seen).toEqual([audio, null])
  })

  it('surfaces the silent pass error when video itself fails', async () => {
    const res = runExport(
      fakeRequest(),
      deps({
        renderAudio: () => ({ samples: new Float32Array(1), sampleRate: 48000 }),
        encodeVideo: async (_r, _f, _p, a) => Promise.reject(new Error(a ? 'with audio' : 'no video encoder')),
      }),
    )
    await expect(res).rejects.toThrow('no video encoder')
  })

  it('does not swallow video errors or aborts', async () => {
    await expect(runExport(fakeRequest(), deps({ encodeVideo: async () => Promise.reject(new Error('no encoder')) }))).rejects.toThrow('no encoder')
    const ctl = new AbortController()
    ctl.abort()
    await expect(runExport(fakeRequest({ signal: ctl.signal }), deps())).rejects.toMatchObject({ name: 'AbortError' })
  })

  it('does not retry after an abort during muxing', async () => {
    const ctl = new AbortController()
    let calls = 0
    const err = await runExport(
      fakeRequest({ signal: ctl.signal }),
      deps({
        renderAudio: () => ({ samples: new Float32Array(1), sampleRate: 48000 }),
        encodeVideo: async () => {
          calls++
          ctl.abort()
          throw new AudioMuxError('late')
        },
      }),
    ).catch((e) => e)
    expect(calls).toBe(1)
    expect(err).toBeInstanceOf(Error)
  })
})

describe('ExportRequest.range is honoured by every format', () => {
  const range = { t0: 1.234, t1: 3.21 }

  it('video: frames, and an audio track exactly as long as the planned frames, at 48 fps', async () => {
    const script = fakeScript({ durationS: 10 })
    const plan = planFrames(script, 48, range)
    let seen: { first: number; frames: number } | null = null
    let samples = 0
    const res = await runExport(fakeRequest({ script, fps: 48, fx: [], range }), {
      encodeVideo: async (_r, _f, p, a) => ((seen = p), (samples = a?.samples.length ?? 0), { blob: blob('video/mp4'), audio: true }),
    })
    expect(seen).toEqual(plan)
    expect(res.frames).toBe(plan.frames)
    expect(samples).toBe(Math.round((plan.frames / 48) * 48000))
    expect(plan.first / 48).toBeGreaterThanOrEqual(range.t0)
    expect(tickForFrame(plan.first, 48, 10)).toBe(Math.round((plan.first * 120) / 48))
  })

  it('gif: plans the range at the gif fps', async () => {
    const script = fakeScript({ durationS: 54 })
    let seen = null as ReturnType<typeof planFrames> | null
    const res = await runExport(fakeRequest({ script, format: 'gif', fps: 15, range: { t0: 0, t1: 10 } }), deps({ encodeGif: async (_r, p) => ((seen = p), blob('image/gif')) }))
    expect(seen).toEqual({ frames: 151, first: 0, last: 150 })
    expect(res.frames).toBe(151)
  })

  it('png: at wins, then the end of the range, then the end of the script', () => {
    const script = fakeScript({ durationS: 10 })
    expect(pngFrame({ script, at: 2, range })).toEqual({ n: 240, fps: 120 })
    expect(pngFrame({ script, range })).toEqual({ n: Math.round(3.21 * 120), fps: 120 })
    expect(pngFrame({ script })).toEqual({ n: 1200, fps: 120 })
  })

  it('png: the default encoder draws the range end through the player', async () => {
    const script = fakeScript({ durationS: 10 })
    const canvas = { width: 8, height: 8, toBlob: (cb: (b: Blob | null) => void) => cb(blob('image/png')) } as unknown as HTMLCanvasElement
    const req = fakeRequest({ script, format: 'png', fps: 30, range, canvas })
    const res = await runExport(req)
    expect(res.frames).toBe(1)
    expect(req.player.calls).toEqual([{ n: Math.round(3.21 * 120), fps: 120 }])
  })
})
