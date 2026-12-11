/**
 * Tunable constants of the flush-script compiler. None of these are measurements: they
 * shape the replay (how long a caption stays up, how far idle time is compressed) and
 * the modeled fallbacks used when the device gave no timing. Physical model constants
 * (densities, speeds, bands) live in src/contracts/models.ts and are never duplicated.
 */
import { NON_AFFILIATION_SHORT, RECONSTRUCTION_NOTE } from '../contracts/legal.ts'

/** Synthetic pre-roll before the session clock starts, sim seconds. Real time is held at 0. */
export const INTRO_S = 1

/** A real idle stretch longer than this is compressed to exactly this much sim time. */
export const MAX_IDLE_SIM_S = 3

/**
 * THE FLUSH TAIL. One source of truth for the compiler and the solvers.
 *
 * The compiler ends every script FLUSH_S + OUTRO_S after the FlushEvent. A solver never
 * keeps a flush length of its own: it reads the window from the script with
 * flushWindowTicks (src/script/tail.ts), i.e. the flush runs from the FlushEvent to
 * durationS minus the outro, and the outro shows the clean resting bowl.
 *
 * FLUSH_S is long enough for the level to rise, drain, sit low and refill readably;
 * OUTRO_S leaves room for the end-of-flush sound and a beat of the resting state.
 */
export const FLUSH_S = 5

/** Sim seconds of outro (resting bowl) after the flush has ended. */
export const OUTRO_S = 2

/**
 * Bounds a solver applies when a hand-written script leaves an unusual tail: the flush
 * never takes less than MIN_FLUSH_S (the outro is shortened instead, down to nothing)
 * and never more than MAX_FLUSH_S (the rest of a long tail is resting bowl).
 */
export const MIN_FLUSH_S = 2
export const MAX_FLUSH_S = 8

/** Contract rule: a stool event never lasts longer than this; the speed is raised instead. */
export const MAX_STOOL_EVENT_S = 20

/**
 * Lower bound when a stool event is shortened to fit measured timing (the gap to the
 * next evacuation, or the end of the session). Events that are naturally shorter keep
 * their natural duration.
 */
export const MIN_STOOL_EVENT_S = 1

/**
 * The evacuations of one session together never take more than this much sim time; with
 * many evacuations each one gets an equal share (speed raised, as for MAX_STOOL_EVENT_S).
 * Four evacuations or fewer are unaffected.
 */
export const MAX_STOOL_LANE_S = 80

/**
 * Longest single piece a log or lumpy stool is drawn as, cm. The modeled length
 * 4V / (pi D^2) has no plausibility bound (a small diameter class with a large volume
 * class gives well over a metre), and one chain that long cannot lie in the bowl. The
 * solver breaks a longer event into equal pieces no longer than this; the whole modeled
 * length is still drawn, and the HUD says so (hud.stool.pieces). 20 cm is about the width
 * of the water in the bowl: a longer single body has to coil on itself to fit, which no
 * renderer can draw without it reading as something else.
 */
export const MAX_STOOL_PIECE_CM = 20

/**
 * A single void is never drawn for longer than this, pauses included. Real voids are
 * far shorter; a longer one comes from a corrupt or extreme value (a near-zero average
 * flow, an absurd volume) and would otherwise make the replay hours long. A capped void
 * still carries its whole volume, drawn faster, and the HUD says so
 * (hud.urine.replay_length).
 */
export const MAX_VOID_DRAWN_S = 120

/** Contract default for the average flow when neither flow nor active time is known, mL/s. */
export const DEFAULT_QAVG_ML_S = 12

/**
 * Expected active time per second of flow time. The device's active time includes its
 * onset and tail detection: on the one real account probed (F4), flow time / active time
 * has a median of about 0.91 (IQR 0.87 to 0.94), so a void with no interruption at all
 * still shows active time of about T / 0.91. That overhead is not a gap in the flow and is
 * never drawn as one. Provisional until the probe reports the spread of the ratio (O6).
 */
export const EXPECTED_ACTIVE_FLOW_RATIO = 1 / 0.91

/**
 * activeS / (EXPECTED_ACTIVE_FLOW_RATIO x flowTime) above which the void is drawn as two
 * lobes with a gap: about 1.26 T, above the top of the real ratio's IQR. Provisional (O6).
 */
export const LOBE_SPLIT_MARGIN = 1.15

/** The same ratio above which the void is drawn as three lobes with two gaps. */
export const LOBE_TRIPLE_MARGIN = 1.6

/** Share of the flow time (and so of the volume) given to each lobe. Each row sums to 1. */
export const LOBE_FRACTIONS: Readonly<Record<2 | 3, readonly number[]>> = {
  2: [0.6, 0.4],
  3: [0.5, 0.3, 0.2],
}

/** Samples of a single-lobe curve, and of each lobe of a multi-lobe curve. */
export const CURVE_SAMPLES = 81
export const LOBE_SAMPLES = 41

/**
 * Shortest slot a void without a measured volume takes, seconds: the modeled stream of a
 * void without a usable volume (planVoid in urine.ts) is never drawn for less than this,
 * and the caption-only fallback for values no finite curve can carry holds the slot this
 * long when the void has no measured active time.
 */
export const UNMEASURED_VOID_CAPTION_S = 3

/**
 * Flow time of the modeled stream drawn for a void without a usable volume and without a
 * measured active time, seconds. A drawing default with no measured basis: it only gives
 * the stream a readable length. With a measured active time the flow time is that time
 * divided by EXPECTED_ACTIVE_FLOW_RATIO instead.
 */
export const DEFAULT_MODELED_FLOW_TIME_S = 20

/**
 * A void drawn further than this from its delivered timestamp (or without one) is
 * labelled as modeled timing on the HUD and announced by a caption.
 */
export const VOID_TIMING_TOLERANCE_S = 0.5

/** How long a timing caption stays up at the start of its void, seconds (never past the void). */
export const TIMING_CAPTION_S = 3

/** Modeled gap between two voids when their timestamps do not separate them, seconds. */
export const BETWEEN_VOIDS_S = 2

/** Modeled lead before the first evacuation when time to first evacuation is unknown, seconds. */
export const MODELED_STOOL_LEAD_S = 2

/** Modeled pause between evacuations when the active evacuation time is unknown, seconds. */
export const MODELED_EVACUATION_GAP_S = 4

/** The wrap-up never takes less than this much sim time, so the flush does not cut an event short. */
export const WRAP_MIN_S = 1

/** Sim seconds allotted per paper event when sizing the wrap-up. */
export const PAPER_SPACING_S = 0.75

/** The wrap-up never takes more than this much sim time. */
export const WRAP_MAX_S = 9

/**
 * Defensive bounds against corrupt counts, far above any plausible session. When one of
 * them changes what is drawn, the HUD says so (hud.stool.evacuations_drawn,
 * hud.stool.paper_drawn).
 */
export const MAX_EVACUATIONS = 12
export const MAX_PAPER_EVENTS = 100

/**
 * At most this many voids of one session are drawn (the first ones by index), the same
 * bound as MAX_EVACUATIONS. Each void is drawn for at most MAX_VOID_DRAWN_S, so a corrupt
 * session with hundreds of voids still compiles to a replay of minutes, not hours. When
 * it bites, the HUD says so (hud.urine.voids_drawn).
 */
export const MAX_VOIDS_DRAWN = 12

/**
 * Caption of the caption-only fallback: a void whose values are so extreme that no finite
 * curve can carry them. A void without a usable volume is drawn as a modeled stream
 * instead (CAPTION_STREAM_MODELED).
 */
export const CAPTION_VOLUME_NOT_MEASURED = 'Urination detected, volume not measured'

/**
 * Caption over the modeled stream of a void without a usable volume (a combined visit, F1,
 * or a volume derive rejected). Volume and flow are not measured; the stream is drawn
 * from a default flow so the urination is visible, and is labelled modeled.
 */
export const CAPTION_STREAM_MODELED = 'Urination detected; volume and flow not measured, stream modeled'

/**
 * Caption over the modeled stream of a void whose volume derive rejected while the device
 * did measure its flow: the flow is a measurement (shown as one by the readouts) that the
 * stream does not draw, so the caption does not call it not measured.
 */
export const CAPTION_STREAM_MODELED_FLOW_MEASURED = 'Urination detected; volume not measured, stream modeled'

/**
 * Label of the compressed idle tail before the flush on a visit with no stool. It is a
 * layout span, not a device quantity: "Wrap-up" is the stool's stool.wrap_up_time, so a
 * pee-only or empty visit never gets that word.
 */
export const CAPTION_IDLE_TAIL = 'Interval before flush'
export const CAPTION_TIMING_NOT_MEASURED = 'Urination timing not measured (modeled placement)'
export const CAPTION_TIMING_AS_END = 'Urination timing modeled (timestamp read as the end of the void)'
export const CAPTION_TIMING_FITTED = 'Urination timing modeled (placed to fit the session)'

/**
 * Caption at the first event of a record the device did not produce (hud.ts
 * sessionSource). The event structure stays the same; the caption says what it rests on.
 * An unrecognised type is never echoed.
 */
export const SOURCE_CAPTION: Readonly<Record<'photo' | 'manual' | 'unrecognised', string>> = {
  photo: 'Logged from a photo in the app: no device timing or sizes; the replay is illustrative',
  manual: 'Manual entry: no device measurements; the replay is illustrative',
  unrecognised: 'Unrecognised record type: timing and sizes are modeled where not reported',
}

/**
 * The replay disclaimer burned into every frame: what a replay is, and the non-affiliation
 * line in its short form (HON-06, MARK-01). Both come from src/contracts/legal.ts so the
 * replay, the share card, the probe report and the UI cannot drift apart.
 */
export const DISCLAIMER = `${RECONSTRUCTION_NOTE} ${NON_AFFILIATION_SHORT}`
