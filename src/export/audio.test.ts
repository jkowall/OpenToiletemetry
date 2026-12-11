import { describe, expect, it } from 'vitest'
import type { TickFx } from '../contracts/sim.ts'
import { TICKS_PER_SECOND, tickForFrame } from '../contracts/emission.ts'
import { audioWindowTicks, buildAudioInput, renderExportAudio, urineRatePoints } from './audio.ts'
import { fakeScript } from './testing.ts'
import { scriptFlushS } from '../audio/index.ts'

describe('urineRatePoints', () => {
  const script = fakeScript()
  it('follows the curve and brackets it with zeros', () => {
    const pts = urineRatePoints(script, 0, 1200)
    const at = (tick: number) => pts.find((p) => p.tick === tick)?.rate
    expect(at(119)).toBe(0)
    expect(at(240)).toBeCloseTo(20, 6)
    expect(at(361)).toBe(0)
    expect(pts.every((p, i) => i === 0 || pts[i - 1]!.tick < p.tick)).toBe(true)
  })
  it('shifts to the window and clips to it', () => {
    const pts = urineRatePoints(script, 180, 120)
    expect(pts[0]!.tick).toBe(0)
    expect(Math.max(...pts.map((p) => p.tick))).toBeLessThanOrEqual(120)
  })
  it('is empty without urine events', () => {
    expect(urineRatePoints({ events: [] }, 0, 100)).toEqual([])
  })
})

describe('buildAudioInput', () => {
  const fx: TickFx[] = [
    { type: 'plop', x: 0, y: 0, strength: 0.5, tick: 100 },
    { type: 'flush-start', x: 0, y: 0, strength: 1, tick: 600 },
  ]
  it('windows and re-bases the fx', () => {
    const input = buildAudioInput(fakeScript(), fx, { first: 150, frames: 150, fps: 30 })
    expect(input.durationS).toBe(5)
    expect(input.fx).toEqual([{ type: 'flush-start', x: 0, y: 0, strength: 1, tick: 0 }])
    expect(input.seed).toBe(7)
  })
  it('renders a deterministic track of the exact length', () => {
    const w = { first: 0, frames: 61, fps: 30 }
    const a = renderExportAudio(fakeScript(), fx, w)
    const b = renderExportAudio(fakeScript(), fx, w)
    expect(a.length).toBe(Math.round((61 / 30) * 48000))
    expect(Buffer.from(a.buffer).equals(Buffer.from(b.buffer))).toBe(true)
    expect(a.some((v) => v !== 0)).toBe(true)
  })
})

describe('the flush length of the script reaches the audio', () => {
  // 10 s after the FlushEvent: 8 s of flush (MAX_FLUSH_S) and 2 s of outro, not the 5 s default.
  const longTail = (): ReturnType<typeof fakeScript> =>
    fakeScript({
      durationS: 20,
      events: [...fakeScript().events, { kind: 'flush', t: 10 }] as unknown as ReturnType<typeof fakeScript>['events'],
    })
  const fps = 30
  // A window from 9 s to 17 s: the flush starts inside it and its end (18 s) is cut off.
  const window = { first: 9 * fps, frames: 8 * fps, fps }
  const flushStart: TickFx = { type: 'flush-start', x: 0, y: 0, strength: 1, tick: 10 * TICKS_PER_SECOND }

  it('passes scriptFlushS(script) as flushS', () => {
    const script = longTail()
    expect(scriptFlushS(script)).toBe(8)
    expect(buildAudioInput(script, [flushStart], window).flushS).toBe(8)
    expect(buildAudioInput(fakeScript({ events: [...fakeScript().events, { kind: 'flush', t: 3 }] as unknown as ReturnType<typeof fakeScript>['events'] }), [], window).flushS).toBe(5)
  })

  it('a cut-off flush whooshes past the 5 s default when the script flushes for 8 s', () => {
    const samples = renderExportAudio(longTail(), [flushStart], window)
    // The flush starts 1 s into the window; with the default 5 s it falls silent by
    // 6.7 s (whoosh plus its 0.7 s tail). With 8 s it still sounds in the last half second.
    const lastHalf = samples.subarray(samples.length - 48000 / 2)
    expect(lastHalf.some((v) => v !== 0)).toBe(true)
  })

  it('omits flushS when the script carries no length', () => {
    const { durationS: _omit, ...noLength } = fakeScript()
    expect(buildAudioInput(noLength, [], window).flushS).toBeUndefined()
  })
})

describe('audio and video share the frame-to-tick rule', () => {
  // At 48 and 80 fps 120 / fps ends in .5, and (n / fps) * 120 rounds the wrong way for
  // these frames (49 at 48 fps, 41 at 80 fps). The audio must start on tickForFrame.
  const cases = [
    { fps: 48, first: 49 },
    { fps: 80, first: 41 },
    { fps: 48, first: 101 },
    { fps: 80, first: 323 },
  ]
  for (const { fps, first } of cases) {
    it(`starts on the tick the first video frame shows at ${fps} fps (frame ${first})`, () => {
      const script = fakeScript({ durationS: 20 })
      const frames = 2 * fps
      const { startTick } = audioWindowTicks({ first, frames, fps }, script.durationS)
      expect(startTick).toBe(tickForFrame(first, fps, script.durationS))
      // An fx raised on exactly that tick lands at audio tick 0, the first video frame.
      const input = buildAudioInput(script, [{ type: 'plop', x: 0, y: 0, strength: 1, tick: startTick }], { first, frames, fps })
      expect(input.fx.map((f) => f.tick)).toEqual([0])
      // Every video frame i (shown at i / fps) draws a tick whose audio time is within one tick.
      for (let i = 0; i < frames; i++) {
        const audioT = (tickForFrame(first + i, fps, script.durationS) - startTick) / TICKS_PER_SECOND
        expect(Math.abs(audioT - i / fps)).toBeLessThanOrEqual(1 / TICKS_PER_SECOND + 1e-12)
      }
    })
  }

  it('has exactly frames / fps seconds of samples at 48 and 80 fps', () => {
    for (const fps of [48, 80]) {
      const a = renderExportAudio(fakeScript(), [], { first: 0, frames: fps + 7, fps })
      expect(a.length).toBe(Math.round(((fps + 7) / fps) * 48000))
    }
  })

  it('clamps the start like the Player when the window begins past the end', () => {
    const script = fakeScript({ durationS: 1 })
    expect(audioWindowTicks({ first: 50, frames: 1, fps: 48 }, script.durationS).startTick).toBe(120)
  })
})
