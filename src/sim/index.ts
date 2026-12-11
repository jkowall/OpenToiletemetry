/**
 * Simulation entry point: the kinematic solver, the player, the headless fx collector
 * and hand-written fixture scripts.
 */
export { createKinematicSolver, planChains, type KinematicSolver, type EventAccount } from './kinematic.ts'
export { createPlayer } from './player.ts'
export { createPlayerEngine, type PlayerEngine, type PlayerEngineDeps } from './player-core.ts'
export { collectFx } from './collect-fx.ts'
export { FIXTURE_SCRIPTS } from './fixtures.ts'
export { validateScript } from './validate.ts'
