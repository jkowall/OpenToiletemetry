/** Session-scope metrics (DerivedSession.metrics). See docs/METRIC_SPEC.md, "Session scope". */
import { M } from '../../contracts/metric-ids.ts'
import {
  EXTRUSION_SPEED_CM_S,
  STOOL_DENSITY,
  STOOL_DIAMETER_CM,
  STOOL_MASS_G,
} from '../../contracts/models.ts'
import { THRONE_SERIES as S } from '../../contracts/throne.ts'
import type { MetricValue } from '../../contracts/derived.ts'
import { mad, median } from '../stats.ts'
import { cls, fromClassFact, fromNumberFact, none, num } from '../values.ts'
import { LEVITT_DUANE_1972, ROSE_2015, YANG_2017 } from './citations.ts'
import {
  NEEDS_DATASET_REASON,
  NOT_TIMED_BY_DEVICE_REASON,
  defineMetric,
  isStoolSession,
  STOOL_PRESENCE_INPUTS,
  STOOL_PRESENCE_TEXT,
  type MetricEntry,
  type SessionInput,
} from './types.ts'
import type { Fact } from '../values.ts'

/** Why a stool-only metric is null on a session that is not a stool session. */
export const NOT_A_STOOL_SESSION_REASON = 'no stool in this session'

/** Trailing window for the time-to-first robust z, days. */
export const TTF_Z_WINDOW_DAYS = 28
export const TTF_Z_MIN_PRIOR = 8
/** Trailing window for the wipe index, days. */
export const WIPE_WINDOW_DAYS = 90
export const WIPE_MIN_PRIOR = 5
/** Consistency constant that makes the MAD estimate a normal SD. */
export const MAD_SCALE = 1.4826

/** Bristol groups for the wipe index: 1-2, 3-4, 5, 6-7. */
export function bristolGroup(bristol: number): string {
  if (bristol <= 2) return '1-2'
  if (bristol <= 4) return '3-4'
  if (bristol === 5) return '5'
  return '6-7'
}

/** Why a Bristol 6 or 7 session has no modeled stool length or extrusion speed. */
export const LOOSE_STOOL_LENGTH_REASON = 'not modeled for loose stool (Bristol 6 to 7)'
/** Why a stool with no known Bristol type has no modeled stool length. */
export const BRISTOL_UNKNOWN_LENGTH_REASON = 'not modeled without a Bristol type (needs type 1 to 5)'

/** Modeled stool length band in cm, or a reason. Shared with the lifetime total. */
export function stoolLengthCm(i: SessionInput): MetricValue {
  // A length is published only for a known Bristol type 1 to 5. Loose stool has no fixed
  // shape, so the length of an equivalent cylinder says nothing about it, and an
  // unclassified stool may be loose. The replay still draws both from the volume class.
  // Loose stool is checked first so that it always gives its own reason; a missing size
  // class comes before a missing type, so a visit without stool keeps the volume reason.
  const bristol = i.facts.bristol.value
  if (bristol !== null && bristol >= 6) return none(LOOSE_STOOL_LENGTH_REASON)
  const vol = i.facts.volume.value
  const dia = i.facts.diameter.value
  if (vol === null) return none(i.facts.volume.reason ?? 'poo.volume not present')
  if (dia === null) return none(i.facts.diameter.reason ?? 'poo.diameter not present')
  if (bristol === null) return none(BRISTOL_UNKNOWN_LENGTH_REASON)
  const buoy = i.facts.buoyancy.value
  const density = STOOL_DENSITY[buoy ?? 'mixed']
  const d = STOOL_DIAMETER_CM[dia].mid
  const mass = STOOL_MASS_G[vol]
  const len = (g: number): number => (4 * (g / density)) / (Math.PI * d * d)
  return num(len(mass.mid), 'length not computable', {
    lo: len(mass.lo),
    hi: len(mass.hi),
    src: buoy === null ? 'density: mixed (buoyancy unknown)' : `density: ${buoy}`,
  })
}

/**
 * Active time of one activity for the dwell ratio, when `active-time.total` is absent.
 * A row that exists must be valid (an invalid row makes the time unknown, never 0); with
 * no row the time is 0 only when the activity is not known to have occurred.
 */
function componentActiveS(
  f: Fact<number>,
  series: string,
  occurred: boolean,
  what: string,
): { value: number } | { reason: string } {
  if (f.value !== null) return { value: f.value }
  if (f.absent !== true) return { reason: f.reason ?? `${series} is not valid` }
  if (occurred) return { reason: `${what} occurred but ${series} is not present, so the active time is unknown` }
  return { value: 0 }
}

/**
 * Active time of the visit: `active-time.total` when it is valid, else pee + poo, which
 * exists only when every activity known to have occurred has a valid active time. For
 * urination that means EVERY void: the pee part is the sum of the voids' own active times
 * (facts.activePeeSumS), which is null when a void has no matched valid row.
 */
function activeTimeS(i: SessionInput): { value: number; src: string } | { reason: string } {
  const total = i.facts.activeTotalS
  if (total.value !== null) return { value: total.value, src: S.activeTimeTotal }
  const peeRows = i.facts.activePeeSumS
  const pooRow = i.facts.activePooS
  if (peeRows.absent === true && pooRow.absent === true) {
    return { reason: total.absent === true ? 'no active-time series present' : (total.reason ?? 'active time not valid') }
  }
  const urinated = i.session.hasUrination || i.session.voids.length > 0
  const pee = componentActiveS(peeRows, S.activeTimePee, urinated, 'urination')
  if ('reason' in pee) return pee
  const poo = componentActiveS(pooRow, S.activeTimePoo, isStoolSession(i.session), 'a stool')
  if ('reason' in poo) return poo
  const sum = pee.value + poo.value
  if (!Number.isFinite(sum)) return { reason: 'the sum of the active times is not a finite number' }
  return { value: sum, src: `${S.activeTimePee}+${S.activeTimePoo}` }
}

const SCORE_DEF = {
  unit: '1',
  kind: 'measured',
  scope: 'session',
  valueType: 'number',
  trendable: true,
} as const

export const SESSION_METRICS: readonly MetricEntry<SessionInput>[] = [
  defineMetric<SessionInput>(
    {
      id: M.sessionDuration,
      label: 'Session duration',
      unit: 's',
      kind: 'measured',
      scope: 'session',
      valueType: 'number',
      trendable: true,
      description:
        'Total visit time. Uses the device total when present (measured); otherwise end time minus start time (derived). Unknown, never 0, when neither exists. A photo or manual entry (record type APP_IMAGE or MANUAL) was not timed by the device: without a device total its duration is not measured, never 0 s, because its end time only repeats the start.',
      formula: '`totalSessionTimeS`, else endTime minus startTime (not for a photo or manual entry)',
      inputs: ['bathroomHabits.totalSessionTimeS', S.habitsTotalSessionTime, 'startTime', 'endTime', 'type'],
      guard:
        'the vendor total, or, on a record that is not a photo or manual entry, an end time that parses and is not before the start time',
    },
    (i) => {
      const total = i.facts.totalSessionS
      if (total.value !== null) return fromNumberFact(total)
      // null with NOT_TIMED_BY_DEVICE_REASON on a photo or manual entry (normalise)
      const ts = i.facts.timestampDurationS
      return num(ts.value, ts.reason ?? 'no duration available', {
        kind: 'derived',
        src: 'endTime-startTime',
      })
    },
  ),
  defineMetric<SessionInput>(
    {
      ...SCORE_DEF,
      id: M.throneGutHealth,
      label: 'Gut health score',
      description: 'Throne gut health score, 0 to 100, passed through after a range check.',
      formula: '`scores.gutHealthScore`',
      inputs: ['scores.gutHealthScore'],
      guard: 'present, a number, and inside the documented range 0 to 100',
    },
    (i) => fromNumberFact(i.facts.gutHealth),
  ),
  defineMetric<SessionInput>(
    {
      ...SCORE_DEF,
      id: M.throneHydration,
      label: 'Hydration score',
      description:
        'Throne hydration score, passed through. Higher is better hydrated; the scale is undocumented, so no range is enforced.',
      formula: '`scores.hydrationScore`',
      inputs: ['scores.hydrationScore'],
      guard: 'present and a finite number',
    },
    (i) => fromNumberFact(i.facts.hydration),
  ),
  defineMetric<SessionInput>(
    {
      ...SCORE_DEF,
      id: M.throneBathroomHabits,
      label: 'Bathroom habits score',
      description: 'Throne bathroom habits score, 1 (poor) to 4 (excellent), passed through after a range check.',
      formula: '`scores.bathroomHabitsScore`',
      inputs: ['scores.bathroomHabitsScore'],
      guard: 'present, a number, and inside the documented range 1 to 4',
    },
    (i) => fromNumberFact(i.facts.bathroomHabits),
  ),
  defineMetric<SessionInput>(
    {
      id: M.stoolBristol,
      label: 'Bristol type',
      unit: '{type}',
      kind: 'measured',
      scope: 'session',
      valueType: 'number',
      trendable: true,
      description:
        'Bristol stool form type 1 to 7. The scored value, else the user entry, else the device estimate. The type is an ordinal category: a daily median can fall between two types (3.5) and is not itself a type, and a spread should be shown as a range of types or a distribution, never as a continuous band.',
      formula: '`scores.bristolStoolScale` (a whole number 1 to 7), else the latest `user-input.bss`, else the latest `bss` (count strings 1 to 7)',
      inputs: ['scores.bristolStoolScale', S.userBss, S.bss],
      guard: 'a source with a whole Bristol type 1 to 7; anything else (8, 3.5, a number where a string belongs) is skipped',
    },
    (i) => fromNumberFact(i.facts.bristol),
  ),
  defineMetric<SessionInput>(
    {
      id: M.stoolBuoyancy,
      label: 'Buoyancy',
      unit: '{class}',
      kind: 'measured',
      scope: 'session',
      valueType: 'class',
      trendable: false,
      description: 'Sinking, floating or mixed, as reported.',
      formula: '`poo.buoyancy`',
      inputs: [S.pooBuoyancy],
      guard: 'present',
      citation: LEVITT_DUANE_1972,
    },
    (i) => fromClassFact(i.facts.buoyancy),
  ),
  defineMetric<SessionInput>(
    {
      id: M.stoolDiameterClass,
      label: 'Diameter class',
      unit: '{class}',
      kind: 'measured',
      scope: 'session',
      valueType: 'class',
      trendable: false,
      description: 'Small, medium or large diameter, as reported.',
      formula: '`poo.diameter`',
      inputs: [S.pooDiameter],
      guard: 'present',
    },
    (i) => fromClassFact(i.facts.diameter),
  ),
  defineMetric<SessionInput>(
    {
      id: M.stoolVolumeClass,
      label: 'Volume class',
      unit: '{class}',
      kind: 'measured',
      scope: 'session',
      valueType: 'class',
      trendable: false,
      description: 'Small, medium or large volume, as reported.',
      formula: '`poo.volume`',
      inputs: [S.pooVolume],
      guard: 'present',
    },
    (i) => fromClassFact(i.facts.volume),
  ),
  defineMetric<SessionInput>(
    {
      id: M.stoolTimeToFirst,
      label: 'Time to first movement',
      unit: 's',
      kind: 'measured',
      scope: 'session',
      valueType: 'number',
      trendable: true,
      description: 'Seconds from the start of the visit to the first bowel movement.',
      formula: '`timeToFirstEvacuationS`, else the bathroom-habits series',
      inputs: ['bathroomHabits.timeToFirstEvacuationS', S.habitsTimeToFirst],
      guard: 'present',
    },
    (i) => fromNumberFact(i.facts.timeToFirstS),
  ),
  defineMetric<SessionInput>(
    {
      id: M.stoolActiveEvacuationTime,
      label: 'Active evacuation time',
      unit: 's',
      kind: 'measured',
      scope: 'session',
      valueType: 'number',
      trendable: true,
      description: 'Seconds from the first to the last bowel movement.',
      formula: '`activeEvacuationTimeS`, else the bathroom-habits series',
      inputs: ['bathroomHabits.activeEvacuationTimeS', S.habitsActiveEvacuation],
      guard: 'present',
    },
    (i) => fromNumberFact(i.facts.activeEvacuationS),
  ),
  defineMetric<SessionInput>(
    {
      id: M.stoolWrapUpTime,
      label: 'Wrap-up time',
      unit: 's',
      kind: 'measured',
      scope: 'session',
      valueType: 'number',
      trendable: true,
      description: 'Seconds from the last bowel movement to the end of the visit.',
      formula: '`wrapUpTimeS`, else the bathroom-habits series',
      inputs: ['bathroomHabits.wrapUpTimeS', S.habitsWrapUp],
      guard: 'present',
    },
    (i) => fromNumberFact(i.facts.wrapUpS),
  ),
  defineMetric<SessionInput>(
    {
      id: M.stoolEvacuations,
      label: 'Evacuations',
      unit: '{evacuation}',
      kind: 'measured',
      scope: 'session',
      valueType: 'number',
      trendable: true,
      description: 'Number of bowel movements detected in the visit.',
      formula: '`numberOfEvacuations`, else the bathroom-habits series',
      inputs: ['bathroomHabits.numberOfEvacuations', S.habitsEvacuations],
      guard: 'present',
    },
    (i) => fromNumberFact(i.facts.evacuations),
  ),
  defineMetric<SessionInput>(
    {
      id: M.stoolTpWads,
      label: 'Toilet paper uses',
      unit: '{wad}',
      kind: 'measured',
      scope: 'session',
      valueType: 'number',
      trendable: true,
      description: 'Number of toilet paper wads detected.',
      formula: '`totalTpWads`, else the bathroom-habits series',
      inputs: ['bathroomHabits.totalTpWads', S.habitsTpWads],
      guard: 'present',
    },
    (i) => fromNumberFact(i.facts.tpWads),
  ),
  defineMetric<SessionInput>(
    {
      id: M.stoolActiveTime,
      label: 'Stool active time',
      unit: 's',
      kind: 'measured',
      scope: 'session',
      valueType: 'number',
      trendable: true,
      description:
        'Time the device detected defecation, converted from microseconds. Null on a session that is not a stool session: the device sends active-time.poo = 0 on nearly every visit, and a 0 from a visit without stool is not a stool observation.',
      formula: '`active-time.poo` / 1e6',
      inputs: [S.activeTimePoo, ...STOOL_PRESENCE_INPUTS],
      guard: `present and valid, and the session is a stool session (${STOOL_PRESENCE_TEXT})`,
    },
    (i) => (isStoolSession(i.session) ? fromNumberFact(i.facts.activePooS) : none(NOT_A_STOOL_SESSION_REASON)),
  ),
  defineMetric<SessionInput>(
    {
      id: M.dwellRatio,
      label: 'Dwell ratio',
      unit: '1',
      kind: 'derived',
      scope: 'session',
      valueType: 'number',
      trendable: true,
      description:
        'Share of the visit spent seated without detected activity. Unavailable when the active time of an activity that took place is unknown: a missing active time is never counted as zero.',
      formula:
        '$1 - T_{active} / T_{total}$, $T_{active}$ = `active-time.total`, else the sum of the active times of every void (one `active-time.pee` row per void) plus `active-time.poo` (0 only for an activity that did not occur), $T_{total}$ = session duration; clamped to [0, 1]',
      inputs: [S.activeTimeTotal, S.activeTimePee, S.activeTimePoo, M.sessionDuration],
      guard:
        'session duration > 0, and either a valid active-time.total or a valid active time for every activity known to have occurred (urination: every void has its own valid active-time.pee row, so the rows match the voids one-to-one; stool: active-time.poo valid)',
    },
    (i) => {
      const total = i.facts.totalSessionS.value ?? i.facts.timestampDurationS.value
      if (total === null) {
        const ts = i.facts.timestampDurationS
        // a photo or manual entry says why, rather than the generic reason
        return none(ts.reason === NOT_TIMED_BY_DEVICE_REASON ? ts.reason : 'session duration not present')
      }
      if (!(total > 0)) return none('session duration is not greater than 0')
      const active = activeTimeS(i)
      if ('reason' in active) return none(active.reason)
      // a non-finite active time or quotient must not reach the clamp, where it would turn
      // into a plausible 0
      if (!Number.isFinite(active.value) || !Number.isFinite(total)) {
        return none('the active time or the session duration is not a finite number')
      }
      // active >= total clamps to 0 without forming a quotient that could overflow
      const ratio = active.value >= total ? 0 : 1 - active.value / total
      return num(Math.min(1, Math.max(0, ratio)), 'dwell ratio not computable', {
        src: active.src,
      })
    },
  ),
  defineMetric<SessionInput>(
    {
      id: M.stoolTimeToFirstZ,
      label: 'Time to first movement (robust z)',
      unit: '1',
      kind: 'derived',
      scope: 'session',
      valueType: 'number',
      trendable: false,
      description: `How unusual this time to first movement is against your own stool visits in the previous ${TTF_Z_WINDOW_DAYS} days.`,
      formula: `$(x - \\tilde{x}) / (${MAD_SCALE} \\cdot MAD)$ over the trailing ${TTF_Z_WINDOW_DAYS} days`,
      inputs: [M.stoolTimeToFirst],
      guard: `at least ${TTF_Z_MIN_PRIOR} prior values and MAD > 0`,
    },
    (i) => {
      const x = i.facts.timeToFirstS.value
      if (x === null) return none('time to first movement not present')
      if (i.history === undefined) return none(NEEDS_DATASET_REASON)
      const prior = i.history.priorTimeToFirst
      if (prior.length < TTF_Z_MIN_PRIOR) {
        return none(`fewer than ${TTF_Z_MIN_PRIOR} prior values in ${TTF_Z_WINDOW_DAYS} days (n=${prior.length})`)
      }
      const m = median(prior)
      const d = mad(prior)
      if (m === null || d === null || !(d > 0)) return none('MAD of prior values is zero')
      return num((x - m) / (MAD_SCALE * d), 'z not computable')
    },
    { needsDataset: true },
  ),
  defineMetric<SessionInput>(
    {
      id: M.stoolWipeIndex,
      label: 'Wipe index',
      unit: '{wad}',
      kind: 'derived',
      scope: 'session',
      valueType: 'number',
      trendable: true,
      description: `Toilet paper uses relative to your own typical count for the same Bristol group over the previous ${WIPE_WINDOW_DAYS} days.`,
      formula: `wads minus the trailing ${WIPE_WINDOW_DAYS}-day median for the same Bristol group (1-2, 3-4, 5, 6-7)`,
      inputs: [M.stoolTpWads, M.stoolBristol],
      guard: `at least ${WIPE_MIN_PRIOR} prior sessions in the group`,
    },
    (i) => {
      const wads = i.facts.tpWads.value
      if (wads === null) return none('toilet paper count not present')
      if (i.facts.bristol.value === null) return none('Bristol type not present')
      if (i.history === undefined) return none(NEEDS_DATASET_REASON)
      const prior = i.history.priorWadsSameGroup
      if (prior.length < WIPE_MIN_PRIOR) {
        return none(`fewer than ${WIPE_MIN_PRIOR} prior sessions in this Bristol group (n=${prior.length})`)
      }
      return num(wads - (median(prior) as number), 'wipe index not computable')
    },
    { needsDataset: true },
  ),
  defineMetric<SessionInput>(
    {
      id: M.stoolMassBand,
      label: 'Stool mass band (modeled)',
      unit: 'g',
      kind: 'modeled',
      scope: 'session',
      valueType: 'class',
      trendable: false,
      description:
        'Modeled mass range for the reported volume class. Throne bin edges are unpublished; the anchors are literature averages. Not a measurement.',
      formula: '`v` = volume class; `lo`/`hi` from the assumed mass band for that class',
      inputs: [M.stoolVolumeClass],
      guard: 'volume class present',
      citation: ROSE_2015,
    },
    (i) => {
      const vol = i.facts.volume.value
      if (vol === null) return none(i.facts.volume.reason ?? 'poo.volume not present')
      const band = STOOL_MASS_G[vol]
      return cls(vol, 'volume class not present', { lo: band.lo, hi: band.hi })
    },
  ),
  defineMetric<SessionInput>(
    {
      id: M.stoolExtrusionSpeed,
      label: 'Extrusion speed (modeled)',
      unit: 'cm/s',
      kind: 'modeled',
      scope: 'session',
      valueType: 'number',
      trendable: false,
      description:
        'Modeled extrusion speed for the Bristol type, scaled from a literature value near 2 cm/s for types 3 to 4. Not a measurement. Not published for loose stool (Bristol 6 to 7), which does not extrude as a body.',
      formula: 'assumed speed band for the Bristol type',
      inputs: [M.stoolBristol],
      guard: 'Bristol type present and not 6 or 7 (loose stool has no extrusion speed)',
      citation: YANG_2017,
    },
    (i) => {
      const b = i.facts.bristol.value
      if (b === null) return none(i.facts.bristol.reason ?? 'Bristol type not present')
      if (b >= 6) return none(LOOSE_STOOL_LENGTH_REASON)
      const band = EXTRUSION_SPEED_CM_S[b]
      if (band === undefined) return none('Bristol type outside 1 to 7')
      return num(band.mid, 'extrusion speed not computable', { lo: band.lo, hi: band.hi })
    },
  ),
  defineMetric<SessionInput>(
    {
      id: M.stoolLength,
      label: 'Stool length (modeled)',
      unit: 'cm',
      kind: 'modeled',
      scope: 'session',
      valueType: 'number',
      trendable: false,
      description:
        'Modeled total length if the stool were one cylinder of the class diameter. Not a measurement. Published only for Bristol types 1 to 5.',
      formula:
        '$L = 4V / (\\pi D^2)$, $V$ = mass mid / density (by buoyancy, mixed when unknown), $D$ = diameter mid; band from the mass band',
      inputs: [M.stoolBristol, M.stoolVolumeClass, M.stoolDiameterClass, M.stoolBuoyancy],
      guard: 'volume and diameter class present and a known Bristol type 1 to 5 (loose stool, 6 to 7, has no length; an unclassified stool is not modeled)',
      citation: ROSE_2015,
    },
    stoolLengthCm,
  ),
]
