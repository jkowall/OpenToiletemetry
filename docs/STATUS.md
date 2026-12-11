# Status

Current state of OpenToiletemetry as of 2026-12-10, version `0.1.0`. What comes next is in [ROADMAP.md](../ROADMAP.md); what changed is in [CHANGELOG.md](../CHANGELOG.md).

**In one line:** the whole pipeline (sync, derive, probe, dashboard, replay, export, OTLP, MCP, context connectors, demo site) is built and covered by automated tests on synthetic data. Sync, derive and probe have run against one real Throne account, which answered the day-one schema questions and exposed engine gaps that are being fixed (see below).

## What works and how it is verified

| Area | What ships | How it is verified |
| --- | --- | --- |
| Sync and store | Paced client, `Retry-After` handling, content-addressed append-only raw store, single-writer lock, late-update and deletion detection, token from Keychain or `THRONE_TOKEN` | Unit tests in `src/sync`, seeded property tests over random operation sequences (`src/sync/adversarial.test.ts`), integration tests against the synthetic mock server in `src/synth` (`test/integration/`) |
| Derive | Metric registry, baselines, personal peak-flow fit, coverage-checked day totals | Worked-number tests in `src/derive`, regression tests for each external math-audit finding, and a test that the committed demo fixtures match the generators run through the production derive |
| Probe | Field-coverage report, aggregates only | Tests in `src/probe` for the share, naming and quartile thresholds and the final scrub |
| Dashboard and replay | `web/` (Svelte 5, three.js), `src/ui-core/`, `src/script`, `src/sim`, `src/skins` (2D cutaway fallback) | Web unit suite (`vitest.web.config.ts`), compiler and solver determinism tests (state hash after seek equals state hash after a straight run), and the browser suite in `e2e-web/` on Chromium with SwiftShader WebGL |
| Export | GIF, MP4, WebM, PNG share card with burned-in labels | Tests in `src/export` and browser encode and frame checks in `e2e-web/` |
| OTLP, MCP, connectors | `src/otlp`, `src/mcp`, `src/context` | Unit tests per module and integration tests in `test/integration/` |
| Documentation claims | README, SECURITY.md, docs/PRIVACY.md and the FAQ say what the code does | `test/docs/` checks named sentences against the code, the shared legal wording, relative links and the no em dash rule |

### Continuous integration

Defined in [.github/workflows/ci.yml](../.github/workflows/ci.yml). The repository has not been pushed to GitHub yet, so **no workflow has run on GitHub**; local runs are the only evidence so far, and this document does not record a pass or fail result for any revision. Rerun the commands in [AGENTS.md](../AGENTS.md) for the revision in question.

- **`verify` job:** `npm ci`, `npm run typecheck` (both TypeScript projects), `npm test` (the root and web suites), the generated-files freshness test by name, `npm run check:fixtures`, `npm run build:ui`, `node scripts/gen-metrics-doc.ts --check`, the Svelte compile check (`node scripts/check-svelte.ts`), and a gitleaks scan of the full history with the gitleaks CLI pinned by version and SHA-256.
- **`e2e` job:** the 3D dashboard browser suite (`npm run e2e`) on Chromium.
- **Demo site** ([pages.yml](../.github/workflows/pages.yml)): runs only after CI has succeeded for a push to `main`, on the commit CI checked; the privacy guard, then `npm run build:demo`, then deploy to GitHub Pages. The Pages source must be set to GitHub Actions first.
- **CodeQL** ([codeql.yml](../.github/workflows/codeql.yml)): `actions` and `javascript-typescript` analysis on pull requests, pushes to `main` and weekly. Added for the release; never run.
- Every third-party action is pinned to a commit SHA, and the workflow tests in `test/scripts/` check that for `ci.yml`, `pages.yml` and `codeql.yml`.

### Generated files and the privacy guard

- `docs/METRICS.md` is generated from the registry (`npm run docs:metrics`); `node scripts/gen-metrics-doc.ts --check` fails when it is stale.
- `test/scripts/generated-fresh.test.ts` rebuilds every committed generated artefact (the demo fixtures in `fixtures/demo/`, `docs/METRICS.md`, the UI sample in `src/ui-core/dev/`) and fails with the regenerate command when one differs.
- `npm run check:fixtures` scans every file that would be committed for token-shaped strings other than `thr_pat_test_`, email addresses outside example domains, absolute home paths, non-demo user ids and non-generator session ids under `fixtures/`. It runs in CI, before the demo build, and inside `npm run build:demo`.

## Measured, derived and modeled

At release the registry holds 57 metrics: 19 measured, 32 derived, 6 modeled. The header of [METRICS.md](METRICS.md) is the current count.

- **Measured:** values the device or the app reported, unit-normalised only (urine volume, average and peak flow, osmolality estimate, colour, Bristol type, classes, timings, counts).
- **Derived:** arithmetic on measured values (flow time, shape factor, intermittency proxy, colour b*, the personal peak-flow fit and its residual, day totals, regularity, baselines).
- **Modeled:** values that rest on assumed constants or published physical models (exit velocity, stool mass and length bands, extrusion speed). Never trended, always with a band. Everything the replay draws beyond the measured scalars is modeled too, and says so.

## Not validated

- **One real account so far.** Sync, derive and probe have run against one real account; the probe report was reviewed by the owner and is not committed. Its answers to the day-one questions (section 1 of the probe report; [PLAN.md](../PLAN.md) section 6 lists the original set):
  - Flow and volume are reported only on urination-only visits, never on a visit that also contains stool, and some flow voids carry an average without a peak.
  - Urine colour is a time series of `#rrggbb` samples inside each void; every other series has one row at the session start (Bristol and gut score occasionally two).
  - A void row's timestamp marks the start of the void. Active time runs slightly longer than volume divided by average flow.
  - Activity-time rows are present with value 0 on visits without that activity.
  - Stool volume, diameter and buoyancy are one class per visit, while the evacuation count is often above 1.
  - Counts arrive as strings, every timestamp carries a zone, and photo entries from the app arrive as their own session type.
- **Engine fixes for the gaps that run found have landed; verification on the real account is pending.** Zero-valued activity rows are no longer read as evidence (a pee-only replay draws no stool), each void's colour is the device sample nearest the per-channel CIELAB median of its colour series (the medoid; colour b* is the median itself), an average flow without a peak is kept as measured, and the device's normal active-time overhead (active time about 1/0.91 of flow time) is no longer drawn as a gap. These fixes are verified on synthetic sessions built in the real account's shape, and the synthetic demo is generated in that shape, so the demo, the tests and the screenshots exercise it. A clean re-derive of the real account has not been run yet, and the raw colour rows that `derived.json` repeats per session are not compacted yet (about 12 MB for one real account). Both are tracked in [ROADMAP.md](../ROADMAP.md), with the other open questions.
- **Other assumptions remain unconfirmed:** the osmolality unit (believed mOsm/kg) and whether the behaviour above holds across accounts and device firmware.
- **API behaviour from secondary sources only:** the rate limit is not documented in the material this project has; the one-year token lifetime and the one-token-at-a-time rule are reported, not verified; that urine flow is captured on standing voids only is reported, while the one real account shows a different pattern (no flow or volume whenever the visit contains stool), so posture as the cause is not verified.
- **Modeled constants** are project assumptions anchored on the cited papers; the stool mass class edges are not Throne's (which are unpublished).
- **METRIC_SPEC citations** were partly written from memory and still need re-verification against the primary sources ([RELEASING.md](RELEASING.md)).

## Known visual issues in the replay

Stool material and motion are accepted. Open items:

- **Sinking pieces rest at the waterline instead of on the bowl floor.** This contradicts the measured buoyancy attribute, so it is an honesty issue, not only polish, and is first in the replay work on the roadmap.
- A rim line shows before the tip on hanging pieces at close zoom.
- Type 3 pieces lack surface fissures.
- Neighbouring pieces touch during the flush.
- The export readout panel is oversized.

The experimental particle solver has its own list of non-physical behaviours in [src/sim-mpm/README.md](../src/sim-mpm/README.md); it is off by default and hidden from the default UI.

## Release follow-ups

Owner tasks before or shortly after the repository goes public. [RELEASING.md](RELEASING.md) is the checklist; its Done section records what was completed before the first push (gitleaks digest pin, classic dashboard removal, repository URL and contacts in SECURITY.md and CODE_OF_CONDUCT.md, package metadata).

- Create the public repository, set the Pages source to GitHub Actions, enable private vulnerability reporting, protect `main` and require the CI jobs.
- Written consent from Throne Science for use of their name.
- A courtesy note to the OpenTelemetry governance committee about the name.
- Decide whether the MPL-2.0 evidence for the GIF quantizer that gifenc embeds (`pnnquant2`; NOTICE records it, and the exact copied revision is unknown) is enough to distribute the browser bundle, or replace it.
- Re-verify the METRIC_SPEC citations.
- Record the demo GIF for the README from the synthetic demo.
- Firefox and WebKit coverage for the 3D dashboard (WebGL in headless engines).
- Publish the `opentoiletemetry` package to npm (`package.json` is still `private`).
- Run gitleaks over the history and confirm the first CI run. The gitleaks SHA-256 digest in `ci.yml` matches the digest GitHub records for the 8.30.1 release asset; an independent download-and-hash check is still optional in RELEASING.md.

## Review history

[BUILD_PLAN.md](BUILD_PLAN.md) defines four independent review gates (contract, sync and secrets, metric math, release), a security review of the full repository and a rescue gate. The repository records review work only through regression tests named after findings, and through the design-stage critiques in `docs/research/`:

- **Design stage:** two red-team critiques (`docs/research/critiques-feasibility.md`, `docs/research/critiques-validity.md`) of three competing designs.
- **Gate 2 (sync and secrets):** findings `gate2-01` to `gate2-25`, each with a regression test in `src/sync`, `src/cli` or `test/integration/`.
- **Gate 3 (metric math):** an external math audit (findings `math-01` to `math-29`, `src/derive/math-audit.test.ts`) and a second audit described as the gate-3 recheck (`src/derive/math-audit-2.test.ts`).
- **Release and honesty reviews:** findings with `release-` ids (including security items `release-S1` to `release-S10`; no regression test names `release-S4`) and `honesty-` ids, with regression tests across `src/` (derive, script, mcp, cli, sync, otlp, export, context, skins, ui-core), `web/` (lib, stage) and `e2e-web/`, plus a third fix round (`src/cli/cli-fix3.test.ts`).
- **Not recorded:** a Gate 1 contract review, a finding set labelled Gate 4, or the full-repository security review. The contract files mention clarifications "after the review rounds" without naming them. Treat these gates as open until the owner records otherwise.

No review in this list involved real data or the token; reviewers saw code and synthetic fixtures only.
