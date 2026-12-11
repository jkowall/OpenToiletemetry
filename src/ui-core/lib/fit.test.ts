import { describe, expect, it } from 'vitest'
import { fitDrawRange, fittedQmaxAt, meanCiHalfWidth, ols, qmaxAt, qmaxCurve, residualBand } from './fit.ts'

const fit = { b0: 2, b1: 0.1, residualSd: 0.2 }

describe('qmaxAt', () => {
  it('squares the linear predictor on the square-root scale', () => {
    expect(qmaxAt(fit, 100)).toBeCloseTo((0.1 * 10 + 2) ** 2, 10)
    expect(qmaxAt(fit, 300)).toBeCloseTo((0.1 * Math.sqrt(300) + 2) ** 2, 10)
  })
  it('clamps negative volume to zero', () => {
    expect(qmaxAt(fit, -5)).toBeCloseTo(4, 10)
  })
  it('clamps a negative square-root predictor to zero instead of squaring it back up', () => {
    // b0 < 0: sqrt(Qmax) is negative below V = (b0/b1)^2 = 400 mL
    const f = { b0: -2, b1: 0.1 }
    expect(qmaxAt(f, 100)).toBe(0)
    expect(qmaxAt(f, 0)).toBe(0)
    expect(qmaxAt(f, 900)).toBeCloseTo(1, 10)
  })
})

describe('gaps where the fitted response is unavailable (g3r-007)', () => {
  it('leaves a gap, never a zero, where sqrt(Qmax) is not positive', () => {
    const f = { b0: -2, b1: 0.1, residualSd: 0.2 }
    // sqrt(Qmax) <= 0 below 400 mL
    expect(fittedQmaxAt(f, 100)).toBeNull()
    expect(fittedQmaxAt(f, 400)).toBeNull()
    expect(fittedQmaxAt(f, 900)).toBeCloseTo(1, 10)
    const c = qmaxCurve(f, 0, 900, 10)
    for (const p of c) {
      if (p.v <= 400) expect(p.q).toBeNull()
      else expect(p.q as number).toBeGreaterThan(0)
    }
    const band = residualBand(f, 0, 900, 1.96, 10)
    for (const b of band) {
      if (b.v <= 400) expect([b.lo, b.hi]).toEqual([null, null])
      else expect(b.hi as number).toBeGreaterThan(0)
    }
  })
  it('reproduces the verifier case: one (300,1), ten (400,1), ten (500,25)', () => {
    const xs = [300, ...Array(10).fill(400), ...Array(10).fill(500)].map(Math.sqrt)
    const ys = [1, ...Array(10).fill(1), ...Array(10).fill(25)].map(Math.sqrt)
    const o = ols(xs, ys)!
    const c = qmaxCurve(o, 300, 500)
    expect(c[0]).toEqual({ v: 300, q: null })
    expect(residualBand(o, 300, 500)[0]).toEqual({ v: 300, lo: null, hi: null })
  })
})

describe('fitDrawRange', () => {
  it('limits the curve to the volumes the fit saw', () => {
    expect(fitDrawRange({ volumeRange: [160, 520] })).toEqual([160, 520])
    expect(fitDrawRange({ volumeRange: [160, 520] }, 0, 400)).toEqual([160, 400])
  })
  it('returns null for an empty, inverted or non-finite range', () => {
    expect(fitDrawRange({ volumeRange: [300, 300] })).toBeNull()
    expect(fitDrawRange({ volumeRange: [500, 200] })).toBeNull()
    expect(fitDrawRange({ volumeRange: [Number.NaN, 200] })).toBeNull()
    expect(fitDrawRange({ volumeRange: undefined as unknown as [number, number] })).toBeNull()
  })
})

describe('qmaxCurve', () => {
  it('is evenly spaced and increasing for a positive slope', () => {
    const c = qmaxCurve(fit, 50, 450, 5)
    expect(c.map((p) => p.v)).toEqual([50, 150, 250, 350, 450])
    for (let i = 1; i < c.length; i++) expect((c[i] as { q: number }).q).toBeGreaterThan((c[i - 1] as { q: number }).q)
  })
  it('always returns at least two points', () => {
    expect(qmaxCurve(fit, 0, 10, 0)).toHaveLength(2)
  })
})

describe('residualBand', () => {
  it('brackets the fitted curve and never goes below zero', () => {
    const band = residualBand({ ...fit, b0: 0.1 }, 1, 400, 3, 10)
    for (const b of band) {
      const lo = b.lo as number
      const hi = b.hi as number
      expect(lo).toBeGreaterThanOrEqual(0)
      expect(hi).toBeGreaterThanOrEqual(lo)
      const mid = qmaxAt({ b0: 0.1, b1: fit.b1 }, b.v)
      expect(lo).toBeLessThanOrEqual(mid + 1e-9)
      expect(hi).toBeGreaterThanOrEqual(mid - 1e-9)
    }
  })
})

describe('ols', () => {
  it('recovers an exact line', () => {
    const xs = [1, 2, 3, 4, 5]
    const f = ols(xs, xs.map((x) => 3 + 2 * x))
    expect(f?.b0).toBeCloseTo(3, 10)
    expect(f?.b1).toBeCloseTo(2, 10)
    expect(f?.residualSd).toBeCloseTo(0, 8)
  })
  it('returns null for too few points or zero variance', () => {
    expect(ols([1, 2], [1, 2])).toBeNull()
    expect(ols([2, 2, 2], [1, 2, 3])).toBeNull()
  })
  it('gives a wider mean interval away from the centre of the data', () => {
    const xs = [1, 2, 3, 4, 5, 6]
    const ys = [2.1, 3.9, 6.2, 7.8, 10.3, 11.7]
    const f = ols(xs, ys)
    if (!f) throw new Error('fit expected')
    expect(meanCiHalfWidth(f, 10)).toBeGreaterThan(meanCiHalfWidth(f, f.meanX))
  })
})
