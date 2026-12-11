/**
 * There is ONE script validator: validateScript in src/script/validate.ts, the
 * executable form of the invariants in contracts/script.ts. This module re-exports it
 * for code that reaches the simulation through src/sim, so the two entry points cannot
 * disagree about what a valid script is. It adds no checks of its own.
 *
 * (It used to carry a second, weaker implementation that rejected the held clock the
 * contract allows and accepted non-finite values the other one refused.)
 */
export { validateScript } from '../script/validate.ts'
