# OpenToiletemetry: plan

An unofficial, local-first, open source observability stack for the Throne Personal API: a sync CLI, a derived-metrics engine, a dashboard, and a data-driven replay that literally animates each session.

This document records the original design. The dashboard now uses a three.js replay stage with a 2D cutaway fallback. See the [current architecture](docs/ARCHITECTURE.md).

## 1. What the API actually gives us

Verified directly from the [OpenAPI spec](https://api.thronescience.com/personal/v1/docs) (v1.0, launched Dec 4 2026).

- **Shape:** 3 read-only endpoints (`/me`, `/me/sessions`, `/me/sessions/{id}`), bearer token (prefix `thr_pat_live_`, reportedly valid 1 year), no webhooks, no SDK. A rate limit of about 100 req/min was noted while planning but is not recorded in any source in this repository; treat it as unverified (the client paces at 1 request per second and honours `Retry-After` in full up to 5 minutes; a longer requested wait stops the run and reports the earliest permitted retry time).
- **Urine, per session:** `urine.volume` (mL), `urine.flow.avg` and `urine.flow.max` (mL/s), `urine.osmolality.max-estimate`, `urine.color.avg` (hex), `active-time.pee` (microseconds).
- **Stool, per session:** Bristol 1 to 7 (`bss`, `user-input.bss`), `poo.buoyancy` (sinking, floating, mixed), `poo.diameter` and `poo.volume` (small, medium, large only), `active-time.poo`.
- **Timing:** total session time, time to first evacuation, active evacuation time, wrap-up time, number of evacuations, toilet paper wads.
- **Scores and text:** gut health, hydration, bathroom habits, written insights.

**Hard limits that shape everything:**

- No raw images, audio, or continuous flow curve. Throne's site says it estimates a flow curve; the API exposes only average and peak.
- Stool volume and diameter are 3-level categoricals. There is no stool mass, velocity, or color.
- Urine flow is acoustic and, per Throne's [science page](https://thronescience.com/pages/science), captured on stand-to-pee sessions only. Seated voids may have no flow fields.
- **CORS is closed.** I tested it: an `OPTIONS` preflight returns 405 with no `Access-Control-Allow-Origin`. A pure browser app cannot call the API, so a local sync process is mandatory. That also keeps the token out of the browser.

**Consequence for "volume and velocity":** urine volume and flow rate are measured. Urine exit velocity is a model ($v = Q/A_{eff}$ with an assumed meatus area). Everything about stool volume and velocity is a model driven by Bristol type plus two 3-level classes. The plan ships all of it, but labels each number so nothing modeled passes as measured.

## 2. Architecture

Flow: Throne API → `sync` CLI → raw JSON on disk → `derive` (pure functions) → static UI (charts + replay).

| Component | Choice | Why |
|---|---|---|
| Language | TypeScript everywhere (Node 22+) | One language across CLI, metrics, sim, and UI lowers the contributor barrier |
| Sync | `npx opentoiletemetry sync`, single worker at 1 req/s, honors `Retry-After` in full up to 5 minutes; a longer requested wait stops the run and reports the earliest permitted retry time | CORS forces a non-browser client. Full re-list each run (about 20 calls per year of history) is simpler than cursors and catches deletions |
| Recompute detection | Refetch the detail when the list `updated` differs from both the stored body `updated` and the list `updated` at which the body was last fetched and verified; timestamps without a time zone are not read as instants (only an identical string counts as unchanged), so the decision never depends on the host time zone | `startAfter` filters on start time, so recomputed scores on old sessions are invisible to a naive cursor. The spec shows `updated` on `SessionSummary` |
| Storage | Append-only flat files, `raw/<id>.<hash>.json` (canonical JSON hash), outside the repo | At 1k to 4k sessions per year a database is overhead. Everything rebuilds from raw. DuckDB `read_json` covers ad hoc SQL with no pipeline |
| Metrics | Registry of `{id, kind, inputs, formula, guard, citation}` | One source generates `METRICS.md`, UI badges, and tests. Guards degrade a metric to "unavailable" instead of inventing a value |
| Metric naming | Throne series kept verbatim; derived metrics in OpenTelemetry style (`urine.flow.time`, `urine.flow.shape_factor`, UCUM units) | Consistent, greppable, and on brand for the name |
| UI | Vite + Svelte + Observable Plot, bound to 127.0.0.1 | The same static bundle serves 127.0.0.1 (real data, per-run key) and GitHub Pages (synthetic data) |
| Replay | Flush-script compiler + Canvas 2D kinematic sim, fixed dt, PRNG seeded by session id | The sim becomes a pure function of script + seed, which gives deterministic replay, scrubbing, export, and CI tests |
| Solver seam | `Emitter → Solver → Renderer` interface | A real 2D MPM solver can replace the kinematic one later without touching the data mapping |
| Export | [canvas-record](https://github.com/dmnsgn/canvas-record) (WebCodecs), offline frame stepping | Frame-exact MP4 and GIF |
| Token | macOS Keychain, env var fallback, redacted in logs, gitleaks rule for `thr_pat_live_` | One-year bearer token for health data |

## 3. Metrics

Three tiers. The red-team pass cut roughly a third of the candidate list as numerology (relabels of one signal, or products of two guessed categoricals).

**Tier A: measured (Throne values, shown with personal baselines)**

- Urine volume, average flow, peak flow, osmolality estimate, color, active pee time.
- Bristol type, buoyancy, diameter class, volume class.
- All timing fields, evacuation count, wad count.

**Tier B: derived (arithmetic on measured values, shipped as trendable metrics)**

| Metric | Formula | Guard |
|---|---|---|
| Flow time | $T_Q = V / Q_{avg}$ | flow fields present |
| Shape factor | $S = Q_{avg} / Q_{max}$ (plateau near 1.0, bell about 0.64, spiky below 0.4) | kept only if the probe shows Throne's definitions are consistent |
| Intermittency proxy | $1 - T_Q / T_{active}$ | dropped if it goes negative on real data |
| Personal Qmax@300 | fit $\sqrt{Q_{max}} = \beta_1 \sqrt{V} + \beta_2$, evaluate at 300 mL ([Bray 2016](https://doi.org/10.1111/iju.13099)) | at least 21 voids, voids under 150 mL excluded; trend the fit residual, never raw Qmax |
| Color b* | hex → sRGB → CIELAB, track b* | within-person trend only |
| Device-captured daily volume, void count, max and median void | sums and order statistics per local day | only on days that pass a coverage check |
| Night void count, inter-void interval | timestamps + sleep window setting | travel and DST aware |
| Dwell ratio | $1 - active / total$ session time | none |
| Time to first evacuation vs own baseline | robust z on rolling 28-day median/MAD | none |
| Wipe index | wads vs own Bristol-specific median | none |
| Bristol distribution, share of types 1-2 and 6-7, rolling entropy | counts | ordinal handling, no clinical labels |
| Regularity | CV of inter-stool interval; hour-of-day entropy | coverage check |
| Floater rate | share of floating or mixed sessions | none |

**Tier C: modeled (per-session "flight report" and replay only, never trended, always labeled)**

- **Reconstructed flow curve $Q(t)$:** scaled beta constrained by $\int Q\,dt = V$ and $\max Q = Q_{max}$, drawn as an envelope over peak position, never as a single trace.
- **Urine exit velocity:** $v = Q / A_{eff}$, with $A_{eff}$ from the [Yang et al. 2014](https://doi.org/10.1073/pnas.1402289111) scaling (about 19 mm² at 80 kg, so roughly 0.5 to 1.6 m/s at 10 to 30 mL/s). Trending it would just be trending Q.
- **Stream arc and breakup length:** ballistic trajectory, Rayleigh breakup with a tuned constant.
- **Stool mass and volume:** shown as the class plus a range band (S 20 to 80 g, M 80 to 180 g, L 180 to 400 g; bin edges are a planning estimate, Throne's are unpublished).
- **Extrusion speed:** about 2 cm/s at Bristol 3-4 from [Yang et al. 2017](https://doi.org/10.1039/C6SM02795D), scaled by Bristol type; near-ballistic for 6-7.
- **Splash height:** from drop height and piece size, tuned constant, sim gag only.
- **Fun comparators:** the 21 s mammal urination benchmark and the 12 s defecation benchmark from the same lab.

**Dropped:** Liverpool and Siroky nomogram centiles (clinic flowmeter norms applied to an unvalidated acoustic estimate), USG and color-implied osmolality (Throne's osmolality is itself color-derived, so these are circular), a night-time share-of-volume index, symptom-criteria flags, transit-time class, daily stool grams versus population medians.

## 4. Visualizations

**Replay (the hero):** a 2D side-view cutaway with scrubber, synthesized audio, and a HUD tagging every number as measured, derived, or modeled.

| Data field | Sim parameter |
|---|---|
| `urine.volume` | particle budget, bowl level, tint strength |
| `urine.flow.avg`, `urine.flow.max` | duration and the $Q(t)$ emission envelope |
| $Q(t) / A_{eff}$ | exit speed, so the arc reach breathes with flow |
| `urine.color.avg` | stream and bowl tint; the event carries up to 64 measured samples so the stream colour can follow the series |
| `active-time.pee` minus $T_Q / 0.91$ | gaps between flow lobes, only when the excess is over 15% of the expected active time (the device's usual onset and tail time, about 9% of active time, is never drawn as a gap) |
| `bss` | body preset: type 1 pellets free-fall, 2 lumpy capsule, 3-4 a soft log that docks (it is longer than the drop height), 5 soft blobs, 6-7 a fluid emitter |
| `poo.diameter`, `poo.volume` | segment width and total length |
| `poo.buoyancy` | per-piece density (sinks, floats, or alternates) |
| `numberOfEvacuations`, `timeToFirstEvacuationS`, `activeEvacuationTimeS` | piece count and schedule, with a time-compressed pre-roll |
| `totalTpWads`, `wrapUpTimeS` | paper drops, outro, flush |
| Settings: posture, drop height, body mass | standing arc vs seated geometry, splash height, $A_{eff}$ |

Rule for conflicts: measured timing always wins; the model only fills gaps.

**Other views**

1. **Timeline:** day strips of sessions with baseline bands and travel gaps labeled as away, not anomalies.
2. **Flow lab:** Qmax vs volume scatter with the personal fit, plus a gallery of reconstructed curve envelopes.
3. **Hydration ribbon:** the actual color swatches in sequence, osmolality by hour of day.
4. **Stool ledger:** Bristol calendar heatmap, 24 h polar histogram, stacked timing bars (wait, active, wrap-up).
5. **Flight report:** per-session card with the modeled numbers and mammal benchmarks.
6. **Wrapped card:** lifetime liters, hours seated, wads, and "log meters" as an explicitly labeled joke.
7. **Provenance drawer:** formula, inputs, citation, and raw JSON behind any number.

## 5. Roadmap

Estimates are for one developer. The feasibility review judged the original two-weekend estimate 2 to 3x optimistic, so these are widened.

| Phase | Deliverable | Exit criterion | Effort |
|---|---|---|---|
| 0. Probe | Full raw backfill + field-coverage matrix (series presence by session type, multiplicity, timestamp placement) | Day-one unknowns answered, schema frozen | half a day |
| 1. Is it funny | Flush-script compiler + kinematic replay on 3 hand-written fixtures | Go/no-go on the animation and art direction before any dashboard work | 1 weekend |
| 2. Data | Sync CLI, metric registry (about 20 guarded metrics), seeded synthetic generator, 3 chart views | `--demo` renders with no token, tests green | 1 to 2 weekends |
| 3. Launch | Export, share card with labels burned into frames, hosted demo with Bristol slider and drop-height knob, README | Zero-install demo works in Safari, Firefox, and Android Chrome; repo public | 1 to 2 weekends |
| 4. Depth | Time-boxed 2D MPM spike behind the solver seam, context joins (Open-Meteo, Apple Health, WHOOP), MCP server | MPM matches kinematic timing on 10 fixtures or gets shelved | open |

**Why kinematic before MPM:** a 2D MPM solver has no surface tension, so stream breakup and splash jets must be faked in the renderer either way, and stiff presets for Bristol 1-2 push real-time CPU performance to the margin. The art direction of the cutaway is the real virality lever, not solver fidelity.

## 6. Day-one checks with a real token

1. Does any series repeat within a session (one `urine.volume` per void, timestamps per evacuation)? This decides how much timing is measured versus synthesized.
2. Are flow fields present on seated sessions, and on `APP_IMAGE` and `MANUAL` sessions?
3. How does `active-time.pee` compare with $V / Q_{avg}$?
4. What are the osmolality unit and the color format in practice?
5. What does `numberOfEvacuations` count?
6. Ask Throne whether the estimated flow curve can be exposed. It would turn the reconstructed curve into a measured one.

## 7. Risks

| Risk | Mitigation |
|---|---|
| Flow data sparse or absent if most voids are seated | Coverage stat, fallback emitter labeled modeled, posture setting |
| Coverage bias: only this toilet is seen, guests may trigger sessions | Per-day coverage check, away detection, per-session exclude flag |
| Algorithm drift: Throne recomputes scores, creating fake change points | Log recompute epochs from `updated`, annotate trends |
| No ground truth for the sensor | Optional private jug-and-stopwatch calibration over 15 to 20 voids to learn bias and repeatability |
| Terms of service | A planning-stage reading of the [Terms](https://thronescience.com/pages/terms-of-service) reports clauses against reverse engineering, competitive benchmarking, and use of the Throne mark without consent (section numbers unverified by me). Use only the documented API, keep "Throne" out of the name, say "unofficial client for the Throne Personal API", avoid "better than the app" framing, and email Throne for written consent before launch |
| Health claims | Trends and personal baselines only, no disease names or "abnormal" labels, wellness disclaimer |
| Privacy leak via clips or fixtures | All public media from the seeded synthetic generator with a DEMO watermark; CI fails on a real user id or token prefix; exported frames carry "reconstructed" labels |

## 8. Open source strategy

- **License:** Apache-2.0 (patent grant, explicit trademark clause, CNCF convention).
- **Layout:** single package, engine and dashboard helpers in `src/`, frontend in `web/`, synthetic data in `fixtures/demo`, generated `docs/METRICS.md`.
- **Privacy posture:** no telemetry, no outbound calls except `api.thronescience.com`, data directory outside the repo.
- **Prior art:** no open source client, dashboard, or MCP server for this API turned up in search (it is five days old, so indexing may lag). Existing trackers are manual-entry with no simulation. A data-driven replay is the differentiator, and being first matters.
- **Launch hook:** "I gave my toilet an OpenTelemetry-grade observability stack." Lead with the hosted demo and one GIF; the cited physics (both source papers are from the Hu lab at Georgia Tech) is the credibility layer.

## 9. Decisions that are yours

1. **Posture and coverage:** what share of urination sessions carry `urine.flow.*` series (flow may be reported for standing use only), and how much of a day's sessions a single device captures. The Phase 0 field-coverage report answers both. This decides whether the uroflow half exists.
2. **Sim ambition:** launch in weeks with the kinematic replay, or is building the MPM solver part of the fun?
3. **Depiction:** decided: bowl-only cutaway, with no human figure and no anatomy. Will public clips ever use your real data or synthetic only?
4. **Throne contact:** email them before launch for mark consent and the flow curve?

Defaults if you do not care: kinematic first, bowl-only cutaway, synthetic data for everything public, contact Throne after Phase 1.
