/**
 * CONTRACT: the flush script. A compiled, self-contained description of one session
 * replay. The simulation is a pure function of the FlushScript, so replays are
 * deterministic, scrubbable, exportable and testable.
 *
 *   compile(session, ctx) -> FlushScript     (src/script/index.ts; pure, no I/O, no clock)
 *
 * TIME. Every `t` is SIM time in seconds from 0. Idle stretches of the real session are
 * compressed; `timeline` maps sim time to real elapsed seconds.
 *
 * ELIGIBILITY (normative; never invent a physical event the data does not support):
 *  - One UrineEvent per VoidRecord with volumeMl > 0. A void with no usable volume (a
 *    combined visit, where the device reports no volume or flow, or a volume derive
 *    rejected) is drawn as a MODELED stream (amended 2026-12-11, see CONTRACT CHANGE
 *    below): a UrineEvent with volumeMeasured false, a caption ('Urination detected;
 *    volume and flow not measured, stream modeled'; 'Urination detected; volume not
 *    measured, stream modeled' when the device did measure the flow, which the readouts
 *    then show as measured and the stream does not draw) over it, and a HudItem whose
 *    volume value is 'not measured (stream modeled)'. Only a void whose values are so extreme
 *    that no finite curve can carry them still produces no urine event; instead a
 *    CaptionEvent ('Urination detected, volume not measured') and a HudItem with value
 *    'not measured', whose slot spans the measured active time when there is one
 *    (bounded to 3 s .. 120 s), else 3 s.
 *  - A void is drawn only when it carries urination evidence: the session's hasUrination,
 *    a urine.volume row (VoidRecord.t), or a positive volume, flow, osmolality or active
 *    time, or a valid colour (derive's VOID CONSTRUCTION rule). A zero active-time.pee
 *    row alone is no evidence.
 *  - Urine duration is ALWAYS T = V / Qavg, so the curve integrates to V by construction.
 *    With flowAvailable (the pair), Qavg and Qmax are the device values. With
 *    avgFlowAvailable alone (an average without a peak, about 18% of real flow voids),
 *    Qavg is the device value (avgFlowSource 'measured') and Qmax = Qavg /
 *    DEFAULT_SHAPE_FACTOR (peakFlowSource 'modeled'). Without a device average, Qavg =
 *    V / activeS when activeS > 0, else a default of 12 mL/s, and Qmax = Qavg /
 *    DEFAULT_SHAPE_FACTOR. flowMeasured is true only for the pair, drawn uncapped.
 *  - Active time is normally longer than T: the device's onset and tail detection add
 *    about 9% (flow time / active time has a median of about 0.91 on a real account), so
 *    the EXPECTED active time is T / 0.91 and that overhead is never drawn. Only when
 *    activeS exceeds the expected active time by more than a margin (x 1.15 for two
 *    lobes, x 1.6 for three) does the active time beyond the EXPECTED one become gaps
 *    that split the curve into lobes (the event's t1 - t0 then exceeds T; rate is 0 in
 *    the gaps). The gaps are a modeled reading of the active time, not a measurement.
 *  - The reconstructed curve is ALWAYS kind 'modeled', even when its inputs are measured.
 *  - One StoolEvent per evacuation when the session counts as a stool under
 *    isStoolSession (src/contracts/derived.ts); a StoolRecord that holds only timing or
 *    paper counts draws no stool and no wrap-up caption (paper events stay). Count =
 *    stool.evacuations if >= 1, else 1. A null Bristol is drawn as DEFAULT_BRISTOL with
 *    bristolAssumed = true and a HudItem 'unknown (drawn as type 4)'. Missing size
 *    classes use 'medium' with sizeAssumed = true.
 *  - Stool timing: evacuation starts are spread evenly over
 *    [timeToFirstS, timeToFirstS + activeEvacuationS] in real time (measured), falling
 *    back to modeled spacing when those are null. Each event's length and extrusion speed
 *    are authoritative and its duration is derived: t1 = t0 + lengthCm / extrusionSpeedCmS
 *    (capped at 20 s of sim time by raising the speed within its band, then beyond it if
 *    necessary; the HUD shows the registry band, not the cap).
 *  - Paper: one PaperEvent per wad, spread over the wrap-up. One FlushEvent at the end.
 *  - Combined sessions: when per-metric timestamps do not order urine and stool, urine
 *    comes first.
 *
 * ORDER. `events` is sorted by start time (t0 or t); ties by kind in the order
 * caption, urine, stool, paper, flush; then by source index. An event's position in
 * this array is its eventIndex everywhere (SimSnapshot, StoolBody).
 */
import type { DerivedSession, MetricDef, MetricKind } from './derived.ts'
import type { DatasetSettings } from './settings.ts'

export type Posture = 'standing' | 'seated'

/** Visual/material preset per Bristol type. */
export type StoolPreset =
  | 'pellets' // Bristol 1: separate hard lumps, free-fall
  | 'lumpy' // Bristol 2: lumpy sausage
  | 'log' // Bristol 3-4: smooth log; docks (reaches the water still attached) when longer than the drop
  | 'soft-blobs' // Bristol 5
  | 'mushy' // Bristol 6
  | 'liquid' // Bristol 7: fluid emitter

/** Piecewise-linear sample of a curve against sim time; t strictly increasing. */
export interface CurvePoint {
  t: number
  /** flow rate, mL/s, >= 0 */
  q: number
}

export interface UrineEvent {
  kind: 'urine'
  t0: number
  t1: number
  /** VoidRecord.index this event depicts */
  voidIndex: number
  /**
   * Volume the curve integrates to, mL. The measured void volume unless volumeMeasured is
   * false; then it is the drawing's modeled volume and must never be shown or summed as a
   * measurement.
   */
  volumeMl: number
  /**
   * false when the void had no usable measured volume and the stream is modeled: volumeMl
   * is then the drawing's modeled volume, DEFAULT_QAVG_ML_S times the flow time (the
   * measured active time / EXPECTED_ACTIVE_FLOW_RATIO, or DEFAULT_MODELED_FLOW_TIME_S
   * without one, shortened to a shorter recorded session length; bounded to 3 s ..
   * 120 s), avgFlowSource is 'default' and flowMeasured
   * false. Absent means true, for scripts written before the field existed. Anything that
   * reads volumeMl as a measurement must check it.
   */
  volumeMeasured?: boolean
  /**
   * Emission rate over sim time, first point at t0 and last at t1, both with q = 0.
   * The trapezoid integral equals volumeMl within 1%. Sim time advances at real speed
   * during the whole event (timeline slope 1), so mL/s keeps its meaning.
   */
  curve: CurvePoint[]
  /** Envelope over the unknown peak position, sampled at the same t as `curve`. */
  envelope: { lo: CurvePoint[]; hi: CurvePoint[] } | null
  /** effective exit area in mm^2 (modeled from body mass) */
  exitAreaMm2: number
  /** '#rrggbb' */
  colorHex: string
  /** false when the device gave no colour and DEFAULT_URINE_HEX was used */
  colorMeasured: boolean
  /**
   * The void's measured colour samples taken while the stream is drawn, so a renderer can
   * colour the stream from the series over time instead of one summary colour. offsetS is
   * seconds after t0 (sim time runs at real speed during the event, so t0 + offsetS is the
   * sample's sim time), 0 <= offsetS <= t1 - t0, non-decreasing; hex is '#rrggbb'
   * lowercase; at most MAX_COLOR_SAMPLES (64, src/contracts/derived.ts), spread evenly.
   * Empty when colorMeasured is false or no sample falls inside the drawn stream (draw
   * colorHex then). Whether the device's colour window lines up with the flow is not
   * documented, so a renderer holds the nearest sample rather than extrapolating.
   * Optional for older scripts.
   */
  colorSamples?: { offsetS: number; hex: string; kind: 'measured' }[]
  /**
   * true when Qavg and Qmax are BOTH device values and the void is drawn at the measured
   * flow (not capped); false means the peak, the average or both are not drawn as
   * measured. Read avgFlowSource, peakFlowSource and capped for which.
   */
  flowMeasured: boolean
  /**
   * How the event was placed on the timeline: 'delivered' (the row timestamp read as the
   * start), 'as-end' (the timestamp read as the end because the start reading overran the
   * session), 'fitted' (moved to fit the session) or 'none' (no timestamp; modeled
   * placement). Anything but 'delivered' is modeled timing. Optional for older scripts.
   */
  timing?: 'delivered' | 'as-end' | 'fitted' | 'none'
  /**
   * Where the average flow used for the curve came from. Optional for older scripts.
   * 'active-time' is a replay drawing rate, volume / active time: it is NOT the average
   * flow urine.flow.avg (which is measured, and null for such a void), it is lower than
   * it whenever the void paused, and it must never be shown under that metric id or as a
   * flow time. 'default' is an assumed rate.
   */
  avgFlowSource?: 'measured' | 'active-time' | 'default'
  /**
   * Where the peak flow the curve is built for came from: 'measured' (urine.flow.max) or
   * 'modeled' (average / DEFAULT_SHAPE_FACTOR, the default shape). About 18% of real flow
   * voids send an average without a peak: avgFlowSource 'measured' with peakFlowSource
   * 'modeled'. Optional for older scripts.
   */
  peakFlowSource?: 'measured' | 'modeled'
  /**
   * true when the flow time V / Qavg exceeds the replay's 120 s bound, so the whole volume
   * is drawn within it at a higher flow than measured (the measured values stay measured
   * on the HUD; the drawn ones are a drawing choice). Shortened gaps alone do not set it.
   * Optional for older scripts, where it was inferred from flowMeasured false with
   * avgFlowSource 'measured'.
   */
  capped?: boolean
}

export interface StoolEvent {
  kind: 'stool'
  t0: number
  /** t0 + lengthCm / extrusionSpeedCmS */
  t1: number
  /** 0-based evacuation number within the session */
  evacuationIndex: number
  bristol: number
  bristolAssumed: boolean
  sizeAssumed: boolean
  preset: StoolPreset
  /** modeled from the diameter class */
  diameterCm: number
  /** modeled total length of everything this event extrudes */
  lengthCm: number
  /** modeled central volume, mL (the session's volume split evenly across evacuations) */
  volumeMl: number
  /** number of separate bodies (pellets > 1; otherwise 1). Released evenly over [t0, t1]. */
  pieces: number
  /**
   * g/mL per piece, length === pieces; below 1 floats. 'mixed' buoyancy alternates
   * sinking and floating, starting with sinking, counted across the whole session.
   */
  pieceDensity: number[]
  /** cm/s */
  extrusionSpeedCmS: number
}

export interface PaperEvent {
  kind: 'paper'
  t: number
}

export interface FlushEvent {
  kind: 'flush'
  t: number
}

/** On-screen caption, e.g. the time-compressed waiting pre-roll. */
export interface CaptionEvent {
  kind: 'caption'
  t0: number
  t1: number
  text: string
}

export type ScriptEvent = UrineEvent | StoolEvent | PaperEvent | FlushEvent | CaptionEvent

/** One HUD readout. Every number on screen carries its provenance. */
export interface HudItem {
  /** metric id when it maps to the registry, else a local id prefixed 'hud.' */
  id: string
  label: string
  /** preformatted, e.g. '312', 'medium', '0.9 to 1.3', 'not measured' */
  value: string
  unit: string
  kind: MetricKind
  /** sim-time window in which to show it; omitted = whole replay */
  t0?: number
  t1?: number
}

export interface FlushScript {
  version: 1
  sessionId: string
  /**
   * 'made-up' for what-if scripts whose inputs were typed by the user (the playground);
   * skins then label measured-kind readouts as made-up inputs. Absent or 'device' for
   * scripts compiled from a session.
   */
  inputSource?: 'device' | 'made-up'
  /** fnv1a32(sessionId), see emission.ts. The only source of randomness. */
  seed: number
  posture: Posture
  dropHeightCm: number
  /** total sim length in seconds, including the synthetic outro and flush */
  durationS: number
  /** real session length: session.totalSessionS when non-null, else session.durationS */
  realDurationS: number
  /**
   * Map from sim seconds to real elapsed seconds, piecewise linear.
   * simT strictly increasing; realT non-decreasing; first point (0, 0); last point
   * (durationS, realDurationS). Slope is exactly 1 across every urine and stool event.
   * During the synthetic tail (flush, outro) realT is held at realDurationS.
   */
  timeline: { simT: number; realT: number }[]
  events: ScriptEvent[]
  hud: HudItem[]
  /** burned into every exported frame so the labels survive sharing */
  disclaimer: string
  /** true for synthetic data: every frame carries a DEMO watermark */
  demo: boolean
}

/** Everything compile needs besides the session. `demo` is REQUIRED so it cannot be dropped. */
export interface CompileContext {
  settings: DatasetSettings
  registry: MetricDef[]
  demo: boolean
}

/** Entry point implemented by src/script/index.ts. */
export type CompileFn = (session: DerivedSession, ctx: CompileContext) => FlushScript

/**
 * CLARIFICATIONS (after wave 1; no type changes):
 *  - A UrineEvent and a StoolEvent MAY overlap in sim time when measured timings overlap.
 *    Solvers emit for every active event, never for a single "current" one.
 *  - When physical events need more real time than realDurationS (zero-length MANUAL or
 *    APP_IMAGE sessions, or V/Qavg longer than the session), the timeline keeps slope 1
 *    until realT reaches realDurationS and is then HELD there. Skins label a held clock.
 *  - A synthetic intro with realT held at 0 (up to 1 s) is allowed, and the wrap-up may
 *    run up to 9 s of sim time so paper events stay readable.
 *  - Unknown buoyancy is drawn as sinking and sized with STOOL_DENSITY.mixed.
 *  - HudItem values that are text ("not measured") carry an empty unit.
 *  - MANUAL and APP_IMAGE sessions keep the same event structure (stool events, one
 *    flush); there is no static replay mode. A record the device did not produce (DerivedSession.type APP_IMAGE, MANUAL, or a type this version
 *    does not recognise, compared in upper case) gets a modeled HUD item
 *    hud.session.source ('Record source') and a caption at its first physical event that
 *    name the source; an unrecognised type is never echoed. With posture 'auto' such a
 *    session is drawn seated and the source item says the posture is assumed.
 */

/**
 * CLARIFICATIONS (after the review rounds; the rules above are amended as follows):
 *  - T = V / Qavg is drawn in full up to 120 s per void; a longer modeled void is drawn
 *    capped and says so with a modeled HUD item. Logs longer than 20 cm (MAX_STOOL_PIECE_CM) are drawn in
 *    pieces; a session draws at most 12 evacuations and the stool lane is capped at 80 s.
 *    Every cap that changes the picture relative to the numbers carries a modeled HUD item.
 *  - The tail after the FlushEvent is a 5 s flush plus a 2 s outro. Solvers read the flush
 *    window from the script (FlushEvent time to durationS minus the outro), never from a
 *    private constant, and must raise exactly one flush-start and one flush-end.
 *  - Local HUD ids in use: hud.urine.flow_curve, hud.urine.color, hud.urine.timing,
 *    hud.urine.peak_drawn, hud.urine.replay_length, hud.stool.timing, hud.stool.pieces,
 *    hud.stool.replay_speed, hud.stool.evacuations_drawn, hud.stool.paper_drawn,
 *    hud.session.clock, hud.session.source. Consumers render unknown HUD ids generically
 *    with their kind.
 *  - CompileContext has no inputSource: a caller that compiles made-up inputs sets
 *    FlushScript.inputSource = 'made-up' on the result.
 */

/**
 * MORE CLARIFICATIONS (round two):
 *  - A session draws at most 12 voids (same as the 12-evacuation cap); the rest are named
 *    by the modeled HUD item hud.urine.voids_drawn. Per-event fields describe drawn voids
 *    only; the session's metrics still count every void.
 *  - When the session length is unknown (DerivedSession.durationS is null), realDurationS
 *    is where the last event ends and hud.session.clock reads "not measured".
 *  - A HUD item whose value is a placeholder text ("not measured", "unavailable") never
 *    carries kind 'measured': a missing value is not a measurement. Use 'modeled' for a
 *    placeholder that stands in for a modeled or assumed quantity, and for a missing
 *    measured quantity emit the item with kind 'derived' and the text "not measured" so
 *    no measured badge is shown next to a value that does not exist.
 *  - A solver that applies the startTick catch-up (emission.ts) emits nothing before the
 *    start tick, or the early volume would count twice.
 */

/**
 * CONTRACT CHANGE (2026-12-11, owner decision "draw a modeled stream on combined visits
 * too"; flagged, additive):
 *  - UrineEvent gains the optional field volumeMeasured. A void without a usable volume
 *    is now drawn as a modeled stream instead of a caption only: one lobe at the default
 *    average flow DEFAULT_QAVG_ML_S (avgFlowSource 'default'), peak = average /
 *    DEFAULT_SHAPE_FACTOR (peakFlowSource 'modeled'), flowMeasured false, flow time from
 *    the measured active time (activeS / EXPECTED_ACTIVE_FLOW_RATIO) or
 *    DEFAULT_MODELED_FLOW_TIME_S (shortened to the recorded session length when that is
 *    known and shorter), bounded to 3 s .. 120 s. The void's measured colour is kept.
 *    volumeMl then carries the modeled volume, which only drawing (curve, water level,
 *    tint) may use; every readout says the volume is not measured. A device flow
 *    reported beside a rejected volume is never drawn, but stays a measurement in the
 *    readouts, and the caption then omits "and flow".
 *  - Older scripts without the field are read as volumeMeasured true. A validator accepts
 *    the field when it is a boolean; when it is false, avgFlowSource must be 'default'
 *    and flowMeasured false.
 */
