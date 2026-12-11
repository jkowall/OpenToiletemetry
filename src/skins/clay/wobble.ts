/**
 * Deterministic wobble. Everything that jiggles in the clay skin is a pure function of
 * sim time and position, so the same snapshot always renders the same frame (scrubbing,
 * export and tests rely on that). No Math.random, no wall clock.
 */

/** Smooth value in [-1, 1] from time and a world position. */
export function wobble(t: number, x: number, y: number, speed = 1): number {
  const a = Math.sin(t * 2.3 * speed + x * 0.71 + y * 0.37)
  const b = Math.sin(t * 3.7 * speed - x * 0.43 + y * 0.91 + 1.3)
  const v = 0.6 * a + 0.4 * b
  return Number.isFinite(v) ? v : 0
}

/** Height offset of the bowl water surface at x, in cm. */
export function surfaceOffset(t: number, x: number, amplitude: number): number {
  const v =
    amplitude * (0.62 * Math.sin(x * 0.55 + t * 3.1) + 0.38 * Math.sin(x * 1.31 - t * 4.7 + 0.8))
  return Number.isFinite(v) ? v : 0
}

/**
 * A damped pop for things that appear at `age` seconds: starts slightly oversized and
 * settles to 1. Always in [0.8, 1.2] so nothing collapses to zero size.
 */
export function popScale(age: number): number {
  if (!Number.isFinite(age) || age < 0) return 1
  return 1 + 0.18 * Math.exp(-5 * age) * Math.cos(12 * age)
}

/** Vertical squash factor for a resting clay body; close to 1. */
export function squish(t: number, cx: number, cy: number): number {
  return 1 - 0.05 * (0.5 + 0.5 * wobble(t, cx, cy, 0.8))
}
