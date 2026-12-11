import { Color, SRGBColorSpace } from 'three'
import { expect, it } from 'vitest'
import { pieceAlbedo } from './stool-material.ts'
import { surfaceMaterial } from './surface.ts'

it('keeps every sampled piece pigment in the earth palette with a matte finish', () => {
  const pigment = new Color(), hsl = { h: 0, s: 0, l: 0 }
  const material = surfaceMaterial()
  try {
    expect(material.roughness).toBeGreaterThanOrEqual(.85)
    expect(material.specularIntensity).toBeLessThan(.15)
    expect(material.clearcoat).toBe(0)
    expect(material.sheen).toBe(0)
    for (const seed of [3, 31, 117, 719, 1541, 2711, 9013, 64177]) {
      const offsets = new Set<number>()
      for (let id = 0; id < 16; id++) {
        pieceAlbedo(id, seed, pigment).getHSL(hsl, SRGBColorSpace)
        expect(hsl.h * 360).toBeGreaterThanOrEqual(20)
        expect(hsl.h * 360).toBeLessThanOrEqual(35)
        expect(hsl.l).toBeGreaterThanOrEqual(.15)
        expect(hsl.l).toBeLessThanOrEqual(.30)
        offsets.add(pigment.r)
      }
      expect(offsets.size).toBe(16)
    }
  } finally { material.dispose() }
})
