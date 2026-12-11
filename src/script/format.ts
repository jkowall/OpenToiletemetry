/** Text formatting for HUD values and captions. Pure; never throws. */

/**
 * A number with at most 3 significant digits and no exponent: 312.4 -> '312',
 * 12.34 -> '12.3', 0.8571 -> '0.857', 1234 -> '1230'.
 */
export function formatNumber(x: number): string {
  if (!Number.isFinite(x)) return 'not available'
  // Below a millionth String() would switch to exponent notation; nothing on the HUD is that small.
  if (Math.abs(x) < 1e-6) return '0'
  const rounded = Number(x.toPrecision(3))
  if (Math.abs(rounded) >= 1000) return Math.round(rounded).toFixed(0)
  return String(rounded)
}

/** A band as 'lo to hi', each end with at most 3 significant digits. */
export function formatBand(lo: number, hi: number): string {
  return `${formatNumber(lo)} to ${formatNumber(hi)}`
}

/** Whole-second duration for captions: '42 s', '1 min 35 s', '2 min', '1 h 5 min'. */
export function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '0 s'
  const total = Math.round(seconds)
  if (total < 60) return `${total} s`
  if (total < 3600) {
    const m = Math.floor(total / 60)
    const s = total % 60
    return s === 0 ? `${m} min` : `${m} min ${s} s`
  }
  const h = Math.floor(total / 3600)
  const m = Math.round((total - h * 3600) / 60)
  if (m === 60) return `${h + 1} h`
  return m === 0 ? `${h} h` : `${h} h ${m} min`
}

/**
 * UCUM unit to display text: dimensionless '1' and curly-brace annotations such as
 * '{void}' or '{class}' carry no display unit.
 */
export function displayUnit(unit: string): string {
  const trimmed = unit.trim()
  if (trimmed === '1') return ''
  return trimmed.replace(/\{[^}]*\}/g, '').trim()
}
