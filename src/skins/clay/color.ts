/**
 * Small colour helpers for the clay skin. Every function tolerates bad input: an
 * unparseable hex falls back to the supplied default instead of throwing.
 */

export interface Rgb {
  r: number
  g: number
  b: number
}

const HEX6 = /^#?([0-9a-f]{6})$/i
const HEX3 = /^#?([0-9a-f]{3})$/i

/** Parse '#rrggbb' or '#rgb'. Returns `fallback` for anything else. */
export function parseHex(hex: unknown, fallback: Rgb): Rgb {
  if (typeof hex !== 'string') return { ...fallback }
  const six = HEX6.exec(hex.trim())
  if (six) {
    const n = Number.parseInt(six[1]!, 16)
    return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 }
  }
  const three = HEX3.exec(hex.trim())
  if (three) {
    const s = three[1]!
    const d = (i: number) => Number.parseInt(s[i]! + s[i]!, 16)
    return { r: d(0), g: d(1), b: d(2) }
  }
  return { ...fallback }
}

function channel(v: number): number {
  return Math.max(0, Math.min(255, Math.round(Number.isFinite(v) ? v : 0)))
}

export function toHex(c: Rgb): string {
  const h = (v: number) => channel(v).toString(16).padStart(2, '0')
  return `#${h(c.r)}${h(c.g)}${h(c.b)}`
}

/** Linear mix: 0 returns a, 1 returns b. */
export function mix(a: Rgb, b: Rgb, k: number): Rgb {
  const t = clamp01(k)
  return { r: a.r + (b.r - a.r) * t, g: a.g + (b.g - a.g) * t, b: a.b + (b.b - a.b) * t }
}

const WHITE: Rgb = { r: 255, g: 255, b: 255 }
const BLACK: Rgb = { r: 40, g: 22, b: 12 }

/** Positive amount lightens toward white, negative darkens toward a warm near-black. */
export function shade(c: Rgb, amount: number): Rgb {
  return amount >= 0 ? mix(c, WHITE, amount) : mix(c, BLACK, -amount)
}

export function rgba(c: Rgb, alpha: number): string {
  return `rgba(${channel(c.r)}, ${channel(c.g)}, ${channel(c.b)}, ${clamp01(alpha).toFixed(3)})`
}

export function clamp01(v: number): number {
  if (!Number.isFinite(v)) return 0
  return v < 0 ? 0 : v > 1 ? 1 : v
}
