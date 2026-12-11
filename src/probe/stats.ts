/** Small numeric and formatting helpers. Everything here is safe to print. */

export function inc<K>(map: Map<K, number>, key: K, by = 1): void {
  map.set(key, (map.get(key) ?? 0) + by)
}

/** Entries ordered by count (largest first), ties broken by key so output is stable. */
export function byCountDesc(map: ReadonlyMap<string, number>): [string, number][] {
  return [...map.entries()].sort((a, b) => b[1] - a[1] || compareText(a[0], b[0]))
}

export function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

/** Linear-interpolation quantile (the common "type 7") of an ascending array. */
export function quantile(sortedAsc: readonly number[], q: number): number | null {
  const n = sortedAsc.length
  if (n === 0) return null
  const pos = (n - 1) * Math.min(1, Math.max(0, q))
  const lo = sortedAsc[Math.floor(pos)]
  const hi = sortedAsc[Math.ceil(pos)]
  if (lo === undefined || hi === undefined) return null
  return lo + (hi - lo) * (pos - Math.floor(pos))
}

export interface Quartiles {
  n: number
  q1: number
  median: number
  q3: number
}

export function quartiles(values: readonly number[]): Quartiles | null {
  const sorted = values.filter((v) => Number.isFinite(v)).sort((a, b) => a - b)
  const q1 = quantile(sorted, 0.25)
  const median = quantile(sorted, 0.5)
  const q3 = quantile(sorted, 0.75)
  if (q1 === null || median === null || q3 === null) return null
  return { n: sorted.length, q1, median, q3 }
}

/**
 * Smallest denominator a percentage is printed for, and the smallest number of SESSIONS
 * any share, row count or row-based summary may be drawn from. Below it a share can
 * reveal one session's result ("100.0% (1/1)"), and a row count of one series on one
 * session is that session's own count of voids or evacuations. Kept equal to
 * K_MIN_SESSIONS in kanon.ts (not imported, to keep this module free of dependencies).
 */
export const MIN_SHARE_DENOMINATOR = 5
const SMALL_SHARE = `n < ${MIN_SHARE_DENOMINATOR}: not shown`
/** What replaces a share or count drawn from fewer than MIN_SHARE_DENOMINATOR sessions. */
export const SMALL_SESSIONS = `n < ${MIN_SHARE_DENOMINATOR} sessions: not shown`

/** True when a quantity drawn from `sessions` sessions may not be printed. */
export function fewSessions(sessions: number | undefined): boolean {
  return sessions !== undefined && sessions < MIN_SHARE_DENOMINATOR
}

/**
 * A percentage. `sessions` is the number of sessions that contribute to n and d; pass
 * it whenever n and d count rows (or voids, pairs, values) rather than sessions, because
 * a row denominator of 5 or more can still come from one session.
 */
export function pct(n: number, d: number, sessions?: number): string {
  if (!(d > 0)) return 'n/a'
  if (fewSessions(sessions)) return SMALL_SESSIONS
  if (d < MIN_SHARE_DENOMINATOR) return SMALL_SHARE
  return `${((100 * n) / d).toFixed(1)}%`
}

/**
 * A percentage with its counts, for example "66.7% (6/9)". From fewer than 5 the
 * numerator and the percentage are withheld and only the denominator is printed:
 * "n < 5: not shown (of 3)". When `sessions` (see pct) is below 5, nothing but the fixed
 * text is printed, since the row denominator is itself a per-session count.
 */
export function share(n: number, d: number, sessions?: number): string {
  if (d > 0 && fewSessions(sessions)) return SMALL_SESSIONS
  if (d > 0 && d < MIN_SHARE_DENOMINATOR) return `${SMALL_SHARE} (of ${d})`
  return `${pct(n, d)} (${n}/${d})`
}

/** A count of rows (or voids, values) drawn from `sessions` sessions, or the fixed text. */
export function rowCount(n: number, sessions: number): string {
  // From no session at all the count is 0 and says nothing about anyone.
  return sessions > 0 && fewSessions(sessions) ? SMALL_SESSIONS : String(n)
}

/** "12 rows", or "rows: n < 5 sessions: not shown". */
export function rowsPhrase(n: number, sessions: number, noun = 'rows'): string {
  return sessions > 0 && fewSessions(sessions) ? `${noun}: ${SMALL_SESSIONS}` : `${n} ${noun}`
}

export interface Magnitude {
  label: string
  /** sort key: negative buckets first, then zero, then ascending powers of ten */
  order: number
}

/**
 * Order-of-magnitude bucket: "1e2 to 1e3" means 100 <= |x| < 1000. This is the only
 * form in which the size of a measured value may appear in the report.
 */
export function magnitude(x: number): Magnitude {
  if (!Number.isFinite(x)) return { label: 'not finite', order: Number.MAX_SAFE_INTEGER }
  if (x === 0) return { label: 'zero', order: 0 }
  const abs = Math.abs(x)
  let e = Math.floor(Math.log10(abs))
  if (10 ** e > abs) e -= 1
  else if (10 ** (e + 1) <= abs) e += 1
  const label = `1e${e} to 1e${e + 1}`
  // Exponents of doubles lie within -324..308, so the offset keeps the key's sign meaningful.
  return x < 0 ? { label: `negative ${label}`, order: -(e + 400) } : { label, order: e + 400 }
}

/**
 * A dimensionless ratio rounded to 2 decimals. Ratios far from 1 (a unit mismatch, for
 * example) are reported as a magnitude bucket, which is more useful than "0.00".
 */
export function formatRatio(x: number): string {
  const abs = Math.abs(x)
  if (x === 0 || (abs >= 0.01 && abs < 1000)) return x.toFixed(2)
  return `within ${magnitude(x).label}`
}

/** Numeric equality with a small relative tolerance (values arrive as decimal strings). */
export function numbersAgree(a: number, b: number): boolean {
  return Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b))
}
