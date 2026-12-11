# OpenToiletemetry: build plan and review gates

## Context

Throne launched a read-only Personal API on Dec 4 2026. The goal is an open source, local-first tool that gives deeper visibility into urine and stool data than the app does (volume, velocity, derived metrics) and literally animates each session. Research, three competing designs, and two red-team reviews are done; the full write-up is [PLAN.md](../PLAN.md). This file is the executable version: phases, owned directories, and where an independent review is required.

**Facts that constrain the design** (from the [OpenAPI spec](https://api.thronescience.com/personal/v1/docs) and a direct CORS test):

- Three GET endpoints, bearer token. Per-session scalars only: urine volume, average and peak flow, osmolality estimate, color; Bristol type, buoyancy, small/medium/large diameter and volume; timing fields, evacuation count, wads. A rate limit is not recorded in any source in this repository; the client paces itself at about one request per second and honours `Retry-After` in full up to 5 minutes; a longer requested wait stops the run and reports the earliest permitted retry time.
- No flow curve, images, audio, stool mass or stool velocity. Urine flow is reportedly acoustic and reportedly stand-to-pee only.
- CORS preflight returns 405, so a browser cannot call the API. A local sync CLI is mandatory.
- Consequence: urine volume and flow are measured; exit velocity and everything quantitative about stool is modeled. Every number is tagged measured, derived or modeled.

Nothing has been built or run against a real token.

## Name: OpenToiletemetry

- **Availability:** `opentoiletemetry` was unclaimed on npm (404) and a GitHub repo search returned nothing when checked. Domains are unchecked.
- **Identifiers:** repo and npm package `opentoiletemetry`, CLI `npx opentoiletemetry sync`, data directory `~/.opentoiletemetry`, Keychain service `opentoiletemetry`.
- **Trademark note:** OpenTelemetry is a Linux Foundation mark, and the name is an obvious riff on it. For a parody hobby project the practical risk is low, but it is not zero. Mitigations: the shared non-affiliation line (`src/contracts/legal.ts`) in the README and UI footer, no OpenTelemetry logo or telescope artwork, and a courtesy heads-up to the OTel governance committee before launch.
- **Make the name earn itself:** add an OTLP exporter in Phase 4 so sessions and derived metrics can be shipped to any OpenTelemetry backend. Combined with OTel-style metric naming, the pun becomes a real feature and a stronger launch hook.

## Architecture (unchanged from PLAN.md)

The sync CLI writes raw JSON outside the repository. The derive engine produces the dataset for the Svelte dashboard in `web/`. It displays Observable Plot charts and replays seeded flush scripts on a three.js stage, with a 2D cutaway fallback. See [ARCHITECTURE.md](ARCHITECTURE.md).

- Single TypeScript package with engine and shared dashboard logic in `src/`, synthetic data in `fixtures/demo/`, and a generated metric reference in `docs/METRICS.md`.
- Kinematic sim first behind an `Emitter → Solver → Renderer` seam; a 2D MPM solver is a later time-boxed spike.
- About 20 trendable derived metrics (flow time, shape factor, personal Qmax at 300 mL, dwell ratio, wipe index, regularity, coverage-checked daily totals). Modeled values (reconstructed flow envelope, exit velocity, stool mass band, extrusion speed, splash) appear only in the per-session flight report and replay.
- Derived metric names follow OpenTelemetry conventions (`urine.flow.shape_factor`, UCUM units).

## How the work is organised

| Role | Owns |
|---|---|
| **Maintainer** | Contracts (flush-script schema, registry types, raw-store layout), merges, browser verification, release decisions |
| **Builders** | One `src/` directory each, in disjoint directories; never two writers on the same files. Binding rules in [CONVENTIONS.md](CONVENTIONS.md) |
| **Reviewers** | A correctness review on every merge and a security review before launch |
| **Independent reviewer** | The four gates below, run by a reviewer that did not write or design the code under review |

**Rules:**

- **Contracts first.** Contracts live in `src/contracts/` and are frozen before builders start on them; a needed change is requested, not made by a builder.
- **Review independence.** A gate reviewer gets the code and the spec, never the author's conclusions or expected answers.
- **Escalate on repeated failure.** A builder that fails the same test twice gets a second, independent diagnosis.

## Phases

### Step 0. Setup

- Pick a permanent project folder and `git init` on a feature branch.
- Copy `PLAN.md` and the research briefs into `docs/research/` so the citations survive.

### Phase 0. Probe (half a day)

- A schema-agnostic backfill script and a field-coverage matrix (series presence by session type, multiplicity per session, timestamp placement, value formats).
- The owner creates the token in the Throne app and stores it in the macOS Keychain. Nobody else sees it.
- The matrix reports counts, formats and coarse aggregates (a month range, a calendar-coverage band, quartiles of a flow and timing ratio), never an individual value, id or exact date. It still describes the owner's usage pattern, so it is shared only if the owner chooses to after reading it.
- **Exit:** the day-one unknowns are answered and the schema is frozen.

### Phase 1. Is it funny (1 weekend)

| Task |
|---|
| Flush-script schema, compiler, three hand-written fixtures |
| **Gate 1:** review the contract before anything is built on it |
| Three static cutaway mocks in different styles (flat infographic, technical cross-section, cartoon claymation); the owner picks one |
| Kinematic solver and Canvas renderer in the chosen style |
| Scrubber, provenance HUD, synthesized audio |
| Browser check and a recording for the owner |

**Exit:** a go/no-go on the animation before any dashboard work.

### Phase 2. Data (1 to 2 weekends): four parallel builders

| Directory | Task |
|---|---|
| `src/contracts` | Registry types and derived schema, frozen before builders start |
| `src/sync` | API client, paging, `Retry-After`, Keychain, canonical-hash raw store, late-update detection via `updated` |
| `src/derive` | Registry and about 20 guarded metrics, tests reproducing the worked numbers from the research briefs |
| `src/synth`, `fixtures/demo` | Seeded, schema-identical demo generator from published physiology ranges |
| `web/` | Timeline, flow lab, stool ledger. Starts once the derived schema is frozen |
| | Correctness review on every merge |
| | **Gate 2:** sync, token handling, storage |
| | **Gate 3:** metric math audit |

**Exit:** `--demo` renders with no token; tests green; both gates closed.

### Phase 3. Launch (1 to 2 weekends)

| Task |
|---|
| MP4 and GIF export, share card with "reconstructed" labels burned into frames |
| GitHub Pages build on synthetic data, Bristol slider, drop-height knob |
| Generated `METRICS.md`, README scaffold |
| Launch post draft, final end-to-end verification |
| Playwright tests for the built dashboard in Chromium |
| Security review of the full repository |
| **Gate 4:** release gate before the repository goes public |
| The owner's explicit yes before anything is pushed public or posted |

### Phase 4. Depth (open ended)

- A time-boxed MPM spike (constitutive-model tuning is the hardest numerical work in the project). If it is unstable after that, a second independent implementation pass; if both fail, it is shelved.
- One builder per context connector (Open-Meteo, Apple Health, WHOOP), one for an MCP server.
- An OTLP exporter: each session becomes a set of OTLP metric data points, sent to a collector endpoint the user configures. Off by default, since it moves health data off the machine.

## Review gates

Why independent gates at all: authors and reviewers who share context share blind spots, and a reviewer handed the author's reasoning tends to confirm it. Each gate therefore gets the code and the spec, never the author's conclusions or expected answers.

| Gate | When | Scope | Why here |
|---|---|---|---|
| **1. Contract** | Phase 1, before the sim is built | Flush-script schema, solver seam, raw-store layout | Everything depends on it and it is the most expensive thing to change later |
| **2. Sync and secrets** | Phase 2, before the first permanent backfill | Token leak paths, log redaction, canonical hashing, idempotent upsert, 429 handling, UTC and DST | A long-lived token for health data; storage bugs silently corrupt history |
| **3. Metric math** | Phase 2, after the registry is complete | Independent re-derivation of each formula from its cited source; units (microseconds vs seconds, string-typed numbers), ordinal statistics, guards | The project's credibility rests on these numbers; this is where confirmation bias is most likely |
| **4. Release** | Phase 3, before going public | Privacy sweep of fixtures, git history and media; claims wording; license and attribution | Publishing is irreversible |
| **Rescue** | Any phase | A builder fails the same test twice, or the MPM solver will not stabilize | A second, independent diagnosis |

**No gate for:** the Phase 0 probe (throwaway), art direction (a matter of taste), README copy.

**Handling findings:** each finding is reproduced with a failing test before it is fixed, and the report says which were confirmed, which were rejected and why.

**Privacy boundary:** reviewers only ever see code and synthetic fixtures. Real data and the token live outside the repository.

## Defaults assumed

Any of these can be overridden: kinematic sim before MPM; bowl-only cutaway; synthetic data for everything public; Apache-2.0; contact Throne about the flow curve and use of their mark after Phase 1; heads-up to the OTel governance committee before launch. Which postures the sessions cover (whether urination sessions carry `urine.flow.*`) is answered empirically by the field coverage in the Phase 0 coverage matrix.

## Verification

- **Phase 0:** the probe prints the coverage matrix from a real account.
- **Unit tests (vitest):** metric formulas against worked numbers; sync against recorded synthetic responses including 429 and paging.
- **Determinism:** each fixture's flush script replays to the same state hash (with tolerance) on a pinned runtime.
- **Demo mode:** `--demo` renders the full UI with no token and no network.
- **Browser.** Run the dashboard Playwright suite in Chromium with `npm run e2e`. Use the synthetic dataset for visual checks and recordings.
- **Leak checks in CI:** a gitleaks rule for any `thr_pat_` token that is not a `thr_pat_test_` one; `npm run check:fixtures` over every committed file; a freshness test for every generated file.
- **Gates:** all four gates and the security review closed before launch.
