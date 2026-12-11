/**
 * Headless benchmark for the experimental MPM solver. Not part of the app.
 *
 *   node src/sim-mpm/bench.ts                 fixtures at the default cell size
 *   node src/sim-mpm/bench.ts 0.5 0.75 1.0    fixtures at several cell sizes
 *   node src/sim-mpm/bench.ts --stress        also the out-of-range stress scripts
 *
 * Prints one line per run: ticks per second of wall time (real time needs 120), the
 * peak particle count, grid size, substeps, and the solver's own health counters.
 * The only clock use in this directory is here; the solver itself never reads one.
 */
import { TICKS_PER_SECOND, totalTicks } from '../contracts/emission.ts'
import type { FlushScript } from '../contracts/script.ts'
import { fixtureScript, fixtureStoolEvent, fixtureUrineEvent, FIXTURE_SCRIPTS } from './fixtures.ts'
import { createMpmSolver } from './solver.ts'

interface BenchRow {
  script: string
  cellSizeCm: number
  grid: string
  substeps: number
  ticks: number
  wallS: number
  ticksPerS: number
  realTimeFactor: number
  worstTickMs: number
  peakParticles: number
  peakRmsSpeed: number
  fuseTrips: number
  resets: number
  nonFinite: number
  dropped: number
}

/** Scripts well outside what the compiler produces, to show where the model stops being valid. */
function stressScripts(): FlushScript[] {
  return [
    fixtureScript({
      sessionId: 'stress-strong-void-standing-40cm',
      posture: 'standing',
      dropHeightCm: 40,
      events: [fixtureUrineEvent({ t0: 0.5, volumeMl: 700, qAvg: 35 })],
      flushT: 23,
    }),
    fixtureScript({
      sessionId: 'stress-liquid-300cm-s',
      posture: 'seated',
      dropHeightCm: 20,
      events: [fixtureStoolEvent({ t0: 0.5, bristol: 7, lengthCm: 40, speedCmS: 300, diameterClass: 'large' })],
      flushT: 5,
    }),
    fixtureScript({
      sessionId: 'stress-eight-pellets-40cm',
      posture: 'seated',
      dropHeightCm: 40,
      events: [fixtureStoolEvent({ t0: 0.5, bristol: 1, lengthCm: 16, speedCmS: 4, pieces: 8 })],
      flushT: 7,
    }),
    fixtureScript({
      sessionId: 'stress-large-lumpy-25cm',
      posture: 'seated',
      dropHeightCm: 30,
      events: [fixtureStoolEvent({ t0: 0.5, bristol: 2, lengthCm: 25, speedCmS: 5, diameterClass: 'large' })],
      flushT: 9,
    }),
    fixtureScript({
      sessionId: 'stress-void-and-three-evacuations',
      posture: 'seated',
      events: [
        fixtureUrineEvent({ t0: 0.5, volumeMl: 300, qAvg: 20 }),
        fixtureStoolEvent({ t0: 1, bristol: 4, lengthCm: 20, speedCmS: 4 }),
        fixtureStoolEvent({ t0: 7, bristol: 3, lengthCm: 20, speedCmS: 4, evacuationIndex: 1, densities: [0.95] }),
        fixtureStoolEvent({ t0: 13, bristol: 6, lengthCm: 20, speedCmS: 50, evacuationIndex: 2 }),
      ],
      flushT: 20,
    }),
  ]
}

function bench(script: FlushScript, cellSizeCm: number | undefined): BenchRow {
  const solver = createMpmSolver({ cellSizeCm })
  // warm up the JIT on the same script, then start over
  solver.reset(script)
  for (let k = 0; k < 240; k++) solver.step()
  solver.reset(script)

  const ticks = totalTicks(script.durationS)
  let peakParticles = 0
  let peakRms = 0
  let nonFinite = 0
  let worstTickMs = 0
  let measured = 0
  for (let k = 0; k < ticks; k++) {
    const t0 = performance.now()
    solver.step()
    const dt = performance.now() - t0
    measured += dt
    if (dt > worstTickMs) worstTickMs = dt
    // diagnostics are outside the timed region
    const d = solver.diagnostics()
    if (d.particleCount > peakParticles) peakParticles = d.particleCount
    nonFinite += d.nonFiniteValues
    const rms = d.totalMass > 0 ? Math.sqrt((2 * d.kineticEnergy) / d.totalMass) : 0
    if (rms > peakRms) peakRms = rms
  }
  const d = solver.diagnostics()
  const wallS = measured / 1000
  const ticksPerS = ticks / wallS
  return {
    script: script.sessionId,
    cellSizeCm: d.cellSizeCm,
    grid: `${d.gridWidth}x${d.gridHeight}`,
    substeps: d.substepsPerTick,
    ticks,
    wallS,
    ticksPerS,
    realTimeFactor: ticksPerS / TICKS_PER_SECOND,
    worstTickMs,
    peakParticles,
    peakRmsSpeed: peakRms,
    fuseTrips: d.velocityFuseTrips,
    resets: d.deformationResets,
    nonFinite,
    dropped: d.droppedByCap,
  }
}

function main(argv: readonly string[]): void {
  const stress = argv.includes('--stress')
  const sizes = argv.map(Number).filter((v) => Number.isFinite(v) && v > 0)
  const cells: (number | undefined)[] = sizes.length > 0 ? sizes : [undefined]
  const scripts = stress ? [...FIXTURE_SCRIPTS, ...stressScripts()] : [...FIXTURE_SCRIPTS]

  console.log(
    'script | cell cm | grid | substeps | ticks | wall s | ticks/s | x real time | worst tick ms | peak particles | peak rms cm/s | fuse | resets | non-finite | dropped',
  )
  for (const cell of cells) {
    for (const script of scripts) {
      const r = bench(script, cell)
      console.log(
        [
          r.script,
          r.cellSizeCm,
          r.grid,
          r.substeps,
          r.ticks,
          r.wallS.toFixed(2),
          r.ticksPerS.toFixed(0),
          r.realTimeFactor.toFixed(2),
          r.worstTickMs.toFixed(1),
          r.peakParticles,
          r.peakRmsSpeed.toFixed(0),
          r.fuseTrips,
          r.resets,
          r.nonFinite,
          r.dropped,
        ].join(' | '),
      )
    }
  }
}

main(process.argv.slice(2))
