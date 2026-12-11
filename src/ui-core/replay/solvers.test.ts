import { describe, expect, it, vi } from 'vitest'
import type { Solver } from '../../contracts/sim.ts'
import { FIXTURE_SCRIPTS } from '../../sim/index.ts'
import { createSolver, EXPERIMENTAL_STORAGE_KEY, experimentalEnabled, guardSolver, isSolverKind, MPM_OPTIONS, SOLVER_OPTIONS, solverOptions } from './solvers.ts'

describe('solver options', () => {
  it('offers the kinematic solver first and labels the particle solver experimental', () => {
    expect(SOLVER_OPTIONS[0]).toEqual({ kind: 'kinematic', label: 'Kinematic (default)' })
    expect(SOLVER_OPTIONS[1]!.label).toMatch(/experimental/)
    expect(MPM_OPTIONS.cellSizeCm).toBe(0.75)
    expect(isSolverKind('mpm')).toBe(true)
    expect(isSolverKind('sph')).toBe(false)
  })

  it('creates a kinematic solver that runs a fixture', async () => {
    const s = await createSolver('kinematic')
    expect(s.id).toBe('kinematic')
    s.reset(FIXTURE_SCRIPTS[0]!)
    s.step()
    expect(s.snapshot().tick).toBe(1)
  })

  it('uses the injected loaders and propagates a failing particle loader', async () => {
    const kin = await createSolver('kinematic')
    const loaders = { kinematic: () => kin, mpm: async (): Promise<Solver> => { throw new Error('no wasm') } }
    expect(await createSolver('kinematic', loaders)).toBe(kin)
    await expect(createSolver('mpm', loaders)).rejects.toThrow('no wasm')
  })
})

describe('experimental opt-in (the particle solver is shelved from the default UI)', () => {
  const store = (v: string | null): Pick<Storage, 'getItem'> => ({ getItem: (k) => (k === EXPERIMENTAL_STORAGE_KEY ? v : null) })

  it('offers only the kinematic solver by default', () => {
    expect(experimentalEnabled({}, store(null))).toBe(false)
    expect(experimentalEnabled(undefined, null)).toBe(false)
    expect(experimentalEnabled({ experimental: '0' }, store('0'))).toBe(false)
    expect(experimentalEnabled({ experimental: 'true' }, store('yes'))).toBe(false)
    expect(solverOptions(false).map((o) => o.kind)).toEqual(['kinematic'])
  })

  it('opts in through the hash query flag or localStorage', () => {
    expect(experimentalEnabled({ experimental: '1' }, null)).toBe(true)
    expect(experimentalEnabled({}, store('1'))).toBe(true)
    expect(solverOptions(true).map((o) => o.kind)).toEqual(['kinematic', 'mpm'])
  })

  it('names the known defects when the particle solver is offered', () => {
    expect(solverOptions(true)[1]!.label).toBe('Particle fluid (experimental, known visual defects)')
  })

  it('treats a storage that throws as not opted in', () => {
    const broken = { getItem: (): string | null => { throw new Error('SecurityError') } }
    expect(experimentalEnabled({}, broken)).toBe(false)
  })
})

describe('guardSolver', () => {
  it('passes through while the solver works', async () => {
    const inner = await createSolver('kinematic')
    const onError = vi.fn()
    const g = guardSolver(inner, onError)
    g.reset(FIXTURE_SCRIPTS[0]!)
    for (let i = 0; i < 10; i++) g.step()
    expect(g.snapshot().tick).toBe(10)
    expect(g.hash()).toBe(inner.hash())
    expect(g.id).toBe('kinematic')
    expect(onError).not.toHaveBeenCalled()
  })

  it('freezes on the first failure, reports it once and keeps the last good state', async () => {
    const inner = await createSolver('kinematic')
    inner.reset(FIXTURE_SCRIPTS[0]!)
    let steps = 0
    const flaky: Solver = Object.create(inner)
    flaky.step = () => {
      steps++
      if (steps > 3) throw new Error('blew up')
      inner.step()
    }
    flaky.snapshot = () => inner.snapshot()
    const onError = vi.fn()
    const g = guardSolver(flaky, onError)
    for (let i = 0; i < 3; i++) g.step()
    const good = g.snapshot()
    expect(good.tick).toBe(3)
    expect(() => g.step()).not.toThrow()
    g.step()
    expect(onError).toHaveBeenCalledTimes(1)
    expect(g.snapshot().tick).toBe(3)
    expect(steps).toBe(4)
  })

  it('rethrows a snapshot failure when there is no good state to show', () => {
    const broken = { id: 'x', revision: 1, geometry: null, reset() {}, step() {}, save() {}, restore() {}, hash: () => '', snapshot() { throw new Error('nope') } } as unknown as Solver
    const onError = vi.fn()
    expect(() => guardSolver(broken, onError).snapshot()).toThrow('nope')
    expect(onError).toHaveBeenCalledTimes(1)
  })
})

describe('restart under reduced motion', () => {
  it('only rewinds when the reader asked for reduced motion', async () => {
    const { restartPlays } = await import('./solvers.ts')
    expect(restartPlays(true)).toBe(false)
    expect(restartPlays(false)).toBe(true)
  })
})
