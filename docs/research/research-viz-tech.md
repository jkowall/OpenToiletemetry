# Sim + dashboard tech brief (researched 2026-12-09)

> **Research notes for contributors.** These are source notes taken from the literature and from planning, kept so contributors can check where a design decision came from. They are not product claims and they do not describe what the software does. The product makes no diagnostic statements: it shows no clinical thresholds, names no condition and compares you only with your own baseline. Where these notes name a clinical concept, criterion or threshold, it is to record why the product does not use it. General wellness information, not medical advice.

## Bottom line
Build a **2D side-view cutaway** driven by **one custom 2D MPM solver (TypeScript, CPU in a Worker, optional WebGPU path later)**, rendered with a WebGL2 metaball/screen-space shader. Use material presets per Bristol type. Full 3D WebGPU is a v2 stretch: it is the riskier path and the API data (scalars and 3-level categoricals) cannot justify 3D fidelity.

## 1. Fluid options

| Rank | Option | Fit | License | Risk |
|---|---|---|---|---|
| 1 | Custom 2D MLS-MPM / PB-MPM, CPU first | One solver for urine and all Bristol types; 5k to 20k particles is CPU-feasible (my estimate, not benchmarked); runs everywhere | own code; reference [EA pbmpm](https://github.com/electronicarts/pbmpm) is BSD-3 | Medium: constitutive tuning |
| 2 | [EA PB-MPM](https://github.com/electronicarts/pbmpm) fork (WebGPU) | SIGGRAPH 2024 method, stable at large timesteps; 284 stars, 21 commits | BSD-3 | README says Firefox unsupported and not mobile-aware |
| 3 | 3D MLS-MPM: [webgpu-ocean](https://github.com/matsuoka-601/webgpu-ocean), [splash](https://github.com/matsuoka-601/splash), [holtsetio/flow](https://github.com/holtsetio/flow), three.js `webgpu_compute_particles_fluid` ([PR 31148](https://github.com/mrdoob/three.js/pull/31148)) | Best visuals; author reports ~100k particles on integrated GPUs, ~300k on decent GPUs | MIT | High: fluid-only demos, README admits occasional blow-ups, no WebGL fallback |
| 4 | LiquidFun wasm ([liquidfun-wasm](https://www.npmjs.com/package/liquidfun-wasm)) | Quick 2D particles + rigid bodies | zlib | Stale (Box2D 2.4.1, ~2 weekly downloads); Box2D v3 has no particles |
| 5 | Rapier 2D / matter.js + hand-tuned particles | Pellets only | Apache-2 / MIT | Rapier is rigid-only; not one solver |

**WebGPU status** ([gpuweb wiki](https://github.com/gpuweb/gpuweb/wiki/Implementation-Status), edited 2026-10-02): Chrome 113+ desktop, Android 12+ since 121 (Qualcomm/ARM; Samsung Xclipse TBD), Linux partial (Intel Gen12+ in 144, NVIDIA Wayland in 147). Safari 26 on macOS/iOS. Firefox 141 Windows, 147 macOS Apple Silicon; **Linux and Android still Nightly/flagged**. The 3D compute examples do not run on three.js's WebGL2 fallback. That is why CPU-first 2D wins for a shareable project.

## 2. Stool across Bristol 1 to 7
MPM is the single-solver answer: same particles and grid, swap the constitutive model.
- **Type 1 to 2:** stiff elastic lumps (or Rapier 2D pellets if MPM is too soft).
- **Type 3 to 4:** elastoplastic extruded cylinder (von Mises yield, mild hardening).
- **Type 5 to 6:** viscoplastic (Bingham / Herschel-Bulkley, low yield stress).
- **Type 7 and urine:** near-Newtonian fluid.

Libraries: PB-MPM is the best reference; I recall its demo shipping liquid, elastic, sand, and visco presets, but the README fetch did not confirm that, so verify. [wgsparkl](https://github.com/dimforge/wgsparkl) (Dimforge, Apache-2) is early: 7 commits, 22 stars. taichi.js looks stalled; [TypeGPU](https://docs.swmansion.com/TypeGPU/) (MIT) is the maintained way to write typed WGSL. [JoltPhysics.js](https://jrouwe.github.io/JoltPhysics.js) has soft bodies but no fluids. Tutorial I recall but did not fetch: nialltl's MLS-MPM guide.

Physical grounding: [Hu et al., Hydrodynamics of defecation](https://pubs.rsc.org/en/content/articlelanding/2017/sm/c6sm02795d) (12 ± 7 s across mammals, mucus-layer sliding) gives a defensible extrusion model, since the API exposes no stool velocity.

## 3. 2D vs 3D, and driving it from data

| | 2D cutaway | Full 3D WebGPU |
|---|---|---|
| Effort (my estimate) | 2 to 4 weeks to fun | 2 to 3 months |
| Reach | All browsers, phones | Excludes Firefox Linux/Android, some Android GPUs |
| Determinism | Easy (fixed dt, seeded RNG, CPU) | Harder (GPU scatter ordering, driver variance) |
| Readability of data | High | Lower |

**Emitter model:**
- **Urine:** no flow curve exists, so reconstruct $Q(t)$ as a skewed bell constrained by $\int Q\,dt = V$ (`urine.volume`), $\max Q$ = `urine.flow.max`, and duration $T = V / Q_{avg}$ (cross-check against `active-time.pee`). Exit velocity $v = Q/A$ with an assumed nozzle area. Color from `urine.color.avg`. Label the curve "reconstructed".
- **Stool:** preset from `bss`; particle budget from `poo.volume` and nozzle width from `poo.diameter` (3 levels each); density from `poo.buoyancy` (sink, float, mixed); `numberOfEvacuations` bursts placed between `timeToFirstEvacuationS` and the end of `activeEvacuationTimeS`. Use per-metric timestamps if a real token shows multiples.

**Replay and scrubbing:** MPM is not reversible. Snapshot particle state every ~1 s of sim time and re-simulate from the nearest snapshot. Sessions are short (Throne's own figures: pee ~52 s, poo main event ~45 s).

**Export:** step the sim offline frame by frame, encode with WebCodecs, mux with [Mediabunny](https://mediabunny.dev/). [canvas-record](https://github.com/dmnsgn/canvas-record) (MIT) wraps this with a `step()` API, covers 2D/WebGL/WebGPU canvases, and adds GIF. MediaRecorder is realtime only, fine as a fallback. CCapture.js is legacy; skip it.

## 4. Dashboard stack (recommended)
- **Sync:** small TypeScript CLI. Pages `/me/sessions`, fetches detail per id, stores raw JSON keyed by id + `updated`, honors 429. A one-year backfill at ~3 sessions/day is ~1,100 detail calls, about 11 minutes at 100 req/min. Token stays in env or keychain, never in the browser.
- **Store:** raw JSON to **DuckDB** to **Parquet**. At roughly 1k sessions/year, scale is irrelevant (SQLite would work); choose DuckDB for analytical SQL and because [duckdb-wasm](https://github.com/duckdb/duckdb-wasm) reads the same Parquet in a static page ([OPFS persistence](https://duckdb.org/2026/09/18/opfs-wasm.html) is still labeled experimental).
- **UI:** Vite + Svelte (SvelteKit static adapter), Observable Plot for exploratory charts, uPlot only if dense series appear. One language across CLI, sim, and UI lowers the contributor barrier.
- **Packaging:** static site + CLI via `npx`, bound to localhost; Docker Compose optional; Tauri later.
- **Alternative:** Observable Framework (built-in DuckDB loaders) is the fastest v0, but I could not confirm its 2026 maintenance status after Observable's shift to Notebook Kit.

## 5. Prior art
- **Throne Personal API:** I found no OSS client, MCP server, or dashboard (several GitHub/web searches; search indexing may lag a days-old API). Throne's homepage pitches "connect your AI agent", so MCP wrappers are likely soon. Speed matters.
- **Name collisions:** [amar-r/throne](https://github.com/amar-r/throne) (MIT, manual toilet-trip timer, unrelated to the device), throneproj (proxy tool), Throne wishlist APIs.
- **Trackers:** [Poop Log](https://f-droid.org/packages/dk.tomatpasser.pooplog/) (GPL-3), [Poop-Journal/app](https://github.com/Poop-Journal/app), Kakamit (listed as MIT, local-first PWA). All manual logging, no simulation.
- **Uroflow:** [UroSound](https://ubicomplab.cs.washington.edu/pdfs/UroSound_EMBC_2022_Final.pdf) (audio uroflowmetry, paper says open-sourced for Android); proudP and Sunrise by MyUroflow are closed.
- **Simulators:** [Pee Simulator 2023](https://dropatacoshell.itch.io/peesimulator2023) (itch.io joke game, Windows). Nothing data-driven found. That is the differentiator.
- **Quantified-self references:** [garmin-grafana](https://dev.to/arpandesign/how-i-built-a-free-tool-to-visualize-garmin-health-data-in-grafana-dashboards-2b95), [Open Wearables](https://openalternative.co/open-wearables) (MIT), [soma](https://github.com/drkostas/soma), [hugolmn/quantified-self](https://www.github.com/hugolmn/quantified-self).
- **Population baselines:** [Throne Unrolled 2026](https://thronescience.com/blogs/signals/throne-unrolled-2026-what-a-quarter-million-bathroom-visits-say): 246k visits, 72% Bristol 3 to 4, 2.7 wads per poo, typical gut score 75, hydration 71. Useful for "you vs community" overlays.

## 6. Name candidates (availability not checked)
1. **Toiletemetry** (OpenTelemetry pun)
2. **Logjam**
3. **Uroboros**
4. **Splashdown**
5. **Bowl Movement**

Use "works with Throne" as a descriptor only.

## Open items
- Verify with a real token whether metric series repeat per void or evacuation; this decides how much of the timing is measured versus synthesized.
- Verify the PB-MPM material list and CPU particle budget with a one-day spike before committing.