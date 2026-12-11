/** Text formatting for labels. All functions are total: odd input yields a placeholder. */

/** A finite number or the fallback. */
export function num(v: unknown, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback
}

/** 'mm:ss.s' below an hour, 'h:mm:ss' above. Negative and non-finite clamp to zero. */
export function formatClock(seconds: number): string {
  const s = Math.max(0, num(seconds, 0))
  if (s >= 3600) {
    const whole = Math.floor(s)
    const h = Math.floor(whole / 3600)
    const m = Math.floor((whole % 3600) / 60)
    const sec = whole % 60
    return `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`
  }
  const tenths = Math.round(s * 10)
  const m = Math.floor(tenths / 600)
  const rem = (tenths % 600) / 10
  return `${String(m).padStart(2, '0')}:${rem.toFixed(1).padStart(4, '0')}`
}

export type ProvenanceTag = '[M]' | '[D]' | '[~]' | '[I]'

/**
 * [M] measured, [D] derived, [~] modeled. An unknown kind is labelled modeled, the most
 * cautious label (contract clarification in derived.ts). '[I]' marks a made-up
 * playground input (see shared/scene-info.ts).
 */
export function provenanceTag(kind: unknown): ProvenanceTag {
  switch (kind) {
    case 'measured':
      return '[M]'
    case 'derived':
      return '[D]'
    case 'input':
      return '[I]'
    default:
      return '[~]'
  }
}

export function provenanceKey(kind: unknown): 'measured' | 'derived' | 'modeled' | 'input' {
  return kind === 'measured' || kind === 'derived' || kind === 'input' ? kind : 'modeled'
}

/** One decimal below 100, whole numbers above. */
export function formatQuantity(v: number): string {
  const x = num(v, 0)
  return Math.abs(x) >= 100 ? x.toFixed(0) : x.toFixed(1)
}

/** Signed value, e.g. '+0.8' or '-2.1'. */
export function formatSigned(v: number): string {
  const x = num(v, 0)
  const fixed = x.toFixed(1)
  return fixed === '-0.0' ? '+0.0' : x >= 0 ? `+${fixed}` : fixed
}

/** Sim and real clocks are considered divergent above this many seconds. */
export const TIME_DIVERGENCE_S = 0.05

export function isTimeCompressed(simT: number, realT: number): boolean {
  return Math.abs(num(realT, 0) - num(simT, 0)) > TIME_DIVERGENCE_S
}
