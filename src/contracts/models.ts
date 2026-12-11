/**
 * CONTRACT: every assumed constant behind a 'modeled' value, in one place.
 * derive (metric bands), script (replay parameters) and docs all read from here so the
 * numbers on screen, in the sim and in METRICS.md can never disagree.
 *
 * None of these are measurements. Sources are in docs/research/.
 */
import type { SizeClass, Buoyancy } from './derived.ts'
import type { StoolPreset } from './script.ts'

export interface Band {
  lo: number
  mid: number
  hi: number
}

/**
 * Stool mass per movement by Throne's volume class, grams. Throne's bin edges are
 * unpublished; anchors are Rose 2015 (median 128 g/day, about 116 g per motion).
 * Shown as a class plus range, never as a point value.
 */
export const STOOL_MASS_G: Record<SizeClass, Band> = {
  small: { lo: 20, mid: 50, hi: 80 },
  medium: { lo: 80, mid: 120, hi: 180 },
  large: { lo: 180, mid: 250, hi: 400 },
}

/** Stool diameter by Throne's diameter class, cm. */
export const STOOL_DIAMETER_CM: Record<SizeClass, Band> = {
  small: { lo: 1.0, mid: 1.5, hi: 2.0 },
  medium: { lo: 2.0, mid: 2.75, hi: 3.5 },
  large: { lo: 3.5, mid: 4.0, hi: 5.0 },
}

/** Bulk density g/mL. Floating is trapped gas (Levitt and Duane 1972). */
export const STOOL_DENSITY: Record<Buoyancy, number> = {
  sinking: 1.07,
  floating: 0.95,
  /** 'mixed' alternates sinking/floating per piece in the sim; this is the average */
  mixed: 1.01,
}

/**
 * Extrusion speed by Bristol type, cm/s. About 2 cm/s at types 3 to 4 is from
 * Yang et al. 2017 (Soft Matter). Everything else is a heuristic scaling; types 6
 * to 7 are near-ballistic. Index 0 is unused.
 */
export const EXTRUSION_SPEED_CM_S: readonly Band[] = [
  { lo: 0, mid: 0, hi: 0 },
  { lo: 0.2, mid: 0.3, hi: 1 },
  { lo: 0.2, mid: 0.6, hi: 1 },
  { lo: 1, mid: 2, hi: 3 },
  { lo: 1, mid: 2, hi: 3 },
  { lo: 2, mid: 4, hi: 6 },
  { lo: 20, mid: 50, hi: 110 },
  { lo: 50, mid: 110, hi: 300 },
]

export const BRISTOL_PRESET: readonly (StoolPreset | null)[] = [
  null,
  'pellets',
  'lumpy',
  'log',
  'log',
  'soft-blobs',
  'mushy',
  'liquid',
]

/** Used when Bristol is unknown: draw a type 4 and label it modeled. */
export const DEFAULT_BRISTOL = 4

/**
 * Urethral exit geometry (Yang et al. 2014, PNAS): urethra diameter D = 2.0 * M^0.39 mm
 * (M in kg); the flowing cross-section is a fraction alpha of the full circle.
 */
export const URETHRA_ALPHA: Band = { lo: 0.17, mid: 0.2, hi: 0.23 }

/** Effective exit area in mm^2 for a body mass in kg. */
export function exitAreaMm2(bodyMassKg: number, alpha: number = URETHRA_ALPHA.mid): number {
  const d = 2.0 * Math.pow(bodyMassKg, 0.39)
  return (alpha * Math.PI * d * d) / 4
}

/**
 * Exit speed in m/s for a flow in mL/s through an area in mm^2.
 * 1 mL/s = 1000 mm^3/s, so mL/s divided by mm^2 is 1000 mm/s = 1 m/s.
 */
export function exitSpeedMS(flowMlS: number, areaMm2: number): number {
  return flowMlS / areaMm2
}

/**
 * Reconstructed flow curve: relative position of the peak within the flow time.
 * The API gives only volume, average and peak flow, so the peak position is unknown.
 * Always draw the envelope over [lo, hi], never just the mid trace.
 */
export const FLOW_PEAK_POSITION: Band = { lo: 0.2, mid: 0.3, hi: 0.5 }

/** Default shape factor (Qavg/Qmax) when the device produced no flow series. */
export const DEFAULT_SHAPE_FACTOR = 0.6

/** Uroflow convention: voids under this volume are not compared or fitted. */
export const MIN_VALID_VOID_ML = 150
/** Minimum eligible voids before the personal Qmax fit is produced (adapted from Bray et al. 2016). */
export const MIN_VOIDS_FOR_FIT = 21

/** Comparators from the Hu lab, for the flight report only. */
export const MAMMAL_URINATION_S = { mean: 21, sd: 13 }
export const MAMMAL_DEFECATION_S = { mean: 12, sd: 7 }

/** Default urine colour when the device gave none: pale straw. */
export const DEFAULT_URINE_HEX = '#e8d87a'
