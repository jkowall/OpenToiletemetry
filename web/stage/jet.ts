import { urineRateAt, urineSpeedCmS } from '../../src/contracts/emission.ts'
import type { FlushScript, UrineEvent } from '../../src/contracts/script.ts'
import type { SceneGeometry } from '../../src/contracts/sim.ts'
import { seatPort } from './origin.ts'
import { URINE_ANGLE_RAD } from '../../src/sim/geometry.ts'
import { GRAVITY } from '../../src/sim/stool.ts'
import { DEPTH_SCALE, SEAT_RISE, ringAt, wallDepthAt, type ProfileRing } from './profile.ts'

/** Retarded-time samples. Each parcel keeps the velocity it had when it left
 * the aperture, including while the source is paused or the event has ended. */
function sampleJet(event: UrineEvent, now: number, script: FlushScript, geometry: SceneGeometry,
  level: number, rings: readonly ProfileRing[]) {
  const seated = script.posture === 'seated'
  const angle = URINE_ANGLE_RAD[script.posture]
  const rim = rings[rings.length - 1]!
  const port = seatPort(rim, geometry.stoolOrigin.x)
  const originY = port.y
  const fall = Math.max(.001, originY - level)
  const maxAge = Math.sqrt(2 * fall / GRAVITY)
  const ring = { x: 0, y: 0, r: 0 }
  const cos = Math.cos(angle), sin = Math.sin(angle)
  function point(age: number) {
    const emitted = now - age
    const q = urineRateAt(event, emitted)
    const speed = urineSpeedCmS(q, event.exitAreaMm2)
    const vx = speed * cos, vy = speed * sin
    const drop = (GRAVITY * age * .5 - vy) * age
    const f = Math.min(1, drop / fall)
    const y = originY - drop
    let z = port.z + (-1.20 - port.z) * f * Math.min(1, speed / 58)
    let x = port.x - vx * age - (seated ? 2.75 * Math.sin(f * 1.55) : 0)
    let wall = false
    if (y <= rim.y) {
      ringAt(rings, y, ring)
      // Carry the ballistic path's longitudinal wall contact into the lofted
      // basin. A parcel at the wall follows the glaze at the same x and y.
      const dx = x - ring.x
      const radius = Math.hypot(dx, z / DEPTH_SCALE)
      const inner = Math.max(0, ring.r - .65)
      const lateral = Math.sign(z) * wallDepthAt(ring, dx / Math.max(.001, radius))
      const near = Math.min(1, Math.max(0, (radius / Math.max(.001, inner) - .7) / .3))
      z += (radius / ring.r * lateral - z) * near * near * (3 - 2*near)
      if (radius > inner) {
        x = ring.x + dx * inner / radius
        z *= inner / radius
        wall = true
      }
    }
    return { age, x, y, z, wall, f, q, speed: Math.hypot(vx, vy - GRAVITY * age) }
  }
  // A faster parcel can overtake an earlier trickle. Inspect the whole flight
  // window, splitting the mesh at each crossing instead of assuming one front.
  const samples = [point(0)]
  let previous = samples[0]!
  let hit: typeof previous | undefined
  for (let i = 1; i <= 64; i++) {
    const next = point(maxAge * i / 64)
    if ((previous.y > level) !== (next.y > level)) {
      let lo = previous.age, hi = next.age
      for (let j = 0; j < 10; j++) {
        const age = (lo + hi) / 2
        if ((point(age).y > level) === (previous.y > level)) lo = age
        else hi = age
      }
      const crossing = point((lo + hi) / 2)
      crossing.y = level
      samples.push(crossing)
      if (crossing.q > (hit?.q ?? 0)) hit = crossing
    }
    samples.push(next)
    previous = next
  }
  return { samples, point, maxAge, hit }
}

type History = ReturnType<typeof sampleJet>
const histories = new WeakMap<UrineEvent, {
  now: number; posture: FlushScript['posture']; geometry: SceneGeometry; level: number
  rings: readonly ProfileRing[]; history: History
}>()

// The pool, aperture and tube read the same immutable centreline for a frame.
export function urinePath(event: UrineEvent, now: number, script: FlushScript, geometry: SceneGeometry,
  level: number, rings: readonly ProfileRing[]): History {
  const cached = histories.get(event)
  if (cached && cached.now === now && cached.posture === script.posture &&
    cached.geometry === geometry && cached.level === level && cached.rings === rings) return cached.history
  const history = sampleJet(event, now, script, geometry, level, rings)
  histories.set(event, { now, posture: script.posture, geometry, level, rings, history })
  return history
}

export function maxFlightTime(geometry: SceneGeometry, level: number): number {
  return Math.sqrt(2 * Math.max(0, (geometry.rimY + SEAT_RISE) - level) / GRAVITY)
}

interface DribbleWindow { start: number; end: number }
const lobes = new WeakMap<UrineEvent, DribbleWindow[]>()

/** Only the last fraction of each positive lobe separates into falling beads. */
export function dribbleWindows(event: UrineEvent): readonly DribbleWindow[] {
  const cached = lobes.get(event)
  if (cached) return cached
  const windows: DribbleWindow[] = []
  let start = event.t0
  for (let i = 1; i < event.curve.length; i++) {
    const a = event.curve[i - 1]!, b = event.curve[i]!
    if (a.q === 0) start = a.t
    if (a.q <= 0 && b.q <= 0) continue
    if (b.q === 0 || i === event.curve.length - 1) {
      const width = Math.min(.11, .25 * (b.t - start))
      windows.push({ start: b.t - width, end: b.t })
    }
  }
  lobes.set(event, windows)
  return windows
}
