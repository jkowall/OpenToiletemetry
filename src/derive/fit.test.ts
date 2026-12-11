import { describe, expect, it } from 'vitest'
import { fitQmax } from './fit.ts'
import type { EligibleVoid } from './metrics/types.ts'
import { tCritical975 } from './stats.ts'
import { rng } from './testing.ts'

/** Voids from sqrt(Qmax) = b1 sqrt(V) + b0 + small noise. */
function synthetic(n: number, b1: number, b0: number, noise: number, seed = 3, vMin = 150, vMax = 550): EligibleVoid[] {
  const r = rng(seed)
  return Array.from({ length: n }, () => {
    const volumeMl = vMin + r() * (vMax - vMin)
    const y = b1 * Math.sqrt(volumeMl) + b0 + (r() - 0.5) * 2 * noise
    return { volumeMl, qMaxMlS: y * y }
  })
}

describe('personal Qmax fit', () => {
  it('recovers planted coefficients from the sqrt law plus small noise', () => {
    const out = fitQmax(synthetic(400, 0.18, 1.6, 0.05))
    expect(out.fit).not.toBeNull()
    const fit = out.fit!
    expect(fit.n).toBe(400)
    expect(fit.b1).toBeCloseTo(0.18, 2)
    expect(fit.b0).toBeCloseTo(1.6, 1)
    // uniform noise on [-0.05, 0.05] has SD 0.05 / sqrt(3)
    expect(fit.residualSd).toBeCloseTo(0.05 / Math.sqrt(3), 2)
    const expected = (0.18 * Math.sqrt(300) + 1.6) ** 2
    const q = fit.qmaxAt300
    expect(q.v as number).toBeCloseTo(expected, 0)
    expect(q.lo!).toBeLessThan(q.v as number)
    expect(q.hi!).toBeGreaterThan(q.v as number)
    expect(q.lo!).toBeLessThan(expected)
    expect(q.hi!).toBeGreaterThan(expected)
    expect(fit.volumeRange[0]).toBeGreaterThanOrEqual(150)
    expect(fit.volumeRange[1]).toBeLessThanOrEqual(550)
  })

  it('is exact on noiseless data with a zero-width band', () => {
    const fit = fitQmax(synthetic(30, 0.2, 1.0, 0)).fit!
    expect(fit.b1).toBeCloseTo(0.2, 10)
    expect(fit.b0).toBeCloseTo(1.0, 10)
    expect(fit.qmaxAt300.v as number).toBeCloseTo((0.2 * Math.sqrt(300) + 1) ** 2, 8)
    expect(fit.qmaxAt300.hi! - fit.qmaxAt300.lo!).toBeCloseTo(0, 8)
  })

  it('is null under 21 voids', () => {
    expect(fitQmax(synthetic(20, 0.18, 1.6, 0.05))).toEqual({ fit: null, reason: 'fewer than 21 eligible voids (n=20)' })
    expect(fitQmax(synthetic(21, 0.18, 1.6, 0.05)).fit).not.toBeNull()
  })

  it('is null when all volumes are equal', () => {
    const pts = Array.from({ length: 30 }, (_, k) => ({ volumeMl: 300, qMaxMlS: 20 + (k % 3) }))
    const out = fitQmax(pts)
    expect(out.fit).toBeNull()
    expect(out.reason).toMatch(/no variance/)
  })

  it('qmaxAt300 is null with a reason when 300 mL is outside the observed range', () => {
    const fit = fitQmax(synthetic(40, 0.18, 1.6, 0.05, 5, 320, 600)).fit!
    expect(fit.qmaxAt300.v).toBeNull()
    expect(fit.qmaxAt300.reason).toMatch(/outside the observed volume range/)
    expect(fit.qmaxAt300.lo).toBeUndefined()
  })

  it('uses a t critical value close to tables', () => {
    expect(tCritical975(19)).toBeCloseTo(2.093, 3)
    expect(tCritical975(30)).toBeCloseTo(2.042, 3)
    expect(tCritical975(1000)).toBeCloseTo(1.962, 3)
  })
})
