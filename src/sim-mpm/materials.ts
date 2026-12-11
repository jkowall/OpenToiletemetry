/**
 * Material presets and the constitutive update for the MPM solver.
 *
 * All materials share one volumetric response (the mixture pressure computed on the
 * grid, see solver.ts). A material only decides what is added on top of it:
 *
 *  - fluids add a Newtonian viscous stress eta * (grad v + grad v^T);
 *  - stool adds a deviatoric elastic stress from its deformation gradient F, limited by
 *    a von Mises yield surface with a Herschel-Bulkley style rate law for the overshoot,
 *    plus a tension-only volumetric term so a hanging log holds together until its
 *    tensile limit is reached.
 *
 * The elastic model is Hencky (logarithmic strain). In 2D with singular values
 * s1 >= s2 of F, the deviatoric strain is e = ln(s1 / s2) / 2 and the deviatoric
 * Kirchhoff stress has magnitude 2 * mu * e along the principal axes of b = F F^T.
 * Everything is evaluated from b directly, so no SVD is needed.
 *
 * Moduli are limited by the explicit time step (see params.ts), so the stiff presets
 * are softer than the real material. Values are MODELED and tuned by eye; they are
 * ordered sensibly across the Bristol range but are not measurements.
 */
import type { StoolPreset } from '../contracts/script.ts'
import { BULK_MODULUS, MAX_SHEAR_FRACTION, WATER_VISCOSITY_P } from './params.ts'

export interface MaterialDef {
  name: string
  fluid: boolean
  /** fluids: dynamic viscosity, poise. solids: Kelvin-Voigt damping viscosity, poise */
  viscosity: number
  /** shear modulus, dyn/cm^2 (solids) */
  shearModulus: number
  /** von Mises yield stress as deviatoric stress magnitude, dyn/cm^2; Infinity = elastic */
  yieldStress: number
  /**
   * Herschel-Bulkley consistency k, dyn s^n / cm^2. Plastic strain rate is
   * (overstress / k)^(1/n). 0 means rate independent: the overshoot is removed at once.
   */
  consistency: number
  /** 1/n of the Herschel-Bulkley flow index n, as a small integer (1 = Bingham, 2 = n 0.5) */
  inverseFlowIndex: 1 | 2 | 3
  /** tensile bulk modulus, dyn/cm^2 (solids) */
  tensileModulus: number
  /** volumetric stretch J beyond which the material tears and drops its elastic strain */
  tearStretch: number
  /** 0..1 fraction of tangential velocity lost per second of wall contact, scaled by 60 */
  wallStick: number
}

/** Material ids. Fluids first so FluidKind maps onto them directly. */
export const Material = {
  water: 0,
  urine: 1,
  liquidStool: 2,
  pellets: 3,
  lumpy: 4,
  log: 5,
  softBlobs: 6,
  mushy: 7,
} as const

const MU_MAX = MAX_SHEAR_FRACTION * BULK_MODULUS

function fluid(name: string, viscosity: number): MaterialDef {
  return {
    name,
    fluid: true,
    viscosity,
    shearModulus: 0,
    yieldStress: 0,
    consistency: 0,
    inverseFlowIndex: 1,
    tensileModulus: 0,
    tearStretch: 1,
    wallStick: 0,
  }
}

/** Indexed by Material id. */
export const MATERIALS: readonly MaterialDef[] = [
  fluid('water', WATER_VISCOSITY_P),
  fluid('urine', WATER_VISCOSITY_P),
  // Bristol 7: near-Newtonian, a few times thicker than the water model
  fluid('liquid stool', 6),
  {
    // Bristol 1: stiff lumps; the yield stress is high enough that a fall does not dent them
    name: 'pellets',
    fluid: false,
    viscosity: 25,
    shearModulus: MU_MAX,
    yieldStress: 4e4,
    consistency: 0,
    inverseFlowIndex: 1,
    tensileModulus: BULK_MODULUS,
    tearStretch: 1.05,
    wallStick: 0.2,
  },
  {
    // Bristol 2: stiff, yields only under a hard impact
    name: 'lumpy',
    fluid: false,
    viscosity: 25,
    shearModulus: MU_MAX,
    yieldStress: 2.4e4,
    consistency: 0,
    inverseFlowIndex: 1,
    tensileModulus: BULK_MODULUS,
    tearStretch: 1.15,
    wallStick: 0.3,
  },
  {
    // Bristol 3 to 4: elastoplastic log, strong enough to hang from the origin
    name: 'log',
    fluid: false,
    viscosity: 20,
    shearModulus: 5e4,
    yieldStress: 1.1e4,
    consistency: 0,
    inverseFlowIndex: 1,
    tensileModulus: BULK_MODULUS,
    tearStretch: 1.2,
    wallStick: 0.4,
  },
  {
    // Bristol 5: soft, necks and drops off in blobs under its own weight
    name: 'soft blobs',
    fluid: false,
    viscosity: 15,
    shearModulus: 2e4,
    yieldStress: 2.8e3,
    consistency: 40,
    inverseFlowIndex: 2,
    tensileModulus: 0.5 * BULK_MODULUS,
    tearStretch: 1.04,
    wallStick: 0.6,
  },
  {
    // Bristol 6: viscoplastic mush with a low yield stress
    name: 'mushy',
    fluid: false,
    viscosity: 8,
    shearModulus: 8e3,
    yieldStress: 5e2,
    consistency: 60,
    inverseFlowIndex: 2,
    tensileModulus: 0.2 * BULK_MODULUS,
    tearStretch: 1.02,
    wallStick: 0.8,
  },
]

/**
 * Preset to material. Unknown presets (a newer script version) fall back to the log,
 * the same default the script contract uses for an unknown Bristol type.
 */
export function materialForPreset(preset: StoolPreset | string): number {
  switch (preset) {
    case 'pellets':
      return Material.pellets
    case 'lumpy':
      return Material.lumpy
    case 'log':
      return Material.log
    case 'soft-blobs':
      return Material.softBlobs
    case 'mushy':
      return Material.mushy
    case 'liquid':
      return Material.liquidStool
    default:
      return Material.log
  }
}

/** Result slots of stoolStressUpdate, reused to avoid allocation in the hot loop. */
export interface StoolStressOut {
  f00: number
  f01: number
  f10: number
  f11: number
  /** deviatoric Kirchhoff stress [[s0, s1], [s1, -s0]] */
  s0: number
  s1: number
  /** tensile mean stress, >= 0 */
  tension: number
  /** true when F had to be reset because it was no longer invertible */
  reset: boolean
}

export function makeStressOut(): StoolStressOut {
  return { f00: 1, f01: 0, f10: 0, f11: 1, s0: 0, s1: 0, tension: 0, reset: false }
}

/** Lowest volumetric stretch tracked; F is rescaled if it compresses further. */
const MIN_STRETCH = 0.5

/**
 * Constitutive update for one stool particle over a step of dt.
 *
 * Takes the trial elastic deformation gradient F (already advanced by the velocity
 * gradient), applies the return mapping, and writes the corrected F and the stress.
 * `tearStretch` is normally the material's own; it is a parameter so tests can probe it.
 * Pure: the same inputs always give the same outputs.
 *
 * Return mapping. With e the deviatoric Hencky strain and e_y = yield / (2 mu):
 *  - e <= e_y: elastic, nothing changes;
 *  - otherwise the overshoot d = e - e_y is reduced. Rate independent materials remove
 *    it completely. Viscoplastic ones remove dt * 0.5 * (2 mu d / k)^(1/n), never more
 *    than d, so the explicit update cannot overshoot the yield surface.
 * The correction keeps the principal directions and det F, i.e. plastic flow is
 * isochoric. Tearing: when det F exceeds the tear stretch the particle forgets its
 * elastic strain entirely. That is how a hanging log breaks off, and it is what lets
 * two pieces that touched come apart again: particles sharing grid nodes always move
 * as one material, so every contact is a weld whose strength is the tensile limit
 * tensileModulus * (tearStretch - 1).
 */
export function stoolStressUpdate(
  m: MaterialDef,
  dt: number,
  f00: number,
  f01: number,
  f10: number,
  f11: number,
  tearStretch: number,
  out: StoolStressOut,
): void {
  let det = f00 * f11 - f01 * f10
  out.reset = false
  if (!(det > 1e-4) || !(det < 1e4)) {
    // inverted, collapsed or non-finite: forget the elastic history
    out.f00 = 1
    out.f01 = 0
    out.f10 = 0
    out.f11 = 1
    out.s0 = 0
    out.s1 = 0
    out.tension = 0
    out.reset = true
    return
  }

  if (det > tearStretch) {
    // torn: the particle lets go of all elastic strain and starts a new history from
    // its current shape, so a crack carries no stress and a weld has finite strength
    out.f00 = 1
    out.f01 = 0
    out.f10 = 0
    out.f11 = 1
    out.s0 = 0
    out.s1 = 0
    out.tension = 0
    return
  }
  if (det < MIN_STRETCH) {
    // compression is carried by the mixture pressure; keep F from collapsing
    const k = Math.sqrt(MIN_STRETCH / det)
    f00 *= k
    f01 *= k
    f10 *= k
    f11 *= k
    det = MIN_STRETCH
  }

  // b = F F^T, split into mean and deviator
  const b00 = f00 * f00 + f01 * f01
  const b01 = f00 * f10 + f01 * f11
  const b11 = f10 * f10 + f11 * f11
  const mean = 0.5 * (b00 + b11)
  const d0 = 0.5 * (b00 - b11)
  const d1 = b01
  const h = Math.sqrt(d0 * d0 + d1 * d1)

  let s0 = 0
  let s1 = 0
  if (h > 1e-9 * mean) {
    // eigenvalues of b are mean +- h (both positive because det b = det^2 > 0)
    const lo = mean - h
    let e = 0.25 * Math.log((mean + h) / (lo > 1e-12 ? lo : 1e-12))
    const mu = m.shearModulus
    const eYield = m.yieldStress / (2 * mu)
    if (e > eYield) {
      const over = e - eYield
      let removed = over
      if (m.consistency > 0) {
        const x = (2 * mu * over) / m.consistency
        const rate = m.inverseFlowIndex === 1 ? x : m.inverseFlowIndex === 2 ? x * x : x * x * x
        const step = 0.5 * dt * rate
        if (step < over) removed = step
      }
      // scale the principal stretches by exp(-removed) and exp(+removed)
      const g1 = Math.exp(-removed)
      const g2 = 1 / g1
      const gm = 0.5 * (g1 + g2)
      const gd = (0.5 * (g1 - g2)) / h
      const g00 = gm + gd * d0
      const g01 = gd * d1
      const g11 = gm - gd * d0
      const n00 = g00 * f00 + g01 * f10
      const n01 = g00 * f01 + g01 * f11
      const n10 = g01 * f00 + g11 * f10
      const n11 = g01 * f01 + g11 * f11
      f00 = n00
      f01 = n01
      f10 = n10
      f11 = n11
      e -= removed
    }
    const scale = (2 * mu * e) / h
    s0 = scale * d0
    s1 = scale * d1
  }

  out.f00 = f00
  out.f01 = f01
  out.f10 = f10
  out.f11 = f11
  out.s0 = s0
  out.s1 = s1
  out.tension = det > 1 ? m.tensileModulus * (det - 1) : 0
}
