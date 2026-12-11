/**
 * Stool: StoolRecord -> a model (what is drawn and which parts are assumed), real-time
 * placement of each evacuation, and the StoolEvents.
 *
 * Every geometric number here is MODELED from class labels through the bands in
 * src/contracts/models.ts. The only measured inputs are the Bristol type, the three
 * classes, the evacuation count and the timing; when one is missing the replay draws a
 * documented default and flags it (bristolAssumed, sizeAssumed, HUD text).
 */
import type { Buoyancy, SizeClass, StoolRecord } from '../contracts/derived.ts'
import type { StoolEvent, StoolPreset } from '../contracts/script.ts'
import {
  BRISTOL_PRESET,
  DEFAULT_BRISTOL,
  EXTRUSION_SPEED_CM_S,
  STOOL_DENSITY,
  STOOL_DIAMETER_CM,
  STOOL_MASS_G,
} from '../contracts/models.ts'
import {
  MAX_EVACUATIONS,
  MAX_STOOL_EVENT_S,
  MAX_STOOL_LANE_S,
  MAX_STOOL_PIECE_CM,
  MIN_STOOL_EVENT_S,
  MODELED_EVACUATION_GAP_S,
} from './constants.ts'

/** Class drawn when the device gave none. */
export const DEFAULT_SIZE_CLASS: SizeClass = 'medium'
/** Buoyancy the pieces are drawn with when the device gave none (the common case). */
export const DEFAULT_BUOYANCY: Buoyancy = 'sinking'

export interface StoolModel {
  bristol: number
  bristolAssumed: boolean
  diameterClass: SizeClass
  diameterAssumed: boolean
  volumeClass: SizeClass
  volumeAssumed: boolean
  buoyancy: Buoyancy
  buoyancyAssumed: boolean
  /** number of StoolEvents */
  evacuations: number
  evacuationsAssumed: boolean
  /** true when the reported count was above MAX_EVACUATIONS and fewer events are drawn */
  evacuationsCapped: boolean
  preset: StoolPreset
  diameterCm: number
  /**
   * g/mL used to turn the modeled mass into a volume: the density for the measured
   * buoyancy, or the 'mixed' average when buoyancy is unknown (the same choice the
   * stool.length metric makes, so HUD and replay agree).
   */
  bulkDensity: number
  /** per evacuation: the session's central volume split evenly */
  volumeMl: number
  /** per evacuation: 4V / (pi D^2) */
  lengthCm: number
  /** per evacuation */
  pieces: number
  /** central extrusion speed for the Bristol type, before any cap */
  speedCmS: number
}

function finite(x: number | null | undefined): x is number {
  return typeof x === 'number' && Number.isFinite(x)
}

function isSizeClass(x: unknown): x is SizeClass {
  return typeof x === 'string' && Object.hasOwn(STOOL_DIAMETER_CM, x)
}

function isBuoyancy(x: unknown): x is Buoyancy {
  return typeof x === 'string' && Object.hasOwn(STOOL_DENSITY, x)
}

function resolveBristol(value: number | null): { bristol: number; assumed: boolean } {
  if (finite(value)) {
    const rounded = Math.round(value)
    if (rounded >= 1 && rounded <= 7) return { bristol: rounded, assumed: false }
  }
  return { bristol: DEFAULT_BRISTOL, assumed: true }
}

function resolveEvacuations(value: number | null): { count: number; assumed: boolean; capped: boolean } {
  if (finite(value) && value >= 1) {
    const reported = Math.floor(value)
    return { count: Math.min(reported, MAX_EVACUATIONS), assumed: false, capped: reported > MAX_EVACUATIONS }
  }
  return { count: 1, assumed: true, capped: false }
}

/**
 * Number of separate bodies a chain-like event (log or lumpy) is drawn as: one, unless
 * its modeled length exceeds MAX_STOOL_PIECE_CM, in which case it is broken into equal
 * pieces no longer than that. THE rule: the kinematic solver cuts its chains with this
 * same function, and the HUD reports the result (hud.stool.pieces). Presets that are
 * separate bodies by nature (pellets, soft blobs, mushy) and liquid are not affected.
 */
export function longStoolPieces(preset: StoolPreset | string, lengthCm: number): number {
  if (preset !== 'log' && preset !== 'lumpy') return 1
  if (!finite(lengthCm) || lengthCm <= MAX_STOOL_PIECE_CM) return 1
  return Math.ceil(lengthCm / MAX_STOOL_PIECE_CM - 1e-9)
}

export function modelStool(stool: StoolRecord): StoolModel {
  const { bristol, assumed: bristolAssumed } = resolveBristol(stool.bristol)
  const {
    count: evacuations,
    assumed: evacuationsAssumed,
    capped: evacuationsCapped,
  } = resolveEvacuations(stool.evacuations)
  const diameterAssumed = !isSizeClass(stool.diameter)
  const volumeAssumed = !isSizeClass(stool.volume)
  const buoyancyAssumed = !isBuoyancy(stool.buoyancy)
  const diameterClass = isSizeClass(stool.diameter) ? stool.diameter : DEFAULT_SIZE_CLASS
  const volumeClass = isSizeClass(stool.volume) ? stool.volume : DEFAULT_SIZE_CLASS
  const buoyancy = isBuoyancy(stool.buoyancy) ? stool.buoyancy : DEFAULT_BUOYANCY

  const preset = BRISTOL_PRESET[bristol] ?? 'log'
  const diameterCm = STOOL_DIAMETER_CM[diameterClass].mid
  const bulkDensity = buoyancyAssumed ? STOOL_DENSITY.mixed : STOOL_DENSITY[buoyancy]
  const sessionVolumeMl = STOOL_MASS_G[volumeClass].mid / bulkDensity
  const volumeMl = sessionVolumeMl / evacuations
  // For 'mushy' and 'liquid' this is the length of the equivalent column, not of a body.
  const lengthCm = (4 * volumeMl) / (Math.PI * diameterCm * diameterCm)
  const pieces = preset === 'pellets' ? Math.max(3, Math.round(lengthCm / diameterCm)) : 1

  return {
    bristol,
    bristolAssumed,
    diameterClass,
    diameterAssumed,
    volumeClass,
    volumeAssumed,
    buoyancy,
    buoyancyAssumed,
    evacuations,
    evacuationsAssumed,
    evacuationsCapped,
    preset,
    diameterCm,
    bulkDensity,
    volumeMl,
    lengthCm,
    pieces,
    speedCmS: (EXTRUSION_SPEED_CM_S[bristol] ?? EXTRUSION_SPEED_CM_S[DEFAULT_BRISTOL]!).mid,
  }
}

export interface StoolTiming {
  /** real seconds from the session start, one per evacuation, non-decreasing */
  startsS: number[]
  /** sim (= real) seconds each evacuation takes */
  durationsS: number[]
  /** true when every start comes from measured timing */
  measured: boolean
}

/**
 * Place the evacuations in real time.
 *
 * Measured: starts are spread evenly over [timeToFirstS, timeToFirstS + activeEvacuationS].
 * Modeled fallbacks: an unknown time to first uses `modeledStartS`; an unknown active
 * evacuation time puts the evacuations one after another with a fixed pause.
 *
 * Duration: length / central speed, shortened (by raising the speed) so that an event
 * never exceeds MAX_STOOL_EVENT_S, all events together never exceed MAX_STOOL_LANE_S,
 * an event never runs into the next measured start and, when its start is measured,
 * does not run past the end of the session. Measured timing wins over the modeled
 * speed. A modeled start is not shortened for the session end: the caller moves it
 * instead (fitLane), which keeps the speed inside its band.
 */
export function planStoolTiming(
  stool: StoolRecord,
  model: StoolModel,
  opts: { modeledStartS: number; realDurationS: number },
): StoolTiming {
  const n = model.evacuations
  const timeToFirstS = finite(stool.timeToFirstS) && stool.timeToFirstS >= 0 ? stool.timeToFirstS : null
  const spanS =
    finite(stool.activeEvacuationS) && stool.activeEvacuationS >= 0 ? stool.activeEvacuationS : null
  const naturalS = model.lengthCm / model.speedCmS
  const spreadMeasured = n === 1 || spanS !== null
  const spacingS = spanS !== null && n > 1 ? spanS / (n - 1) : null

  const startsS: number[] = []
  const durationsS: number[] = []
  let nextS = timeToFirstS ?? Math.max(0, opts.modeledStartS)
  for (let i = 0; i < n; i++) {
    const startS = nextS
    const roomToNextS = spacingS !== null && i < n - 1 ? spacingS : Infinity
    const roomToEndS = timeToFirstS !== null ? opts.realDurationS - startS : Infinity
    const roomS = Math.min(
      MAX_STOOL_EVENT_S,
      MAX_STOOL_LANE_S / n,
      roomToNextS,
      // A measured start at or beyond the session end contradicts the session length;
      // there is then no room to honour, so the end of the session is ignored.
      roomToEndS >= MIN_STOOL_EVENT_S ? roomToEndS : Infinity,
    )
    const durationS = Math.min(naturalS, Math.max(MIN_STOOL_EVENT_S, roomS))
    startsS.push(startS)
    durationsS.push(durationS)
    nextS = spacingS !== null ? startS + spacingS : startS + durationS + MODELED_EVACUATION_GAP_S
  }
  return { startsS, durationsS, measured: timeToFirstS !== null && spreadMeasured }
}

/**
 * Density of each piece. 'mixed' alternates sinking and floating, starting with sinking
 * and counted across the whole session: `piecesBefore` is the number of pieces emitted
 * by earlier evacuations.
 */
export function pieceDensities(buoyancy: Buoyancy, pieces: number, piecesBefore: number): number[] {
  const out: number[] = []
  for (let k = 0; k < pieces; k++) {
    if (buoyancy === 'mixed') {
      out.push((piecesBefore + k) % 2 === 0 ? STOOL_DENSITY.sinking : STOOL_DENSITY.floating)
    } else {
      out.push(STOOL_DENSITY[buoyancy])
    }
  }
  return out
}

/**
 * Build one StoolEvent. `durationS` is the slot from planStoolTiming; when it is shorter
 * than length / central speed the speed is raised to fit. Length and speed stay
 * authoritative: t1 is derived from them.
 */
export function buildStoolEvent(
  model: StoolModel,
  evacuationIndex: number,
  t0: number,
  durationS: number,
  pieceDensity: number[],
): StoolEvent {
  const naturalS = model.lengthCm / model.speedCmS
  const extrusionSpeedCmS =
    durationS > 0 && durationS < naturalS ? model.lengthCm / durationS : model.speedCmS
  return {
    kind: 'stool',
    t0,
    t1: t0 + model.lengthCm / extrusionSpeedCmS,
    evacuationIndex,
    bristol: model.bristol,
    bristolAssumed: model.bristolAssumed,
    sizeAssumed: model.diameterAssumed || model.volumeAssumed,
    preset: model.preset,
    diameterCm: model.diameterCm,
    lengthCm: model.lengthCm,
    volumeMl: model.volumeMl,
    pieces: model.pieces,
    pieceDensity,
    extrusionSpeedCmS,
  }
}
