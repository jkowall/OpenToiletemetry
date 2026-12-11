# AGENTS.md - OpenToiletemetry development guide

This document defines the repository-specific rules for AI coding assistants working on OpenToiletemetry. Human contributors follow [CONTRIBUTING.md](CONTRIBUTING.md); the binding builder rules are in [docs/CONVENTIONS.md](docs/CONVENTIONS.md). Where this file and those disagree, stop and ask.

## Mandatory first step

Before planning, reviewing or editing, read this file from disk rather than relying only on pasted context. Then inspect the current files and worktree state relevant to the request.

Every implementation plan must cover, when applicable:

- Code, contract and data-shape changes
- Tests and regression coverage (synthetic data only)
- Generated files to regenerate
- Documentation impact, including wording and the non-affiliation line
- Version and `CHANGELOG.md` decision
- Validation commands
- Commit, push, deployment and publishing boundaries

## Project overview

OpenToiletemetry is an unofficial, local-first observability stack for the Throne Personal API. A sync CLI stores raw sessions on the user's machine, a pure derive step computes metrics from a registry, and a local 3D dashboard charts them against the user's own baseline and replays each session as a deterministic reconstruction. Optional extras export to OpenTelemetry (OTLP), answer an MCP client, and pull context from weather, Apple Health and WHOOP.

Every value is labelled measured, derived or modeled. All output is general wellness information about the user's own trends. Passing tests does not establish that a modeled value is right, and only one real account has been checked so far (see [docs/STATUS.md](docs/STATUS.md)).

## Technology

- TypeScript 7, strict, ESM, erasable syntax only; Node 22.18 or newer runs the sources directly with native type stripping (`.node-version` pins that floor; CI runs Node 24)
- Svelte 5, Observable Plot and three.js (WebGL2) for the dashboard in `web/`, built with Vite 8 (`vite.web.config.ts`)
- Vitest for unit, property, determinism, contract and documentation tests (`vitest.config.ts` for `src/` and `test/`, `vitest.web.config.ts` for `web/`)
- Playwright for the browser suite in `e2e-web/` (Chromium with SwiftShader WebGL, `playwright.web.config.ts`)
- `@modelcontextprotocol/sdk` and `zod` for the MCP server; `gifenc` and `mediabunny` for export; `saxes` and `yauzl` for the Apple Health export reader
- No database, no backend, no telemetry. The only automatic network call is `sync` to `https://api.thronescience.com`

## Repository structure

```text
bin/opentoiletemetry.js   # CLI entry point
src/
├── cli.ts                # Thin command wiring; imports modules lazily
├── cli/                  # serve, access key, exclusion revision, exit codes, settings lock wiring
├── contracts/            # Frozen specification: API shapes, settings and store layout, derived
│                         # schema, metric ids, model constants, flush script, emission, solver,
│                         # export, context, legal wording (legal.ts)
├── sync/                 # API client, token loading, content-addressed raw store, locks, sync run
├── derive/               # Normalisation, metric registry (derive/metrics/), baselines, fit; pure
├── probe/                # Field-coverage report with redaction; aggregates only
├── synth/                # Seeded synthetic generator and mock API server for tests and the demo
├── script/               # Flush-script compiler: derived session to replay timeline with provenance
├── sim/                  # Kinematic solver, player, fixtures, dev harness
├── sim-mpm/              # Experimental 2D MLS-MPM solver (off by default; see its README)
├── skins/                # 2D Canvas skins; cutaway is the dashboard fallback without WebGL2
├── audio/                # Synthesised replay sound
├── export/               # GIF, MP4, WebM and PNG export with burned-in labels
├── otlp/                 # OTLP/HTTP metrics exporter, loopback by default
├── mcp/                  # Read-only MCP server over stdio
├── context/              # Opt-in connectors: openmeteo, applehealth, whoop
└── ui-core/              # Pure presentation logic used by web/: lib/ (data, routes, format,
                          # plots), replay/ (compile, solvers, export runs), dev/ (UI sample)
web/                      # The dashboard: Svelte views, design system, three.js stage and replay deck
e2e-web/                  # Playwright browser suite for web/
test/                     # docs/ (claims, links, NOTICE), integration/, scripts/ (guards, workflows)
scripts/                  # gen-metrics-doc, build-demo, check-fixtures, check-svelte, notices
fixtures/demo/            # Committed synthetic demo dataset (generated, never hand-edited)
docs/                     # Architecture, metric spec, generated METRICS.md, privacy, FAQ, status, ADRs
.github/                  # CI, Pages, CodeQL, issue templates, Dependabot, CODEOWNERS
```

The classic 2D dashboard (`src/ui`) was removed before 0.1.0 ([ADR 0004](docs/adr/0004-3d-dashboard.md)). Do not reintroduce it or its scripts.

## Development commands

```bash
npm ci                                          # Install the locked dependency tree
npm run typecheck                               # tsc --noEmit for tsconfig.json and web/tsconfig.json
npm test                                        # Root vitest suite, then the web/ suite
npm run e2e                                     # Browser suite for web/ (npx playwright install chromium once)
npm run dev                                     # Vite dev server for web/ on the demo fixtures
npm run build:ui                                # Build web/ into dist/web (what serve runs)
npm run build:demo                              # Build the static demo site into dist/demo
npm run docs:metrics                            # Regenerate docs/METRICS.md from the registry
npm run check:fixtures                          # Privacy guard over every file that would be committed
node scripts/gen-metrics-doc.ts --check         # Fail when docs/METRICS.md is stale
node scripts/check-svelte.ts                    # Compile every .svelte file; fail on any warning
npx vitest run test/scripts/generated-fresh.test.ts   # Generated files match their generators
npx vitest run <dir>                            # One module's tests
node bin/opentoiletemetry.js serve --demo       # Serve the synthetic demo (after npm run build:ui)
```

`npm run e2e:web` is an alias of `npm run e2e`. When another dev server or suite is running, set `OTM_E2E_PORT` to a free port. Vite may need `--bypass-lock` when a second instance runs in the same checkout.

Never run `sync`, `probe` or anything else that needs a real token. The mock server in `src/synth` and the demo dataset cover the whole pipeline. Do not open GUI applications, deploy, publish to npm, or push unless the user explicitly asks for that action.

## Hard rules

### Token and secrets

The guarantees are in [SECURITY.md](SECURITY.md#token-handling-guarantees); in short:

- The token is read only from the macOS Keychain (service `opentoiletemetry`, account `throne-pat`) or from `THRONE_TOKEN`. Never accept it as a command-line argument, never write it to the data directory, settings, logs, the probe report, derived data, a fixture or a test.
- It is sent only to `https://api.thronescience.com`. `THRONE_API_BASE` accepts only that exact origin or a loopback host over http, and a loopback base only with a `thr_pat_test_` token. Redirects are refused.
- Redact output with `redactThroneTokens` from `src/contracts/throne.ts`: the literal token first, then `thr_pat_` followed by any run of non-whitespace, non-quote characters.
- The browser never sees the token. Never call the Throne API from `web/`.
- Fake tokens in tests use the prefix `thr_pat_test_`. Negative-control tokens that test refusal or redaction are built at run time and never committed as literals (see [docs/CONVENTIONS.md](docs/CONVENTIONS.md)).
- Never read the user's real data directory (`~/.opentoiletemetry` or `OTM_DATA_DIR`), the Keychain item, or any credential file outside the repository.

### Data and media

- Only synthetic data enters the repository: fixtures, tests, screenshots, GIFs, videos, probe output and issue text. Public media is recorded from `serve --demo` so the DEMO watermark is burned in.
- `npm run check:fixtures` must pass. It scans every file that would be committed for token-shaped strings, email addresses outside example domains, absolute home paths, non-demo user ids and non-generator session ids. Do not weaken it to make a file pass.
- The public demo is generated from fixed-seed generators, never copied from a data file.

### Honesty

- Every value carries a provenance kind: `measured`, `derived` or `modeled` ([ADR 0002](docs/adr/0002-provenance.md)). A per-value override is allowed; an unknown kind is treated as modeled.
- A failed guard yields `{ v: null, reason }`. Never guess, never substitute 0, never emit NaN or Infinity. A missing duration is "not measured", never 0 seconds.
- Modeled registry metrics are never trendable, always carry a `lo`/`hi` band, and take constants from `src/contracts/models.ts` with their source. Replay drawing values say "no band available" with the reason.
- The replay draws measured timing where it exists; the model only fills gaps, and the HUD says which parts are modeled. Exports burn the labels into the frames.
- New metric ids follow OpenTelemetry style with UCUM units ([ADR 0003](docs/adr/0003-metric-naming.md)) and are a contract change.

### Wording and depiction

- General wellness only. No disease or condition names, no "abnormal", no diagnosis, screening or treatment language, no normal ranges or population centiles. Describe trends against the user's own baseline. The research notes in `docs/research/` are the one documented exception and carry a banner.
- The replay never depicts a human body, figure or anything that reads as a body part ([ADR 0005](docs/adr/0005-no-human-body.md)). Streams and stool emerge from outlets on the fixture.
- Use "Throne" only descriptively ("unofficial client for the Throne Personal API"). No Throne or OpenTelemetry logos.
- Where a surface carries a disclaimer, use the shared text from `src/contracts/legal.ts`: "Unofficial. Not affiliated with or endorsed by Throne Science, OpenTelemetry, the CNCF or the Linux Foundation." plus the wellness note. Do not paraphrase it.
- No em dashes in docs or user-facing strings. Use commas, periods, semicolons or parentheses. Prose is direct and technical.

### Generated files

Regenerate, never hand-edit:

| File | Regenerate with |
| --- | --- |
| `docs/METRICS.md` | `npm run docs:metrics` |
| `fixtures/demo/sessions.json`, `derived.json`, `context.json` | `node bin/opentoiletemetry.js demo` |
| `src/ui-core/dev/derived.sample.json` | `node src/ui-core/dev/make-sample.ts` |

`test/scripts/generated-fresh.test.ts` fails and names the command when any of them is stale.

### Code

- `src/contracts/` is the frozen specification. Change it only in a dedicated, flagged change; never as a side effect.
- Keep the core pure: no `Date.now()`, `Math.random()` or I/O inside functions that compute. Randomness comes from `makeRng(script.seed)`. The solver steps at a fixed 120 Hz; bump a solver's `revision` whenever a change alters its state sequence.
- Modules import each other only through `index.ts`. Relative imports carry the `.ts` extension; use `import type` for types.
- Tolerate the API: unknown keys, series, enum values and missing fields must never throw.
- No new runtime dependency without a stated reason; NOTICE must list exactly the direct runtime dependencies with their licences (a test enforces it).
- Network calls only where [docs/PRIVACY.md](docs/PRIVACY.md) names them. A connector has a fixed host allowlist.

## Verification matrix

### Documentation-only

- Check every changed command, path and count against the code.
- `npx vitest run test/docs` (claims, relative links and no em dashes in README.md, CONTRIBUTING.md, SECURITY.md, CODE_OF_CONDUCT.md, NOTICE, AGENTS.md, ROADMAP.md, CHANGELOG.md, `docs/*.md` and `docs/adr/*.md`).
- `npm run check:fixtures`.

### Engine, CLI or module code (`src/`)

- `npm run typecheck`
- `npm test`
- `npm run check:fixtures`
- `npx vitest run test/scripts/generated-fresh.test.ts` when derive, synth or the registry changed, after regenerating

### Metrics

- Everything above, plus a worked-number test for the metric, `npm run docs:metrics`, and `node scripts/gen-metrics-doc.ts --check`
- An independent review of the formula against its cited source before calling it done ([docs/BUILD_PLAN.md](docs/BUILD_PLAN.md), Gate 3)

### Dashboard, replay or export (`web/`, `src/ui-core/`, `src/script/`, `src/sim/`, `src/skins/`, `src/export/`)

- `npm run typecheck`, `npm test`, `node scripts/check-svelte.ts`, `npm run build:ui`
- `npm run e2e` (with `OTM_E2E_PORT` set to a free port if a dev server is running)
- For a visual change, compare before and after frames from the synthetic demo, and check that nothing reads as a body part
- `npm run build:demo` when the demo build or its data path changed

### Sync, token, store or serve

- Everything in the engine row, plus the adversarial and integration suites (`npx vitest run src/sync test/integration`)
- A security review before release for any change to a path listed in SECURITY.md "Scope"

### Workflows

- `npx vitest run test/scripts` (for ci.yml, pages.yml and codeql.yml: actions pinned to full commit SHAs and read-only top-level permissions; the named CI steps; the Pages deploy gated on CI)

## Definition of done

A task is complete only when:

1. The requested change is implemented without unrelated rewrites.
2. Behaviour changes have proportionate tests on synthetic data.
3. The applicable verification above passes, or the exact unrun or failed command is reported.
4. Generated files are regenerated, not edited.
5. User-visible behaviour, contracts, privacy paths and trust boundaries are documented.
6. The version and `CHANGELOG.md` impact is decided for release work.
7. The final response lists the outcome, the commands run with their results, and remaining risks, including anything not verified.

## Documentation map

- `README.md`: what the tool does, quick start, command reference, honesty model
- `ROADMAP.md`: Current, Next, Later candidate and Out of scope
- `CHANGELOG.md`: user-visible changes
- `docs/STATUS.md`: current state, what is verified and how, known issues, review history
- `docs/adr/`: architecture decision records
- `docs/ARCHITECTURE.md`: pipeline, module map, contracts, determinism, the solver seam
- `docs/METRIC_SPEC.md`: build specification for every metric; `docs/METRICS.md`: generated reference
- `docs/PRIVACY.md`: data flow, storage, what each optional feature sends
- `docs/CONVENTIONS.md`: binding builder conventions
- `docs/BUILD_PLAN.md`: phases and review gates; `docs/RELEASING.md`: owner's release checklist
- `docs/FAQ.md`: user questions; `docs/research/`: contributor research notes (not product claims)
- `SECURITY.md`: reporting and the token guarantees

## Common pitfalls

1. Reading a missing field as 0, or a missing duration as 0 seconds.
2. Trending a modeled value, or a raw average or peak flow that depends on volume.
3. Treating a day inside an observed gap as a day with zero sessions.
4. Treating a timestamp without a zone as an instant.
5. Calling `Math.random` or reading the clock inside the solver, the compiler or derive.
6. Hand-editing `docs/METRICS.md` or the demo fixtures instead of regenerating them.
7. Pasting a token-shaped string into a test instead of a `thr_pat_test_` token or a run-time negative control.
8. Reusing another checkout's dev server for browser tests; set `OTM_E2E_PORT`.
9. Treating green tests as validation against a real account.

## Git, commit and release policy

- Preserve unrelated worktree changes and inspect `git status --short --branch` before staging. Stage explicit intended paths.
- For the initial import, audit the complete non-ignored inventory and run the history checks in [docs/RELEASING.md](docs/RELEASING.md) before anything is pushed. Publishing is irreversible.
- Do not commit, amend, rebase, force-push, push, create repositories, deploy, publish to npm or post anything without explicit user authorization.
- Every authorized push opens a pull request against `main` unless one is already open. Merging stays with the owner.
- Run the applicable verification before committing and record the result in the handoff.
- Update `CHANGELOG.md` for user-visible changes. Do not bump the version for internal-only work.
- A green CI run, a local build or a model completion message is not a release.
