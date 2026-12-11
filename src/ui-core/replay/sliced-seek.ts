/**
 * Time-sliced seeking for slow solvers (the experimental particle solver).
 *
 * Player.seek is synchronous: a jump to a sim time the solver has not reached yet steps
 * every tick in between on the main thread, which froze the page for seconds with the
 * particle solver. The player keeps a checkpoint per sim second and continues forward
 * from its current state, so reaching a far target as a series of short seeks costs the
 * same total work, but each piece is small and the browser can paint and handle input in
 * between. A newer seek cancels an older one.
 *
 * Pure apart from the injected `yieldFn`; tested with a fake player.
 */

/** The part of Player this module drives. */
export interface Seekable {
  seek(t: number): void
}

export interface SlicedSeekOptions {
  /** furthest sim time this player has computed (cheap to reach: a checkpoint exists) */
  frontier: number
  /** sim seconds per slice; 0.2 s keeps each slice short for the particle solver */
  chunkS?: number
  /** wait for the browser between slices (a macrotask, so input and paint can run) */
  yieldFn: () => Promise<void>
  /** called after each slice with sim seconds computed so far and in total */
  onProgress?: (done: number, total: number) => void
  /** set `cancelled` to stop between slices (a newer seek started, or the player went away) */
  token?: { cancelled: boolean }
}

export const DEFAULT_CHUNK_S = 0.2

/**
 * The intermediate seek times from the frontier to the target, excluding the target.
 * Empty when the target is within one chunk of already computed time.
 */
export function slicePlan(frontier: number, target: number, chunkS: number = DEFAULT_CHUNK_S): number[] {
  const step = Number.isFinite(chunkS) && chunkS > 0 ? chunkS : DEFAULT_CHUNK_S
  const from = Number.isFinite(frontier) ? Math.max(0, frontier) : 0
  if (!Number.isFinite(target) || target <= from + step) return []
  const out: number[] = []
  // cap the number of slices so a pathological target cannot loop for ever
  for (let t = from + step; t < target - 1e-9 && out.length < 100_000; t += step) out.push(Math.round(t * 1e6) / 1e6)
  return out
}

/**
 * Seek `player` to `target` in slices. Resolves true when the target was reached, false
 * when the token was cancelled first (the player is then left at an intermediate time,
 * which the newer seek takes over from).
 */
export async function slicedSeek(player: Seekable, target: number, o: SlicedSeekOptions): Promise<boolean> {
  const plan = slicePlan(o.frontier, target, o.chunkS)
  const from = Number.isFinite(o.frontier) ? Math.max(0, o.frontier) : 0
  const total = Math.max(0, target - from)
  for (const t of plan) {
    if (o.token?.cancelled) return false
    player.seek(t)
    o.onProgress?.(t - from, total)
    await o.yieldFn()
  }
  if (o.token?.cancelled) return false
  player.seek(target)
  if (plan.length) o.onProgress?.(total, total)
  return true
}

/** A macrotask yield that lets the browser paint and handle input. */
export function yieldToBrowser(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0))
}
