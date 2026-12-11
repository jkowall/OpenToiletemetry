import { describe, expect, it } from 'vitest'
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
