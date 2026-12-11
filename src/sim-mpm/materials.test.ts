import { describe, expect, it } from 'vitest'
import { BRISTOL_PRESET } from '../contracts/models.ts'
import { MATERIALS, Material, makeStressOut, materialForPreset, stoolStressUpdate } from './materials.ts'
import {
  ACOUSTIC_CFL,
  BULK_MODULUS,
  DEFAULT_CELL_SIZE_CM,
  MAX_SHEAR_FRACTION,
  clampNumber,
  maxWaveSpeedCmS,
  substepsForCellSize,
} from './params.ts'
import { SIM_DT } from '../contracts/emission.ts'

const DT = SIM_DT / substepsForCellSize(DEFAULT_CELL_SIZE_CM)
const log = MATERIALS[Material.log]!
const mushy = MATERIALS[Material.mushy]!

function update(m: typeof log, f: [number, number, number, number], dt = DT, tear = m.tearStretch) {
  const out = makeStressOut()
  stoolStressUpdate(m, dt, f[0], f[1], f[2], f[3], tear, out)
  return out
}

describe('time step', () => {
  it('keeps the acoustic CFL number at or below the target for every allowed cell size', () => {
    for (const dx of [0.3, 0.5, 0.75, 1.0, 1.5]) {
      const n = substepsForCellSize(dx)
      const cfl = (maxWaveSpeedCmS() * (SIM_DT / n)) / dx
      expect(cfl).toBeLessThanOrEqual(ACOUSTIC_CFL + 1e-12)
      // and not wastefully small: one substep fewer would break the target
      if (n > 1) expect((maxWaveSpeedCmS() * (SIM_DT / (n - 1))) / dx).toBeGreaterThan(ACOUSTIC_CFL)
    }
    expect(substepsForCellSize(DEFAULT_CELL_SIZE_CM)).toBe(27)
  })

  it('no preset is stiffer than the wave speed bound assumes', () => {
    for (const m of MATERIALS) {
      expect(m.shearModulus).toBeLessThanOrEqual(MAX_SHEAR_FRACTION * BULK_MODULUS)
      expect(m.tensileModulus).toBeLessThanOrEqual(BULK_MODULUS)
    }
  })

  it('clampNumber falls back on anything that is not a finite number', () => {
    expect(clampNumber(undefined, 0, 1, 0.5)).toBe(0.5)
    expect(clampNumber(Number.NaN, 0, 1, 0.5)).toBe(0.5)
    expect(clampNumber('3', 0, 1, 0.5)).toBe(0.5)
    expect(clampNumber(-4, 0, 1, 0.5)).toBe(0)
    expect(clampNumber(9, 0, 1, 0.5)).toBe(1)
    expect(clampNumber(0.25, 0, 1, 0.5)).toBe(0.25)
  })
})

describe('material presets', () => {
  it('maps every stool preset, and unknown presets to the log', () => {
    expect(materialForPreset('pellets')).toBe(Material.pellets)
    expect(materialForPreset('lumpy')).toBe(Material.lumpy)
    expect(materialForPreset('log')).toBe(Material.log)
    expect(materialForPreset('soft-blobs')).toBe(Material.softBlobs)
    expect(materialForPreset('mushy')).toBe(Material.mushy)
    expect(materialForPreset('liquid')).toBe(Material.liquidStool)
    expect(materialForPreset('something-new')).toBe(Material.log)
    for (let b = 1; b <= 7; b++) {
      const preset = BRISTOL_PRESET[b]
      expect(preset).toBeTruthy()
      expect(MATERIALS[materialForPreset(preset!)]).toBeDefined()
    }
  })

  it('orders stiffness and yield stress from hard to soft across the Bristol range', () => {
    const order = [Material.pellets, Material.lumpy, Material.log, Material.softBlobs, Material.mushy]
    for (let k = 1; k < order.length; k++) {
      const harder = MATERIALS[order[k - 1]!]!
      const softer = MATERIALS[order[k]!]!
      expect(softer.shearModulus).toBeLessThanOrEqual(harder.shearModulus)
      expect(softer.yieldStress).toBeLessThan(harder.yieldStress)
    }
    expect(MATERIALS[Material.liquidStool]!.fluid).toBe(true)
    expect(MATERIALS[Material.water]!.fluid).toBe(true)
    expect(MATERIALS[Material.urine]!.fluid).toBe(true)
  })
})

describe('stool stress update', () => {
  it('gives no stress for an undeformed particle', () => {
    const out = update(log, [1, 0, 0, 1])
    expect(out.s0).toBe(0)
    expect(out.s1).toBe(0)
    expect(out.tension).toBe(0)
    expect(out.reset).toBe(false)
    expect([out.f00, out.f01, out.f10, out.f11]).toEqual([1, 0, 0, 1])
  })

  it('is elastic below yield: stress 2 mu e along the stretch axis, F unchanged', () => {
    // pure isochoric stretch exp(e) along x, exp(-e) along y, below the yield strain
    const e = (0.5 * log.yieldStress) / (2 * log.shearModulus)
    const out = update(log, [Math.exp(e), 0, 0, Math.exp(-e)])
    expect(out.s0).toBeCloseTo(2 * log.shearModulus * e, 3)
    expect(out.s1).toBeCloseTo(0, 6)
    expect(out.f00).toBeCloseTo(Math.exp(e), 12)
    expect(out.f11).toBeCloseTo(Math.exp(-e), 12)
    expect(out.tension).toBe(0)
  })

  it('is objective: a rigid rotation of the particle carries no stress', () => {
    const a = 0.7
    const out = update(log, [Math.cos(a), -Math.sin(a), Math.sin(a), Math.cos(a)])
    expect(Math.hypot(out.s0, out.s1)).toBeLessThan(1e-3)
  })

  it('returns a rate independent material exactly to the yield surface, keeping volume', () => {
    const e = (4 * log.yieldStress) / (2 * log.shearModulus)
    const out = update(log, [Math.exp(e), 0, 0, Math.exp(-e)])
    expect(Math.hypot(out.s0, out.s1)).toBeCloseTo(log.yieldStress, 3)
    expect(out.f00 * out.f11 - out.f01 * out.f10).toBeCloseTo(1, 9)
    // simple shear well past yield also lands on the surface
    const sheared = update(log, [1, 0.8, 0, 1])
    expect(Math.hypot(sheared.s0, sheared.s1)).toBeCloseTo(log.yieldStress, 3)
    expect(sheared.f00 * sheared.f11 - sheared.f01 * sheared.f10).toBeCloseTo(1, 9)
  })

  it('relaxes a viscoplastic material gradually and never below the yield surface', () => {
    // a modest overshoot: far past yield the explicit step removes it all at once
    const e = (1.5 * mushy.yieldStress) / (2 * mushy.shearModulus)
    const f: [number, number, number, number] = [Math.exp(e), 0, 0, Math.exp(-e)]
    const first = update(mushy, f)
    const stress0 = 2 * mushy.shearModulus * e
    const stress1 = Math.hypot(first.s0, first.s1)
    expect(stress1).toBeLessThan(stress0)
    expect(stress1).toBeGreaterThan(mushy.yieldStress)
    // keep relaxing with no further deformation: monotone, converging to yield from above
    let prev = stress1
    let cur = first
    for (let k = 0; k < 2000; k++) {
      cur = update(mushy, [cur.f00, cur.f01, cur.f10, cur.f11])
      const s = Math.hypot(cur.s0, cur.s1)
      expect(s).toBeLessThanOrEqual(prev + 1e-9)
      expect(s).toBeGreaterThanOrEqual(mushy.yieldStress - 1e-6)
      prev = s
    }
    expect(prev).toBeLessThan(stress1)
    // a huge step cannot overshoot the yield surface either
    const big = update(mushy, f, 10)
    expect(Math.hypot(big.s0, big.s1)).toBeCloseTo(mushy.yieldStress, 3)
  })

  it('pulls back in tension only', () => {
    const stretched = update(log, [1.05, 0, 0, 1.05])
    expect(stretched.tension).toBeCloseTo(log.tensileModulus * (1.05 * 1.05 - 1), 3)
    const squeezed = update(log, [0.95, 0, 0, 0.95])
    expect(squeezed.tension).toBe(0)
  })

  it('tears beyond the tear stretch: elastic strain and stress are dropped', () => {
    const j = Math.sqrt(log.tearStretch * 1.02)
    const out = update(log, [j, 0.1, 0, j])
    expect([out.f00, out.f01, out.f10, out.f11]).toEqual([1, 0, 0, 1])
    expect(out.s0).toBe(0)
    expect(out.s1).toBe(0)
    expect(out.tension).toBe(0)
    expect(out.reset).toBe(false)
    // the limit is a parameter: the same deformation holds with a higher one
    const held = update(log, [j, 0.1, 0, j], DT, 2)
    expect(held.tension).toBeGreaterThan(0)
  })

  it('limits tracked compression and stays finite', () => {
    const out = update(log, [0.4, 0, 0, 0.4])
    expect(out.f00 * out.f11 - out.f01 * out.f10).toBeCloseTo(0.5, 9)
    expect(Number.isFinite(out.s0) && Number.isFinite(out.s1)).toBe(true)
    expect(out.reset).toBe(false)
  })

  it('resets and reports an inverted or non-finite deformation gradient', () => {
    for (const f of [
      [-1, 0, 0, 1],
      [0, 0, 0, 0],
      [Number.NaN, 0, 0, 1],
      [Number.POSITIVE_INFINITY, 0, 0, 1],
      [1e6, 0, 0, 1e6],
    ] as [number, number, number, number][]) {
      const out = update(log, f)
      expect(out.reset).toBe(true)
      expect([out.f00, out.f01, out.f10, out.f11, out.s0, out.s1, out.tension]).toEqual([1, 0, 0, 1, 0, 0, 0])
    }
  })
})
