/**
 * Experimental 2D MLS-MPM solver behind the Solver contract (id 'mpm2d', revision 1).
 * See README.md in this directory for the method, the measurements and the limits.
 */
export { createMpmSolver, MPM_SOLVER_ID, MPM_SOLVER_REVISION } from './solver.ts'
export type { MpmDiagnostics, MpmSolver, MpmSolverOptions } from './solver.ts'
export { FIXTURE_SCRIPTS } from './fixtures.ts'
