# sim-mpm: experimental 2D MLS-MPM solver

A second implementation of the `Solver` contract (`src/contracts/sim.ts`): a 2D
material point method on the CPU, id `mpm2d`, revision 2. It was built as a time-boxed
experiment. This file reports what was built, what was measured, and where it falls
short.

```ts
import { createMpmSolver, FIXTURE_SCRIPTS } from './sim-mpm/index.ts'

const solver = createMpmSolver({ cellSizeCm: 0.5, maxParticles: 16000 }) // both optional
solver.reset(FIXTURE_SCRIPTS[1])
solver.step()
```

Revision 2 follows the shared replay rules: the flush runs in the window the script
reserves (`flushWindowTicks` from `src/script`) with exactly one `flush-start` and one
`flush-end`; a log or lumpy event longer than 20 cm is extruded as the
`longStoolPieces` bodies the HUD announces; the half tick of urine before a rounded
start tick is emitted at the start tick (and nothing before it); and every snapshot sets
`particlePool: true`. The measurement tables below were taken at revision 1.

Every physical number in this directory is **modeled**. Nothing here is measured by a
device, and the material constants are tuned by eye, not taken from a rheometer.

## Recommendation

**Ship it only as an optional, off-by-default experimental solver. Do not make it the
default, and do not ship it at all before someone has looked at it through a real skin.**

Why not "shelve": it meets the success criteria that could be checked headless. It is
stable (no NaN, no blow-up, bounded energy on the fixtures and on hostile input),
deterministic, save/restore exact, mass conserving, and 2.2 to 2.8 times faster than
real time at the default resolution on the test machine. A stream falls into the pool
and raises the level by the right amount, a log hangs, drops, bends and sinks, pellets
sink or float by density, and all six presets across the Bristol range run.

Why not "default":

1. **Nobody has seen it rendered.** The solver was developed headless, so
   visual quality was judged from ASCII dumps and numbers only. The skins were written
   for the kinematic solver; how they draw a pool made of 2000 particles is unknown.
2. **The real-time margin is thin.** 261 to 333 ticks/s headless on a current high-end laptop is
   2.2x to 2.8x real time. On a machine three times slower, on the main thread, sharing
   a frame with canvas drawing, it will not hold 120 ticks/s at the default cell size.
   The 0.75 cm grid has 7x to 9x margin and is the realistic setting for most hardware.
3. **Several behaviours are not physical** (next sections): buoyancy is exaggerated five
   times and bodies still sink about five times slower than they should, bodies stall
   on a water cushion 1 to 2 cm above the wall, touching pieces weld, urine does not mix.
4. **Strong streams leave the model's valid range.** The fluid is weakly compressible
   with an artificial sound speed of 400 cm/s. A stream that reaches the pool faster
   than that is clamped (see "Out of range").

## Measurements

Machine: a current high-end laptop (Apple silicon), Node 24, single thread, headless, load average about 3.5
from other jobs (numbers moved by a few percent between runs). Command:
`node src/sim-mpm/bench.ts 0.5 --stress` and `node src/sim-mpm/bench.ts 0.75 1.0 0.3`.
Real time needs 120 ticks/s. Timings cover `step()` only.

### Fixtures, default cell size 0.5 cm (grid 79 x 60 nodes, 27 substeps per tick)

| fixture | ticks | wall s | ticks/s | x real time | worst tick ms | peak particles | fuse trips | resets | non-finite |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| mpm-fixture-standing-void | 2340 | 7.17 | 326 | 2.72 | 9.2 | 2866 | 0 | 0 | 0 |
| mpm-fixture-seated-log | 3600 | 13.79 | 261 | 2.18 | 10.1 | 3138 | 0 | 0 | 0 |
| mpm-fixture-seated-pellets | 2400 | 7.21 | 333 | 2.77 | 3.7 | 2172 | 0 | 0 | 0 |

Real time met: **yes** on this machine, on average. Note the worst single tick (9 to
15 ms across repeated runs, during the flush) is longer than one 8.3 ms tick period, so
a 60 fps frame that needs two ticks has little headroom at this resolution.

The resting pool is 2013 particles (four per cell, 0.0625 cm^2 each). Urine particles
are a quarter of that area.

### Other cell sizes (same fixtures, in the same order)

| cell cm | grid | substeps | ticks/s | x real time | peak particles |
| --- | --- | --- | --- | --- | --- |
| 1.0 | 43 x 32 | 14 | 2262 / 1891 / 2466 | 15.8 to 20.6 | 730 / 807 / 555 |
| 0.75 | 55 x 42 | 18 | 1070 / 869 / 1102 | 7.2 to 9.2 | 1282 / 1392 / 975 |
| 0.5 (default) | 79 x 60 | 27 | 326 / 261 / 333 | 2.2 to 2.8 | 2866 / 3138 / 2172 |
| 0.3 | 127 x 98 | 45 | 68 / 57 / 73 | 0.5 to 0.6 | 7890 / 8615 / 5977 |

Cost grows roughly with 1/dx^3 (particles with 1/dx^2, substeps with 1/dx). 0.3 cm is
not real time, and the standing-void fixture tripped the velocity fuse 4 times there.
Body shapes are poor at 1.0 cm (a 2.75 cm log is under three cells wide); 1.0 cm is
used in the tests only because the code path is the same and it is fast.

### Other costs at the default cell size (seated-log fixture, 3138 particles)

| operation | cost |
| --- | --- |
| `save()` | 0.03 ms, 257 kB per checkpoint (about 8 MB for a 30 s script at one per second) |
| `restore()` | 0.01 ms |
| `hash()` | 0.21 ms |
| `snapshot()` | 0.08 ms |
| worst-case seek (restore, then 120 ticks) | 0.4 to 0.65 s |

Seeking will feel sluggish at 0.5 cm: scrubbing costs up to about half a second per
jump with checkpoints one second apart.

### Out of range: stress scripts at 0.5 cm

These are far outside what the compiler produces. They are here to show how the solver
fails, which is by clamping, not by blowing up.

| script | ticks/s | peak particles | peak rms speed cm/s | fuse trips | non-finite |
| --- | --- | --- | --- | --- | --- |
| 700 mL void at 35 mL/s average, standing, rim at 40 cm | 178 | 5748 | 180 | 4334 | 0 |
| liquid, 40 cm long at 300 cm/s, large diameter | 249 | 4518 | 235 | 4609 | 0 |
| eight pellets, rim at 40 cm | 285 | 2572 | 180 | 0 | 0 |
| large lumpy piece, 25 cm, rim at 30 cm | 225 | 3558 | 165 | 0 | 0 |
| 300 mL void plus three evacuations of 20 cm | 144 | 6180 | 141 | 0 | 0 |

The fuse is a per-node velocity clamp at 0.45 cells per substep (about 730 cm/s). It
trips in the first two rows, and also in a 150 mL void at 30 mL/s average from 30 cm
standing (240 trips). The cause was not isolated. It is consistent with material
arriving at close to the artificial sound speed (a stream that leaves at 250 cm/s and
falls 60 cm arrives at about 420 cm/s), where a weakly compressible model is no longer
valid. The state stays finite and bounded and the run flushes clean afterwards, but the
impact region is wrong for those ticks. A fix would need a higher sound speed (more
substeps, proportionally slower) or an implicit pressure solve.

### Accuracy checks (default cell size)

| quantity | result |
| --- | --- |
| urine emitted, 160 mL event | 159.94 mL (0.04% low; the remainder is under one particle) |
| urine emitted, 100 mL event | 99.94 mL |
| level rise for 160 mL | 0.61 cm; the bowl area table gives 0.66 cm |
| level after flush and refill | within 0.002 cm of the resting level |
| mass balance (in, out, present) | exact in particle count; mass within 1e-5 relative (float32 sums) |
| resting pool noise | 0.2 to 0.4 cm/s rms, surface within 0.002 cm of y = 0 |
| peak rms speed in a fixture | 140 cm/s, during the flush siphon |
| rms speed at the end of a fixture | 0.5 to 0.8 cm/s |

## Method

- **Discretisation.** MLS-MPM with quadratic B-spline weights and APIC transfers (an
  affine velocity matrix per particle). Particles are a structure of `Float32Array`s;
  the grid is `Float64Array`, row major. CGS units.
- **Pressure.** One mixture pressure for all materials. Every particle splats its rest
  volume; the node volume fraction phi, plus a precomputed "ghost" volume for the wall,
  gives `p = K * clamp(phi - 1, 0, 0.6)` with `K = rho c^2`, `c = 400 cm/s`. No
  tension (a free surface must not pull) and a ceiling (a pile-up cannot produce an
  unbounded impulse). phi is sampled in the previous substep and advanced with a
  continuity predictor.
- **Water and urine.** Newtonian viscous stress with 0.4 poise (real water is 0.01; the
  extra damping is needed to keep the particle pool quiet).
- **Stool.** Deviatoric Hencky elasticity evaluated from `b = F F^T` (no SVD), a von
  Mises yield surface with a Herschel-Bulkley style overstress rate, a tension-only
  volumetric term so a log can hang, tearing when `det F` exceeds a per-material limit,
  and Kelvin-Voigt damping. Presets: pellets, lumpy, log, soft blobs, mushy as solids
  with decreasing stiffness and yield stress; liquid as a thicker fluid.
- **Bowl.** A signed distance table on the grid. Nodes within one cell of the wall get
  a separating condition (motion into the wall is cancelled, motion away is free), nodes
  deeper are held still, and particles are pushed out if they cross.
- **Emission.** Only the helpers in `contracts/emission.ts`. Urine: `urineVolumeInTick`
  feeds an accumulator; each particle stands for `urineParticleAreaCm2 * 12 cm` of
  volume and leaves at `urineSpeedCmS` (capped at 600 cm/s; the rate is capped at
  300 mL/s). Stool: rows of particles appear as `stoolLengthAt` grows, and a block of
  grid nodes at the origin is driven at the extrusion speed so the piece hangs until it
  docks, tears or the event ends. Pellets appear whole, one per release time.
- **Thickness assumption.** The picture is a slab 12 cm deep (modeled). 1 mL of urine
  is 1/12 cm^2 of drawn fluid. That makes the 120 cm^2 pool about 1.4 L.
- **Flush.** A drain sink at the bowl bottom with a siphon pull, rim wash jets, then a
  refill until the water particle count equals the initial count, which is the level
  reset.
- **Randomness.** Only `makeRng(script.seed)`: particle jitter at spawn, rim jets, paper.
- **Budget.** `maxParticles` (default 16000) is a hard cap. Emission beyond it is
  refused and counted in `diagnostics().droppedByCap`.
- **Outputs.** Fluid particles map to `FluidParticles` with `src` set to the event
  index; water thrown clear of the pool is reported as `splash`. Stool particles are
  sliced along their material coordinate into `StoolBody` chains (up to 24 segments); a
  piece that tears becomes several bodies.

### Time step

`SIM_DT` is fixed at 1/120 s and the substep count is fixed per cell size:

```
c_p  = c * sqrt(1 + 2 * mu_max / K) = 400 * sqrt(2) = 566 cm/s   (fastest wave, stiffest preset)
n    = ceil(SIM_DT * c_p / (0.35 * dx))                          (acoustic CFL 0.35)
dx = 0.5 cm  ->  n = 27, dt = 0.31 ms
```

Explicit MLS-MPM with quadratic splines is stable to a CFL number of roughly 0.5. The
pressure here is one substep stale, which costs margin, so 0.35 is used. The count
never adapts, so a tick always costs the same number of substeps and the state
sequence does not depend on frame rate. The stiffness ceiling (`mu <= K / 2`) is what
keeps the substep count at 27; real stool at the hard end of the range is orders of
magnitude stiffer and would need thousands of substeps with an explicit scheme.

## What is not physical

Measured where a number is given; all at the default cell size.

- **Buoyancy is exaggerated and still slow.** The particle pressure field is rough at
  the scale of a cell, which acts like a small yield stress in the water. With the real
  7% density contrast a 2 cm disc released at rest 4 cm under the surface moved 0.2 cm
  in the first second (1.6 cm at a density of 1.35). The solver therefore multiplies the
  net weight of submerged stool by 5 (`BUOYANCY_GAIN`). Even so a 1.5 cm pellet takes
  about 2.5 to 3 s to sink 7 cm, roughly 2.5 cm/s, where a simple drag estimate gives about
  17 cm/s. Direction and ordering follow the script; speeds do not.
- **Bodies stall above the wall.** A sinking body comes to rest 1.3 to 2 cm (3 to 4
  cells) above the bowl surface on a cushion of trapped water particles.
- **Touching pieces weld.** Particles that share grid nodes move as one material. Two
  pieces that touch stick until the weld is pulled past the tear limit. In the pellets
  fixture the third pellet (sinking) lands on the second (floating) and stays just under
  it instead of going to the bottom.
- **Urine does not mix.** There is no diffusion. Urine particles stay where the flow
  leaves them, usually a layer near the surface; the bowl tint is a volume average.
- **The stream is a droplet train.** At 16 mL/s the emitter releases about 85 particles
  per second, roughly 1 cm apart at the exit and 3 to 4 cm apart at impact. A skin has
  to connect particles with the same `src` to draw a stream.
- **Little splashing.** High viscosity and numerical damping keep the surface calm. The
  `splash` effect fired once in the seated-log fixture and never in the other two. Hard
  impacts (large pellets from 40 cm) do raise it.
- **A 2D log displaces too much water.** In a slab, a 2.75 cm by 14 cm log is 38 cm^2
  of cross-section and raises the level by about 1.6 cm (the fixture ends at 2.0 cm
  including 0.4 cm from the void). The real piece is about 83 mL, which at the assumed
  thickness would be about 0.3 cm.
- **Paper is one-way coupled.** Wads fall, land at the water level and drift with the
  fluid velocity. They do not push the fluid and are not MPM material.
- **Soft presets smear.** Soft blobs and mushy break into several lumps on impact and
  settle as a loose heap; the body chain then reports one wide body.
- **Surface tension** is out of scope.

## Determinism and checkpoints

- The solver never reads a clock or `Math.random`. The same script gives the same hash
  after every tick (tested on all fixtures).
- `save()` is a full deep copy (particle arrays, RNG state, emission accumulators, body
  table, paper, flush state, effect rate limiters, counters, the effects of the last
  step). `restore()` copies again, so a checkpoint is reusable. It throws on a
  checkpoint from another solver, revision or script.
- `hash()` covers everything `save()` captures, floats quantised to 1e-3.
- The stress update uses `Math.exp` and `Math.log`, which are not guaranteed to be
  bit-identical across JavaScript engines. Determinism is per runtime, as the contract
  states; cross-engine equality was not tested.

## What was tried and dropped

- **Pressure from the particle's own volume change** (J-based continuity) instead of
  the splatted volume fraction: buoyancy stalled completely. Reverted.
- **Dropping the continuity predictor:** stiff bodies jittered at 2 to 4 cm/s. Restored.
- **Buoyancy gain as extra mass:** made the hanging log heavier in air. Replaced by an
  extra force that only acts below the water level.
- **Contact layers between pieces** (stress-free, then tension-free particles where two
  bodies overlap on the grid): no improvement over simple tearing, and the stress-free
  variant smeared the pieces. Removed.
- **Wall condition only at the wall node:** the resting pool "boiled" at 12 cm/s rms
  because push-out and ghost volume fought the grid condition. Applying the separating
  condition to every node within one cell of the wall brought it to 0.2 to 0.4 cm/s.

## Tests

`npx vitest run src/sim-mpm` (93 tests, about one minute; the long ones are full
fixture runs at the default resolution).

| file | covers |
| --- | --- |
| `solver.test.ts` | full runs of all three fixtures at 0.5 cm: no NaN or Infinity, no fuse trips or resets, mass and count balance at every tick, bounded kinetic energy, flush and level reset, urine volume within 5%, level rise, log ends below the rim and under the surface, pellets sink or float by density, effect rate limits |
| `determinism.test.ts` | identical hash after every tick across two runs (all fixtures, 1.0 cm); two solvers in lockstep at 0.5 cm; restore of any checkpoint then stepping to tick k equals the direct run; checkpoints stay intact; foreign checkpoints refused |
| `robustness.test.ts` | option clamping, snapshot shape, every Bristol type, floating against sinking log, particle cap, malformed and hostile scripts |
| `materials.test.ts` | CFL bound for every cell size, return mapping, viscoplastic relaxation, tension, tearing, degenerate F |
| `geometry.test.ts` | bowl outline, signed distance, area table and its inverse, emitters, state hasher |
| `fixtures.test.ts` | the fixture scripts against the invariants of `contracts/script.ts` |

Known test gaps: the exhaustive determinism and save/restore checks run at 1.0 cm; at
the default 0.5 cm only the seated-log fixture is run twice. Nothing is tested through
a `Player` or a `Skin`, and nothing in a browser.

## Files

| file | role |
| --- | --- |
| `index.ts` | public exports: `createMpmSolver`, `FIXTURE_SCRIPTS`, ids and types |
| `solver.ts` | the `Solver` implementation: events, emission, flush, effects, snapshot, save/restore/hash, diagnostics |
| `core.ts` | particle and grid storage, P2G, grid update with the wall, G2P |
| `materials.ts` | presets and the stool stress update |
| `geometry.ts` | bowl outline, signed distance, area table, emitter positions |
| `bodies.ts` | stool particles to `StoolBody` chains |
| `params.ts` | every constant, with the reasoning next to it |
| `hash.ts` | quantising state hasher |
| `fixtures.ts` | three hand-written synthetic scripts and the builders behind them |
| `bench.ts` | headless benchmark (the only file that reads a clock) |
| `test-support.ts` | shared recording helper for the tests |

## If this is taken further

1. Look at it through a skin first. Decide whether the pool is drawn from particles
   (needs a surface reconstruction) or as a flat fill at `bowl.waterLevel` with
   particles only above it.
2. Measure frame time in a browser on mid-range hardware at 0.75 cm and 0.5 cm; move
   the solver to a worker if the main thread cannot hold it.
3. Fix welding with a proper multi-field contact (one velocity field per body on
   shared nodes). This is the largest visible defect.
4. Replace the buoyancy gain with a pressure field that resolves small density
   contrasts (a smoothed or implicit pressure).
