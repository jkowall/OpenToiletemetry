import { describe, expect, it } from 'vitest'
import { renderAudioTrack, PEAK_CEILING } from './dsp.ts'
import type { TickFx } from '../contracts/sim.ts'

const SR = 8000
const fx = (type: TickFx['type'], tick: number, strength = 0.8): TickFx => ({ type, tick, x: 0, y: 0, strength })
const rms = (a: Float32Array, from = 0, to = a.length): number => {
  let s = 0
  for (let i = from; i < to; i++) s += a[i]! * a[i]!
  return Math.sqrt(s / Math.max(1, to - from))
}
const constantRate = (rate: number, seconds: number) => [
  { tick: 0, rate },
  { tick: seconds * 120, rate },
]

describe('renderAudioTrack', () => {
  it('has length durationS * sampleRate', () => {
    expect(renderAudioTrack({ fx: [], urineRate: [], durationS: 3, sampleRate: SR, seed: 1 }).length).toBe(3 * SR)
    expect(renderAudioTrack({ fx: [], urineRate: [], durationS: 0.5, seed: 1 }).length).toBe(22050)
  })

  it('is silent with no fx and zero rate', () => {
    const out = renderAudioTrack({ fx: [], urineRate: constantRate(0, 2), durationS: 2, sampleRate: SR, seed: 1 })
    expect(rms(out)).toBeLessThan(1e-6)
  })

  it('keeps every sample finite, in range and under the peak ceiling, even when loud', () => {
    const many: TickFx[] = []
    for (let i = 0; i < 40; i++) many.push(fx('plop', i * 20, 1), fx('splash', i * 20 + 3, 1))
    many.push(fx('flush-start', 400), fx('flush-end', 900), fx('paper-drop', 100))
    const out = renderAudioTrack({ fx: many, urineRate: constantRate(40, 8), durationS: 9, sampleRate: SR, seed: 3 })
    let peak = 0
    for (const v of out) {
      expect(Number.isFinite(v)).toBe(true)
      peak = Math.max(peak, Math.abs(v))
    }
    expect(peak).toBeLessThanOrEqual(PEAK_CEILING + 1e-6)
    expect(peak).toBeGreaterThan(0.1)
    expect(Math.abs(out[0]!)).toBe(0)
    expect(Math.abs(out[out.length - 1]!)).toBe(0)
  })

  it('has more energy just after a plop than just before it', () => {
    const tick = 240 // 2 s
    const out = renderAudioTrack({ fx: [fx('plop', tick, 0.9)], urineRate: [], durationS: 4, sampleRate: SR, seed: 5 })
    const at = 2 * SR
    const before = rms(out, at - 0.2 * SR, at)
    const after = rms(out, at, at + 0.2 * SR)
    expect(before).toBeLessThan(1e-6)
    expect(after).toBeGreaterThan(0.01)
  })

  it('makes stronger plops louder', () => {
    const run = (s: number) =>
      rms(renderAudioTrack({ fx: [fx('plop', 120, s)], urineRate: [], durationS: 2, sampleRate: SR, seed: 5 }))
    expect(run(1)).toBeGreaterThan(run(0.2))
  })

  it('makes the trickle louder as the rate increases', () => {
    const run = (rate: number) =>
      rms(renderAudioTrack({ fx: [], urineRate: constantRate(rate, 3), durationS: 3, sampleRate: SR, seed: 9 }), SR, 2 * SR)
    const low = run(2)
    const mid = run(8)
    const high = run(20)
    expect(low).toBeGreaterThan(0)
    expect(mid).toBeGreaterThan(low)
    expect(high).toBeGreaterThan(mid)
  })

  it('makes the trickle brighter as the rate increases', () => {
    const zeroCross = (rate: number) => {
      const o = renderAudioTrack({ fx: [], urineRate: constantRate(rate, 3), durationS: 3, sampleRate: SR, seed: 9 })
      let c = 0
      for (let i = SR + 1; i < 2 * SR; i++) if (o[i]! >= 0 !== o[i - 1]! >= 0) c++
      return c
    }
    expect(zeroCross(20)).toBeGreaterThan(zeroCross(2))
  })

  it('is deterministic per seed and differs across seeds', () => {
    const input = {
      fx: [fx('plop', 100), fx('flush-start', 200), fx('flush-end', 500), fx('paper-drop', 50)],
      urineRate: constantRate(10, 5),
      durationS: 6,
      sampleRate: SR,
    }
    const a = renderAudioTrack({ ...input, seed: 42 })
    const b = renderAudioTrack({ ...input, seed: 42 })
    const c = renderAudioTrack({ ...input, seed: 43 })
    expect(Buffer.from(a.buffer).equals(Buffer.from(b.buffer))).toBe(true)
    expect(Buffer.from(a.buffer).equals(Buffer.from(c.buffer))).toBe(false)
  })

  it('renders a flush whoosh and a gurgle after flush-end', () => {
    const out = renderAudioTrack({
      fx: [fx('flush-start', 120, 1), fx('flush-end', 600, 1)],
      urineRate: [],
      durationS: 8,
      sampleRate: SR,
      seed: 2,
    })
    expect(rms(out, 2 * SR, 4 * SR)).toBeGreaterThan(0.03) // whoosh
    expect(rms(out, 5 * SR + SR / 10, 6 * SR)).toBeGreaterThan(0.005) // gurgle after 5 s
    expect(rms(out, 7 * SR, 8 * SR - 0.1 * SR)).toBeLessThan(1e-4)
  })

  it('tolerates out-of-range ticks, odd order and NaN inputs without throwing', () => {
    const out = renderAudioTrack({
      fx: [fx('plop', -50), fx('plop', 1e9), fx('splash', Number.NaN), fx('flush-end', 10), fx('mystery' as TickFx['type'], 5)],
      urineRate: [{ tick: Number.NaN, rate: 3 }, { tick: 50, rate: Number.NaN }],
      durationS: 1,
      sampleRate: SR,
      seed: 1,
    })
    expect(out.length).toBe(SR)
    expect(out.every(Number.isFinite)).toBe(true)
  })

  it('ramps the trickle in and out instead of switching it on and off', () => {
    // the stream starts abruptly at 15 mL/s at 1 s and stops abruptly at 3 s
    const out = renderAudioTrack({
      fx: [],
      urineRate: [
        { tick: 120, rate: 15 },
        { tick: 360, rate: 15 },
      ],
      durationS: 4,
      sampleRate: SR,
      seed: 4,
    })
    const ms = SR / 1000
    const steady = rms(out, 2 * SR - 50 * ms, 2 * SR)
    expect(rms(out, SR, SR + ms)).toBeLessThan(0.5 * steady) // onset is a ramp
    expect(rms(out, 3 * SR, 3 * SR + 2 * ms)).toBeGreaterThan(0.1 * steady) // no hard cut at the stop
    expect(rms(out, 3 * SR + 40 * ms, 3 * SR + 100 * ms)).toBeLessThan(0.02 * steady) // but it does die away
  })

  it('ends plops and splashes on a taper, not a step', () => {
    for (const type of ['plop', 'splash'] as const) {
      const out = renderAudioTrack({ fx: [fx(type, 120, 1)], urineRate: [], durationS: 2, sampleRate: SR, seed: 6 })
      let lastNonZero = -1
      for (let i = SR; i < out.length; i++) if (out[i] !== 0) lastNonZero = i
      expect(lastNonZero).toBeGreaterThan(SR)
      expect(Math.abs(out[lastNonZero]!)).toBeLessThan(1e-3)
    }
  })

  it('renders absurd flush spans quickly, keeping only what lands in the buffer', () => {
    const t0 = performance.now()
    const out = renderAudioTrack({
      fx: [fx('flush-start', -1e9), fx('flush-end', 1e9)],
      urineRate: [{ tick: -1e9, rate: 5 }, { tick: 1e9, rate: 5 }],
      durationS: 2,
      sampleRate: SR,
      seed: 1,
    })
    // machine-independent: only the buffer is synthesised; wall clock only against a generous ceiling
    expect(out.length).toBe(2 * SR)
    expect(performance.now() - t0).toBeLessThan(5000)
    expect(out.every(Number.isFinite)).toBe(true)
    expect(rms(out)).toBeGreaterThan(0.01)
  })

  it('tolerates missing arrays and null entries', () => {
    const junk = {
      fx: [null, fx('plop', 60)] as unknown as TickFx[],
      urineRate: undefined as unknown as { tick: number; rate: number }[],
      durationS: 1,
      sampleRate: SR,
      seed: 1,
    }
    const out = renderAudioTrack(junk)
    expect(out.length).toBe(SR)
    expect(rms(out)).toBeGreaterThan(0)
    expect(renderAudioTrack({ ...junk, fx: undefined as unknown as TickFx[] }).length).toBe(SR)
  })

  it('renders a busy 45 s track at 44.1 kHz within a generous time ceiling', () => {
    const f: TickFx[] = []
    for (let i = 0; i < 30; i++) f.push(fx('plop', 600 + i * 120, 0.7), fx('splash', 650 + i * 120))
    for (let i = 0; i < 600; i++) f.push(fx('stream-hit', 100 + i * 5))
    f.push(fx('paper-drop', 4000), fx('flush-start', 4600), fx('flush-end', 5100))
    const rate = [
      { tick: 0, rate: 0 },
      { tick: 120, rate: 12 },
      { tick: 3000, rate: 15 },
      { tick: 3200, rate: 0 },
    ]
    const t0 = performance.now()
    const out = renderAudioTrack({ fx: f, urineRate: rate, durationS: 45, seed: 7 })
    const ms = performance.now() - t0
    expect(out.length).toBe(45 * 44100)
    // a generous wall-clock ceiling: slow or loaded runners must not flake
    expect(ms).toBeLessThan(5000)
  })
})
