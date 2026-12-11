# Red-team review: feasibility and scope

> **Research notes for contributors.** These are source notes taken from the literature and from planning, kept so contributors can check where a design decision came from. They are not product claims and they do not describe what the software does. The product makes no diagnostic statements: it shows no clinical thresholds, names no condition and compares you only with your own baseline. Where these notes name a clinical concept, criterion or threshold, it is to record why the product does not use it. General wellness information, not medical advice.

Nothing here was run. Performance figures are my estimates, not benchmarks.

## Attacks

**Data the API may not expose**
- **Flow is acoustic and stand-only.** For seated sessions `urine.flow.*` may be absent, and the uroflow lab, Q(t) reconstruction, Qmax@300 fit, exit velocity and arc all fall back to defaults. This gates half of every proposal.
- **Rigor theatre:** Q(t) rests on two scalars plus an assumed peak position. Monte Carlo over invented priors (S/M/L bins, α, p) gives false precision.
- **Diary metrics** (nocturnal polyuria index, diuresis, 24 h volume) need near-total capture on one toilet, which is unlikely for a travelling executive.
- **Contradictions nobody resolves:** Hu's ~10 s extrusion vs measured `activeEvacuationTimeS`, and $T_Q > T_{active}$ (negative intermittency). Rule needed: measured timing wins, the model fills the gaps.

**Sim**
- **2D MLS-MPM has no surface tension.** Rayleigh breakup, the Wheeler chain wave and Worthington jets must be faked in the renderer anyway.
- **Resolution:** a ~5 mm stream in a 40 cm bowl forces ~2 mm cells, so the pool alone is ~20k particles. Stiff Bristol 1-2 presets force small timesteps. Real-time 60 fps on CPU is marginal.
- **Wrong gates:** "10k particles at 60 fps" ignores substeps. "Volume within 5% of V" is meaningless in 2D without an assumed depth.
- **Golden frames:** JS transcendental functions are not bit-identical across engines. Pin one runtime or hash state with tolerance.

**Overbuilt for ~1k to 4k rows/year**
- DuckDB, Parquet and duckdb-wasm; six-package monorepo; PELT, cosinor and FDR correlations; context connectors; MCP server; web component.

**Sync**
- The content hash needs canonical JSON, or key order creates phantom versions.
- A 7-day overlap misses older recomputes. Diff a summary score hash on every full re-list.
- Sessions reaching DONE late appear behind the cursor.
- MANUAL and APP_IMAGE sessions lack device series.
- Local-day and sleep-window maths must handle UTC and DST.

**Hidden effort**
- Art direction of the cutaway (the real virality lever, budgeted nowhere), time compression of multi-minute sessions, GIF size, and the demo generator (blocked until the real schema is seen).
- mvp-first's "Weekend 2" is roughly 2 to 3x optimistic.

## Build order
1. **Full raw backfill as the probe** (schema-agnostic, minutes), then a field-coverage matrix: series presence by session type, multiplicity, timestamp placement. Twenty sessions is too few.
2. **Flush-script compiler plus kinematic replay** on three hand-written fixtures. Go/no-go on "is it funny" before any dashboard.
3. Demo generator, ~20 guarded metrics, three chart views.
4. Export, hosted demo with sliders, launch.
5. Post-launch: time-boxed MPM spike behind the solver seam.

## (a) Scores

| Proposal | Value | Feasibility | Honesty |
|---|---|---|---|
| mvp-first | 7: ships the joke and the data | 8: flat files and a kinematic sim; schedule optimistic | 8: explicit fallbacks and deferrals |
| science-first | 6: depth few will read; sim arrives in phase 4 | 4: 36 to 51 days, MPM plus stats plus connectors | 7: admits the ToS conflict; intervals overstate knowledge |
| spectacle-first | 8: best viral asset | 4: MPM on the critical path with no launchable intermediate | 7: states nothing was run, gates on a spike; "Bristol-accurate" oversells |

## (b) Base and grafts
**Base: mvp-first.**
- **From spectacle-first:** the flush-script compiler (session to script plus seed), the hosted demo's Bristol slider and drop-height knob, the flight report with mammal benchmarks, the share card, the Watson TP easter egg.
- **From science-first:** a metric registry of {formula, citation, guard} that generates METRICS.md and UI badges (no Monte Carlo), guards that degrade to "unavailable", the provenance drawer, and Liverpool curves only behind an opt-in toggle.

## (c) Missed by all three
- **Posture and anatomy:** the API exposes neither, yet both set the sim geometry (standing arc vs seated) and the Yang velocity model. Needs a setting, or inference from flow-field presence.
- **Depiction and taste:** bowl-only cutaway vs a cartoon figure decides whether the README GIF is shareable.
- **Combined sessions:** pee and poo ordering is unknown without per-metric timestamps.
- **Measured vs modeled reconciliation** (see above).
- **Audio:** a synthesized stream and plop would help sharing and is cheap.
- **Away detection:** multi-day gaps should be labelled as travel, not anomalies.

## (d) Owner questions
1. What share of urination sessions carry `urine.flow.*` (a proxy for standing use), and what share of a day's voids and stools does a single device capture? Field coverage answers this.
2. Is building the MPM solver part of the fun, or is launching in weeks with a kinematic sim the priority?
3. How explicit should the depiction be, and will you ever publish clips of your own data under your name, or demo data only?
4. Will you contact Throne before launch (trademark consent, the flow curve), and how should sessions from other household members or guests be handled?