/**
 * Solver choice for the replay: the kinematic solver (default, fast) and the experimental
 * particle solver from src/sim-mpm, which is loaded only when asked for.
 */
import type { Solver } from '../../contracts/sim.ts'
import { createKinematicSolver } from '../../sim/index.ts'

export type SolverKind = 'kinematic' | 'mpm'

export const SOLVER_OPTIONS: readonly { kind: SolverKind; label: string }[] = [
  { kind: 'kinematic', label: 'Kinematic (default)' },
  { kind: 'mpm', label: 'Particle fluid (experimental, known visual defects)' },
]

/** localStorage key that opts in to experimental features ('1' enables them). */
export const EXPERIMENTAL_STORAGE_KEY = 'otm.experimental'

/**
 * Whether experimental features (today: the particle solver picker) are shown. The
 * particle solver is shelved from the default UI: it draws the stream as sparse drops
 * and leaves pellets on the bowl wall, which is below the bar for the replay. It is
 * offered only when the hash query carries experimental=1 (for example
 * #/session/<id>?experimental=1) or localStorage has otm.experimental = '1'. A storage
 * that throws (private mode, blocked cookies) counts as not opted in.
 */
export function experimentalEnabled(
  query: Readonly<Record<string, string>> | undefined,
  storage: Pick<Storage, 'getItem'> | null | undefined,
): boolean {
  if (query?.experimental === '1') return true
  try {
    return storage?.getItem(EXPERIMENTAL_STORAGE_KEY) === '1'
  } catch {
    return false
  }
}

/** The solver choices to offer: the kinematic solver only, unless experimental features are on. */
export function solverOptions(experimental: boolean): readonly { kind: SolverKind; label: string }[] {
  return experimental ? SOLVER_OPTIONS : SOLVER_OPTIONS.filter((o) => o.kind === 'kinematic')
}

/**
 * Options for the particle solver. The sim-mpm README recommends the 0.75 cm grid for
 * the main thread: 7x to 9x real time on a fast machine, against 2x to 3x at 0.5 cm.
 */
export const MPM_OPTIONS = { cellSizeCm: 0.75 } as const

export interface SolverLoaders {
  kinematic: () => Solver
  mpm: () => Promise<Solver>
}

export const DEFAULT_LOADERS: SolverLoaders = {
  kinematic: () => createKinematicSolver(),
  mpm: async () => {
    const mod = await import('../../sim-mpm/index.ts')
    return mod.createMpmSolver(MPM_OPTIONS)
  },
}

/**
 * Whether Restart should start playback: not when the reader asked for reduced motion
 * (prefers-reduced-motion), where Restart only rewinds and Play stays an explicit choice.
 */
export function restartPlays(reducedMotion: boolean): boolean {
  return !reducedMotion
}

export function isSolverKind(x: unknown): x is SolverKind {
  return x === 'kinematic' || x === 'mpm'
}

/** A fresh solver of the given kind. Rejects when the particle solver cannot load. */
export async function createSolver(kind: SolverKind, loaders: SolverLoaders = DEFAULT_LOADERS): Promise<Solver> {
  return kind === 'mpm' ? loaders.mpm() : loaders.kinematic()
}

/**
 * Wrap a solver so a failure inside step() or snapshot() during playback does not escape
 * into the animation frame. After the first failure the solver freezes (step does
 * nothing, snapshot returns the last good state) and `onError` is called once, so the
 * host can switch to a solver that works and say so.
 */
export function guardSolver(inner: Solver, onError: (err: unknown) => void): Solver {
  let failed = false
  let lastGood: ReturnType<Solver['snapshot']> | null = null
  const fail = (err: unknown): void => {
    if (failed) return
    failed = true
    onError(err)
  }
  return {
    get id() {
      return inner.id
    },
    get revision() {
      return inner.revision
    },
    get geometry() {
      return inner.geometry
    },
    reset(script) {
      inner.reset(script)
    },
    step() {
      if (failed) return
      try {
        inner.step()
      } catch (err) {
        fail(err)
      }
    },
    snapshot() {
      if (failed && lastGood) return lastGood
      try {
        lastGood = inner.snapshot()
        return lastGood
      } catch (err) {
        fail(err)
        if (lastGood) return lastGood
        throw err
      }
    },
    save() {
      return inner.save()
    },
    restore(state) {
      if (failed) return
      try {
        inner.restore(state)
      } catch (err) {
        fail(err)
      }
    },
    hash() {
      return inner.hash()
    },
  }
}
