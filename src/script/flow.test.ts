import { describe, expect, it } from 'vitest'
import { FLOW_PEAK_POSITION } from '../contracts/models.ts'
import {
  FINE_SHAPE_FACTOR_RANGE,
  SHAPE_FACTOR_RANGE,
  curveGridFor,
  envelopePeakPositions,
  flowEnvelope,
  integrateCurve,
  peakMatches,
  reconstructFlowCurve,
} from './flow.ts'

const PEAKS = [FLOW_PEAK_POSITION.lo, FLOW_PEAK_POSITION.mid, FLOW_PEAK_POSITION.hi]

function peakOf(points: readonly { q: number }[]): number {
  return points.reduce((max, p) => Math.max(max, p.q), 0)
}

describe('reconstructFlowCurve', () => {
  it('lasts T = V / Qavg and starts and ends at zero flow', () => {
    const { durationS, points } = reconstructFlowCurve({
      volumeMl: 420,
      qAvgMlS: 14,
      qMaxMlS: 22.4,
      peakPosition: 0.3,
    })
    expect(durationS).toBeCloseTo(30, 12)
    expect(points[0]).toEqual({ t: 0, q: 0 })
    expect(points[points.length - 1]).toEqual({ t: durationS, q: 0 })
    for (let i = 1; i < points.length; i++) {
      expect(points[i]!.t).toBeGreaterThan(points[i - 1]!.t)
      expect(points[i]!.q).toBeGreaterThanOrEqual(0)
    }
  })

  it('integrates to the volume within 0.5% across volumes, flows and peak positions', () => {
    for (const volumeMl of [5, 60, 250, 420, 900]) {
      for (const qAvgMlS of [3, 11, 24]) {
        for (const shape of [0.25, 0.4, 0.6, 0.8, 0.98]) {
          for (const peakPosition of PEAKS) {
            const { points } = reconstructFlowCurve({
              volumeMl,
              qAvgMlS,
              qMaxMlS: qAvgMlS / shape,
              peakPosition,
            })
            expect(Math.abs(integrateCurve(points) - volumeMl) / volumeMl).toBeLessThan(0.005)
          }
        }
      }
    }
  })

  it('reproduces the shape factor: mean / peak equals S within 2% over a grid of S', () => {
    const volumeMl = 300
    const qAvgMlS = 12
    for (let shape = SHAPE_FACTOR_RANGE.lo; shape <= SHAPE_FACTOR_RANGE.hi + 1e-9; shape += 0.01) {
      for (const peakPosition of PEAKS) {
        const { durationS, points } = reconstructFlowCurve({
          volumeMl,
          qAvgMlS,
          qMaxMlS: qAvgMlS / shape,
          peakPosition,
        })
        const mean = integrateCurve(points) / durationS
        expect(Math.abs(mean / peakOf(points) / shape - 1)).toBeLessThan(0.02)
      }
    }
  })

  it('reaches the measured peak flow when the peak position is on the grid', () => {
    const { points } = reconstructFlowCurve({
      volumeMl: 420,
      qAvgMlS: 14,
      qMaxMlS: 22.4,
      peakPosition: FLOW_PEAK_POSITION.mid,
    })
    expect(peakOf(points)).toBeCloseTo(22.4, 6)
  })

  it('puts the peak where it was asked for', () => {
    for (const peakPosition of PEAKS) {
      const { durationS, points } = reconstructFlowCurve({
        volumeMl: 300,
        qAvgMlS: 10,
        qMaxMlS: 20,
        peakPosition,
      })
      const peak = peakOf(points)
      const at = points.find((p) => p.q === peak)!
      expect(at.t / durationS).toBeCloseTo(peakPosition, 2)
    }
  })

  // ssd-04. This test used to assert the peak was Qavg / 0.25 for S = 0.1, i.e. that the
  // drawn curve silently missed a measured peak. The family now honours it.
  it('honours volume, average AND peak for every shape factor inside SHAPE_FACTOR_RANGE', () => {
    expect(SHAPE_FACTOR_RANGE).toEqual({ lo: 0.05, hi: 0.975 })
    const cases = [
      { qAvgMlS: 3, qMaxMlS: 25 }, // S = 0.12, the reviewer's repro (was drawn with a peak of 12)
      { qAvgMlS: 5, qMaxMlS: 25 }, // S = 0.20 (was 20)
      { qAvgMlS: 5, qMaxMlS: 50 }, // S = 0.10
      { qAvgMlS: 1, qMaxMlS: 20 }, // S = 0.05, the lower end
      { qAvgMlS: 12, qMaxMlS: 20 },
      { qAvgMlS: 19.5, qMaxMlS: 20 }, // S = 0.975, the upper end
    ]
    for (const { qAvgMlS, qMaxMlS } of cases) {
      for (const samples of [41, 81, 101]) {
        // on the grid, off the grid, and at both ends of the envelope
        for (const peakPosition of [0.2, 0.3, 0.3137, 0.41, 0.5]) {
          const curve = reconstructFlowCurve({ volumeMl: 300, qAvgMlS, qMaxMlS, peakPosition, samples })
          const what = `Qavg ${qAvgMlS}, Qmax ${qMaxMlS}, ${samples} samples, peak at ${peakPosition}`
          expect(Math.abs(integrateCurve(curve.points) / 300 - 1), what).toBeLessThan(1e-9)
          expect(curve.durationS, what).toBeCloseTo(300 / qAvgMlS, 9)
          expect(Math.abs(peakOf(curve.points) / qMaxMlS - 1), what).toBeLessThan(1e-6)
          expect(curve.peakMlS, what).toBe(peakOf(curve.points))
          expect(peakMatches(curve.peakMlS, qMaxMlS), what).toBe(true)
        }
      }
    }
  })

  it('outside the range keeps volume and average, misses the peak, and reports the peak it drew', () => {
    // narrower than the grid can draw: the peak drawn is lower than asked for
    const spike = reconstructFlowCurve({ volumeMl: 200, qAvgMlS: 1, qMaxMlS: 100, peakPosition: 0.3 })
    expect(integrateCurve(spike.points)).toBeCloseTo(200, 6)
    expect(spike.peakMlS).toBeCloseTo(1 / SHAPE_FACTOR_RANGE.lo, 4)
    expect(peakMatches(spike.peakMlS, 100)).toBe(false)

    // a perfect box cannot have zero end points: the peak drawn is a little higher
    const boxy = reconstructFlowCurve({ volumeMl: 200, qAvgMlS: 10, qMaxMlS: 10, peakPosition: 0.3 })
    expect(integrateCurve(boxy.points)).toBeCloseTo(200, 6)
    expect(boxy.peakMlS).toBeCloseTo(10 / SHAPE_FACTOR_RANGE.hi, 4)
    expect(peakMatches(boxy.peakMlS, 10)).toBe(false)

    // Qmax below Qavg contradicts itself; it is treated as the boxiest allowed curve.
    const inverted = reconstructFlowCurve({ volumeMl: 200, qAvgMlS: 10, qMaxMlS: 6, peakPosition: 0.3 })
    expect(integrateCurve(inverted.points)).toBeCloseTo(200, 6)
    expect(peakMatches(inverted.peakMlS, 6)).toBe(false)
  })

  it('on a fine grid honours shape factors from a single spurt to a box (curveGridFor)', () => {
    expect(curveGridFor(12, 20, 81)).toEqual({ samples: 81, shapeRange: SHAPE_FACTOR_RANGE })
    expect(curveGridFor(12, 12, 81)).toEqual({ samples: 321, shapeRange: FINE_SHAPE_FACTOR_RANGE })
    expect(curveGridFor(1, 50, 41)).toEqual({ samples: 161, shapeRange: FINE_SHAPE_FACTOR_RANGE })
    for (const [qAvgMlS, qMaxMlS] of [
      [12, 12],
      [11.9, 12],
      [1, 50],
      [0.5, 40], // S = 0.0125, the lower end
    ] as const) {
      for (const base of [41, 81]) {
        for (const peakPosition of [0.2, 0.3, 0.5]) {
          const curve = reconstructFlowCurve({
            volumeMl: 100,
            qAvgMlS,
            qMaxMlS,
            peakPosition,
            ...curveGridFor(qAvgMlS, qMaxMlS, base),
          })
          expect(Math.abs(integrateCurve(curve.points) / 100 - 1)).toBeLessThan(1e-9)
          expect(peakMatches(curve.peakMlS, qMaxMlS), `Qavg ${qAvgMlS}, Qmax ${qMaxMlS}, base ${base}`).toBe(true)
        }
      }
    }
    // a nonsensical range falls back to the default instead of producing nonsense
    const odd = reconstructFlowCurve({ volumeMl: 100, qAvgMlS: 5, qMaxMlS: 10, peakPosition: 0.3, shapeRange: { lo: -1, hi: 7 } })
    expect(odd.peakMlS).toBeCloseTo(10, 6)
  })

  it('honours the sample count and conserves the volume even on a very coarse grid', () => {
    expect(reconstructFlowCurve({ volumeMl: 100, qAvgMlS: 10, qMaxMlS: 16, peakPosition: 0.3 }).points).toHaveLength(81)
    for (const samples of [3, 5, 12, 200]) {
      const { points } = reconstructFlowCurve({
        volumeMl: 100,
        qAvgMlS: 10,
        qMaxMlS: 10.5,
        peakPosition: 0.3,
        samples,
      })
      expect(points).toHaveLength(samples)
      expect(points[0]!.q).toBe(0)
      expect(points[samples - 1]!.q).toBe(0)
      expect(integrateCurve(points)).toBeCloseTo(100, 6)
    }
  })

  it('returns an empty curve for input it cannot use, without throwing', () => {
    const bad = [
      { volumeMl: 0, qAvgMlS: 10, qMaxMlS: 20 },
      { volumeMl: -5, qAvgMlS: 10, qMaxMlS: 20 },
      { volumeMl: 300, qAvgMlS: 0, qMaxMlS: 20 },
      { volumeMl: 300, qAvgMlS: 10, qMaxMlS: 0 },
      { volumeMl: Number.NaN, qAvgMlS: 10, qMaxMlS: 20 },
      { volumeMl: 300, qAvgMlS: Number.POSITIVE_INFINITY, qMaxMlS: 20 },
    ]
    for (const input of bad) {
      expect(reconstructFlowCurve({ ...input, peakPosition: 0.3 })).toEqual({ durationS: 0, points: [], peakMlS: 0 })
      expect(flowEnvelope(input)).toEqual({ lo: [], hi: [] })
    }
  })

  // ssd-07: values so extreme that the flow time or the peak overflows used to give
  // curve points with t = Infinity.
  it('never returns a non-finite sample, however extreme the input', () => {
    const extreme = [
      { volumeMl: 1e308, qAvgMlS: 12, qMaxMlS: 20 },
      { volumeMl: 1e308, qAvgMlS: 1e-300, qMaxMlS: 20 },
      { volumeMl: 300, qAvgMlS: 1e308, qMaxMlS: 1e308 },
      { volumeMl: 1e-320, qAvgMlS: 1e300, qMaxMlS: 1e305 },
      { volumeMl: 300, qAvgMlS: 1e-320, qMaxMlS: 20 },
    ]
    for (const input of extreme) {
      const curve = reconstructFlowCurve({ ...input, peakPosition: 0.3 })
      for (const point of curve.points) {
        expect(Number.isFinite(point.t) && Number.isFinite(point.q) && point.q >= 0, JSON.stringify(input)).toBe(true)
      }
      expect(Number.isFinite(curve.durationS) && Number.isFinite(curve.peakMlS)).toBe(true)
      const envelope = flowEnvelope(input)
      for (const point of [...envelope.lo, ...envelope.hi]) {
        expect(Number.isFinite(point.t) && Number.isFinite(point.q)).toBe(true)
      }
    }
  })

  it('falls back to the central peak position when it is not a number', () => {
    const input = { volumeMl: 300, qAvgMlS: 10, qMaxMlS: 18 }
    expect(reconstructFlowCurve({ ...input, peakPosition: Number.NaN })).toEqual(
      reconstructFlowCurve({ ...input, peakPosition: FLOW_PEAK_POSITION.mid }),
    )
  })
})

describe('flowEnvelope', () => {
  it('spans FLOW_PEAK_POSITION.lo to hi and includes the central position', () => {
    const positions = envelopePeakPositions()
    expect(positions[0]).toBe(FLOW_PEAK_POSITION.lo)
    expect(positions[positions.length - 1]).toBe(FLOW_PEAK_POSITION.hi)
    expect(positions).toContain(FLOW_PEAK_POSITION.mid)
  })

  it('is sampled at the same t as the central curve and brackets it', () => {
    for (const shape of [0.25, 0.45, 0.625, 0.8, 0.98]) {
      for (const samples of [undefined, 41, 120]) {
        const input = { volumeMl: 380, qAvgMlS: 13, qMaxMlS: 13 / shape, samples }
        const central = reconstructFlowCurve({ ...input, peakPosition: FLOW_PEAK_POSITION.mid }).points
        const { lo, hi } = flowEnvelope(input)
        expect(lo).toHaveLength(central.length)
        expect(hi).toHaveLength(central.length)
        central.forEach((p, i) => {
          expect(lo[i]!.t).toBe(p.t)
          expect(hi[i]!.t).toBe(p.t)
          expect(lo[i]!.q).toBeLessThanOrEqual(p.q)
          expect(hi[i]!.q).toBeGreaterThanOrEqual(p.q)
        })
      }
    }
  })

  it('brackets every curve whose peak lies between lo and hi', () => {
    const input = { volumeMl: 300, qAvgMlS: 12, qMaxMlS: 21 }
    const { lo, hi } = flowEnvelope(input)
    for (const peakPosition of envelopePeakPositions()) {
      reconstructFlowCurve({ ...input, peakPosition }).points.forEach((p, i) => {
        expect(lo[i]!.q).toBeLessThanOrEqual(p.q)
        expect(hi[i]!.q).toBeGreaterThanOrEqual(p.q)
      })
    }
  })

  it('is zero at both ends and has real width in between', () => {
    const { lo, hi } = flowEnvelope({ volumeMl: 300, qAvgMlS: 12, qMaxMlS: 21 })
    expect(lo[0]!.q).toBe(0)
    expect(hi[0]!.q).toBe(0)
    expect(lo[lo.length - 1]!.q).toBe(0)
    expect(hi[hi.length - 1]!.q).toBe(0)
    const widest = hi.reduce((max, p, i) => Math.max(max, p.q - lo[i]!.q), 0)
    expect(widest).toBeGreaterThan(1)
  })
})
