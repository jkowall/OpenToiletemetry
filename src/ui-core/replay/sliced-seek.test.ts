import { describe, expect, it } from 'vitest'
import { slicedSeek, slicePlan } from './sliced-seek.ts'

function fakePlayer(): { seeks: number[]; seek(t: number): void } {
  const seeks: number[] = []
  return { seeks, seek: (t) => seeks.push(t) }
}

describe('slicePlan', () => {
  it('splits unvisited time into short slices', () => {
    expect(slicePlan(0, 1, 0.25)).toEqual([0.25, 0.5, 0.75])
    expect(slicePlan(2, 2.1, 0.25)).toEqual([])
    expect(slicePlan(5, 3, 0.25)).toEqual([])
    expect(slicePlan(Number.NaN, 0.5, 0.2)).toEqual([0.2, 0.4])
  })
})

describe('slicedSeek', () => {
  it('reaches the target in slices, yielding to the browser between them', async () => {
    const p = fakePlayer()
    let yields = 0
    const progress: number[] = []
    const ok = await slicedSeek(p, 1, {
      frontier: 0,
      chunkS: 0.25,
      yieldFn: async () => {
        yields++
      },
      onProgress: (d, t) => progress.push(d / t),
    })
    expect(ok).toBe(true)
    expect(p.seeks).toEqual([0.25, 0.5, 0.75, 1])
    expect(yields).toBe(3)
    expect(progress[progress.length - 1]).toBe(1)
  })

  it('seeks directly inside computed time', async () => {
    const p = fakePlayer()
    expect(await slicedSeek(p, 3, { frontier: 10, yieldFn: async () => {} })).toBe(true)
    expect(p.seeks).toEqual([3])
  })

  it('stops between slices when a newer seek cancels it', async () => {
    const p = fakePlayer()
    const token = { cancelled: false }
    const ok = await slicedSeek(p, 2, {
      frontier: 0,
      chunkS: 0.5,
      token,
      yieldFn: async () => {
        token.cancelled = true
      },
    })
    expect(ok).toBe(false)
    expect(p.seeks).toEqual([0.5])
  })
})
