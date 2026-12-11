/** Honesty F10: the Bristol type is an ordinal 1 to 7, so its axes tick whole types only. */
export const BRISTOL_TICKS: readonly number[] = [1, 2, 3, 4, 5, 6, 7]

/** "1" to "7" for a whole type, "" for anything else (never "1.0"). */
export function bristolTickFormat(v: unknown): string {
  const n = Number(v)
  return Number.isInteger(n) && n >= 1 && n <= 7 ? String(n) : ''
}

/** Scale options for a Bristol type axis over a padded domain. */
export function bristolAxis(domain: [number, number], label: string) {
  return { domain, ticks: [...BRISTOL_TICKS], tickFormat: bristolTickFormat, label }
}
