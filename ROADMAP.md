# OpenToiletemetry roadmap

This roadmap starts from the `0.1.0` first public release. It describes priority and dependency order, not delivery dates. Every Current item is covered by automated tests on synthetic data. Sync, derive and probe have run against one real account; fixing what that run exposed is the top Next item.

OpenToiletemetry stays local-first. Sync runs on the user's machine, the token stays in the user's Keychain or environment, and the dashboard is served on loopback. The one proposed exception is an opt-in deployment the user runs in their own Cloudflare account (see [Next: hosted mode](#next-hosted-mode-opt-in-self-hosted)); it does not change the default.

## Status

- **Current**: implemented in the repository with automated coverage on synthetic data; the applicable gates must still be rerun for any candidate revision.
- **Next**: validation, release follow-ups and scope work required before a stronger claim or a broader audience.
- **Later candidate**: possible work, not a commitment. It needs evidence of user need and an explicit decision to start.
- **Out of scope**: not planned and not a hidden prerequisite for any Current, Next or Later candidate work.

## Current: `0.1.0`

- `sync` CLI for the Throne Personal API: paced at about one request per second, `Retry-After` honoured in full up to 5 minutes, a content-addressed append-only raw store outside the repository, late-update and deletion detection, a single-writer lock, and a token read only from the macOS Keychain or `THRONE_TOKEN` (see [SECURITY.md](SECURITY.md)).
- `derive`: a metric registry of 57 metrics at release (19 measured, 32 derived, 6 modeled; [docs/METRICS.md](docs/METRICS.md) is generated from the registry and is the current count), personal 28-day baselines, a personal volume-corrected peak-flow fit, coverage-checked day totals, and a reason on every withheld value.
- `probe`: a field-coverage report of aggregates only, with the redaction rules in [docs/PRIVACY.md](docs/PRIVACY.md#the-probe-report).
- 3D dashboard (`web/`, Svelte 5, Observable Plot, three.js on WebGL2) served by `serve` on `127.0.0.1` with a per-run access key: overview, timeline, trends, flow lab, hydration, stool ledger, playground, context and metric reference views, a provenance drawer, and the 2D cutaway fallback without WebGL2.
- Deterministic session replay: a seeded flush script played by a fixed 120 Hz kinematic solver, camera presets, cutaway slider, quality setting, optional synthesised sound, a provenance HUD, and a what-if playground.
- Replay export to GIF, MP4 or WebM (as the browser can encode) and a PNG share card, with the disclaimer burned into every frame and a DEMO watermark on demo data.
- OTLP/HTTP metrics exporter (loopback by default; remote needs `--allow-remote` and https; modeled values only with `--include-modeled`).
- Read-only MCP server over stdio, answering from `derived.json` only.
- Context connectors: Open-Meteo, Apple Health export, WHOOP.
- Synthetic 180-day demo dataset from fixed-seed generators, `serve --demo`, and a GitHub Pages demo build (`npm run build:demo`) behind the privacy guard.
- Experimental 2D MLS-MPM particle solver (`src/sim-mpm`), off by default and hidden from the default UI.

The current release is a hobby-grade evaluation build. Modeled values (exit velocity, stool mass and length bands, extrusion speed, everything the replay draws beyond the measured scalars) rest on assumed constants and are labelled modeled everywhere. The current state, including what is verified and how, is in [docs/STATUS.md](docs/STATUS.md).

## Next: validation and release follow-ups

These items are in priority order and take precedence over new features.

| Work | Intended outcome | Exit evidence |
| --- | --- | --- |
| Publish the repository | Public repository with Pages, private vulnerability reporting and branch protection on `main` requiring `verify` and `e2e` | The [docs/RELEASING.md](docs/RELEASING.md) checklist complete, a gitleaks scan of the full history clean, and the first green CI, CodeQL and Pages runs on GitHub |
| Apply the real-account findings | Derive and replay follow the API shape the first real account showed ([docs/STATUS.md](docs/STATUS.md)): zero-valued activity rows are not evidence (no phantom stool or void), the within-void colour series yields a measured per-void colour, an average flow without a peak is kept, void timestamps place the void start, the active-time overhead is not drawn as a pause, combined visits explain why flow and volume are absent, and photo entries are labelled by source. The engine fixes, the regression tests and the real-shape demo have landed; what remains is the re-derive and compacting the raw colour rows that `derived.json` repeats per session (about 12 MB for one real account) | Regression tests built from real-shaped synthetic sessions and a synthetic demo that reproduces the real shape (done); a clean re-derive of the owner's account and a `derived.json` without the repeated colour rows (pending) |
| Close the real-account calibration follow-ups | The open items from the real-account fix plan, each still unbuilt: a probe aggregate (run by the owner, aggregates only) of the p5 and p95 of active time over flow time, the colour window length against active time, colour row spacing and late colour starts (O6); calibrating the provisional lobe margins `LOBE_SPLIT_MARGIN` 1.15 and `LOBE_TRIPLE_MARGIN` 1.6 in `src/script/constants.ts` from that aggregate; the colour window as derived timing evidence for voids without a volume row (O2); a lower-bound daily volume under a new id, `urine.day.volume_captured` (O3); and a per-user active/flow baseline for lobe splitting (O4). `UrineEvent.colorSamples` already places measured colour samples on the drawn stream by real-clock offset, but that alignment is not verified, so no renderer reads the field until the O6 colour-window check confirms that the colour window lines up with the flow | The O6 aggregate on file; the lobe margins set from it with a test; O2, O3 and O4 each landed with real-shape tests or dropped with a reason; any renderer use of `colorSamples` gated on the O6 result |
| Freeze the schema | Update `src/contracts/throne.ts` parse rules and the guards that depend on unconfirmed assumptions | A contract change with tests, a [CHANGELOG.md](CHANGELOG.md) entry, and the affected metrics regenerated in docs/METRICS.md |
| Sinking pieces rest on the bowl floor | A piece the data marks as sinking settles on the floor of the bowl, not at the waterline. Today the drawing contradicts the measured buoyancy attribute, so this is an honesty fix, not polish | A stage test that places sinking pieces below the waterline at rest, and a browser frame check on the demo dataset |
| Replay visual round | The stream and the stool enter from above the frame and fall through the seat opening (no origin on the fixture); the stream returns to a long, thin, translucent arc coloured by the measured colour samples; the bowl water is clear with depth tint and a faint modeled tint after a void; Type 3 surface fissures, irregular Type 5 pieces, neighbouring pieces kept apart in the flush, and a smaller export readout panel | Before and after frames from the synthetic demo for every camera preset, frame tests where the property is checkable, and independent review that nothing reads as anatomy |
| Throne Science consent | Written consent for the descriptive use of the Throne name, and an answer on whether a flow-curve endpoint is possible | The reply on file with the owner; README wording adjusted if consent is refused or conditional |
| OpenTelemetry courtesy note | Tell the OpenTelemetry governance committee about the name and that the project is unofficial and unaffiliated | Note sent; any request from them acted on |
| GIF quantizer licence | Decide whether the evidence for the quantizer gifenc 1.0.3 embeds (`pnnquant2`, treated as MPL-2.0 on an MPL-2.0 licence seen in a 2020 archive capture; the exact copied revision is unknown) is enough to distribute the browser bundle, or replace it | The decision recorded in [docs/RELEASING.md](docs/RELEASING.md), with NOTICE and `THIRD_PARTY_NOTICES.txt` unchanged or updated to match; or a replacement quantizer with its own notice |
| Re-verify METRIC_SPEC citations | Check every citation in [docs/METRIC_SPEC.md](docs/METRIC_SPEC.md) against the primary source: DOI, title, and what the source actually defines | Each citation marked checked, corrected or removed; the generated metric reference regenerated |
| Demo GIF for the README | A short recording of the synthetic demo for the README placeholder | A GIF recorded from `serve --demo` with the DEMO watermark burned in, committed only after the privacy guard passes |
| Firefox and WebKit coverage for the 3D dashboard | Browser tests on all three engines, not Chromium only | The `e2e-web/` suite passing on Firefox and WebKit in CI, with WebGL working in their headless builds or a documented fallback assertion where it cannot |
| npm publish | Publish the `opentoiletemetry` package so `npx opentoiletemetry` works | `package.json` no longer `private`; a build step that ships compiled JavaScript for the CLI (Node does not strip types under `node_modules`); a reviewed `files` list; `npm pack` contents inspected for data and secrets; `npx opentoiletemetry --version` and `npx opentoiletemetry serve --demo` working from a clean install of the packed tarball; and a published 0.1.x |

## Next: hosted mode (opt-in, self-hosted)

An opt-in, single-user deployment to the user's own Cloudflare account, so the dashboard is reachable away from the laptop and sync runs on a schedule. Local-first stays the default and the primary documented path. The decision record is [ADR 0006](docs/adr/0006-hosted-mode.md) (Proposed).

Design:

- A Worker with static assets serves the `web/` build and the data routes.
- Cloudflare Access sits in front, and the Worker also verifies the `Cf-Access-Jwt-Assertion` JWT, so a request that reaches it another way is refused. The `workers.dev` route and preview URLs are disabled.
- A Cron Trigger starts a Cloudflare Workflow for the paced sync. It honours `Retry-After`, and a deterministic instance id per sync window prevents overlapping syncs.
- D1 holds the raw session store (id, `updated`, canonical hash, payload) and the derived dataset.
- The Throne token is a Worker secret and is still sent only to `https://api.thronescience.com`.
- Optional: the cron run exports to an OTLP endpoint the user configures.

| Work | Intended outcome | Exit evidence |
| --- | --- | --- |
| Storage adapter seam | The filesystem store and a D1 store behind one interface, with the CLI unchanged | The existing sync and store property tests passing against both implementations |
| Derive without Node APIs | `derive` runs in the Workers runtime | Derive tests run in a Workers test environment, plus a measured CPU time per derive for a year of synthetic history. The free plan allows 10 ms of CPU per invocation, so the Workers Paid plan is likely needed; the measurement decides |
| Hosted-mode security and privacy sections | SECURITY.md and docs/PRIVACY.md each gain a hosted-mode section: Cloudflare as a processor of health data, why application-level encryption adds little when the Worker holds the key, Access setup, secret handling, deletion | Both sections merged before any hosted code is released |
| Worker, Access and JWT verification | Static assets and data routes served only to the Access-authenticated owner | Tests that refuse a missing, expired, wrong-audience or wrong-issuer JWT; a deployment check that `workers.dev` and preview URLs are off |
| Scheduled paced sync | Cron Trigger plus Workflow with `Retry-After` handling and no overlap | Tests for overlap refusal through the deterministic instance id, a long `Retry-After`, and a partial run that leaves "Last full sync" unchanged |
| D1 schema and migrations | Raw store and derived dataset in D1 with the same content-addressing and commit point as the filesystem store | Migration tests and a round trip that derives the same dataset from both stores |
| Optional OTLP from the cron run | The same exporter, the same remote-host guard | OTLP tests running against the hosted configuration |

## Later candidates

- **Particle fluid solver.** The MLS-MPM solver in `src/sim-mpm` is experimental, off by default and offered only behind an opt-in (`experimental=1` in the hash query, for example `#/playground?experimental=1`). Its README lists what is not physical and the thin real-time margin. Entry gate: it is judged acceptable through the 3D stage, not only headless, and the honesty labels cover everything it draws.
- **More context connectors.** Each one opt-in, with a fixed host allowlist, credentials from the environment only, and a statement in docs/PRIVACY.md of what it sends. Entry gate: a named user need and a source with a documented API.
- **Token storage on Linux and Windows.** Today the token comes from the macOS Keychain or `THRONE_TOKEN`. Candidates are the platform secret stores. Entry gate: the same guarantees as SECURITY.md (never an argument, never on disk in clear, never in output).
- **Packaging beyond npm.** For example a single-file binary or a package manager formula. Entry gate: npm publish done and a demonstrated install problem it solves.
- **Read-only remote MCP server.** The MCP tools served from the hosted deployment on Cloudflare behind Access. Entry gate: hosted mode shipped, and the same read-only and untrusted-text rules as the stdio server.

## Out of scope

- **A multi-user hosted service.** Running OpenToiletemetry for other people would likely make the operator a vendor of personal health records under the US FTC Health Breach Notification Rule ([16 CFR Part 318](https://www.ecfr.gov/current/title-16/chapter-I/subchapter-C/part-318)) and likely exceeds the personal API's intended use. Hosted mode is single-user, in the user's own account, by design.
- **Diagnosis or medical claims.** The project describes trends against a personal baseline. It names no condition, gives no normal ranges or centiles, and offers no screening or treatment advice.
- **Calling the Throne API from the browser.** The API has no CORS, and a browser client would put the token in a web page.
- **Any depiction of anatomy.** See [ADR 0005](docs/adr/0005-no-human-body.md).

Changing any of these requires a new ADR and an explicit decision by the owner, plus the privacy, security and legal analysis the change calls for.

## Acceptance rule for every roadmap item

A capability is not complete until it has:

1. Pure, deterministic production functions behind the frozen contracts in `src/contracts/`, with a contract change made deliberately and flagged.
2. A provenance kind on every value it shows, and a reason on every value it withholds.
3. Tests with worked numbers or properties on synthetic data, negative tests for its guards, and regenerated generated files.
4. The privacy guard (`npm run check:fixtures`) passing, and no real data, token or real-account media anywhere in the repository or its history.
5. Wellness-only wording and the shared non-affiliation line where the surface needs one.
6. Updated user and contributor documentation and a [CHANGELOG.md](CHANGELOG.md) entry for user-visible changes.
7. An independent review where the build plan calls for one ([docs/BUILD_PLAN.md](docs/BUILD_PLAN.md), "Review gates"). Green automated tests are not evidence that a modeled value is right.
