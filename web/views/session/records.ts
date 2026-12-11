import type { DerivedSession, MetricDef, MetricValue, StoolRecord, VoidRecord } from '../../../src/contracts/derived.ts'
import { M } from '../../../src/contracts/metric-ids.ts'
import { knownRealDurationOf } from '../../../src/script/index.ts'
import { effectiveKind, fmtDay, fmtHour, fmtLocalStamp, fmtSessionDuration, localClock, parseDay } from '#source/ui-core/lib/format.ts'
import { rawRowsForMetric, sessionKind, voidHour } from '#source/ui-core/lib/shape.ts'

export const sessionType = (s: DerivedSession): string =>
  ({ urine: 'Urination', stool: 'Bowel movement', both: 'Combined session', other: 'Session' })[sessionKind(s)]

export function sessionDuration(session: DerivedSession, def?: MetricDef) {
  const metric = session.metrics[M.sessionDuration]
  // Older datasets may have the original timing fields without a retained metric.
  const raw = metric === undefined ? knownRealDurationOf(session) : metric.v
  const seconds = typeof raw === 'number' && Number.isFinite(raw) && raw >= 0 ? raw : null
  const sourceKind = session.totalSessionS === seconds ? 'measured' : session.durationS === seconds ? 'derived' : 'modeled'
  const kind = seconds === null ? null : effectiveKind(metric && def ? def : { kind: sourceKind }, metric)
  return { seconds, kind, text: fmtSessionDuration(seconds), reason: seconds === null ? metric?.reason : undefined }
}

export function sessionStamp(s: DerivedSession, timezone: string): string {
  // Validation supplies midnight for a missing hour. Prefer the source instant when
  // available, and avoid manufacturing a clock time for an undated partial record.
  if (typeof s.start === 'string' && parseDay(s.start)) return fmtDay(parseDay(s.localDay) ? s.localDay : s.start)
  const hasStart = typeof s.start === 'string' && Number.isFinite(Date.parse(s.start))
  const clock = hasStart && typeof timezone === 'string' ? localClock(s.start, timezone) : null
  if (clock) return fmtLocalStamp(clock.day, clock.hour)
  if (!parseDay(s.localDay)) return 'Recording time unavailable'
  return hasStart ? fmtLocalStamp(s.localDay, s.localHour) : fmtDay(s.localDay)
}

export const scores = [
  [M.throneGutHealth, 'Gut health score'],
  [M.throneHydration, 'Hydration score'],
  [M.throneBathroomHabits, 'Bathroom habits score'],
  [M.stoolBristol, 'Bristol type'],
] as const

export const voidFields = [
  { id: M.urineVolume, label: 'Void volume', key: 'volumeMl', unit: 'mL' },
  { id: M.urineFlowAvg, label: 'Average flow', key: 'qAvgMlS', unit: 'mL/s' },
  { id: M.urineFlowMax, label: 'Peak flow', key: 'qMaxMlS', unit: 'mL/s' },
  { id: M.urineActiveTime, label: 'Active time', key: 'activeS', unit: 's' },
  { id: M.urineOsmolality, label: 'Optical osmolality estimate', key: 'osmolality', unit: 'mOsm/kg (unit unverified)' },
] as const

export const stoolFields = [
  { id: M.stoolBuoyancy, key: 'buoyancy', label: 'Buoyancy', unit: '' },
  { id: M.stoolDiameterClass, key: 'diameter', label: 'Diameter class', unit: '' },
  { id: M.stoolVolumeClass, key: 'volume', label: 'Volume class', unit: '' },
  { id: M.stoolEvacuations, key: 'evacuations', label: 'Evacuations', unit: '{evacuation}' },
  { id: M.stoolTimeToFirst, key: 'timeToFirstS', label: 'Time to first', unit: 's' },
  { id: M.stoolActiveEvacuationTime, key: 'activeEvacuationS', label: 'Active evacuation', unit: 's' },
  { id: M.stoolWrapUpTime, key: 'wrapUpS', label: 'Wrap-up', unit: 's' },
  { id: M.stoolActiveTime, key: 'activeS', label: 'Active time', unit: 's' },
  { id: M.stoolTpWads, key: 'tpWads', label: 'Paper uses', unit: '{wad}' },
] as const

/** Older partial datasets can have the recorded fields without a populated metrics map.
 * An explicit guard failure from derive always wins over the corresponding raw field. */
export function observation(mv: MetricValue | undefined, raw: unknown): MetricValue {
  if (mv !== undefined) return mv
  if (typeof raw === 'number' && Number.isFinite(raw) && raw >= 0) return { v: raw, kind: 'measured' }
  if (typeof raw === 'string' && raw.trim() !== '') return { v: raw, kind: 'measured' }
  return { v: null, reason: 'The session contains no measurement for this field.' }
}

export function recordedVoid(record: VoidRecord, field: (typeof voidFields)[number]): MetricValue {
  return observation(record.metrics[field.id], record[field.key])
}

export function recordedStool(s: DerivedSession, st: StoolRecord, field: (typeof stoolFields)[number]): MetricValue {
  return observation(s.metrics[field.id], st[field.key])
}

export function voidStamp(s: DerivedSession, v: VoidRecord, timezone: string): string | null {
  return v.t && Number.isFinite(Date.parse(v.t)) ? fmtHour(voidHour(s, v, timezone)) : null
}

/** Bristol 1 is separate lumps: its modeled length is the pieces laid end to end (visual D8). */
export function stoolLengthLabel(st: Pick<StoolRecord, 'bristol'> | null | undefined): string {
  return st?.bristol === 1 ? 'Stool length, all pieces combined' : 'Stool length'
}

/**
 * Who supplied the Bristol type shown (release C3), from the winning field: the
 * MetricValue's src first, else StoolRecord.bristolSource. A value the user entered is
 * never described as a device observation. Null when neither says.
 */
export function bristolSourceText(mv: MetricValue | undefined, bristolSource: unknown): string | null {
  const src = typeof mv?.src === 'string' ? mv.src.trim() : ''
  const from = /^user-input\./.test(src) ? 'user' : src === 'bss' ? 'device'
    : src === 'scores.bristolStoolScale' ? 'score' : bristolSource
  if (from === 'user') return 'Entered by you in the app'
  if (from === 'device') return 'Device observation'
  if (from === 'score') return 'Vendor score'
  return null
}

export interface Readout {
  id: string
  label: string
  value: MetricValue | undefined
  kind: MetricDef['kind']
  unit: string
}

export function latestReadouts(s: DerivedSession): Readout[] {
  const v = s.voids[0]
  if (v) {
    return [
      { id: M.urineVolume, label: 'Void volume', value: recordedVoid(v, voidFields[0]), kind: 'measured', unit: 'mL' },
      { id: M.urineFlowMax, label: 'Peak flow', value: recordedVoid(v, voidFields[2]), kind: 'measured', unit: 'mL/s' },
      { id: M.urineExitVelocityPeak, label: 'Peak exit velocity', value: v.metrics[M.urineExitVelocityPeak], kind: 'modeled', unit: 'm/s' },
    ]
  }
  if (s.stool) {
    return [
      { id: M.stoolBristol, label: 'Bristol type', value: s.metrics[M.stoolBristol], kind: 'measured', unit: '' },
      { id: M.stoolEvacuations, label: 'Evacuations', value: recordedStool(s, s.stool, stoolFields[3]), kind: 'measured', unit: stoolFields[3].unit },
      { id: M.stoolLength, label: stoolLengthLabel(s.stool), value: s.metrics[M.stoolLength], kind: 'modeled', unit: 'cm' },
    ]
  }
  return []
}

/**
 * Release C5: the raw rows behind a displayed value, following registry inputs that are
 * themselves metrics (for example urine.flow.intermittency) down to the raw series.
 */
export function sourceGroups(session: DerivedSession, def: MetricDef | undefined, mv: MetricValue | undefined,
  registry: ReadonlyMap<string, MetricDef> | readonly MetricDef[]) {
  return rawRowsForMetric(session, def, mv, registry).flatMap(group => {
    if (!Array.isArray(group.rows)) return []
    const rows = group.rows.flatMap(r =>
      r && typeof r.timestamp === 'string' && typeof r.value === 'string' ? [[r.timestamp, r.value]] : [],
    )
    return rows.length ? [{ series: group.series, rows }] : []
  })
}

/** The raw series are kept per session, not per void: say so when a session has several voids. */
export function sessionWideNote(session: Pick<DerivedSession, 'voids'>): string | null {
  return session.voids.length > 1
    ? `These rows cover the whole session (${session.voids.length} voids); the raw series are not split by void.`
    : null
}
