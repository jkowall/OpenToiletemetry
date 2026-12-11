/**
 * Audio timing against the sim: TickFx.tick is the POST-step tick (the first state in
 * which the effect is visible) everywhere, and the flush length the audio falls back on
 * is the one the script reserves (read with flushWindowTicks, like every solver).
 */
import { describe, expect, it } from 'vitest'
import { TICKS_PER_SECOND, totalTicks } from '../contracts/emission.ts'
import type { FlushScript } from '../contracts/script.ts'
import type { TickFx } from '../contracts/sim.ts'
import { FLUSH_S, FIXTURE_SCRIPTS, flushWindowTicks } from '../script/index.ts'
import { collectFx } from '../sim/collect-fx.ts'
import { createKinematicSolver } from '../sim/kinematic.ts'
import { DEFAULT_FLUSH_S, renderAudioTrack, scriptFlushS } from './dsp.ts'
import { maxWhooshS } from './engine.ts'

const SR = 8000
const fx = (type: TickFx['type'], tick: number, strength = 0.8): TickFx => ({ type, tick, x: 0, y: 0, strength })

function firstNonZero(out: Float32Array): number {
  for (let i = 0; i < out.length; i++) if (out[i] !== 0) return i
  return -1
}

function lastNonZero(out: Float32Array): number {
  for (let i = out.length - 1; i >= 0; i--) if (out[i] !== 0) return i
  return -1
}

describe('flush length', () => {
  it('the fallback is the compiled flush tail, not a constant of its own', () => {
    expect(DEFAULT_FLUSH_S).toBe(FLUSH_S)
    expect(DEFAULT_FLUSH_S).toBe(5)
    for (const script of FIXTURE_SCRIPTS) expect(scriptFlushS(script)).toBe(FLUSH_S)
  })

  it('reads an unusual tail from the script exactly like the solvers', () => {
    // 10 s after the FlushEvent: 8 s of flush (MAX_FLUSH_S), 2 s of outro
    const script = { durationS: 20, events: [{ kind: 'flush', t: 10 }] } as Pick<FlushScript, 'durationS' | 'events'>
    expect(scriptFlushS(script)).toBe(flushWindowTicks(script).lengthTicks / TICKS_PER_SECOND)
    expect(scriptFlushS(script)).toBe(8)
    expect(maxWhooshS(script)).toBe(16)
    expect(maxWhooshS(null)).toBe(2 * FLUSH_S)
  })

  it('a flush-start without a flush-end whooshes for the given flush length, else DEFAULT_FLUSH_S', () => {
    const startTick = 120
    const startI = (startTick / TICKS_PER_SECOND) * SR
    const tailI = 0.7 * SR
    const render = (flushS?: number) =>
      renderAudioTrack({ fx: [fx('flush-start', startTick)], urineRate: [], durationS: 12, sampleRate: SR, seed: 2, ...(flushS === undefined ? {} : { flushS }) })
    const byDefault = lastNonZero(render())
    expect(byDefault).toBeGreaterThan(startI + DEFAULT_FLUSH_S * SR)
    expect(byDefault).toBeLessThanOrEqual(startI + DEFAULT_FLUSH_S * SR + tailI)
    const long = lastNonZero(render(8))
    expect(long).toBeGreaterThan(startI + 8 * SR)
    expect(long).toBeLessThanOrEqual(startI + 8 * SR + tailI)
    // junk falls back to the default
    expect(lastNonZero(render(Number.NaN))).toBe(byDefault)
    expect(lastNonZero(render(-1))).toBe(byDefault)
  })
})

describe('TickFx.tick is the POST-step tick', () => {
  it('an effect at tick k sounds from sample round(k / 120 * sr), never a tick early', () => {
    for (const type of ['plop', 'splash', 'paper-drop', 'flush-start'] as const) {
      for (const tick of [1, 37, 120, 241]) {
        const out = renderAudioTrack({ fx: [fx(type, tick, 1)], urineRate: [], durationS: 4, sampleRate: SR, seed: 9 })
        const at = Math.round((tick / TICKS_PER_SECOND) * SR)
        const first = firstNonZero(out)
        expect(first, `${type}@${tick}`).toBeGreaterThanOrEqual(at)
        // and it starts right there (within 2 ms), not a tick later
        expect(first, `${type}@${tick}`).toBeLessThan(at + 0.002 * SR)
      }
    }
  })

  it('the solver tags the flush edges with post-step ticks, and the audio starts the whoosh on that tick', () => {
    const solver = createKinematicSolver()
    for (const script of FIXTURE_SCRIPTS) {
      const window = flushWindowTicks(script)
      const all = collectFx(solver, script)
      const start = all.find((f) => f.type === 'flush-start')!
      const end = all.find((f) => f.type === 'flush-end')!
      // the step FROM the FlushEvent's start tick raises flush-start: visible one tick later
      expect(start.tick).toBe(window.startTick + 1)
      // the last step of the window raises flush-end
      expect(end.tick).toBe(window.startTick + window.lengthTicks)
      expect(end.tick).toBeLessThanOrEqual(totalTicks(script.durationS))
      // every tick the collector reports is a state that exists (1..totalTicks), never 0
      for (const f of all) {
        expect(f.tick).toBeGreaterThanOrEqual(1)
        expect(f.tick).toBeLessThanOrEqual(totalTicks(script.durationS))
      }
      const out = renderAudioTrack({ fx: [start], urineRate: [], durationS: script.durationS, sampleRate: SR, seed: script.seed, flushS: scriptFlushS(script) })
      expect(firstNonZero(out)).toBeGreaterThanOrEqual(Math.round((start.tick / TICKS_PER_SECOND) * SR))
    }
  })
})
