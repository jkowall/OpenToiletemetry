import { Color } from 'three'
import { noise01 } from './visual-pieces.ts'

// Convert sRGB earth pigments once. Interpolation happens in linear light.
const dark = new Color(0x402d1b)
const light = new Color(0x573e29)

export function pieceAlbedo(id: number, seed: number, out: Color): Color {
  // A seeded rotation of a low-discrepancy sequence gives a handful of
  // neighbouring bodies visibly different pigments, even for grouped ids.
  const position = noise01(57, seed) + id * .61803398875 + .047 * noise01(id, seed)
  return out.lerpColors(dark, light, position - Math.floor(position))
}
