import { describe, expect, it } from 'vitest'
import { summariseLab } from './color.ts'
import { hexToLab } from './index.ts'

describe('hexToLab', () => {
  it('maps white to L=100, a=b=0', () => {
    const lab = hexToLab('#ffffff')
    expect(lab).not.toBeNull()
    expect(lab!.L).toBeCloseTo(100, 3)
    expect(lab!.a).toBeCloseTo(0, 2)
    expect(lab!.b).toBeCloseTo(0, 2)
  })

  it('maps black to L=0, a=b=0', () => {
    expect(hexToLab('#000000')).toEqual({ L: 0, a: 0, b: 0 })
  })

  it('gives yellow a large positive b* and blue a negative b*', () => {
    // sRGB yellow #ffff00 is about L 97.14, a -21.55, b 94.48 (D65)
    const yellow = hexToLab('#ffff00')!
    expect(yellow.L).toBeCloseTo(97.14, 1)
    expect(yellow.a).toBeCloseTo(-21.55, 1)
    expect(yellow.b).toBeCloseTo(94.48, 1)
    const straw = hexToLab('#e8d87a')!
    expect(straw.b).toBeGreaterThan(40)
    expect(hexToLab('#0000ff')!.b).toBeLessThan(0)
  })

  it('accepts short and unprefixed forms in any case', () => {
    expect(hexToLab('#FFF')).toEqual(hexToLab('#ffffff'))
    expect(hexToLab('E8D87A')).toEqual(hexToLab('#e8d87a'))
  })

  it('returns null for anything that is not a colour', () => {
    for (const bad of ['', '#ff', '#gggggg', 'yellow', '#ffffff0', ' # fff']) expect(hexToLab(bad)).toBeNull()
  })
})

describe('summariseLab (within-void colour series)', () => {
  it('is null for no samples', () => {
    expect(summariseLab([])).toBeNull()
  })

  it('takes the per-channel median, which need not be a sample, and the nearest sample as the medoid', () => {
    const samples = [
      { L: 90, a: 0, b: 10 },
      { L: 80, a: 5, b: 40 },
      { L: 70, a: 2, b: 30 },
    ]
    const s = summariseLab(samples)!
    expect(s.median).toEqual({ L: 80, a: 2, b: 30 })
    // squared distances to the median: 504, 109 and 100, so the third sample is nearest
    expect(s.medoid).toBe(2)
  })

  it('an even count takes the midpoint of each channel; a tie goes to the earliest sample', () => {
    const s = summariseLab([
      { L: 60, a: 0, b: 20 },
      { L: 80, a: 0, b: 40 },
    ])!
    expect(s.median).toEqual({ L: 70, a: 0, b: 30 })
    expect(s.medoid).toBe(0)
  })
})
