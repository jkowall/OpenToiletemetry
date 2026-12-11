/** Small colour helpers shared by the solver (bowl tint) and the cutaway skin. */

export type Rgb = [number, number, number]

/** Parse '#rrggbb' or '#rgb'; anything else returns the fallback. */
export function parseHex(hex: unknown, fallback: Rgb = [200, 200, 200]): Rgb {
  if (typeof hex !== 'string') return [...fallback]
  const m6 = /^#?([0-9a-f]{6})$/i.exec(hex.trim())
  if (m6) {
    const n = parseInt(m6[1]!, 16)
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
  }
  const m3 = /^#?([0-9a-f]{3})$/i.exec(hex.trim())
  if (m3) {
    const s = m3[1]!
    return [0, 1, 2].map((i) => parseInt(s[i]! + s[i]!, 16)) as Rgb
  }
  return [...fallback]
}

export function toHex(rgb: readonly number[]): string {
  let out = '#'
  for (let i = 0; i < 3; i++) {
    const v = Math.round(Math.min(255, Math.max(0, rgb[i] ?? 0)))
    out += v.toString(16).padStart(2, '0')
  }
  return out
}

/** Linear mix: f = 0 gives a, f = 1 gives b. */
export function mixRgb(a: readonly number[], b: readonly number[], f: number): Rgb {
  const t = f < 0 ? 0 : f > 1 ? 1 : f
  return [0, 1, 2].map((i) => (a[i] ?? 0) + ((b[i] ?? 0) - (a[i] ?? 0)) * t) as Rgb
}

export function mixHex(a: string, b: string, f: number): string {
  return toHex(mixRgb(parseHex(a), parseHex(b), f))
}

/** Relative luminance 0..1 (sRGB, approximate), for choosing contrasting text. */
export function luminance(hex: string): number {
  const [r, g, b] = parseHex(hex).map((c) => {
    const s = c / 255
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4)
  }) as Rgb
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
