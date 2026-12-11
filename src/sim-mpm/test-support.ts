/**
 * Shared helpers for the MPM solver tests: run a script headless and record what the
 * assertions need. Test-only; nothing in the solver imports this file.
 */
import { startTick, totalTicks } from '../contracts/emission.ts'
import type { FlushScript } from '../contracts/script.ts'
import type { SimFx, SimSnapshot } from '../contracts/sim.ts'
import { createMpmSolver } from './solver.ts'
import type { MpmDiagnostics, MpmSolver, MpmSolverOptions } from './solver.ts'

export interface BodyRecord {
  id: number
  eventIndex: number
  bristol: number
  segments: number
  x: number[]
  y: number[]
  r: number[]
  attached: boolean
  submerged: number
}

export interface RunRecord {
  script: FlushScript
  ticks: number
  flushTick: number
  /** hash after every `hashEvery` ticks, in order */
  hashes: string[]
  /** every effect raised, tagged with the tick whose step raised it */
  fx: (SimFx & { tick: number })[]
  /** particle count after every tick */
  counts: number[]
  /** largest count mismatch |initial + emitted - flushed - count| seen at any tick */
  worstCountError: number
  /** largest relative mass mismatch |massIn - massOut - totalMass| / massIn at any tick */
  worstMassError: number
  /** NaN or infinite particle values summed over all ticks */
  nonFiniteParticleValues: number
  /** NaN or infinite values found in snapshots (checked every `snapshotEvery` ticks) */
  nonFiniteSnapshotValues: number
  /** highest root-mean-square speed over the run, cm/s */
  peakRmsSpeed: number
  /** root-mean-square speed after the last tick, cm/s */
  endRmsSpeed: number
  peakParticles: number
  /** state after the last tick before the flush starts */
  preFlush: {
    waterLevel: number
    bodies: BodyRecord[]
    paper: number
    urineParticlesBySrc: Map<number, number>
    liquidStoolParticles: number
    turbidity: number
    diagnostics: MpmDiagnostics
  } | null
  end: {
    waterLevel: number
    flush: number
    bodies: number
    paper: number
    turbidity: number
    tintHex: string
    diagnostics: MpmDiagnostics
  }
}

export function copyBodies(snap: SimSnapshot): BodyRecord[] {
  return snap.bodies.map((b) => ({
    id: b.id,
    eventIndex: b.eventIndex,
    bristol: b.bristol,
    segments: b.segments,
    x: Array.from(b.x.subarray(0, b.segments)),
    y: Array.from(b.y.subarray(0, b.segments)),
    r: Array.from(b.r.subarray(0, b.segments)),
    attached: b.attached,
    submerged: b.submerged,
  }))
}

/** Count of NaN or infinite numbers anywhere in a snapshot. */
export function nonFiniteInSnapshot(snap: SimSnapshot): number {
  let bad = 0
  const check = (v: number) => {
    if (!Number.isFinite(v)) bad++
  }
  const f = snap.fluid
  for (let i = 0; i < f.count; i++) {
    check(f.x[i]!)
    check(f.y[i]!)
    check(f.vx[i]!)
    check(f.vy[i]!)
    check(f.r[i]!)
  }
  for (const b of snap.bodies) {
    check(b.submerged)
    for (let k = 0; k < b.segments; k++) {
      check(b.x[k]!)
      check(b.y[k]!)
      check(b.r[k]!)
    }
  }
  for (const p of snap.paper) {
    check(p.x)
    check(p.y)
    check(p.angle)
    check(p.soaked)
  }
  check(snap.t)
  check(snap.urineRate)
  check(snap.bowl.waterLevel)
  check(snap.bowl.turbidity)
  check(snap.bowl.flush)
  for (const e of snap.fx) {
    check(e.x)
    check(e.y)
    check(e.strength)
  }
  return bad
}

export function flushTickOf(script: FlushScript): number {
  const events = Array.isArray(script.events) ? script.events : []
  const flush = events.find((e) => e && e.kind === 'flush')
  return flush ? startTick(flush) : -1
}

export function rmsSpeed(d: MpmDiagnostics): number {
  return d.totalMass > 0 ? Math.sqrt((2 * d.kineticEnergy) / d.totalMass) : 0
}

/** Run a whole script and record everything the tests assert on. */
export function runScript(
  script: FlushScript,
  opts: MpmSolverOptions & { hashEvery?: number; snapshotEvery?: number; solver?: MpmSolver } = {},
): RunRecord {
  const solver = opts.solver ?? createMpmSolver(opts)
  solver.reset(script)
  const ticks = totalTicks(script.durationS)
  const flushTick = flushTickOf(script)
  const hashEvery = opts.hashEvery ?? 0
  const snapshotEvery = opts.snapshotEvery ?? 5
  const rec: RunRecord = {
    script,
    ticks,
    flushTick,
    hashes: [],
    fx: [],
    counts: [],
    worstCountError: 0,
    worstMassError: 0,
    nonFiniteParticleValues: 0,
    nonFiniteSnapshotValues: 0,
    peakRmsSpeed: 0,
    endRmsSpeed: 0,
    peakParticles: 0,
    preFlush: null,
    end: {
      waterLevel: 0,
      flush: 0,
      bodies: 0,
      paper: 0,
      turbidity: 0,
      tintHex: '',
      diagnostics: solver.diagnostics(),
    },
  }
  for (let k = 0; k < ticks; k++) {
    solver.step()
    const tick = k + 1
    const d = solver.diagnostics()
    rec.counts.push(d.particleCount)
    rec.nonFiniteParticleValues += d.nonFiniteValues
    const countError = Math.abs(d.initialParticles + d.emittedParticles - d.flushedParticles - d.particleCount)
    if (countError > rec.worstCountError) rec.worstCountError = countError
    const massError = Math.abs(d.massIn - d.massOut - d.totalMass) / d.massIn
    if (!(massError <= rec.worstMassError)) rec.worstMassError = massError
    const v = rmsSpeed(d)
    if (!(v <= rec.peakRmsSpeed)) rec.peakRmsSpeed = v
    if (d.particleCount > rec.peakParticles) rec.peakParticles = d.particleCount

    const snap = solver.snapshot()
    for (const e of snap.fx) rec.fx.push({ ...e, tick: k })
    if (tick % snapshotEvery === 0 || tick === flushTick || tick === ticks) {
      rec.nonFiniteSnapshotValues += nonFiniteInSnapshot(snap)
    }
    if (hashEvery > 0 && tick % hashEvery === 0) rec.hashes.push(solver.hash())

    if (tick === flushTick) {
      const bySrc = new Map<number, number>()
      let liquid = 0
      const f = snap.fluid
      for (let i = 0; i < f.count; i++) {
        if (f.kind[i] === 0) bySrc.set(f.src[i]!, (bySrc.get(f.src[i]!) ?? 0) + 1)
        else if (f.kind[i] === 3) liquid++
      }
      rec.preFlush = {
        waterLevel: snap.bowl.waterLevel,
        bodies: copyBodies(snap),
        paper: snap.paper.length,
        urineParticlesBySrc: bySrc,
        liquidStoolParticles: liquid,
        turbidity: snap.bowl.turbidity,
        diagnostics: d,
      }
    }
    if (tick === ticks) {
      rec.endRmsSpeed = v
      rec.end = {
        waterLevel: snap.bowl.waterLevel,
        flush: snap.bowl.flush,
        bodies: snap.bodies.length,
        paper: snap.paper.length,
        turbidity: snap.bowl.turbidity,
        tintHex: snap.bowl.tintHex,
        diagnostics: d,
      }
    }
  }
  return rec
}
