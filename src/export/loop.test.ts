import { describe, expect, it } from 'vitest'
import { abortError, isAbortError, makeYielder, runFrameLoop } from './loop.ts'
import { planFrames } from './plan.ts'
import { fakePlayer, fakeScript, noYield } from './testing.ts'

describe('runFrameLoop', () => {
  it('renders exactly the planned frames in order, at the request fps, and reports progress', async () => {
    const script = fakeScript({ durationS: 2 })
    const player = fakePlayer(script)
    const plan = planFrames(script, 30, { t0: 0.5, t1: 1 })
    const progress: [number, number][] = []
    const seen: number[] = []
    await runFrameLoop({ player, fps: 30, onProgress: (d, t) => progress.push([d, t]) }, plan, {
      yielder: noYield,
      onFrame: (i, n) => {
        // the frame is on the canvas before the consumer runs
        expect(player.calls.length).toBe(i + 1)
        seen.push(n)
      },
    })
    expect(player.calls).toEqual(Array.from({ length: plan.frames }, (_, i) => ({ n: plan.first + i, fps: 30 })))
    expect(seen).toEqual(player.calls.map((c) => c.n))
    expect(progress.at(-1)).toEqual([plan.frames, plan.frames])
    expect(progress).toHaveLength(plan.frames)
  })

  it('stops calling renderFrame after an abort and rejects with an AbortError', async () => {
    const script = fakeScript({ durationS: 10 })
    const ctl = new AbortController()
    const player = fakePlayer(script, (n) => {
      if (n === 4) ctl.abort()
    })
    const plan = planFrames(script, 30)
    const err = await runFrameLoop({ player, fps: 30, signal: ctl.signal }, plan, { yielder: noYield, onFrame: () => {} }).catch((e) => e)
    expect(isAbortError(err)).toBe(true)
    expect(player.calls.map((c) => c.n)).toEqual([0, 1, 2, 3, 4])
  })

  it('does not render when already aborted', async () => {
    const script = fakeScript()
    const player = fakePlayer(script)
    const ctl = new AbortController()
    ctl.abort()
    await expect(runFrameLoop({ player, fps: 30, signal: ctl.signal }, planFrames(script, 30), { onFrame: () => {} })).rejects.toMatchObject({ name: 'AbortError' })
    expect(player.calls).toHaveLength(0)
  })
})

describe('makeYielder', () => {
  it('yields only after the time slice is used up', async () => {
    let clock = 0
    let yields = 0
    const y = makeYielder(10, () => clock, async () => void yields++)
    clock = 5
    await y()
    expect(yields).toBe(0)
    clock = 12
    await y()
    expect(yields).toBe(1)
    clock = 15
    await y()
    expect(yields).toBe(1)
  })
})

describe('abortError', () => {
  it('is named AbortError', () => {
    expect(abortError().name).toBe('AbortError')
  })
})
