/**
 * Flush-script compiler: the mapping from a derived session to its replay.
 *
 *   compile(session, ctx) -> FlushScript        contract: src/contracts/script.ts
 *
 * Measured values are used wherever they fit the session; models only fill gaps; every
 * number on the HUD carries its provenance (measured, derived or modeled), and anything
 * drawn differently from what was delivered is labelled as modeled:
 *
 *  - a void's timestamp is read as its start; when that overruns the session and the
 *    reading as its end fits, as its end; otherwise the void is placed to fit. Only a
 *    void drawn at its delivered timestamp counts as measured timing (hud.urine.timing
 *    and a caption say so for every other one);
 *  - a drawn curve honours the measured volume, average and peak flow whenever the
 *    curve family can (shape factors Qavg / Qmax from 0.0125 to 1; outside the ordinary
 *    range the curve is sampled on a finer grid, see curveGridFor); when it cannot,
 *    hud.urine.peak_drawn gives the peak drawn;
 *  - replay cost is bounded: a void is drawn for at most 2 min, a session's evacuations
 *    together for at most 80 s, a log longer than 20 cm is drawn in pieces, counts are
 *    capped (12 voids, 12 evacuations, 100 paper events). Each bound that changes the
 *    picture adds a modeled HUD item;
 *  - an unknown session length (DerivedSession.durationS null and no vendor total) is
 *    never read as 0: the real clock is built from the events alone and the HUD labels
 *    it as not measured (hud.session.clock);
 *  - every UrineEvent carries `timing` (how it was placed) and `avgFlowSource` (where
 *    its average flow came from);
 *  - a void without a usable volume (a combined visit, or a volume derive rejected) is
 *    drawn as a modeled stream at the default flow: its event has volumeMeasured false,
 *    a caption says volume and flow were not measured, and no readout shows its modeled
 *    volume.
 *
 * Shape of a compiled replay, in sim time:
 *
 *   intro 1 s | [wait <= 3 s] event [wait <= 3 s] event ... | wrap-up 1 to 9 s with the
 *   paper events | FlushEvent | flush 5 s | outro 2 s
 *
 * The intro holds the real clock at 0 for exactly 1 s in every replay; whatever the
 * session starts with (an event at real time 0, or a wait) follows it. The flush tail
 * is the one in constants.ts (FLUSH_S, OUTRO_S); solvers read it from the script with
 * flushWindowTicks (tail.ts) and keep no flush length of their own.
 *
 * Urine and stool events play at real speed and are never cut short. Idle time longer
 * than 3 s is compressed to 3 s and announced by a caption. Where things go:
 *
 *   compile.ts   orchestration: plan, place on the real clock, map to sim time, emit
 *   urine.ts     VoidRecord -> UrineEvent (flow time, lobes and pauses, colour)
 *   flow.ts      the reconstructed flow curve and its envelope
 *   stool.ts     StoolRecord -> StoolEvents (class bands, timing, 20 s cap, buoyancy)
 *   layout.ts    real time -> sim time (compression, captions, timeline)
 *   tail.ts      the flush window of a script, for solvers
 *   hud.ts       HUD items from metric values and the registry
 *   validate.ts  validateScript: the contract invariants as executable checks
 *   fixtures.ts  three hand-written sessions, a stand-in registry, compiled scripts
 */
export { compile, knownRealDurationOf, realDurationOf, resolvePosture } from './compile.ts'
export {
  curveGridFor,
  flowEnvelope,
  integrateCurve,
  peakMatches,
  reconstructFlowCurve,
  PEAK_MATCH_TOLERANCE,
  SHAPE_FACTOR_RANGE,
  FINE_SHAPE_FACTOR_RANGE,
  FINE_SAMPLES_MIN,
} from './flow.ts'
export { flushWindowTicks } from './tail.ts'
export { longStoolPieces } from './stool.ts'
export type { FlushWindow } from './tail.ts'
export type { FlowCurve, FlowCurveInput, FlowEnvelopeInput } from './flow.ts'
export { validateScript } from './validate.ts'
export {
  FIXTURE_CONTEXT,
  FIXTURE_REGISTRY,
  FIXTURE_SCRIPTS,
  FIXTURE_SESSIONS,
  FIXTURE_SETTINGS,
} from './fixtures.ts'
export { DISCLAIMER, FLUSH_S, OUTRO_S } from './constants.ts'
export { BRISTOL_UNKNOWN_LENGTH_REASON, LOOSE_STOOL_REASON } from './hud.ts'
