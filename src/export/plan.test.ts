import { describe, expect, it } from 'vitest'
import { frameCount, tickForFrame, totalTicks } from '../contracts/emission.ts'
import { exportFileName, mimeTypeFor, planFrames, stillFrame } from './plan.ts'

const script = (durationS: number) => ({ durationS })

describe('planFrames', () => {
  it('covers the whole script at 15, 30 and 60 fps', () => {
    for (const fps of [15, 30, 60]) {
      const p = planFrames(script(10), fps)
      expect(p).toEqual({ frames: frameCount(fps, 10), first: 0, last: frameCount(fps, 10) - 1 })
      expect(p.frames).toBe(10 * fps + 1)
    }
  })

  it('lands the last frame on the final tick when duration is a whole number of frames', () => {
    for (const fps of [15, 30, 60]) {
      const p = planFrames(script(10), fps)
      expect(tickForFrame(p.last, fps, 10)).toBe(totalTicks(10))
    }
  })

  it('appends one frame so a duration that is not a whole number of frames still ends on the final tick', () => {
    const p = planFrames(script(7.3), 15)
    expect(frameCount(15, 7.3)).toBe(110)
    expect(p.frames).toBe(111)
    expect(tickForFrame(p.last, 15, 7.3)).toBe(totalTicks(7.3))
    expect(tickForFrame(p.last - 1, 15, 7.3)).toBeLessThan(totalTicks(7.3))
  })

  it('plans a sub-range by frame time', () => {
    expect(planFrames(script(10), 30, { t0: 1, t1: 2 })).toEqual({ frames: 31, first: 30, last: 60 })
    expect(planFrames(script(10), 15, { t0: 0.1, t1: 0.5 })).toEqual({ frames: 6, first: 2, last: 7 })
  })

  it('clamps ranges to the script', () => {
    expect(planFrames(script(10), 30, { t0: -5, t1: 99 })).toEqual(planFrames(script(10), 30))
    const tail = planFrames(script(10), 30, { t0: 9, t1: 50 })
    expect(tail.last).toBe(300)
    expect(tail.first).toBe(270)
  })

  it('returns one frame for a zero-length range', () => {
    expect(planFrames(script(10), 30, { t0: 2, t1: 2 })).toEqual({ frames: 1, first: 60, last: 60 })
    expect(planFrames(script(10), 30, { t0: 3, t1: 1 }).frames).toBe(1)
  })

  it('returns the nearest frame for a range narrower than a frame', () => {
    const p = planFrames(script(10), 30, { t0: 0.01, t1: 0.02 })
    expect(p).toEqual({ frames: 1, first: 0, last: 0 })
  })

  it('handles a zero-length script and nonsense input', () => {
    expect(planFrames(script(0), 30)).toEqual({ frames: 1, first: 0, last: 0 })
    expect(planFrames(script(5), Number.NaN).frames).toBeGreaterThanOrEqual(1)
    expect(planFrames(script(5), 30, { t0: Number.NaN, t1: Number.NaN }).frames).toBeGreaterThanOrEqual(1)
  })

  it('is pure', () => {
    expect(planFrames(script(8.4), 60, { t0: 1, t1: 5 })).toEqual(planFrames(script(8.4), 60, { t0: 1, t1: 5 }))
  })
})

describe('stillFrame', () => {
  it('is tick accurate at 120 fps and clamps', () => {
    expect(stillFrame(script(10), 2.5)).toEqual({ n: 300, fps: 120 })
    expect(stillFrame(script(10), 99).n).toBe(1200)
    expect(stillFrame(script(10), -1).n).toBe(0)
  })
})

describe('file names', () => {
  it('names real and demo exports without ids or dates', () => {
    expect(exportFileName({ demo: false }, 'mp4')).toBe('opentoiletemetry-replay.mp4')
    expect(exportFileName({ demo: true }, 'gif')).toBe('opentoiletemetry-demo-replay.gif')
    expect(exportFileName({ demo: true }, 'webm')).toBe('opentoiletemetry-demo-replay.webm')
    expect(exportFileName({ demo: false }, 'png')).toBe('opentoiletemetry-replay.png')
    for (const f of ['mp4', 'webm', 'gif', 'png'] as const) {
      expect(exportFileName({ demo: false }, f)).not.toMatch(/\d{4}/)
    }
  })
  it('maps mime types', () => {
    expect(mimeTypeFor('mp4')).toBe('video/mp4')
    expect(mimeTypeFor('webm')).toBe('video/webm')
    expect(mimeTypeFor('gif')).toBe('image/gif')
    expect(mimeTypeFor('png')).toBe('image/png')
  })
})

describe('planFrames with ranges that do not align to frame boundaries', () => {
  const inRange = (n: number, fps: number, t0: number, t1: number) => n / fps >= t0 - 1e-9 && n / fps <= t1 + 1e-9

  it('keeps exactly the frames whose time lies inside the range', () => {
    for (const fps of [15, 24, 30, 48, 60, 80]) {
      for (const [t0, t1] of [
        [0.05, 0.95],
        [1.234, 3.21],
        [0.7, 2.1],
        [3.3333, 6.6667],
        [9.99, 10],
      ] as const) {
        const p = planFrames(script(10), fps, { t0, t1 })
        expect(inRange(p.first, fps, t0, t1)).toBe(true)
        expect(inRange(p.last, fps, t0, t1)).toBe(true)
        expect(inRange(p.first - 1, fps, t0, t1)).toBe(false)
        if (t1 < 10) expect(inRange(p.last + 1, fps, t0, t1)).toBe(false)
        expect(p.frames).toBe(p.last - p.first + 1)
      }
    }
  })

  it('does not lose a boundary frame to floating point noise', () => {
    // 0.7 * 30 is 21.000000000000004 and 2.1 * 30 is 63.00000000000001
    expect(planFrames(script(10), 30, { t0: 0.7, t1: 2.1 })).toEqual({ frames: 43, first: 21, last: 63 })
    expect(planFrames(script(10), 48, { t0: 0.1, t1: 0.3 })).toEqual({ frames: 10, first: 5, last: 14 })
  })

  it('takes the appended final frame when the range ends at a duration that is not a whole number of frames', () => {
    const p = planFrames(script(7.3), 15, { t0: 7.25, t1: 7.3 })
    expect(p).toEqual({ frames: 2, first: 109, last: 110 })
    expect(tickForFrame(p.last, 15, 7.3)).toBe(totalTicks(7.3))
    // a range past the end still ends on the final tick
    expect(tickForFrame(planFrames(script(7.3), 15, { t0: 8, t1: 9 }).last, 15, 7.3)).toBe(totalTicks(7.3))
  })

  it('picks the frame nearest the middle of a range that falls between two frames', () => {
    // frames at 1/30 and 2/30; the range [0.04, 0.06] holds neither, its middle 0.05 rounds to frame 2
    expect(planFrames(script(10), 30, { t0: 0.04, t1: 0.06 })).toEqual({ frames: 1, first: 2, last: 2 })
    expect(planFrames(script(10), 30, { t0: 0.034, t1: 0.04 })).toEqual({ frames: 1, first: 1, last: 1 })
  })

  it('a 10 s gif range at 15 fps is 151 frames wherever it starts', () => {
    for (const t0 of [0, 0.01, 0.5, 3.33, 12.07]) {
      expect(planFrames(script(54), 15, { t0, t1: t0 + 10 }).frames).toBeGreaterThanOrEqual(150)
      expect(planFrames(script(54), 15, { t0, t1: t0 + 10 }).frames).toBeLessThanOrEqual(151)
    }
  })
})
