/**
 * Numerical and physical constants of the experimental MPM solver, in one place.
 *
 * UNITS. CGS throughout: centimetres, grams, seconds. The scene is a 2D side view, so
 * "density" is grams per cm^2 of the drawing plane per cm of out-of-plane depth, i.e.
 * numerically g/cm^3. Stress is in dyn/cm^2 (10 dyn/cm^2 = 1 Pa).
 *
 * Every number here is MODELED. None of it is measured by the device.
 */
import { SIM_DT } from '../contracts/emission.ts'

/** Default grid cell size, cm. Water particles sit two per cell edge. */
export const DEFAULT_CELL_SIZE_CM = 0.5
export const MIN_CELL_SIZE_CM = 0.3
export const MAX_CELL_SIZE_CM = 1.5
/** Default hard cap on live particles. Emission beyond it is dropped and counted. */
export const DEFAULT_MAX_PARTICLES = 16000
export const MIN_MAX_PARTICLES = 512
export const MAX_MAX_PARTICLES = 200000

export const GRAVITY_CM_S2 = 981
/** Rest density of water and urine, g/cm^3. */
export const WATER_DENSITY = 1.0

/**
 * Artificial speed of sound, cm/s. Real water is about 150 000 cm/s; a weakly
 * compressible solver picks the smallest value that keeps compression tolerable. With
 * 400 cm/s the hydrostatic compression at the bottom of a 9 cm pool is
 * g*h/c^2 = 981*9/160000 = 5.5%. Every material shares the same bulk response (see
 * solver.ts), so buoyancy is not distorted by it.
 */
export const SOUND_SPEED_CM_S = 400
/** Bulk modulus shared by all materials, dyn/cm^2. */
export const BULK_MODULUS = WATER_DENSITY * SOUND_SPEED_CM_S * SOUND_SPEED_CM_S
/** Largest shear modulus any preset may use, as a fraction of the bulk modulus. */
export const MAX_SHEAR_FRACTION = 0.5
/**
 * Equation of state clamp: pressure = K * clamp(phi - 1, 0, MAX_COMPRESSION) where phi
 * is the local volume fraction. No tension (a free surface must not pull) and a ceiling
 * so that a pile-up cannot produce an unbounded impulse.
 */
export const MAX_COMPRESSION = 0.6

/**
 * Acoustic CFL number c_p * dt / dx used to pick the substep count. Explicit MLS-MPM
 * with quadratic B-splines is stable up to roughly 0.5; the pressure here is one
 * substep stale (see solver.ts), which costs margin, so 0.35 is used.
 */
export const ACOUSTIC_CFL = 0.35
/**
 * Grid velocities are clamped so that no particle crosses more than this fraction of a
 * cell per substep. With the default settings the clamp sits near 730 cm/s. The three
 * fixture scripts never reach it. It does trip when material hits the pool at a speed
 * close to the artificial speed of sound (a strong stream from 40 cm, or liquid at
 * 300 cm/s), because the weakly compressible model is then out of its range; the clamp
 * and the pressure ceiling keep the state bounded there (measurements in README.md).
 */
export const ADVECTION_CFL = 0.45

/**
 * Fastest compressional wave any preset can carry: c_p^2 = (K + 2 mu_max) / rho.
 */
export function maxWaveSpeedCmS(): number {
  return SOUND_SPEED_CM_S * Math.sqrt(1 + 2 * MAX_SHEAR_FRACTION)
}

/**
 * Fixed substeps per tick for a cell size. dt = SIM_DT / n must satisfy
 * c_p * dt / dx <= ACOUSTIC_CFL, so n = ceil(SIM_DT * c_p / (ACOUSTIC_CFL * dx)).
 * At the default 0.5 cm cell: c_p = 566 cm/s, n = 27, dt = 0.31 ms.
 */
export function substepsForCellSize(cellSizeCm: number): number {
  const n = Math.ceil((SIM_DT * maxWaveSpeedCmS()) / (ACOUSTIC_CFL * cellSizeCm))
  return n < 1 ? 1 : n
}

/**
 * Assumed out-of-plane thickness of the slab the 2D picture stands for, cm. A urine
 * volume V in mL becomes V / thickness cm^2 of drawn fluid. 12 cm makes the 2D pool
 * (about 120 cm^2) correspond to roughly 1.4 L of bowl water, a typical sump volume, so
 * the level rise drawn for a void is in proportion.
 */
export const SLAB_THICKNESS_CM = 12
/**
 * Urine particles are smaller than water particles so the stream reads as a stream:
 * each carries 1/URINE_AREA_DIVISOR of a water particle's area.
 */
export const URINE_AREA_DIVISOR = 4

/**
 * Ceiling on the urine emission rate, mL/s. Several times any human flow; it only
 * guards the particle loop against a corrupt curve.
 */
export const MAX_URINE_RATE_ML_S = 300

/**
 * Buoyancy is exaggerated. A stool particle below the water level feels an extra
 * vertical force so that its net weight in water is BUOYANCY_GAIN times the physical
 * (rho - 1) * V * g. In air nothing changes, so a hanging log weighs what it should.
 *
 * Why: a particle fluid whose pressure comes from particle positions has a small
 * numerical yield stress (the pressure field is rough at the scale of a cell), and the
 * real 5 to 7% contrast between stool and water is too weak to overcome it. Measured
 * at the default resolution, a 2 cm disc released at rest 4 cm under the surface moves
 * 0.2 cm in the first second at density 1.07 and 1.6 cm at 1.35. Direction and
 * ordering follow the script; the sinking and rising speeds are not physical.
 */
export const BUOYANCY_GAIN = 5

/** Dynamic viscosity of water and urine in the solver, poise. Real water is 0.01. */
export const WATER_VISCOSITY_P = 0.4

/** Bowl cross-section, cm. Modeled; the device reports no geometry. */
export const BOWL = {
  /** half-width of the resting water surface */
  waterHalfWidth: 10,
  /** depth of the resting water at the centre */
  waterDepth: 9,
  /** half-width of the opening at the rim */
  rimHalfWidth: 18,
  /** radius of the drain sink used by the flush, centred on the lowest point */
  drainRadius: 2.2,
} as const

export const DEFAULT_DROP_HEIGHT_CM = 15
export const MIN_DROP_HEIGHT_CM = 6
export const MAX_DROP_HEIGHT_CM = 40

/** Flush choreography, seconds of sim time. Scaled down when the script ends sooner. */
export const FLUSH = {
  drainS: 2.0,
  refillS: 1.8,
  /** inflow speed of the rim wash, cm/s */
  rimJetSpeedCmS: 70,
  /** peak siphon pull toward the drain, as a multiple of gravity */
  siphonG: 2.5,
  /** distance from the drain at which the pull has dropped to half, cm */
  siphonRangeCm: 5,
} as const

export function clampNumber(v: unknown, lo: number, hi: number, fallback: number): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return fallback
  return v < lo ? lo : v > hi ? hi : v
}
