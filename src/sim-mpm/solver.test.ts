/**
 * Full runs of the three fixture scripts at the default resolution. Each script is run
 * once, start to end, and every assertion below reads from that one recording.
 */
import { beforeAll, describe, expect, it } from 'vitest'
import { startTick } from '../contracts/emission.ts'
import { STOOL_DENSITY } from '../contracts/models.ts'
import type { StoolEvent, UrineEvent } from '../contracts/script.ts'
import { createBowl } from './geometry.ts'
import { FIXTURE_SCRIPTS, createMpmSolver, MPM_SOLVER_ID, MPM_SOLVER_REVISION } from './index.ts'
import { SLAB_THICKNESS_CM, SOUND_SPEED_CM_S } from './params.ts'
import { runScript } from './test-support.ts'
import type { RunRecord } from './test-support.ts'

const RUN_TIMEOUT_MS = 180_000

const [standingVoid, seatedLog, seatedPellets] = FIXTURE_SCRIPTS as [
  (typeof FIXTURE_SCRIPTS)[number],
  (typeof FIXTURE_SCRIPTS)[number],
  (typeof FIXTURE_SCRIPTS)[number],
]

const records = new Map<string, RunRecord>()
function record(id: string): RunRecord {
  const rec = records.get(id)
  if (!rec) throw new Error(`no recording for ${id}`)
  return rec
}

beforeAll(() => {
  for (const script of FIXTURE_SCRIPTS) records.set(script.sessionId, runScript(script))
}, RUN_TIMEOUT_MS)

describe('solver identity', () => {
  it('is the mpm2d solver, revision 2 (flush window from the script, long logs in pieces, urine catch-up)', () => {
    const solver = createMpmSolver()
    expect(solver.id).toBe('mpm2d')
    expect(solver.revision).toBe(2)
    expect(MPM_SOLVER_ID).toBe('mpm2d')
    expect(MPM_SOLVER_REVISION).toBe(2)
  })
})

describe.each(FIXTURE_SCRIPTS.map((s) => s.sessionId))('full run of %s', (id) => {
  it('never produces NaN or Infinity', () => {
    const rec = record(id)
    expect(rec.counts).toHaveLength(rec.ticks)
    expect(rec.nonFiniteParticleValues).toBe(0)
    expect(rec.nonFiniteSnapshotValues).toBe(0)
    expect(Number.isFinite(rec.peakRmsSpeed)).toBe(true)
    expect(Number.isFinite(rec.worstMassError)).toBe(true)
  })

  it('needs neither the velocity fuse nor a deformation reset', () => {
    const d = record(id).end.diagnostics
    expect(d.velocityFuseTrips).toBe(0)
    expect(d.deformationResets).toBe(0)
  })

  it('conserves mass: particles only leave through the flush drain', () => {
    const rec = record(id)
    // every tick: initial + emitted - flushed = live, and mass in - mass out = mass present
    expect(rec.worstCountError).toBe(0)
    expect(rec.worstMassError).toBeLessThan(1e-5)
    expect(rec.end.diagnostics.droppedByCap).toBe(0)
    // before the flush the count never goes down
    for (let k = 1; k < rec.flushTick; k++) {
      expect(rec.counts[k]!).toBeGreaterThanOrEqual(rec.counts[k - 1]!)
    }
    expect(rec.preFlush!.diagnostics.flushedParticles).toBe(0)
    expect(rec.preFlush!.diagnostics.massOut).toBe(0)
    expect(rec.end.diagnostics.flushedParticles).toBeGreaterThan(0)
  })

  it('keeps kinetic energy bounded and comes to rest', () => {
    const rec = record(id)
    // root-mean-square speed stays well under the artificial speed of sound at all times
    expect(rec.peakRmsSpeed).toBeLessThan(0.5 * SOUND_SPEED_CM_S)
    // and the refilled pool is quiet at the end
    expect(rec.endRmsSpeed).toBeLessThan(2)
  })

  it('flushes everything away and resets the water level', () => {
    const rec = record(id)
    const d = rec.end.diagnostics
    expect(d.particleCount).toBe(d.initialParticles)
    expect(Math.abs(rec.end.waterLevel)).toBeLessThan(0.1)
    expect(rec.end.flush).toBe(0)
    expect(rec.end.bodies).toBe(0)
    expect(rec.end.paper).toBe(0)
    expect(rec.end.turbidity).toBe(0)
    const starts = rec.fx.filter((e) => e.type === 'flush-start')
    const ends = rec.fx.filter((e) => e.type === 'flush-end')
    expect(starts).toHaveLength(1)
    expect(starts[0]!.tick).toBe(rec.flushTick)
    expect(ends).toHaveLength(1)
    expect(ends[0]!.tick).toBeGreaterThan(rec.flushTick)
  })

  it('stays inside the particle budget and reports its grid', () => {
    const rec = record(id)
    const d = rec.end.diagnostics
    expect(rec.peakParticles).toBeLessThanOrEqual(d.maxParticles)
    expect(d.cellSizeCm).toBe(0.5)
    expect(d.substepsPerTick).toBe(27)
    expect(d.gridWidth * d.gridHeight).toBeGreaterThan(0)
  })

  it('emits the urine volume of every void within 5% (modeled slab thickness)', () => {
    const rec = record(id)
    const pre = rec.preFlush!
    rec.script.events.forEach((ev, index) => {
      if (ev.kind !== 'urine') return
      const urine: UrineEvent = ev
      // what the emitter says it released
      const reported = pre.diagnostics.urineEmittedMl[index]!
      expect(Math.abs(reported - urine.volumeMl) / urine.volumeMl).toBeLessThan(0.05)
      // and independently: urine particles in the scene times the area and thickness each stands for
      const particles = pre.urineParticlesBySrc.get(index) ?? 0
      const counted = particles * pre.diagnostics.urineParticleAreaCm2 * pre.diagnostics.slabThicknessCm
      expect(Math.abs(counted - urine.volumeMl) / urine.volumeMl).toBeLessThan(0.05)
    })
    expect(pre.diagnostics.slabThicknessCm).toBe(SLAB_THICKNESS_CM)
  })

  it('raises rate limited stream and splash effects', () => {
    const rec = record(id)
    const hasUrine = rec.script.events.some((e) => e.kind === 'urine')
    for (const type of ['stream-hit', 'splash'] as const) {
      const ticks = rec.fx.filter((e) => e.type === type).map((e) => e.tick)
      for (let k = 1; k < ticks.length; k++) expect(ticks[k]! - ticks[k - 1]!).toBeGreaterThanOrEqual(10)
    }
    const hits = rec.fx.filter((e) => e.type === 'stream-hit')
    if (hasUrine) expect(hits.length).toBeGreaterThan(10)
    else expect(hits).toHaveLength(0)
    for (const e of rec.fx) {
      expect(e.strength).toBeGreaterThanOrEqual(0)
      expect(e.strength).toBeLessThanOrEqual(1)
    }
  })
})

describe('standing void', () => {
  it('raises the water level by the emitted volume', () => {
    const rec = record(standingVoid.sessionId)
    const urine = standingVoid.events.find((e) => e.kind === 'urine') as UrineEvent
    const bowl = createBowl(standingVoid.dropHeightCm)
    const expected = bowl.levelForArea(bowl.areaBelow(0) + urine.volumeMl / SLAB_THICKNESS_CM)
    expect(expected).toBeGreaterThan(0.4)
    expect(Math.abs(rec.preFlush!.waterLevel - expected)).toBeLessThan(0.15)
  })

  it('the stream reaches the pool only after the fall from above the rim', () => {
    const rec = record(standingVoid.sessionId)
    const urine = standingVoid.events.find((e) => e.kind === 'urine') as UrineEvent
    const first = rec.fx.find((e) => e.type === 'stream-hit')!
    // 45 cm of fall takes at least 0.15 s even with the exit speed added
    expect(first.tick).toBeGreaterThan(startTick(urine) + 18)
    expect(first.tick).toBeLessThan(startTick(urine) + 120)
    expect(Math.abs(first.x)).toBeLessThan(10)
  })
})

describe('seated log (sinking density)', () => {
  it('hangs from the origin, drops, and ends below the rim and under the water', () => {
    const rec = record(seatedLog.sessionId)
    const pre = rec.preFlush!
    const log = seatedLog.events.find((e) => e.kind === 'stool') as StoolEvent
    const index = seatedLog.events.indexOf(log)
    expect(log.pieceDensity[0]).toBe(STOOL_DENSITY.sinking)
    expect(pre.bodies.length).toBeGreaterThanOrEqual(1)
    let segments = 0
    let minX = Infinity
    let maxX = -Infinity
    for (const body of pre.bodies) {
      expect(body.eventIndex).toBe(index)
      expect(body.bristol).toBe(4)
      expect(body.attached).toBe(false)
      expect(body.submerged).toBeGreaterThan(0.95)
      for (let k = 0; k < body.segments; k++) {
        segments++
        // below the rim
        expect(body.y[k]! + body.r[k]!).toBeLessThan(seatedLog.dropHeightCm)
        // below the water surface
        expect(body.y[k]!).toBeLessThan(pre.waterLevel)
        // inside the bowl
        expect(body.y[k]!).toBeGreaterThan(-9)
        // radius close to the modeled one
        expect(body.r[k]!).toBeGreaterThan(0.6 * 0.5 * log.diameterCm)
        expect(body.r[k]!).toBeLessThan(1.6 * 0.5 * log.diameterCm)
        minX = Math.min(minX, body.x[k]!)
        maxX = Math.max(maxX, body.x[k]!)
      }
    }
    expect(segments).toBeGreaterThanOrEqual(4)
    // it deformed: extruded as a vertical column, it now lies bent along the bowl
    expect(maxX - minX).toBeGreaterThan(1.5)
    // one plop when it reaches the water, and the displaced water raised the level
    expect(rec.fx.filter((e) => e.type === 'plop').length).toBeGreaterThanOrEqual(1)
    expect(pre.waterLevel).toBeGreaterThan(1)
  })

  it('drops the two wads of paper onto the water', () => {
    const rec = record(seatedLog.sessionId)
    expect(rec.preFlush!.paper).toBe(2)
    const drops = rec.fx.filter((e) => e.type === 'paper-drop')
    expect(drops).toHaveLength(2)
    const paperEvents = seatedLog.events.filter((e) => e.kind === 'paper')
    drops.forEach((drop, k) => {
      // raised on landing, after the drop from the seat
      expect(drop.tick).toBeGreaterThan(startTick(paperEvents[k]!))
      expect(drop.tick).toBeLessThan(startTick(paperEvents[k]!) + 120)
    })
  })
})

describe('seated pellets (mixed buoyancy)', () => {
  it('sinking pieces end under the surface and floating pieces near it', () => {
    const rec = record(seatedPellets.sessionId)
    const pre = rec.preFlush!
    const ev = seatedPellets.events.find((e) => e.kind === 'stool') as StoolEvent
    expect(pre.bodies).toHaveLength(ev.pieces)
    expect(new Set(pre.bodies.map((b) => b.id)).size).toBe(ev.pieces)
    const meanY = (k: number) => {
      const b = pre.bodies[k]!
      return b.y.reduce((s, v) => s + v, 0) / b.segments
    }
    const sinkers: number[] = []
    const floaters: number[] = []
    pre.bodies.forEach((body, k) => {
      expect(body.bristol).toBe(1)
      expect(body.attached).toBe(false)
      for (let s = 0; s < body.segments; s++) {
        expect(body.y[s]! + body.r[s]!).toBeLessThan(seatedPellets.dropHeightCm)
      }
      if (ev.pieceDensity[k]! > 1) sinkers.push(meanY(k))
      else floaters.push(meanY(k))
    })
    expect(sinkers).toHaveLength(2)
    expect(floaters).toHaveLength(2)
    // every sinking piece is fully under the surface, the first one down in the sump
    for (const y of sinkers) expect(y).toBeLessThan(pre.waterLevel - 0.75)
    expect(Math.min(...sinkers)).toBeLessThan(-5)
    // floating pieces stay within a body diameter of the surface
    for (const y of floaters) expect(Math.abs(y - pre.waterLevel)).toBeLessThan(1.5)
    // and each floating piece is above every sinking piece
    expect(Math.min(...floaters)).toBeGreaterThan(Math.max(...sinkers))
    // four plops, one per piece
    expect(rec.fx.filter((e) => e.type === 'plop')).toHaveLength(4)
  })
})
