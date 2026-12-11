/**
 * Streaming aggregation of Apple Health records into ContextPoints. State is bounded by
 * (days x metrics x MAX_SOURCES_PER_BUCKET), never by the number of raw records and never
 * by the number of distinct sourceName values: sourceName comes from the file, so a
 * crafted or corrupted export could otherwise give every record its own source. Sources
 * beyond the cap are folded into one OVERFLOW_SOURCE entry and counted in a warning.
 */
import type { ContextPoint } from '../../contracts/context.ts'
import { DAY_MS, localMidnightMs, toRfc3339 } from './dates.ts'
import type { AppleDate } from './dates.ts'
import { ASLEEP_VALUES, QUANTITY_SPECS, SLEEP_METRIC, SLEEP_TYPE, SLEEP_UNIT } from './metrics.ts'

export interface RawRecord {
  type: string
  unit: string | undefined
  /** the `value` attribute verbatim */
  value: string | undefined
  sourceName: string
  start: AppleDate
  end: AppleDate
}

/** Why a record was not used; 'ignored' covers valid records we deliberately drop. */
export type AddOutcome = { ok: true } | { ok: false; reason: 'filtered' | 'ignored' | string }

interface DayBucket {
  metric: string
  unit: string
  mode: 'sum' | 'mean'
  day: string
  offsetMin: number
  bySource: Map<string, { sum: number; count: number }>
}

/** Distinct sourceName values kept per (metric, day); real exports have a handful. */
export const MAX_SOURCES_PER_BUCKET = 32
/** Key that collects every source beyond the cap. Not a valid sourceName in practice. */
export const OVERFLOW_SOURCE = '\u0000(other sources)'

/** Merge a night's sleep intervals each time the list reaches a multiple of this size. */
const SLEEP_COMPACT_AT = 64

const round = (v: number) => Math.round(v * 10_000) / 10_000

export class Aggregator {
  private readonly buckets = new Map<string, DayBucket>()
  private readonly sleep = new Map<string, Array<[number, number]>>()
  private readonly since: string | undefined
  /** records whose source was folded into OVERFLOW_SOURCE */
  private overflowRecords = 0
  /** buckets that reached the source cap */
  private overflowBuckets = 0

  constructor(since?: string) {
    this.since = since
  }

  add(rec: RawRecord): AddOutcome {
    if (rec.type === SLEEP_TYPE) return this.addSleep(rec)
    const spec = Object.hasOwn(QUANTITY_SPECS, rec.type) ? QUANTITY_SPECS[rec.type] : undefined
    if (!spec) return { ok: false, reason: 'ignored' }

    const day = rec.start.localDay
    if (this.since !== undefined && day < this.since) return { ok: false, reason: 'filtered' }

    const raw = rec.value === undefined || rec.value.trim() === '' ? NaN : Number(rec.value)
    if (!Number.isFinite(raw)) return { ok: false, reason: `non-numeric value for ${rec.type}` }
    const v = spec.toTarget(rec.unit, raw)
    if (v === null) return { ok: false, reason: `unsupported unit '${(rec.unit ?? '').slice(0, 40)}' for ${rec.type}` }
    if (!Number.isFinite(v)) return { ok: false, reason: `non-finite value for ${rec.type}` }

    const key = `${spec.metric}\u0000${day}`
    let bucket = this.buckets.get(key)
    if (!bucket) {
      bucket = { metric: spec.metric, unit: spec.unit, mode: spec.mode, day, offsetMin: rec.start.offsetMin, bySource: new Map() }
      this.buckets.set(key, bucket)
    }
    let source = rec.sourceName
    if (!bucket.bySource.has(source)) {
      const hasOverflow = bucket.bySource.has(OVERFLOW_SOURCE)
      const named = bucket.bySource.size - (hasOverflow ? 1 : 0)
      // At most MAX_SOURCES_PER_BUCKET - 1 named sources plus the overflow entry.
      if (named >= MAX_SOURCES_PER_BUCKET - 1) {
        if (!hasOverflow) this.overflowBuckets += 1
        source = OVERFLOW_SOURCE
        this.overflowRecords += 1
      }
    } else if (source === OVERFLOW_SOURCE) {
      this.overflowRecords += 1
    }
    const acc = bucket.bySource.get(source)
    if (acc) {
      acc.sum += v
      acc.count += 1
    } else {
      bucket.bySource.set(source, { sum: v, count: 1 })
    }
    return { ok: true }
  }

  private addSleep(rec: RawRecord): AddOutcome {
    if (rec.value === undefined || !ASLEEP_VALUES.has(rec.value)) return { ok: false, reason: 'ignored' }
    // A night belongs to the local day on which it ends (the morning you wake up).
    const night = rec.end.localDay
    if (this.since !== undefined && night < this.since) return { ok: false, reason: 'filtered' }
    if (rec.end.ms <= rec.start.ms) return { ok: false, reason: `sleep interval with non-positive length` }
    let list = this.sleep.get(night)
    if (!list) {
      list = []
      this.sleep.set(night, list)
    }
    list.push([rec.start.ms, rec.end.ms])
    // Keep per-night state bounded: merge overlapping intervals every SLEEP_COMPACT_AT additions (amortised), so
    // state grows with distinct sleep blocks, not with the number of raw stage records.
    if (list.length % SLEEP_COMPACT_AT === 0) this.sleep.set(night, unionIntervals(list))
    return { ok: true }
  }

  /** Warnings about input the aggregator had to bound (empty for a normal export). */
  warnings(): string[] {
    if (this.overflowRecords === 0) return []
    return [
      `applehealth: ${this.overflowBuckets} daily totals had more than ${MAX_SOURCES_PER_BUCKET} distinct sources; ${this.overflowRecords} records from the extra sources were combined into one, so those totals may count a reading twice`,
    ]
  }

  /** Largest number of source entries held by one bucket (for tests). */
  maxSourcesPerBucket(): number {
    let max = 0
    for (const b of this.buckets.values()) max = Math.max(max, b.bySource.size)
    return max
  }

  points(): ContextPoint[] {
    const out: ContextPoint[] = []

    for (const b of this.buckets.values()) {
      let v: number
      if (b.mode === 'sum') {
        v = Math.max(...Array.from(b.bySource.values(), (s) => s.sum))
      } else {
        let sum = 0
        let count = 0
        for (const s of b.bySource.values()) {
          sum += s.sum
          count += s.count
        }
        v = sum / count
      }
      const t = localMidnightMs(b.day, b.offsetMin)
      out.push({ t: toRfc3339(t), tEnd: toRfc3339(t + DAY_MS), metric: b.metric, v: round(v), unit: b.unit })
    }

    for (const intervals of this.sleep.values()) {
      const merged = unionIntervals(intervals)
      const totalMs = merged.reduce((acc, [s, e]) => acc + (e - s), 0)
      const first = merged[0]
      const last = merged[merged.length - 1]
      if (!first || !last) continue
      out.push({
        t: toRfc3339(first[0]),
        tEnd: toRfc3339(last[1]),
        metric: SLEEP_METRIC,
        v: round(totalMs / 3_600_000),
        unit: SLEEP_UNIT,
      })
    }

    out.sort((a, b) => (a.t < b.t ? -1 : a.t > b.t ? 1 : a.metric < b.metric ? -1 : a.metric > b.metric ? 1 : 0))
    return out
  }
}

/** Merge overlapping or touching intervals so two devices recording one night do not double count. */
export function unionIntervals(intervals: ReadonlyArray<readonly [number, number]>): Array<[number, number]> {
  const sorted = intervals.map(([s, e]) => [s, e] as [number, number]).sort((a, b) => a[0] - b[0] || a[1] - b[1])
  const out: Array<[number, number]> = []
  for (const iv of sorted) {
    const prev = out[out.length - 1]
    if (prev && iv[0] <= prev[1]) prev[1] = Math.max(prev[1], iv[1])
    else out.push(iv)
  }
  return out
}
