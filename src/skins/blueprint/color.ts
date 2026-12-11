/** Small, total colour helpers. Malformed input falls back instead of throwing. */

export interface Rgb {
  r: number
  g: number
  b: number
}

const HEX6 = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i
const HEX3 = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/i

/** Parse '#rrggbb' or '#rgb'. Anything else returns `fallback`. */
export function parseHex(hex: unknown, fallback: Rgb): Rgb {
  if (typeof hex !== 'string') return fallback
  const s = hex.trim()
  const m6 = HEX6.exec(s)
  if (m6) return { r: parseInt(m6[1]!, 16), g: parseInt(m6[2]!, 16), b: parseInt(m6[3]!, 16) }
  const m3 = HEX3.exec(s)
  if (m3) return { r: parseInt(m3[1]! + m3[1]!, 16), g: parseInt(m3[2]! + m3[2]!, 16), b: parseInt(m3[3]! + m3[3]!, 16) }
  return fallback
}

function clampChannel(v: number): number {
  return Number.isFinite(v) ? Math.max(0, Math.min(255, Math.round(v))) : 0
}

function clampUnit(v: number): number {
  return Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 0
}

/** CSS rgba() string with channels and alpha clamped to their valid ranges. */
export function rgba(c: Rgb, alpha: number): string {
  const a = Math.round(clampUnit(alpha) * 1000) / 1000
  return `rgba(${clampChannel(c.r)}, ${clampChannel(c.g)}, ${clampChannel(c.b)}, ${a})`
}

/** Linear blend from `a` (t = 0) to `b` (t = 1). */
export function mix(a: Rgb, b: Rgb, t: number): Rgb {
  const k = clampUnit(t)
  return { r: a.r + (b.r - a.r) * k, g: a.g + (b.g - a.g) * k, b: a.b + (b.b - a.b) * k }
}

/** Raise very dark colours so they stay visible on navy without changing their hue much. */
export function liftForNavy(c: Rgb): Rgb {
  const luma = 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b
  return luma >= 110 ? c : mix(c, { r: 255, g: 255, b: 255 }, (110 - luma) / 255)
}
