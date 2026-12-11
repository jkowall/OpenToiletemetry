# Toiletemetry: science-first plan

> **Research notes for contributors.** These are source notes taken from the literature and from planning, kept so contributors can check where a design decision came from. They are not product claims and they do not describe what the software does. The product makes no diagnostic statements: it shows no clinical thresholds, names no condition and compares you only with your own baseline. Where these notes name a clinical concept, criterion or threshold, it is to record why the product does not use it. General wellness information, not medical advice.

## 1. Concept
**Toiletemetry** (name availability unchecked; no "Throne" in the repo, package, or domain) is a local-first, unofficial client for the Throne Personal API that treats each session as an observation in an n-of-1 study. A metrics registry turns the API's scalars and categoricals into values tagged **measured / derived / modeled**, each with an uncertainty interval, a citation, and a validity guard. Personal baselines, volume-corrected uroflow, change detection, and context joins sit on top. The animation is a pure function of engine output, and an "assumptions" overlay shows which pixels are data and which are model.

## 2. Architecture
Flow: API -> sync CLI -> raw store -> metrics engine -> Parquet -> static UI and sim.

- **Sync CLI (TypeScript/Node):** CORS blocks browser calls, and the token stays in the OS keychain. Sequential paging, 60 req/min token bucket, Retry-After, 7-day overlap, weekly full re-list to catch recomputes and deletions.
- **Raw store (DuckDB):** append-only verbatim JSON keyed by session id, content hash, and `fetched_at`. Metric rows are keyed (session_id, series, timestamp), so repeated series survive. Everything downstream can be rebuilt.
- **Metrics engine (pure TS library):** each metric is a definition {id, kind, inputs, formula, uncertainty fn, citation, guard}. One registry generates the docs, UI badges, and tests. Uncertainty comes from seeded Monte Carlo over stated priors (S/M/L bins, $\alpha$, peak position $p$).
- **Stats module (TS):** rolling median/MAD, PELT, CUSUM, cosinor. All are small enough to own, which keeps the project in one language.
- **UI (SvelteKit static, Observable Plot, duckdb-wasm on Parquet):** no server holds health data, only files on disk.
- **Sim (custom 2D MLS-MPM in a Worker, WebGL2 metaball shader):** one solver covers urine and Bristol 1 to 7, is deterministic on CPU, and runs in every browser.
- **Context connectors:** Open-Meteo, Apple Health export, WHOOP, and a quick-log form with CSV import.

## 3. Metrics catalogue

**Uroflow**
- Measured: V, Qavg, Qmax, active-time.pee.
- Derived: flow time $T_Q = V/Q_{avg}$; shape factor $S = Q_{avg}/Q_{max}$; intermittency $1 - T_Q/T_{active}$; von Garrelts $Q_{max}/\sqrt{V}$; validity flag at V < 150 mL.
- Modeled: personal Qmax@300 from a $\sqrt{Q_{max}}$ vs $\sqrt{V}$ fit (Bray, at least 21 voids) with residual z-score; reconstructed $Q(t)$ as a scaled beta with $k$ solved from $S$ and $p = 0.3 \pm 0.1$; exit velocity $Q/A_{eff}$ (Yang, $\alpha$ 0.17 to 0.2); jet breakup length ($C$ 3 to 4).

**Hydration**
- Measured: osmolality estimate, colour hex.
- Derived: CIELAB b*; USG $\approx 1 + U_{osm}/35000$.
- Modeled: colour-implied osmolality (Belasco; verify coefficients against the PDF first); solute load $U_{osm} \times V$.

**Voiding diary** (all derived, with per-day coverage)
- Daily volume, void count, maximum and median voided volume, nocturia count, nocturnal polyuria index, diuresis rate, probable-missed-void flag.

**Stool**
- Measured: Bristol, buoyancy, and the diameter and volume classes.
- Modeled: mass and mL from the S/M/L lookup (wide intervals); water fraction 65 to 90% by Bristol; extrusion velocity 2 cm/s times a Bristol factor (Hu); log length $4V/\pi D^2$; peak flow $\pi D^2U/4$.
- Derived: floater rate, Bristol entropy, Rome-style proportions (shown as descriptive percentages only).

**Habits**
- Measured: the timing fields and wad count.
- Derived: hesitancy z-score, dwell ratio, fragmentation vs 2.1 ± 0.9, wipe index by Bristol, interval CV, 24 h timing entropy.

**Cross-cutting**
- Robust z vs 14 and 28 day baselines, change points, cosinor amplitude and phase, and lagged Spearman correlations with context (FDR-corrected, labeled exploratory).

## 4. Visualization catalogue
- **Session replay (hero):** the 2D cutaway sim.
  - **Urine:** emitter rate is the reconstructed $Q(t)$; particle count comes from V; nozzle speed from $Q/A_{eff}$; chain-wave wavelength scales with flow (Wheeler); breakup uses the Rayleigh length; fluid tint is `urine.color.avg`; intermittency above 0 splits the curve into lobes.
  - **Stool:** `bss` picks the constitutive preset and extrusion speed; `poo.diameter` sets nozzle width; `poo.volume` sets particle budget; `poo.buoyancy` sets density (1.07 sink, 0.95 float, mixed per piece); `numberOfEvacuations` bursts are placed between `timeToFirstEvacuationS` and the end of `activeEvacuationTimeS`; `totalTpWads` drives the paper drops.
  - **Splash:** jet height from the arXiv 2412.16508 scaling, with user-set drop height H.
  - **Honesty layer:** a ghosted uncertainty ensemble (a few Monte Carlo replays) and a "reconstructed, not measured" label.
- **Uroflow lab:** Qmax vs V scatter with the personal fit and bands, plus a reconstructed-curve gallery.
- **Hydration clock:** a 24 h radial of osmolality and b* with the cosinor fit.
- **Diary calendar:** day cells with coverage shading.
- **Stool ledger:** Bristol ribbon, timing histogram, modeled mass with intervals.
- **Change and correlation explorer:** change points on any metric and a lag heatmap vs context.
- **Provenance drawer:** formula, inputs, citation, and raw JSON for any number.

## 5. Roadmap
Effort is my estimate for a solo developer with coding agents, in focused days.

| Phase | Deliverable | Exit criterion | Days |
|---|---|---|---|
| 0. Probe | Token check script, schema report | Day-one unknowns answered | 1 to 2 |
| 1. Ingest | Sync CLI, raw store, synthetic generator | Backfill is idempotent and resumable; demo mode works | 4 to 5 |
| 2. Engine | Registry, about 45 metrics, generated METHODS.md | Golden tests reproduce the brief's worked numbers | 6 to 8 |
| 3. Dashboard | All non-sim views | Every number opens the provenance drawer | 5 to 7 |
| 4. Sim | MPM solver, emitters, replay, MP4/GIF export | Deterministic replay; simulated volume within 5% of V | 12 to 18 |
| 5. Context and stats | Connectors, change points, correlations | Runs on 60+ days of real data | 5 to 7 |
| 6. Launch | Docs, demo site, GIFs | Clean-clone quickstart under 5 minutes | 3 to 4 |

## 6. Risks and unknowns
1. **Series multiplicity and field semantics.** Verify on day one:
   - whether `urine.volume` and the flow series repeat per void, and what the metric timestamps mean;
   - whether SessionSummary carries `updated`;
   - whether sit-down sessions carry flow series at all (acoustic sensing is reportedly stand-only);
   - how `active-time.pee` compares with $T_Q$;
   - the osmolality unit;
   - what `numberOfEvacuations` counts.
   
   Mitigation: the storage key already tolerates repeats, and guards degrade metrics to "unavailable".
2. **Sensor trust.** Flow, colour, and stool volume are unvalidated estimates. Use within-person trends only, show intervals everywhere, and ask Throne for the flow curve.
3. **Terms and claims conflict with this lens.** Population nomogram centiles read as clinical, and benchmarking is prohibited by the ToS. Ship the personal nomogram by default and put Liverpool curves behind an opt-in "literature reference" toggle with no abnormal labels. This is an owner decision. Also request written trademark consent.
4. **MPM tuning sprawl.** Run a one-day spike first; the fallback is a pellet and rigid-plug preset.
5. **Coverage bias.** Off-device voids and guest sessions corrupt the diary metrics. Add coverage scoring, a session-exclusion flag, and never publish real data.

## 7. Open source strategy
- **License:** Apache-2.0 for code (patent grant, compatible with the BSD-3 PB-MPM reference); CC BY 4.0 for the methods docs.
- **Layout:** `packages/{sync,engine,sim,ui,synth}`, `docs/METHODS.md` (generated), `fixtures/` (synthetic only).
- **Synthetic data:** a seeded generator built from published physiology ranges and schema-identical to the API. `--demo` shows a watermark; CI fails on a real userId or the `thr_pat_live_` prefix; gitleaks runs pre-commit.
- **Privacy:** token in the keychain, server bound to 127.0.0.1, no telemetry, no hosted service, "not affiliated with or endorsed by Throne Science" in the README and footer.
- **Launch hook:** "I reconstructed my uroflow curve from a smart toilet API, with error bars." Lead with the sim GIF beside its provenance overlay. The physics comes from the Hu lab's urination and defecation papers (the urination work won a 2015 Ig Nobel, from my memory). Publish a static demo on synthetic data.
