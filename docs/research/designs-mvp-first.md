# Toiletemetry: MVP-first plan

> **Research notes for contributors.** These are source notes taken from the literature and from planning, kept so contributors can check where a design decision came from. They are not product claims and they do not describe what the software does. The product makes no diagnostic statements: it shows no clinical thresholds, names no condition and compares you only with your own baseline. Where these notes name a clinical concept, criterion or threshold, it is to record why the product does not use it. General wellness information, not medical advice.

## 1. Concept
**Toiletemetry** (availability unchecked; no "Throne" in repo, package, or domain) is a local-first CLI plus static dashboard, an unofficial client for the Throne Personal API. One command syncs your sessions to disk, derives about 30 metrics the app does not surface, and replays any session as a seeded, data-driven 2D cutaway animation exportable to GIF/MP4. The MVP deliberately skips a database and a real fluid solver. Flat files plus a kinematic particle sim reach the first wow in two weekends, behind interfaces that let DuckDB and MPM drop in later.

## 2. Architecture
**Flow:** Throne API → `sync` CLI → raw JSON files → `derive` (pure functions) → `derived.json` → static UI (charts + sim).

- **TypeScript everywhere (Node 22+):** one language across CLI, metrics, sim, and UI lowers the contributor barrier.
- **Sync CLI (`npx toiletemetry sync`):** CORS blocks browser calls, and a CLI keeps the token out of the browser. It re-lists everything each run (about 20 list calls per year of history), then fetches detail for new ids and a 7-day overlap. Why: at this scale a full re-list is simpler than cursors and catches deletions for free. One worker, 1 req/s, honors Retry-After.
- **Storage is flat files, no DB in v0.1:** `~/.toiletemetry/raw/<id>.<hash>.json`, verbatim and append-only. Why: at 1k to 4k sessions/year everything is rebuildable from raw, and DuckDB `read_json` gives ad hoc SQL with no pipeline.
- **Derive:** unit-tested `(session, settings) → metrics`, each tagged and cited. Keyed by (session_id, series, timestamp) so repeated series survive. Zod with passthrough tolerates API additions.
- **UI is Vite + Svelte + Observable Plot:** the same static bundle serves localhost (real data) and GitHub Pages (demo data).
- **Sim is Canvas 2D, fixed dt, PRNG seeded by session id,** behind an `Emitter → Solver → Renderer` interface. Why: deterministic replay and export now, MPM swap later without touching the data mapping.
- **Token:** macOS Keychain with env var fallback, redacted in logs; server binds 127.0.0.1.
- **Settings:** body mass, drop height H, sleep window, timezone (API timestamps are UTC).

## 3. Metrics catalogue
**Urine, per void**
- *Measured:* volume, Qavg, Qmax, osmolality estimate, colour, active-time.pee.
- *Derived:*
  - flow time $T_Q = V/Q_{avg}$
  - shape factor $S = Q_{avg}/Q_{max}$
  - intermittency $1 - T_Q/T_{active}$
  - corrected $Q_{max}/\sqrt{V}$
  - validity flag for V < 150 mL
  - USG ≈ 1 + Uosm/35000
  - CIELAB b* from hex
- *Modeled:*
  - exit velocity $Q/A_{eff}$ (Yang 2014, about 19 mm² at 80 kg)
  - reconstructed $Q(t)$ (scaled beta, p = 0.3, k solved from S)
  - jet breakup length (C about 3.5)

**Urine, trend (derived)**
- Device-captured 24 h volume, void count, max and median voided volume.
- Nocturia count and diuresis mL/h, with a missed-void flag (gap over 6 h awake) and per-day coverage.
- Personal Qmax@300 from the $\sqrt{Q_{max}}$ vs $\sqrt{V}$ fit once there are 21 voids (Bray 2016); trend the fit residual, never raw Qmax.

**Stool, per session**
- *Measured:* Bristol, buoyancy, diameter and volume classes, timing fields, wads.
- *Derived:* dwell ratio 1 - active/total, hesitancy z-score, wipe index vs own Bristol-specific median, fragmentation (numberOfEvacuations).
- *Modeled:*
  - mass (S/M/L = 50/120/250 g)
  - volume = m/ρ (1.07 sinking, 0.95 floating)
  - log length $4V/\pi D^2$
  - extrusion speed 2 cm/s × Bristol factor (Hu 2017)
  - water fraction 65 to 90%
  - splash jet height

**Stool, trend (derived)**
- Bristol distribution and rolling entropy, share of B1-2 and B6-7.
- Interval CV, hour-of-day entropy, floater rate.
- Modeled daily output vs the 128 g reference.

**Cross-cutting:** rolling 14/28-day median and MAD robust z on everything. No nomogram percentiles or disease labels in the MVP (wellness posture).

## 4. Visualization catalogue
1. **Timeline:** day strips of sessions, sparklines with baseline bands.
2. **Flow lab:** Qmax vs V scatter with personal fit, reconstructed curve overlays.
3. **Hydration:** ribbon of actual colour swatches, osmolality by hour.
4. **Stool:** Bristol calendar heatmap, 24 h polar histogram, stacked timing bars (wait, active, wrap-up).
5. **Wrapped card:** lifetime litres, modeled log metres, hours seated, wads.
6. **Replay:** side-view cutaway with scrubber and a HUD tagging each number as measured, derived, or modeled.

**Replay mapping**

| Field | Sim parameter |
|---|---|
| urine.volume | particle count (1 per 0.25 mL), bowl level and tint strength |
| urine.flow.avg | duration $T = V/Q_{avg}$ |
| urine.flow.max, S | peak emission rate and curve skew |
| $Q(t)$ | emission rate and exit speed, so the arc reach breathes with flow |
| urine.color.avg | stream and bowl tint |
| active-time.pee minus $T_Q$ | pauses between lobes |
| bss | body preset: B1 pellets free-fall, B2 lumpy capsule, B3-4 Verlet-chain log that docks, B5 soft blobs, B6-7 fluid emitter at about 1 m/s |
| poo.diameter | segment width (1.5, 2.75, 4 cm) |
| poo.volume | total length |
| poo.buoyancy | per-piece density (mixed alternates) |
| numberOfEvacuations | piece count, spread across activeEvacuationTimeS |
| timeToFirstEvacuationS | time-compressed pre-roll with a clock |
| H setting, piece size | splash jet; splashback gag when $H_j \ge H$ |
| totalTpWads, wrapUpTimeS, endTime | wads dropped, outro, flush |

If flow fields are missing: $Q_{avg} = V/T_{active}$, S = 0.6, labelled modeled.

## 5. Roadmap (solo developer with AI agents)
| Phase | Deliverable | Exit criterion | Effort |
|---|---|---|---|
| 0 Probe | Script dumps 20 real sessions, plus a findings note | Day-one unknowns answered, schema frozen | 2 to 3 h |
| 1 Data | Sync, derive, seeded demo generator, five chart views | Backfill completes, `--demo` renders with no token, tests green | Weekend 1 |
| 2 Replay and launch | Sim, export via canvas-record, Pages demo, README | A 15 s GIF from demo data makes a stranger laugh, repo public | Weekend 2 |
| 3 Depth | 2D MPM solver, DuckDB/Parquet, Open-Meteo and Apple Health joins, MCP server | MPM matches kinematic timing on 10 fixtures | 2 to 3 weekends |
| 4 Stretch | WebGPU 3D, Tauri | Optional | Open |

## 6. Risks and day-one checks
1. **Field semantics unknown.** Verify with a token:
   - whether series repeat per void or evacuation
   - whether SessionSummary carries `updated`
   - how active-time.pee compares with $V/Q_{avg}$
   - hex and osmolality formats
   - what numberOfEvacuations counts
2. **Sparse flow data.** Flow is acoustic and stand-to-pee only, so seated voids may lack it. Mitigation: the fallback above, plus a coverage stat.
3. **Sim scope creep.** MPM tuning could eat the schedule. Mitigation: ship kinematic first; the solver interface isolates the swap.
4. **Terms and claims.** ToS 4.2(g) bars competitive framing and 4.3 restricts the mark. Mitigation: distinctive name, a "not affiliated" line, no "better than the app" copy, email Throne for written consent, trends only.
5. **Privacy leak.** Token, real data in GIFs, or guest sessions could escape. Mitigation: data dir outside the repo, a gitleaks rule for `thr_pat_live_`, a watermark on every export (DEMO vs PRIVATE), and a per-session exclude flag.

## 7. Open source strategy
- **License:** MIT, for maximum fork and remix reach and compatibility with the BSD-3 PB-MPM reference. Apache-2.0 is the alternative if you prefer the CNCF convention.
- **Layout:** single package with a sync client, derive engine, simulator and dashboard, plus `fixtures/demo` and `docs/METRICS.md` (formula, source, confidence per metric).
- **Demo data:** seeded generator from published physiology ranges, schema-identical (string values, microsecond active times). CI fails on a real userId or token prefix.
- **Privacy:** no telemetry, no outbound calls except api.thronescience.com.
- **Launch hook:** a live Pages demo plus a GIF titled "I gave my toilet an OpenTelemetry-grade observability stack". Lead with the reconstructed uroflow curve and the Bristol 4 docking maneuver, both cited to Hu and Yang (Ig Nobel work). Post as Show HN.