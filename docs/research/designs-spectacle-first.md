# Splashdown: spectacle-first plan

> **Research notes for contributors.** These are source notes taken from the literature and from planning, kept so contributors can check where a design decision came from. They are not product claims and they do not describe what the software does. The product makes no diagnostic statements: it shows no clinical thresholds, names no condition and compares you only with your own baseline. Where these notes name a clinical concept, criterion or threshold, it is to record why the product does not use it. General wellness information, not medical advice.

Nothing here was run or tested; this is a design built from the supplied briefs, and all effort figures are my estimates.

## 1. Concept
**Splashdown** (name availability unchecked) is a local-first "flight recorder" for a Throne-equipped toilet. A CLI syncs your sessions, a compiler turns each into a deterministic **flush script** (emitter timelines plus seed), and a 2D cutaway MPM simulation replays it: stream arc, Bristol-accurate extrusion, plop, splashback, TP. Every on-screen parameter carries a measured / derived / modeled badge, so the joke is funny and the physics honest. Analytics exist to feed the sim and the share card. Descriptor: "unofficial client for the Throne Personal API".

## 2. Architecture
Flow: Throne API → `sync` CLI → raw JSON versions → DuckDB → metrics → flush script → sim player → dashboard and export.

- **TypeScript monorepo (pnpm):** one language across CLI, sim and UI lowers the contributor barrier.
- **Sync CLI (Node):** CORS blocks browser calls, and the token stays in the OS keychain. One worker at about 60 req/min, honoring Retry-After; 7-day overlap cursor plus weekly full re-list, because `startAfter` cannot see recomputed scores.
- **Store:** verbatim raw detail keyed by id + `updated` + content hash; metric rows keyed (session_id, series, timestamp), which survives repeated series. DuckDB to Parquet, so duckdb-wasm reads the same files in a static page.
- **Metrics package:** pure functions from raw to derived, each with a provenance tag and citation; rebuildable.
- **Flush script compiler:** the sim is a pure function of script + seed, which gives replay, export and golden-frame CI tests.
- **Sim core:** custom 2D MLS-MPM in a Worker, CPU first, fixed dt, seeded RNG. One solver covers urine and Bristol 1 to 7 by swapping the constitutive model, and it runs in every browser.
- **Renderer:** WebGL2 metaball shader, no WebGPU dependency.
- **UI:** SvelteKit static + Observable Plot, served on 127.0.0.1.
- **Export:** canvas-record (WebCodecs) stepping offline, so MP4/GIF is frame-exact.

## 3. Metrics catalogue
**Urine**
- Volume, Qavg, Qmax, colour, osmolality estimate: measured (colour and osmolality are optical estimates).
- Flow time $T_Q = V/Q_{avg}$; shape factor $S = Q_{avg}/Q_{max}$; intermittency $1 - T_Q/T_{active}$: derived.
- Reconstructed $Q(t)$: modeled, scaled beta with $p = 0.3$ and $k$ solved from $S$.
- Exit velocity $v = Q/A_{eff}$ (Yang 2014) and breakup length $C\,d\sqrt{We}$ with $C \approx 3$ to 4: modeled.
- Personal Qmax@300 (Bray fit, at least 21 voids; voids under 150 mL excluded): derived.
- Daily volume, void count, diuresis rate, coverage-gap flag: derived.
- Colour to CIELAB b* trend, USG estimate: modeled.

**Stool**
- Bristol, buoyancy, diameter and volume classes, all timing fields, wads: measured.
- Estimated mass (S/M/L = 50/120/250 g), volume by buoyancy density, log length $4V/\pi D^2$, water fraction (65 to 90% by Bristol): modeled.
- Extrusion velocity (2 cm/s × Bristol factor, Hu 2017), peak rate $\pi D^2U/4$: modeled.
- Mean evacuation rate, dwell ratio, fragmentation vs 2.1 ± 0.9, floater rate, Bristol entropy, interval CV, hour-of-day entropy: derived.
- Splash jet height and splashback flag ($H_j \ge H$, tuned K): modeled.

**Baselines:** rolling 28-day median/MAD robust z, shown as personal trends only. No nomogram centiles or disease labels in the UI.

## 4. Visualization catalogue
- **Replay (hero):** cutaway bowl, scrubber (1 s snapshots, re-simulate from the nearest), provenance HUD, "skip the scroll" fast-forward.
- **Flight report:** per-session card with reconstructed flow curve, peak velocity, splash height, mammal benchmarks (21 s void, 12 s extrusion).
- **Share card:** MP4/GIF + stat strip, timestamps stripped, opt-in.
- **Logbook:** calendar heatmap, Bristol ribbon, Qmax vs volume scatter with personal fit, hour-of-day radial, small-multiple replay thumbnails.

**Sim parameter mapping**

| Field | Sim parameter |
|---|---|
| `urine.volume` | Total fluid particle budget |
| `urine.flow.max`, `urine.flow.avg` | Envelope of emission rate $Q(t)$ |
| derived $v = Q/A_{eff}$ | Nozzle exit speed, hence arc and chain-wave wavelength |
| `urine.color.avg` | Fluid tint, mixing into bowl water |
| `active-time.pee` minus $T_Q$ | Pause lobes |
| `bss` | Constitutive preset (elastic lumps, elastoplastic log, Bingham, Newtonian) and extrusion speed |
| `poo.volume` | Stool particle budget |
| `poo.diameter` | Nozzle width (1.5 / 2.75 / 4 cm) |
| `poo.buoyancy` | Density 1.07, 0.95, or mixed per piece |
| `numberOfEvacuations` | Burst count |
| `timeToFirstEvacuationS`, `activeEvacuationTimeS` | Burst schedule |
| `totalTpWads`, `wrapUpTimeS` | TP drops; a single layer amplifies the jet (Watson) |
| User setting H (10 to 20 cm) | Splash height; logs longer than H "dock" instead of dropping |

If metrics repeat per void or evacuation, their timestamps replace the synthesized schedule.

## 5. Roadmap (about 6 to 7 weeks solo with agents)
| Phase | Deliverable | Exit criterion | Effort |
|---|---|---|---|
| 0 Spike | Token probe; MPM prototype | Day-one questions answered; 10k particles at 60 fps on a laptop CPU | 3 days |
| 1 Pipeline | Sync, store, demo generator | Backfill resumes after a kill; rebuild from raw is identical | 4 days |
| 2 Sim v1 | Stream + Bristol 4 + bowl | A real session replays deterministically; golden frames pass | 2 weeks |
| 3 Full range | Bristol 1 to 7, splash, TP, scrubber, export | Any demo session exports to MP4 | 1.5 weeks |
| 4 Logbook | Metrics, dashboard, share card | Every number shows provenance | 1 week |
| 5 Launch | Hosted demo, README, GIFs | Zero-install demo runs on Safari, Firefox and Android Chrome | 4 days |

## 6. Risks and mitigations
1. **Data granularity (biggest unknown).** Day-one token checks:
   - Does any series repeat within a session?
   - Do metric timestamps fall inside the session window?
   - Does SessionSummary carry `updated`?
   - Are flow fields absent on seated sessions?
   - What does `numberOfEvacuations` count?
   
   Mitigation: the compiler accepts measured timings and synthesizes the rest. Ask Throne for the flow curve their site mentions.
2. **MPM tuning and performance.** The Phase 0 spike gates the commitment. Fallback: hand-tuned particles plus Rapier pellets for Bristol 1 to 2.
3. **Terms of Service.** The stated goal ("deeper than the Throne app") collides with the benchmarking clause 4.2(g). Position it as a personal data toy, use the documented API only, keep "Throne" out of the name, and email Throne for written consent.
4. **Mostly modeled spectacle.** Stool inputs are 3-level categoricals. Mitigation: provenance HUD, "reconstructed" labels, user-tunable constants.
5. **Privacy leaks.** Guest sessions and shared clips are the exposure. Mitigation: demo mode for all public media, a per-session exclude flag, redaction of `thr_pat_`, gitleaks, and CI that fails on real ids.

## 7. Open source strategy
- **License:** Apache-2.0 (patent grant, explicit trademark clause). PB-MPM is a BSD-3 reference only; keep attribution.
- **Layout:** `packages/{sync,store,metrics,script,sim,player}`, `apps/web`, `fixtures/demo`, `docs/physics.md` with every equation cited.
- **Demo data:** a seeded generator emits schema-identical JSON from published physiology ranges, never from real data, behind a visible "DEMO DATA" watermark.
- **Privacy:** binds to localhost, no telemetry, token never reaches the browser, "not affiliated with or endorsed by Throne Science" in the README and footer, wellness-only wording.
- **Launch hook:** "Show HN: a physically plausible fluid sim of my toilet data". The hosted demo exposes a Bristol slider and a drop-height knob, so visitors can play before installing. The physics doc is the credibility layer, and the `<splashdown-player>` web component makes clips embeddable.