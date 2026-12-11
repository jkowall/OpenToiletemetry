import { describe, expect, it } from 'vitest'
import { createBowl, createSceneGeometry, stoolEmitter, urineEmitter } from './geometry.ts'
import { StateHasher } from './hash.ts'
import { BOWL } from './params.ts'

describe('bowl geometry', () => {
  const bowl = createBowl(15)

  it('runs from the left rim, down around, to the right rim', () => {
    const o = bowl.outline
    expect(o[0]).toEqual({ x: -BOWL.rimHalfWidth, y: 15 })
    expect(o[o.length - 1]).toEqual({ x: BOWL.rimHalfWidth, y: 15 })
    for (let k = 1; k < o.length; k++) expect(o[k]!.x).toBeGreaterThan(o[k - 1]!.x)
    const lowest = o.reduce((m, p) => Math.min(m, p.y), Infinity)
    expect(lowest).toBe(-BOWL.waterDepth)
    expect(bowl.drain).toEqual({ x: 0, y: -BOWL.waterDepth })
    expect(bowl.floorY).toBe(-BOWL.waterDepth)
  })

  it('has the resting water surface at y = 0 with the documented half-width', () => {
    expect(bowl.halfWidthAt(0)).toBeCloseTo(BOWL.waterHalfWidth, 6)
    expect(bowl.halfWidthAt(15)).toBeCloseTo(BOWL.rimHalfWidth, 6)
    expect(bowl.halfWidthAt(-BOWL.waterDepth)).toBeCloseTo(0, 6)
  })

  it('signed distance is positive in the cavity, negative in the wall, zero on it', () => {
    expect(bowl.sdf(0, -4)).toBeGreaterThan(0)
    expect(bowl.sdf(0, 10)).toBeGreaterThan(0)
    expect(bowl.sdf(0, 40)).toBeGreaterThan(0)
    expect(bowl.sdf(0, -12)).toBeLessThan(0)
    expect(bowl.sdf(-15, -4)).toBeLessThan(0)
    expect(bowl.sdf(15, -4)).toBeLessThan(0)
    // the containment wall continues above the rim
    expect(bowl.sdf(25, 30)).toBeLessThan(0)
    expect(bowl.sdf(-25, 30)).toBeLessThan(0)
    for (const p of bowl.outline) expect(Math.abs(bowl.sdf(p.x, p.y))).toBeLessThan(1e-6)
    // symmetric
    expect(bowl.sdf(-3, -2)).toBeCloseTo(bowl.sdf(3, -2), 9)
    // a distance: one cm further in is at most one cm further from the wall
    expect(bowl.sdf(0, -8) - bowl.sdf(0, -8.5)).toBeLessThanOrEqual(0.5 + 1e-9)
  })

  it('area below a level is monotone and levelForArea inverts it', () => {
    expect(bowl.areaBelow(-BOWL.waterDepth)).toBeCloseTo(0, 6)
    // parabolic sump: area = (4/3) * half-width * depth
    expect(bowl.areaBelow(0)).toBeGreaterThan(0.97 * (4 / 3) * BOWL.waterHalfWidth * BOWL.waterDepth)
    expect(bowl.areaBelow(0)).toBeLessThanOrEqual((4 / 3) * BOWL.waterHalfWidth * BOWL.waterDepth + 1e-6)
    let prev = -1
    for (let y = -BOWL.waterDepth; y <= 15; y += 0.37) {
      const a = bowl.areaBelow(y)
      expect(a).toBeGreaterThan(prev)
      prev = a
      expect(bowl.levelForArea(a)).toBeCloseTo(y, 2)
    }
    // out of range inputs clamp instead of producing NaN
    expect(Number.isFinite(bowl.levelForArea(-5))).toBe(true)
    expect(Number.isFinite(bowl.levelForArea(1e9))).toBe(true)
    expect(Number.isFinite(bowl.areaBelow(Number.NEGATIVE_INFINITY))).toBe(true)
  })

  it('places both emitters inside the cavity with unit directions', () => {
    for (const rimY of [6, 15, 40]) {
      const b = createBowl(rimY)
      for (const e of [urineEmitter(b, 'standing'), urineEmitter(b, 'seated'), stoolEmitter(b)]) {
        expect(b.sdf(e.x, e.y)).toBeGreaterThan(0)
        expect(Math.hypot(e.dirX, e.dirY)).toBeCloseTo(1, 3)
        expect(e.dirY).toBeLessThan(0)
      }
      expect(urineEmitter(b, 'standing').y).toBeGreaterThan(rimY)
      expect(urineEmitter(b, 'seated').y).toBeLessThan(rimY)
    }
  })

  it('reports scene geometry in the contract shape', () => {
    const g = createSceneGeometry(bowl, 'standing')
    expect(g.rimY).toBe(15)
    expect(g.waterHalfWidth).toBe(BOWL.waterHalfWidth)
    expect(g.bowlOutline).toEqual(bowl.outline)
    expect(g.bowlOutline).not.toBe(bowl.outline)
    for (const p of [...g.bowlOutline, g.urineOrigin, g.stoolOrigin]) {
      expect(p.x).toBeGreaterThanOrEqual(g.bounds.minX)
      expect(p.x).toBeLessThanOrEqual(g.bounds.maxX)
      expect(p.y).toBeGreaterThanOrEqual(g.bounds.minY)
      expect(p.y).toBeLessThanOrEqual(g.bounds.maxY)
    }
  })
})

describe('state hash', () => {
  const digest = (fn: (h: StateHasher) => void) => {
    const h = new StateHasher()
    fn(h)
    return h.digest()
  }

  it('is 16 hex characters and repeatable', () => {
    const a = digest((h) => h.int(1).num(2.5).bool(true))
    expect(a).toMatch(/^[0-9a-f]{16}$/)
    expect(digest((h) => h.int(1).num(2.5).bool(true))).toBe(a)
  })

  it('quantises floats to 1e-3', () => {
    expect(digest((h) => h.num(1.2341))).toBe(digest((h) => h.num(1.2343)))
    expect(digest((h) => h.num(1.234))).not.toBe(digest((h) => h.num(1.236)))
    expect(digest((h) => h.num(0))).toBe(digest((h) => h.num(-0)))
  })

  it('is order sensitive and tells non-finite values apart', () => {
    expect(digest((h) => h.int(1).int(2))).not.toBe(digest((h) => h.int(2).int(1)))
    const variants = [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 0, 1e15, -1e15]
    const seen = new Set(variants.map((v) => digest((h) => h.num(v))))
    expect(seen.size).toBe(variants.length)
  })

  it('hashes only the live prefix of an array', () => {
    const a = new Float32Array([1, 2, 3, 99])
    const b = new Float32Array([1, 2, 3, -7])
    expect(digest((h) => h.floats(a, 3))).toBe(digest((h) => h.floats(b, 3)))
    expect(digest((h) => h.floats(a, 4))).not.toBe(digest((h) => h.floats(b, 4)))
    expect(digest((h) => h.ints(new Uint8Array([1, 2]), 2))).not.toBe(digest((h) => h.ints(new Uint8Array([1, 3]), 2)))
  })
})
