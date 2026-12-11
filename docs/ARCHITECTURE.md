# Architecture

A pipeline of small stages, each a pure function over plain data, joined by frozen TypeScript contracts. Nothing in the middle talks to the network or the clock.

```mermaid
flowchart LR
  API[Throne Personal API] -->|token, HTTPS| SYNC[sync]
  SYNC --> RAW[(raw store<br/>append-only JSON)]
  RAW --> DERIVE[derive<br/>metric registry]
  DERIVE --> DS[derived.json<br/>DerivedDataset]
  DS --> UI[dashboard web/<br/>Svelte + Plot + three.js]
  DS --> MCP[MCP server]
  DS --> OTLP[OTLP exporter]
  DS --> COMPILE[script compile]
  COMPILE -->|FlushScript| SOLVER[Solver<br/>kinematic or mpm2d]
  SOLVER -->|SimSnapshot| STAGE[3D stage<br/>three.js, WebGL2]
  SOLVER -->|SimSnapshot| SKIN[Skin<br/>cutaway, blueprint, clay]
  SKIN --> CANVAS[Canvas 2D]
  STAGE --> EXPORT[GIF, video, PNG export]
  CANVAS --> EXPORT
  CTX[context connectors] -.-> UI
```

## The pipeline

1. **Sync** (`src/sync`) pages the session list, fetches each session's detail, and stores every response whose canonical JSON differs, verbatim, under a SHA-256 of that canonical JSON (formatting, key order and different spellings of the same number do not make a new version); a body holding a number that is not the shortest round-trip form of its double (so it could not be told apart from another after parsing) is refused rather than merged with another. A changed body becomes a new version; nothing is overwritten. `raw/index.json` is the commit point. Deletions upstream are recorded, not applied. A different account is refused.
2. **Derive** (`src/derive`) normalises raw sessions (string-typed numbers, microsecond active times, ambiguous series) and runs every metric in the registry. Output is one `DerivedDataset`: sessions, voids, days, baselines, a personal peak-flow fit and lifetime totals.
3. **Consume.** The dashboard, MCP server, OTLP exporter and flush-script compiler all read `derived.json`. They never touch the raw store or the token. Every publication point (otlp, mcp on every call, serve at start and on every /data/derived.json request through `StaticServerOptions.checkDerived`) compares `DerivedDataset.exclusionRevision` with the exclusion list in settings at that moment (`src/cli/exclusion-revision.ts`) and fails closed. The dashboard repeats that check with a HEAD request before each export, because exports run in the page.
4. **Replay.** The compiler turns one derived session into a `FlushScript` (a timeline of urine, stool, paper and flush events with a provenance HUD). A solver advances it in fixed steps. The dashboard draws each state on a three.js stage, with a Canvas 2D cutaway fallback when WebGL2 is unavailable. The playground also lets the user select cutaway, blueprint or clay for the same synthetic inputs.

Why raw is kept verbatim: derivation can be rebuilt after any bug fix or formula change, and a vendor update to an old session (a re-score, for example) shows up as a new version instead of silently changing history.

## Module map

| Directory | Responsibility |
|---|---|
| `src/contracts` | Frozen specification: types, metric ids, model constants, emission rules. Never edited casually |
| `src/sync` | API client (pacing, `Retry-After` waited in full up to 5 minutes, a longer one stops the run, backoff), token loading, content-addressed raw store, `sync.lock` and `settings.lock`, sync run |
| `src/derive` | Normalisation, metric registry, baselines, personal peak-flow fit; pure |
| `src/probe` | Field-coverage report with redaction; aggregates only |
| `src/synth` | Seeded synthetic session generator and mock API server for tests and the demo |
| `src/script` | Flush-script compiler: derived session to a replay timeline with provenance |
| `src/sim` | Kinematic solver, player (clock, seek, checkpoints), headless effect collector, fixtures, dev harness |
| `src/sim-mpm` | Experimental 2D MLS-MPM particle solver behind the same `Solver` seam |
| `src/skins` | Three renderers (`cutaway`, `blueprint`, `clay`) implementing `Skin` |
| `src/audio` | Synthesised replay sound from effects; no samples |
| `src/export` | Replay export to GIF, MP4, WebM and PNG, with labels burned into the frames |
| `src/otlp` | OpenTelemetry OTLP/HTTP metrics exporter with a loopback-by-default guard |
| `src/mcp` | Read-only MCP server over stdio |
| `src/context` | Opt-in connectors: Open-Meteo, Apple Health, WHOOP |
| `web` | The dashboard `serve` runs: Svelte 5 views, Observable Plot charts, provenance dialog, and the three.js replay stage (`web/stage`) and deck (`web/replay`). Built with `vite.web.config.ts` into `dist/web` |
| `ui-core/` under `src/` | Dashboard modules for data loading, routes, formatting and charts (`lib/`), shared replay and export logic (`replay/`), and a synthetic development sample (`dev/`) |
| `src/cli.ts` | Thin command wiring; imports modules lazily so an optional one cannot break another |

`scripts/` holds the generators and guards for the metric reference and public demo. The dashboard dev server uses `fixtures/demo/derived.json` by default. If the fixture is missing, it falls back to a 30-day synthetic sample generated by the production derive pipeline. Regenerate the sample from the `src/` directory with `node ui-core/dev/make-sample.ts`. The freshness test in `test/scripts/generated-fresh.test.ts` compares the fixtures, sample and metric reference with their generators. The CLI regenerates the demo in memory for `serve --demo`.

`npm run dev` runs the dashboard from `web/`. Both `serve` and the Chromium suite in `e2e-web/` use its production build from `dist/web`. The Pages build (`npm run build:demo`) bundles the same frontend with generated synthetic data. `serve` warns when `dist/web` is older than `web/` or any shared source it imports (`src/cli/ui-build.ts` holds the list).

## Contracts

`src/contracts/*.ts` is the shared language and the reason parallel work does not collide.

| File | Defines |
|---|---|
| `throne.ts` | Raw API shapes, per-series parse rules, token redaction |
| `settings.ts` | Settings, the on-disk store layout, commit protocol, canonical hash |
| `derived.ts` | `DerivedDataset`, `MetricDef`, `MetricValue`, void and stool records |
| `metric-ids.ts` | Every metric id; the registry must match exactly |
| `models.ts` | Modeled constants (mass and diameter bands, exit area, extrusion speeds) with sources |
| `script.ts` | `FlushScript` and the compiler signature. `UrineEvent.volumeMeasured` (optional, added 2026-12-11) is false when a void had no usable volume and the stream is modeled from the default flow; `volumeMl` is then a drawing value that only the curve, water level and tint may use, never a readout. Absent means measured |
| `emission.ts` | Seeding, PRNG, the tick-for-time rule, how events become emission |
| `sim.ts` | `Solver`, `Skin`, `Player`, `SimSnapshot` |
| `context.ts` | Connector file shapes and the context bundle |
| `export.ts` | Replay export request and result |
| `legal.ts` | The shared non-affiliation, wellness and reconstruction wording every surface repeats |

## Honesty is structural

`MetricDef.kind` is `measured`, `derived` or `modeled`, and a single `MetricValue` may override it. The rules are enforced in the registry and relied on by every consumer:

- Only numeric measured and derived metrics may be trendable, and not all of them are: each definition's `trendable` flag decides (raw average and peak flow, lifetime totals, a z-score and the fit-eligibility flag are not). Modeled values are never trendable; they are shown per session only, always with `lo` and `hi`. The one exception is the lifetime total `stool.lifetime.length`, the modeled per-session stool lengths summed, which the overview shows once, labelled modeled, with its band. That band rule is for registry metrics. The replay's reconstruction facts that are single drawing values (drawn peak, drawn flow time, default flow, piece counts) are labelled modeled and say "no band available" with the reason.
- A failed guard yields `{ v: null, reason }`. Nothing is guessed, and `derived.json` never contains NaN or Infinity.
- A consumer that meets a kind it does not know treats it as modeled.
- The replay HUD tags every number it shows with its kind, and exports burn the labels into the pixels.

## Determinism

The same script produces the same state sequence on the same runtime, which is what makes a replay reproducible and testable.

- **Seeded PRNG.** All randomness comes from `makeRng(script.seed)` (mulberry32; the seed is an FNV-1a hash of the session). No `Math.random`, no `Date`.
- **Fixed tick.** The solver steps at 120 Hz (`SIM_DT = 1/120`) regardless of frame rate. The state at sim time $t$ is the state after exactly `tickForTime(t)` steps, so playback, seeking and export agree.
- **State hash.** `Solver.hash()` is an order-sensitive hash of the complete state with floats quantised to $10^{-3}$. The tested property: running straight to tick $k$ and restoring an earlier checkpoint then stepping to $k$ give the same hash.
- **Checkpoints.** The player saves a checkpoint every second of sim time, so seeking is a restore plus a short run forward.
- **Versioning.** A solver declares `id` and `revision`; bump `revision` whenever a change alters the state sequence. Determinism is per id and revision.

## The Emitter, Solver, Skin seam

```
FlushScript --(emission.ts helpers)--> Solver.step() --> SimSnapshot --> Skin.draw()
   data mapping                         physics only                    drawing only
```

- **Emitter:** `src/contracts/emission.ts` is the single definition of how script events become volume, speed and stool pieces per tick. Solvers call it; they do not reimplement it.
- **Solver:** owns physics and nothing else. The kinematic solver (`src/sim`) is the default; `mpm2d` (`src/sim-mpm`) replaces it without touching data mapping or rendering.
- **Skin:** owns all drawing. It receives a snapshot, the scene geometry and the script, and must not mutate them. The disclaimer and DEMO watermark are drawn when `burnLabels` is true, which `Player.renderFrame()` (used by export) always sets.

## Adding a skin

1. Create `src/skins/<id>/index.ts` exporting a `Skin` (`id`, `name`, `draw(ctx, view, snapshot, geometry, script, opts)`). Apply `setTransform(dpr, 0, 0, dpr, 0, 0)` yourself; `view` is in CSS pixels.
2. Honour `opts.hud` and `opts.burnLabels`. Draw modeled content so it reads as modeled.
3. Read colours from `snapshot` and `fluid.src` (index into `script.events`) so each void uses its own colour. Never draw anatomy.
4. Register it in `ui-core/replay/skins.ts` under `src/` so the playground lists it under **Presentation**. Add it to the simulation dev harness and test it against the fixture scripts in `src/sim` with a recording canvas context.
5. Check it under both solvers if the particle solver matters to you; skins written for the kinematic solver may draw a particle pool differently.

## Adding a metric

1. Open an issue with the formula, unit, scope, provenance kind and a citation (see [CONTRIBUTING.md](../CONTRIBUTING.md)).
2. Add the id to `src/contracts/metric-ids.ts`. This is a contract change; flag it.
3. Implement it with `defineMetric` in the matching file under `src/derive/metrics/` (`void.ts`, `session.ts`, `day.ts`, `lifetime.ts`). Put the description, formula, guard and `citation` in the definition: they generate the docs and the UI badge.
4. If it is modeled, take constants from `src/contracts/models.ts`, always produce a band, and set `trendable: false`. (The band rule applies to registry metrics; replay facts that are single drawing values say "no band available" with a reason instead.)
5. Add a test with a worked number.
6. Run `npm run docs:metrics`. A test fails if [METRICS.md](METRICS.md) is stale or an id is missing or duplicated.

See [METRIC_SPEC.md](METRIC_SPEC.md) for the build specification and [FAQ.md](FAQ.md) for why the guards are as strict as they are.
