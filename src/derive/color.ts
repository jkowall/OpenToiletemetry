/**
 * Colour science for urine colour: hex to sRGB to linear RGB to CIE XYZ (D65) to CIELAB.
 * b* is the yellow (positive) to blue (negative) axis.
 */
import { normaliseHex } from './parse.ts'

/** D65 reference white, Y normalised to 1. */
const WHITE = { x: 0.95047, y: 1.0, z: 1.08883 }
const DELTA = 6 / 29

function srgbToLinear(c: number): number {
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)
}

function labF(t: number): number {
  return t > DELTA * DELTA * DELTA ? Math.cbrt(t) : t / (3 * DELTA * DELTA) + 4 / 29
}

/** CIELAB (D65) for a colour in any accepted hex form, or null when not a colour. */
export function hexToLab(hex: string): { L: number; a: number; b: number } | null {
  const norm = normaliseHex(hex)
  if (norm === null) return null
  const r = srgbToLinear(parseInt(norm.slice(1, 3), 16) / 255)
  const g = srgbToLinear(parseInt(norm.slice(3, 5), 16) / 255)
  const b = srgbToLinear(parseInt(norm.slice(5, 7), 16) / 255)
  // sRGB (D65) to XYZ, IEC 61966-2-1 matrix
  const x = 0.4124564 * r + 0.3575761 * g + 0.1804375 * b
  const y = 0.2126729 * r + 0.7151522 * g + 0.072175 * b
  const z = 0.0193339 * r + 0.119192 * g + 0.9503041 * b
  const fx = labF(x / WHITE.x)
  const fy = labF(y / WHITE.y)
  const fz = labF(z / WHITE.z)
  return { L: 116 * fy - 16, a: 500 * (fx - fy), b: 200 * (fy - fz) }
}
