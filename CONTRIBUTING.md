# Contributing

Thanks for helping. This project is small, opinionated and careful with health data. Please read this page and [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) first. By contributing you agree to follow the [Code of Conduct](CODE_OF_CONDUCT.md) and to license your work under Apache-2.0.

Before you start:

- [ROADMAP.md](ROADMAP.md) lists what is planned, what is next and what is deliberately out of scope. [docs/STATUS.md](docs/STATUS.md) says what is verified today and what is not.
- [docs/adr/](docs/adr/README.md) records the design decisions (local-first, provenance labels, metric naming, the 3D dashboard, no human body in the replay) and the open proposal for hosted mode. A change that reverses an accepted decision needs a new ADR that supersedes it, not a quiet edit.
- [AGENTS.md](AGENTS.md) is the working guide for AI coding assistants: the hard rules, the verification commands for each kind of change and the definition of done. If you use an assistant, point it there; the rules bind human contributors too.
- Issues and pull requests go to <https://github.com/jkowall/OpenToiletemetry>. Security problems never go in a public issue; see [SECURITY.md](SECURITY.md).

## Setup

Node 22.18 or newer (the sources run with native type stripping, no build step for the CLI).

```sh
npm ci
npm run typecheck                            # tsconfig.json and web/tsconfig.json
npm test                                     # the root suite and the web/ suite
npm run build:ui                             # the dashboard (web/) into dist/web
node bin/opentoiletemetry.js serve --demo
```

The Svelte and three.js dashboard lives in `web/`. Its data loading, charts and replay helpers live in the `ui-core/` directory under `src/`. Use `npm run dev` for hot reload with synthetic data. For UI changes, install the test browser once with `npx playwright install chromium`, then run `npm run e2e`. Playwright tests the production dashboard against the demo fixtures.

Do not run anything that needs a real token while developing. The mock server in `src/synth` and the demo dataset cover the whole pipeline.

## Conventions in short

The binding version is [docs/CONVENTIONS.md](docs/CONVENTIONS.md).

- **TypeScript, ESM, erasable syntax only:** no `enum`, no `namespace`, no constructor parameter properties. `import type` for types, `.ts` extensions on relative imports. `strict` and `noUncheckedIndexedAccess` are on.
- **Pure core:** no `Date.now()`, `Math.random()` or I/O inside functions that compute. Pass the clock, the seed and the data in.
- **Tolerate the API:** unknown keys, unknown series, unknown enum values and missing fields must never throw.
- **Contracts are frozen:** `src/contracts/` is the specification. Change it only in a dedicated, discussed pull request.
- **Modules talk through `index.ts`.** Do not import another module's internals.
- **Tests:** vitest, colocated as `*.test.ts`. Behaviour changes need a test; metric changes need a worked-number test.
- **Privacy:** never print, log or persist a token; redact with `redactThroneTokens` from `src/contracts/throne.ts`, which treats `thr_pat_` followed by any non-whitespace, non-quote characters as a secret. Only synthetic data in the repository. Fake tokens use the prefix `thr_pat_test_`. A token-shaped string with any other prefix (including `thr_pat_` followed by `-`, `_` or `+`) fails `npm run check:fixtures` and gitleaks, even in a test. Negative-control tokens that test refusal or redaction are the one exception: build them at run time, with an obvious marker where the test does not depend on the exact shape (see [docs/CONVENTIONS.md](docs/CONVENTIONS.md)).
- **Wording:** general wellness only. No disease names, no "abnormal", no diagnosis or treatment language; describe trends and personal baselines. Use "Throne" descriptively only. No em dashes in docs or user-facing strings. Label every modeled number as modeled; a missing value shows its reason and no badge.

## Proposing a metric

A metric is a promise about what a number means, so the bar is deliberate.

1. **Open an issue first** with the id (OpenTelemetry style, lowercase, dot separated, for example `urine.flow.shape_factor`), the formula, the unit (UCUM), the scope (void, session, day or lifetime) and why a person would want it.
2. **Cite a source.** A peer-reviewed paper, a standards document or a published dataset, with a working link. "Seems reasonable" is not a source. If the metric is plain arithmetic on one measured value, say so.
3. **Tag provenance honestly.**
   - **measured:** a Throne value passed through.
   - **derived:** arithmetic on measured values only. May be trended when its definition sets `trendable`.
   - **modeled:** depends on any assumed constant or literature model. Never trended, always has a lo/hi band, constants live in `src/contracts/models.ts` with their source.
4. **Define the guard.** State when the value is produced. A failed guard yields `{ v: null, reason }`; the metric never guesses.
5. **Stay in wellness territory.** No clinical centiles, no thresholds that read as a verdict, no disease names. Describe the person against their own baseline.
6. **Implement** in `src/derive/metrics/`, add the id to `src/contracts/metric-ids.ts` (a contract change, so say so in the pull request), add tests, then run `npm run docs:metrics`. CI checks that `docs/METRICS.md` matches the registry.

The list of metrics deliberately not built is at the end of [docs/METRIC_SPEC.md](docs/METRIC_SPEC.md).

## Adding a skin

See "Adding a skin" in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Never submit real data

Do not attach real sessions, real ids, screenshots or replay exports of your own dashboard, or a probe report from a real account, to an issue or pull request. Health data is sensitive and cannot be un-published, and a probe report describes your own usage pattern (month range, calendar coverage, ratio quartiles) under your GitHub identity. Reproduce problems with the synthetic demo dataset, and describe API-shape problems by field names and types only. Sessions that belong to guests or household members must never be shared. A pull request containing real data or a token will be closed and the history cleaned.

## Pull requests

Keep them focused. Run `npm run typecheck`, `npm test` and `npm run check:fixtures` before pushing, and describe what changed and why, including any contract change and any new dependency (dependencies need a reason; this project keeps a short list).

**Changelog.** A user-visible change (a new or changed command, option, metric, view, export or documented behaviour) gets a one-line entry under `## Unreleased` at the top of [CHANGELOG.md](CHANGELOG.md), in the same pull request. Internal refactors, test-only changes and CI changes do not need one. Entries move under a version heading when a release is cut.
