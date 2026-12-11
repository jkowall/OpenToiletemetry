import { describe, expect, it } from 'vitest'
import { FLUSH_S, INTRO_S, MAX_IDLE_SIM_S, OUTRO_S, WRAP_MAX_S, WRAP_MIN_S } from './constants.ts'
import { buildTimeMap, fitLane } from './layout.ts'

describe('fitLane', () => {
  it('keeps requested starts that already fit', () => {
    expect(fitLane([{ startS: 5, durationS: 10 }, { startS: 40, durationS: 10 }], 100)).toEqual([5, 40])
  })

  it('pushes a span back so it does not overlap the one before', () => {
    expect(fitLane([{ startS: 5, durationS: 10 }, { startS: 8, durationS: 10 }], 100)).toEqual([5, 15])
  })

  it('pulls spans forward so the lane ends by the limit, without changing durations', () => {
    expect(fitLane([{ startS: 5, durationS: 10 }, { startS: 95, durationS: 10 }], 100)).toEqual([5, 90])
    expect(fitLane([{ startS: 80, durationS: 10 }, { startS: 95, durationS: 10 }], 100)).toEqual([80, 90])
    expect(fitLane([{ startS: 88, durationS: 10 }, { startS: 98, durationS: 10 }], 100)).toEqual([80, 90])
  })

  it('leaves a lane that cannot fit at all where it was asked to be', () => {
    expect(fitLane([{ startS: 2, durationS: 30 }, { startS: 36, durationS: 30 }], 40)).toEqual([2, 36])
    expect(fitLane([{ startS: 2, durationS: 9 }], 0)).toEqual([2])
  })

  it('treats negative and non-finite starts as 0', () => {
    expect(fitLane([{ startS: -4, durationS: 3 }, { startS: Number.NaN, durationS: 3 }], 100)).toEqual([0, 3])
  })

  it('handles an empty lane', () => {
    expect(fitLane([], 10)).toEqual([])
  })
})

describe('buildTimeMap', () => {
  it('with nothing physical: intro, a compressed idle tail, flush and outro', () => {
    const map = buildTimeMap([], 120, 0)
    expect(map.timeline).toEqual([
      { simT: 0, realT: 0 },
      { simT: INTRO_S, realT: 0 },
      { simT: INTRO_S + MAX_IDLE_SIM_S, realT: 120 },
      { simT: INTRO_S + MAX_IDLE_SIM_S + FLUSH_S + OUTRO_S, realT: 120 },
    ])
    expect(map.flushS).toBe(INTRO_S + MAX_IDLE_SIM_S)
    expect(map.captions.map((c) => c.text)).toEqual(['Interval before flush 2 min (time compressed)'])
    expect(map.clockHeld).toBe(false)
  })

  it('maps a physical span at slope 1 and compresses the idle time around it', () => {
    const map = buildTimeMap([{ startS: 100, durationS: 20 }], 300, 0)
    const simStart = INTRO_S + MAX_IDLE_SIM_S
    expect(map.toSim(100)).toBe(simStart)
    expect(map.toSim(110)).toBe(simStart + 10)
    expect(map.timeline).toContainEqual({ simT: simStart, realT: 100 })
    expect(map.timeline).toContainEqual({ simT: simStart + 20, realT: 120 })
    expect(map.wrapStartS).toBe(simStart + 20)
    expect(map.captions.map((c) => c.text)).toEqual([
      'Waiting 1 min 40 s (time compressed)',
      'Interval before flush 3 min (time compressed)',
    ])
    expect(map.captions[0]).toMatchObject({ t0: INTRO_S, t1: simStart })
  })

  it('does not compress or caption an idle stretch of 3 s or less', () => {
    const map = buildTimeMap([{ startS: 3, durationS: 5 }, { startS: 10, durationS: 5 }], 17, 0)
    expect(map.captions).toEqual([])
    expect(map.toSim(3)).toBe(INTRO_S + 3)
    expect(map.toSim(10)).toBe(INTRO_S + 10)
    expect(map.flushS).toBe(INTRO_S + 17)
  })

  it('merges overlapping spans into one real-speed stretch', () => {
    const map = buildTimeMap([{ startS: 0, durationS: 25 }, { startS: 10, durationS: 5 }, { startS: 20, durationS: 12 }], 60, 0)
    expect(map.toSim(0)).toBe(INTRO_S)
    expect(map.toSim(10)).toBe(INTRO_S + 10)
    expect(map.toSim(20)).toBe(INTRO_S + 20)
    expect(map.wrapStartS).toBe(INTRO_S + 32)
    // No knot inside the merged stretch.
    expect(map.timeline.filter((p) => p.simT > INTRO_S && p.simT < INTRO_S + 32)).toEqual([])
  })

  it('sizes the wrap-up for the paper it has to carry', () => {
    const wrapOf = (realWrapS: number, papers: number): number => {
      const map = buildTimeMap([{ startS: 0, durationS: 10 }], 10 + realWrapS, papers)
      return map.flushS - map.wrapStartS
    }
    expect(wrapOf(200, 0)).toBe(MAX_IDLE_SIM_S)
    expect(wrapOf(2, 0)).toBe(2)
    expect(wrapOf(0, 0)).toBe(WRAP_MIN_S)
    expect(wrapOf(200, 3)).toBe(MAX_IDLE_SIM_S)
    expect(wrapOf(200, 8)).toBe(6)
    expect(wrapOf(200, 40)).toBe(WRAP_MAX_S)
    // Paper still gets room when the measured wrap-up was very short.
    expect(wrapOf(0.5, 4)).toBe(MAX_IDLE_SIM_S)
  })

  it('holds the real clock at the session end when a span outlasts the session', () => {
    const map = buildTimeMap([{ startS: 10, durationS: 50 }], 40, 0)
    expect(map.clockHeld).toBe(true)
    const simStart = INTRO_S + MAX_IDLE_SIM_S
    expect(map.timeline).toContainEqual({ simT: simStart, realT: 10 })
    expect(map.timeline).toContainEqual({ simT: simStart + 30, realT: 40 })
    expect(map.timeline).toContainEqual({ simT: simStart + 50, realT: 40 })
    expect(map.timeline[map.timeline.length - 1]).toEqual({ simT: map.durationS, realT: 40 })
    expect(Math.max(...map.timeline.map((p) => p.realT))).toBe(40)
  })

  it('always yields a strictly increasing sim clock and a non-decreasing real clock', () => {
    const cases = [
      buildTimeMap([], 0, 0),
      buildTimeMap([{ startS: 0, durationS: 5 }], 0, 3),
      buildTimeMap([{ startS: 0, durationS: 5 }, { startS: 5, durationS: 5 }], 10, 0),
      buildTimeMap([{ startS: 400, durationS: 1 }], 30, 2),
    ]
    for (const map of cases) {
      expect(map.timeline[0]).toEqual({ simT: 0, realT: 0 })
      for (let i = 1; i < map.timeline.length; i++) {
        expect(map.timeline[i]!.simT).toBeGreaterThan(map.timeline[i - 1]!.simT)
        expect(map.timeline[i]!.realT).toBeGreaterThanOrEqual(map.timeline[i - 1]!.realT)
      }
      expect(map.timeline[map.timeline.length - 1]!.simT).toBe(map.durationS)
      expect(map.durationS - map.flushS).toBe(FLUSH_S + OUTRO_S)
    }
  })
})
