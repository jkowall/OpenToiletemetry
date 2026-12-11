/**
 * Small distribution helpers on top of the contract PRNG. Every helper consumes a fixed
 * number of draws so that the stream stays aligned whatever the values turn out to be.
 */
import type { Rng } from '../contracts/emission.ts'

export function clamp(x: number, lo: number, hi: number): number {
  return x < lo ? lo : x > hi ? hi : x
}

export function uniform(r: Rng, lo: number, hi: number): number {
  return lo + (hi - lo) * r.next()
}

/** Inclusive integer in [lo, hi]. */
export function int(r: Rng, lo: number, hi: number): number {
  return lo + Math.floor(r.next() * (hi - lo + 1))
}

export function chance(r: Rng, p: number): boolean {
  return r.next() < p
}

/** Box-Muller; always two draws. */
export function normal(r: Rng, mean = 0, sd = 1): number {
  const u1 = Math.max(r.next(), 1e-12)
  const u2 = r.next()
  return mean + sd * Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2)
}

/** Log-normal given its median and the sigma of the underlying normal. */
export function lognormal(r: Rng, median: number, sigma: number): number {
  return median * Math.exp(normal(r, 0, sigma))
}

export function weighted<T>(r: Rng, items: ReadonlyArray<readonly [T, number]>): T {
  let total = 0
  for (const [, w] of items) total += w
  let x = r.next() * total
  for (const [v, w] of items) {
    x -= w
    if (x < 0) return v
  }
  return items[items.length - 1]![0]
}

export function pick<T>(r: Rng, items: readonly T[]): T {
  return items[Math.floor(r.next() * items.length)]!
}

function hex(r: Rng, digits: number): string {
  let out = ''
  for (let i = 0; i < digits; i++) out += Math.floor(r.next() * 16).toString(16)
  return out
}

/** 'SE-' plus a uuid-shaped hex string drawn from the PRNG, unique within `used`. */
export function makeSessionId(r: Rng, used: Set<string>): string {
  for (;;) {
    const id = `SE-${hex(r, 8)}-${hex(r, 4)}-${hex(r, 4)}-${hex(r, 4)}-${hex(r, 12)}`
    if (!used.has(id)) {
      used.add(id)
      return id
    }
  }
}
