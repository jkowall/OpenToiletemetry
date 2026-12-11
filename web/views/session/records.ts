import type { DerivedSession, MetricDef, MetricValue, StoolRecord, VoidRecord } from '../../../src/contracts/derived.ts'
import { M } from '../../../src/contracts/metric-ids.ts'
import { knownSessionType } from '../../../src/contracts/throne.ts'
import { knownRealDurationOf } from '../../../src/script/index.ts'
import { effectiveKind, fmtDay, fmtHour, fmtLocalStamp, fmtSessionDuration, localClock, parseDay } from '#source/ui-core/lib/format.ts'
import { isStoolSession, rawRowsForMetric, voidHour } from '#source/ui-core/lib/shape.ts'
import { NO_FLOW_WITH_STOOL } from '../../lib/coverage.ts'

/**
 * Where the record came from, named for every session the device did not record (H6). The
 * Throne API documents THRONE_DEVICE, APP_IMAGE (a photo logged in the app: Bristol type and
 * gut score, no device timing) and MANUAL, matched by knownSessionType as the replay, OTLP and
 * MCP match them. Anything else, including a missing type, is an unrecognised record type; the
 * raw string is never echoed into the header.
 */
export function sessionSourceLabel(type: unknown): string | null {
  const t = knownSessionType(type)
  if (t === 'THRONE_DEVICE') return null
  if (t === 'APP_IMAGE') return 'photo entry'
  if (t === 'MANUAL') return 'manual entry'
  return 'unrecognised record type'
}

/**
 * The session header. Stool presence follows the shared rule (isStoolSession), so a record
 * that holds only zero or timing rows is never called a bowel movement; a session with a
 * void counts as a urination even when the flag is missing. Non-device records name their
 * source, e.g. 'Bowel movement (photo entry)'.
 */
export function sessionType(s: DerivedSession): string {
  const stool = isStoolSession(s)
  const urine = s.hasUrination === true || s.voids.length > 0
  const base = stool && urine ? 'Combined session' : stool ? 'Bowel movement' : urine ? 'Urination' : 'Session'
  const source = sessionSourceLabel(s.type)
  return source ? `${base} (${source})` : base
}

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

/**
 * The modeled stool length is a session total. Bristol 1 is separate lumps: its length is
 * the pieces laid end to end (visual D8). With more than one evacuation it is every
 * evacuation combined, never the length of one drawn piece (C1).
 */
export function stoolLengthLabel(st: (Pick<StoolRecord, 'bristol'> & Partial<Pick<StoolRecord, 'evacuations'>>) | null | undefined): string {
  if (st?.bristol === 1) return 'Stool length, all pieces combined'
  const n = st?.evacuations
  return typeof n === 'number' && Number.isFinite(n) && n > 1 ? 'Stool length, all evacuations combined' : 'Stool length'
}

/** RecordDetail's text when a session is not a stool session under the shared rule (H1). */
export const NO_STOOL_OBSERVATION = 'No stool observation recorded in this session.'

/**
 * The stool record RecordDetail shows, or null. Only a stool session under the shared rule
 * (isStoolSession) has one: a StoolRecord that holds only timing or zero rows is not a
 * stool observation and is never shown in the Stool record panel (H1).
 */
/**
 * The user's own entries (features and symptoms) on the session's record, shown whether or
 * not the session counts as a stool: an entry made on a pee-only visit is still the user's
 * data and is never hidden by the stool gate.
 */
export function userEntries(s: Pick<DerivedSession, 'stool'>): string[] {
  const st = s.stool
  if (!st) return []
  const list = (x: unknown): string[] => (Array.isArray(x) ? x.filter((e): e is string => typeof e === 'string' && e.trim() !== '') : [])
  return [...list(st.userFeatures), ...list(st.userSymptoms)]
}

export function stoolObservation(s: DerivedSession): StoolRecord | null {
  return s.stool && isStoolSession(s) ? s.stool : null
}

/**
 * The field's row was absent, not supplied and rejected: derive's reason for an absent row
 * says "not present", while a rejected reading keeps its parse reason ("value is negative").
 * A void without a metrics map (a file or fixture that predates it) gives no contrary
 * evidence, so it counts as absent.
 */
function rowAbsent(mv: MetricValue | undefined): boolean {
  if (mv === undefined) return true
  return mv.v === null && typeof mv.reason === 'string' && / not present\b/.test(mv.reason)
}

/**
 * The note under a void in RecordDetail. A combined visit (stool and urination) has no
 * flow or volume because the device does not report them there, which is said plainly so it
 * does not read as a failed measurement (H8), but only when those rows are absent: a reading
 * the device sent and derive rejected is not an omission. An average without a peak is usable (H3).
 * The gate is isStoolSession alone, the same rule the overview and flow lab use to set these
 * voids apart: the void itself shows urination, even when hasUrination is not set (a void
 * can come from a positive active-time.pee, a colour row or an osmolality row).
 */
export function voidFlowNote(s: Pick<DerivedSession, 'hasStool' | 'stool'>, v: VoidRecord): string {
  if (v.flowAvailable) return 'Flow measurements are usable for this void.'
  if (v.avgFlowAvailable) {
    // "not reported" only for an absent peak row; a peak the device sent and derive
    // rejected is unusable, not unreported
    return rowAbsent(v.metrics?.[M.urineFlowMax])
      ? 'Peak flow was not reported; average flow is usable.'
      : 'Peak flow is not usable; average flow is usable.'
  }
  if (
    isStoolSession(s) &&
    v.volumeMl === null &&
    v.qAvgMlS === null &&
    v.qMaxMlS === null &&
    [M.urineVolume, M.urineFlowAvg, M.urineFlowMax].every((id) => rowAbsent(v.metrics?.[id]))
  ) {
    return NO_FLOW_WITH_STOOL
  }
  return 'The record has no usable pair of average and peak flow measurements.'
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

const hasValue = (mv: MetricValue | undefined): mv is MetricValue => mv !== undefined && mv.v !== null && mv.v !== undefined

/** Volume, then the peak flow, or the average when the device reported no peak (H3). */
function urineReadouts(v: VoidRecord): Readout[] {
  const volume: Readout = { id: M.urineVolume, label: 'Void volume', value: recordedVoid(v, voidFields[0]), kind: 'measured', unit: 'mL' }
  const peak = recordedVoid(v, voidFields[2])
  const avg = recordedVoid(v, voidFields[1])
  if (!hasValue(peak) && hasValue(avg)) {
    return [
      volume,
      { id: M.urineFlowAvg, label: 'Average flow', value: avg, kind: 'measured', unit: 'mL/s' },
      { id: M.urineExitVelocityMean, label: 'Mean exit velocity', value: v.metrics[M.urineExitVelocityMean], kind: 'modeled', unit: 'm/s' },
    ]
  }
  return [
    volume,
    { id: M.urineFlowMax, label: 'Peak flow', value: peak, kind: 'measured', unit: 'mL/s' },
    { id: M.urineExitVelocityPeak, label: 'Peak exit velocity', value: v.metrics[M.urineExitVelocityPeak], kind: 'modeled', unit: 'm/s' },
  ]
}

/**
 * The overview hero (H8). The urine block leads only when the first void has a measured
 * volume. Otherwise a stool session (isStoolSession) shows its stool readouts, plus the
 * osmolality estimate and hydration score a combined visit does carry, rather than three
 * unavailable urine values: the device reports no volume or flow when stool is present.
 * Anything else keeps the urine block so its reasons still show.
 */
export function latestReadouts(s: DerivedSession): Readout[] {
  const v = s.voids[0]
  if (v && hasValue(recordedVoid(v, voidFields[0]))) return urineReadouts(v)
  const st = stoolObservation(s)
  if (st) {
    const out: Readout[] = [
      { id: M.stoolBristol, label: 'Bristol type', value: s.metrics[M.stoolBristol], kind: 'measured', unit: '' },
      { id: M.stoolEvacuations, label: 'Evacuations', value: recordedStool(s, st, stoolFields[3]), kind: 'measured', unit: stoolFields[3].unit },
      { id: M.stoolLength, label: stoolLengthLabel(st), value: s.metrics[M.stoolLength], kind: 'modeled', unit: 'cm' },
    ]
    const osmolality = v ? recordedVoid(v, voidFields[4]) : undefined
    if (hasValue(osmolality)) out.push({ id: M.urineOsmolality, label: 'Optical osmolality estimate', value: osmolality, kind: 'measured', unit: voidFields[4].unit })
    const hydration = s.metrics[M.throneHydration]
    if (hasValue(hydration)) out.push({ id: M.throneHydration, label: 'Hydration score', value: hydration, kind: 'measured', unit: '' })
    return out
  }
  return v ? urineReadouts(v) : []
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
