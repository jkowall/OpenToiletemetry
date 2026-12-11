/**
 * Pure mapping from WHOOP v2 records to ContextPoints. Tolerant of missing or
 * unknown fields: anything not SCORED or not numeric is skipped, never thrown on.
 */
import type { ContextPoint } from '../../contracts/context.ts'

type Rec = Record<string, unknown>

const isRec = (x: unknown): x is Rec => typeof x === 'object' && x !== null
const num = (x: unknown): number | undefined => (typeof x === 'number' && Number.isFinite(x) ? x : undefined)

function iso(x: unknown): string | undefined {
  if (typeof x !== 'string') return undefined
  const ms = Date.parse(x)
  return Number.isNaN(ms) ? undefined : new Date(ms).toISOString()
}

function scored(r: Rec): Rec | undefined {
  if (r.score_state !== undefined && r.score_state !== 'SCORED') return undefined
  return isRec(r.score) ? r.score : undefined
}

function push(out: ContextPoint[], t: string | undefined, tEnd: string | undefined, metric: string, v: number | undefined, unit: string): void {
  if (t === undefined || v === undefined) return
  const p: ContextPoint = { t, metric, v, unit }
  if (tEnd !== undefined && tEnd !== t) p.tEnd = tEnd
  out.push(p)
}

export function mapRecovery(records: unknown[]): ContextPoint[] {
  const out: ContextPoint[] = []
  for (const r of records) {
    if (!isRec(r)) continue
    const s = scored(r)
    if (!s) continue
    const t = iso(r.created_at) ?? iso(r.updated_at)
    push(out, t, undefined, 'whoop.recovery.score', num(s.recovery_score), '%')
    push(out, t, undefined, 'whoop.hrv.rmssd', num(s.hrv_rmssd_milli), 'ms')
    push(out, t, undefined, 'whoop.resting_heart_rate', num(s.resting_heart_rate), '{beats}/min')
  }
  return out
}

/**
 * Time asleep in ms. Prefers the sum of light, slow wave and REM stages; otherwise
 * time in bed minus awake and no-data time, so gaps in wear are never counted as sleep.
 */
export function asleepMilli(stages: Rec): number | undefined {
  const light = num(stages.total_light_sleep_time_milli)
  const deep = num(stages.total_slow_wave_sleep_time_milli)
  const rem = num(stages.total_rem_sleep_time_milli)
  if (light !== undefined && deep !== undefined && rem !== undefined) return light + deep + rem
  const inBed = num(stages.total_in_bed_time_milli)
  if (inBed === undefined) return undefined
  const awake = num(stages.total_awake_time_milli) ?? 0
  const noData = num(stages.total_no_data_time_milli) ?? 0
  return Math.max(0, inBed - awake - noData)
}

export function mapSleep(records: unknown[]): ContextPoint[] {
  const out: ContextPoint[] = []
  for (const r of records) {
    if (!isRec(r) || r.nap === true) continue
    const s = scored(r)
    if (!s) continue
    const t = iso(r.start)
    const tEnd = iso(r.end)
    const stages = isRec(s.stage_summary) ? s.stage_summary : {}
    const asleepMs = asleepMilli(stages)
    if (asleepMs !== undefined) push(out, t, tEnd, 'whoop.sleep.duration', asleepMs / 3_600_000, 'h')
    push(out, t, tEnd, 'whoop.sleep.performance', num(s.sleep_performance_percentage), '%')
  }
  return out
}

export function mapCycles(records: unknown[]): ContextPoint[] {
  const out: ContextPoint[] = []
  for (const r of records) {
    if (!isRec(r)) continue
    const s = scored(r)
    if (!s) continue
    // The current cycle has no end yet.
    push(out, iso(r.start), iso(r.end), 'whoop.strain.day', num(s.strain), '1')
  }
  return out
}

export function mapWorkouts(records: unknown[]): ContextPoint[] {
  const out: ContextPoint[] = []
  for (const r of records) {
    if (!isRec(r)) continue
    const s = scored(r)
    if (!s) continue
    push(out, iso(r.start), iso(r.end), 'whoop.workout.strain', num(s.strain), '1')
  }
  return out
}
