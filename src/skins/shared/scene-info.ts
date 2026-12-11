/**
 * Read-only facts about the scene that every skin labels the same way. Pure.
 */
import type { FlushScript, HudItem, UrineEvent } from '../../contracts/script.ts'
import { FluidKind, type SimSnapshot } from '../../contracts/sim.ts'
import { NON_AFFILIATION_SHORT, RECONSTRUCTION_NOTE } from '../../contracts/legal.ts'

/**
 * Burned in when a script arrives without a disclaimer (burned labels are never blank).
 * Same wording as the compiler's, from src/contracts/legal.ts (HON-06, MARK-01).
 */
export const FALLBACK_DISCLAIMER = `${RECONSTRUCTION_NOTE} ${NON_AFFILIATION_SHORT}`

/** The disclaimer a skin burns in: the script's own, else FALLBACK_DISCLAIMER. */
export function burnedDisclaimer(script: Pick<FlushScript, 'disclaimer'>): string {
  const raw = typeof script.disclaimer === 'string' ? script.disclaimer.trim() : ''
  return raw.length > 0 ? raw : FALLBACK_DISCLAIMER
}

/**
 * An origin marker is shown only while its event is still to come: once the stream or
 * the extruding body is on screen it shows the origin itself (and a label there would
 * be overdrawn by it), and after the last event the marker is clutter in the path of the
 * falling paper. A body still attached to the origin also hides the stool marker.
 */
export function originsVisible(script: FlushScript, snap: Pick<SimSnapshot, 't' | 'bodies'>): { urine: boolean; stool: boolean } {
  const t = snap.t
  const events = Array.isArray(script.events) ? script.events : []
  let urineAhead = false
  let stoolAhead = false
  let urineActive = false
  let stoolActive = false
  for (const e of events) {
    if (e.kind === 'urine') {
      if (t < e.t0 - 0.2) urineAhead = true
      else if (t <= e.t1 + 0.6) urineActive = true
    } else if (e.kind === 'stool') {
      if (t < e.t0 - 0.2) stoolAhead = true
      else if (t <= e.t1 + 0.6) stoolActive = true
    }
  }
  if ((snap.bodies ?? []).some((b) => b.attached)) stoolActive = true
  return { urine: urineAhead && !urineActive, stool: stoolAhead && !stoolActive }
}

/**
 * Session id the what-if playground compiles under (ui-core/replay/playground.ts).
 * @deprecated FlushScript.inputSource === 'made-up' is the signal now. The id is only a
 * fallback for scripts built before that field existed.
 */
export const PLAYGROUND_SESSION_ID = 'playground-what-if'

/**
 * True when the script was compiled from made-up inputs, not device values. The contract
 * field FlushScript.inputSource decides; only when it is absent does the deprecated
 * session-id check apply.
 */
export function inputsAreMadeUp(script: Pick<FlushScript, 'sessionId'> & { inputSource?: unknown }): boolean {
  if (script.inputSource === 'made-up') return true
  if (script.inputSource === 'device') return false
  // @deprecated fallback for scripts without inputSource
  return script.sessionId === PLAYGROUND_SESSION_ID
}

/**
 * Fallback threshold for solvers that do not report SimSnapshot.particlePool: this many
 * water particles at or below the surface means the pool itself is particle-resolved.
 */
export const DENSE_POOL_MIN_PARTICLES = 96

/**
 * True when the standing water is made of fluid particles, so a skin must blend them into
 * one body and must not draw a flat fill at waterLevel over them. SimSnapshot.particlePool
 * decides when the solver sets it; when it is absent the particle count is the heuristic.
 */
export function hasParticlePool(snap: Pick<SimSnapshot, 'fluid' | 'bowl'> & { particlePool?: unknown }): boolean {
  if (snap.particlePool === true) return true
  if (snap.particlePool === false) return false
  const f = snap.fluid
  if (!f) return false
  const n = Math.min(f.count, f.kind?.length ?? 0, f.y?.length ?? 0)
  const level = snap.bowl?.waterLevel ?? Number.NaN
  if (!Number.isFinite(level)) return false
  let pool = 0
  for (let i = 0; i < n; i++) {
    if (f.kind[i] === FluidKind.water && f.y[i]! <= level + 0.5) {
      pool++
      if (pool >= DENSE_POOL_MIN_PARTICLES) return true
    }
  }
  return false
}

/** Provenance as a skin labels it: 'input' replaces 'measured' for made-up inputs. */
export type DisplayKind = 'measured' | 'derived' | 'modeled' | 'input'

/**
 * True for a HUD value that stands in for a missing number: "not measured", "unavailable",
 * or either followed by a note ("not measured (default shown)").
 */
export function isPlaceholderValue(value: unknown): boolean {
  if (typeof value !== 'string') return false
  const v = value.trim().toLowerCase()
  return /^(not measured|unavailable)\b/.test(v)
}

/**
 * True for a HUD value that is only the dataset's reason for a missing number
 * ('poo.volume not present', 'not modeled for loose stool (Bristol 6 to 7)'): no digit outside
 * a note in parentheses, so nothing was modeled in its place. Such a row gets no badge (honesty-F9).
 */
export function isDatasetReason(value: unknown): boolean {
  if (typeof value !== 'string') return false
  const head = value.replace(/\([^)]*\)/g, '')
  // 'not reported; drawn with an assumed size class' says what was drawn instead: not just a reason
  return !/\d/.test(head) && /\bnot (present|reported|modeled)\b/i.test(head) && !/\b(drawn|assumed)\b/i.test(head)
}

/**
 * A HUD row's provenance as drawn: a DisplayKind, or 'none' for a missing value, which
 * shows its reason and no provenance badge (CONVENTIONS, honesty-F9).
 */
export type HudDisplayKind = DisplayKind | 'none'

/**
 * The provenance word to show for a HUD item. A made-up input is never called measured;
 * an unknown kind is shown as modeled, the most cautious label (derived.ts clarification).
 * When the item's value is given and is a placeholder text ("not measured", "unavailable")
 * on a measured or derived row, the result is 'none': a missing value is neither a
 * measurement nor a computation, so the skins draw its reason without a badge. A modeled
 * row keeps its badge (its text says what was modeled in place of the missing value),
 * unless its value is only a dataset reason with no number ('poo.volume not present').
 */
export function displayKind(kind: unknown, madeUp: boolean): DisplayKind
export function displayKind(kind: unknown, madeUp: boolean, value: unknown): HudDisplayKind
export function displayKind(kind: unknown, madeUp: boolean, value?: unknown): HudDisplayKind {
  if ((kind === 'measured' || kind === 'derived') && isPlaceholderValue(value)) return 'none'
  if (isDatasetReason(value)) return 'none'
  if (kind === 'measured') return madeUp ? 'input' : 'measured'
  if (kind === 'derived') return 'derived'
  return 'modeled'
}

/**
 * A HUD row as a skin draws it: kind replaced by its display kind (cast, as every skin
 * draws 'input' too), and badge false for a missing value ('none'), whose reason is drawn
 * without a provenance badge.
 */
export function withBadge<T extends HudItem>(h: T, k: HudDisplayKind): T & { badge: boolean } {
  return { ...h, kind: (k === 'none' ? h.kind : k) as HudItem['kind'], badge: k !== 'none' }
}

/** Local HUD ids the skins treat specially (script.ts clarifications). */
export const HUD_URINE_TIMING = 'hud.urine.timing'
export const HUD_SESSION_CLOCK = 'hud.session.clock'

/** Wording for a void drawn away from its delivered timestamp (mirrors the compiler's). */
const TIMING_TEXT: Readonly<Record<string, string>> = {
  none: 'not measured (modeled placement)',
  'as-end': 'timestamp read as the end of the void',
  fitted: 'placed to fit the session',
}

/**
 * The script's HUD items as every skin shows them. A void whose UrineEvent.timing is
 * present and not 'delivered' has modeled timing: its 'hud.urine.timing' row is always
 * shown as modeled, whatever kind it carries, and when an older or partial script lacks
 * that row for the event, one modeled row is added for the event's window. Never adds a
 * second row when the compiler already emitted one. Pure; does not mutate the script.
 */
export function hudWithProvenance(script: Pick<FlushScript, 'hud' | 'events'>): HudItem[] {
  const hud = (Array.isArray(script.hud) ? script.hud : []).filter((h): h is HudItem => !!h && typeof h === 'object')
  const out = hud.map((h) => (h.id === HUD_URINE_TIMING && h.kind !== 'modeled' ? { ...h, kind: 'modeled' as const } : h))
  const events = Array.isArray(script.events) ? script.events : []
  const urine = events.filter((e): e is UrineEvent => !!e && e.kind === 'urine')
  urine.forEach((e, i) => {
    if (e.timing === undefined || e.timing === 'delivered') return
    const covered = out.some((h) => {
      if (h.id !== HUD_URINE_TIMING) return false
      const lo = typeof h.t0 === 'number' && Number.isFinite(h.t0) ? h.t0 : -Infinity
      const hi = typeof h.t1 === 'number' && Number.isFinite(h.t1) ? h.t1 : Infinity
      return lo <= e.t1 && hi >= e.t0
    })
    if (covered) return
    out.push({
      id: HUD_URINE_TIMING,
      label: urine.length > 1 ? `Void timing (void ${i + 1})` : 'Void timing',
      value: TIMING_TEXT[e.timing] ?? 'modeled placement',
      unit: '',
      kind: 'modeled',
      t0: e.t0,
      t1: e.t1,
    })
  })
  return out
}

/**
 * False when the real session length is unknown: the compiler then labels the real clock
 * 'not measured' (a 'hud.session.clock' row), or the script carries no usable real
 * duration. A skin then shows the real clock as "not measured", never 0:00 or NaN.
 */
export function realClockMeasured(script: Pick<FlushScript, 'hud' | 'realDurationS'>): boolean {
  const d = script.realDurationS as unknown
  if (typeof d !== 'number' || !Number.isFinite(d) || d < 0) return false
  const hud = Array.isArray(script.hud) ? script.hud : []
  return !hud.some((h) => !!h && h.id === HUD_SESSION_CLOCK && typeof h.value === 'string' && /^\s*not measured/i.test(h.value))
}

/** Text for the real clock when it is not measured. */
export const REAL_CLOCK_NOT_MEASURED = 'not measured'

/** Height above bowl.waterLevel (cm) within which urine and liquid stool count as pooled. */
export const POOLED_ABOVE_LEVEL_CM = 0.3

/**
 * With a particle pool: true for a particle that belongs to the standing water body
 * (every water particle, and urine or liquid stool that has reached the surface), false
 * for what is still in the air (the stream, splash, droplets). Skins draw the pooled ones
 * as one blended body and the rest individually.
 */
export function isPooledParticle(kind: number, y: number, waterLevel: number): boolean {
  if (kind === FluidKind.water) return true
  if (kind === FluidKind.urine || kind === FluidKind.liquidStool) {
    return Number.isFinite(y) && Number.isFinite(waterLevel) && y <= waterLevel + POOLED_ABOVE_LEVEL_CM
  }
  return false
}

/**
 * Radius growth for pooled urine and liquid stool drawn as a cloud in a particle pool.
 * Their particles are smaller and sparser than the water's, so they need a larger
 * growth than the water body (1.7) to merge instead of reading as speckle.
 */
export const POOLED_CLOUD_GROW = 3

/** World-to-screen mapping a skin passes to traceUnion. */
export interface UnionMap {
  x(cm: number): number
  y(cm: number): number
  len(cm: number): number
}

/**
 * Adds one circle per particle to the current path (no beginPath, no fill), radius
 * r * grow on screen but at least minPx. Filled once with the nonzero rule, overlapping
 * circles merge into a single body with uniform alpha. Non-finite particles are skipped.
 */
export function traceUnion(
  ctx: Pick<CanvasRenderingContext2D, 'moveTo' | 'arc'>,
  f: Pick<SimSnapshot['fluid'], 'x' | 'y' | 'r'>,
  idx: readonly number[],
  map: UnionMap,
  grow: number,
  minPx: number,
): void {
  for (const i of idx) {
    const wx = f.x[i]
    const wy = f.y[i]
    if (wx === undefined || wy === undefined || !Number.isFinite(wx) || !Number.isFinite(wy)) continue
    const rr = f.r[i]
    const x = map.x(wx)
    const y = map.y(wy)
    const r = Math.max(minPx, map.len((rr !== undefined && Number.isFinite(rr) && rr > 0 ? rr : 0.2) * grow))
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(r)) continue
    ctx.moveTo(x + r, y)
    ctx.arc(x, y, r, 0, Math.PI * 2)
  }
}

/**
 * The top edge of a particle body on screen, as polylines (one per contiguous run of
 * columns). Particles are binned into columns binPx wide; each column contributes the
 * highest point of its circles (radius r * grow, at least minPx). A gap of more than one
 * empty column starts a new run, so separate bodies keep separate surfaces. Lets a skin
 * stroke the pool's own surface instead of a flat line at bowl.waterLevel.
 */
export function poolSurface(
  f: Pick<SimSnapshot['fluid'], 'x' | 'y' | 'r'>,
  idx: readonly number[],
  map: UnionMap,
  grow: number,
  minPx: number,
  binPx: number,
): { x: number; y: number }[][] {
  const bin = Math.max(1, binPx)
  const top = new Map<number, number>()
  for (const i of idx) {
    const wx = f.x[i]
    const wy = f.y[i]
    if (wx === undefined || wy === undefined || !Number.isFinite(wx) || !Number.isFinite(wy)) continue
    const rr = f.r[i]
    const x = map.x(wx)
    const r = Math.max(minPx, map.len((rr !== undefined && Number.isFinite(rr) && rr > 0 ? rr : 0.2) * grow))
    const y = map.y(wy) - r
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue
    // a circle spans several columns; credit each with its height there
    const c0 = Math.floor((x - r) / bin)
    const c1 = Math.floor((x + r) / bin)
    for (let c = c0; c <= c1 && c - c0 < 4096; c++) {
      const cx = (c + 0.5) * bin
      const dx = Math.min(r, Math.abs(cx - x))
      const yc = map.y(wy) - Math.sqrt(Math.max(0, r * r - dx * dx))
      const prev = top.get(c)
      if (prev === undefined || yc < prev) top.set(c, yc)
    }
  }
  const cols = [...top.keys()].sort((a, b) => a - b)
  const runs: { x: number; y: number }[][] = []
  let run: { x: number; y: number }[] = []
  let last = Number.NaN
  for (const c of cols) {
    if (run.length > 0 && c - last > 2) {
      runs.push(run)
      run = []
    }
    run.push({ x: (c + 0.5) * bin, y: top.get(c)! })
    last = c
  }
  if (run.length > 0) runs.push(run)
  return runs
}

/**
 * The level that separates pooled from airborne particles in a particle pool. A particle
 * solver's free surface need not sit at the analytic bowl.waterLevel (it sloshes, and
 * the solver may compute the level differently), so this is the higher of the two:
 * bowl.waterLevel, or the 95th percentile of the water particles' heights. Urine resting
 * on the particle surface then counts as pooled instead of being drawn as stream drops.
 */
export function poolLevel(snap: Pick<SimSnapshot, 'fluid' | 'bowl'>): number {
  const base = Number.isFinite(snap.bowl?.waterLevel) ? snap.bowl.waterLevel : Number.NEGATIVE_INFINITY
  const f = snap.fluid
  if (!f) return Number.isFinite(base) ? base : 0
  const n = Math.max(0, Math.min(f.count | 0, f.kind?.length ?? 0, f.y?.length ?? 0))
  const ys: number[] = []
  for (let i = 0; i < n; i++) {
    const y = f.y[i]!
    if (f.kind[i] === FluidKind.water && Number.isFinite(y)) ys.push(y)
  }
  if (ys.length === 0) return Number.isFinite(base) ? base : 0
  ys.sort((a, b) => a - b)
  const p95 = ys[Math.min(ys.length - 1, Math.floor(ys.length * 0.95))]!
  return Math.max(base, p95)
}
