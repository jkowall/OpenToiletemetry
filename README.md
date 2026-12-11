# OpenToiletemetry

[![CI](https://github.com/jkowall/OpenToiletemetry/actions/workflows/ci.yml/badge.svg)](https://github.com/jkowall/OpenToiletemetry/actions/workflows/ci.yml)
[![CodeQL](https://github.com/jkowall/OpenToiletemetry/actions/workflows/codeql.yml/badge.svg)](https://github.com/jkowall/OpenToiletemetry/actions/workflows/codeql.yml)
[![License: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)

**[Live demo](https://jkowall.github.io/OpenToiletemetry/)** (synthetic data only) · [Roadmap](ROADMAP.md) · [Status](docs/STATUS.md) · [Changelog](CHANGELOG.md) · [Contributing](CONTRIBUTING.md) · [AGENTS.md](AGENTS.md) (for AI coding assistants) · [Issues](https://github.com/jkowall/OpenToiletemetry/issues)

**Unofficial, local-first observability for your Throne Personal API data.** It syncs your sessions to disk, derives metrics the app does not show (flow time, personal peak-flow baseline, dwell ratio, rolling regularity), charts them against your own baseline, and replays any session as a deterministic 3D reconstruction driven by the numbers, in a local browser console you open from `serve`.

Every number is labelled **measured**, **derived** or **modeled**. Modeled registry metrics are never trended and always carry a band. Replay reconstruction values (drawn peak, drawn flow time, default flow, piece counts) are single drawing values shown with "no band available" and the reason. The tone is playful; the arithmetic is not.

> Unofficial. Not affiliated with or endorsed by Throne Science, OpenTelemetry, the CNCF or the Linux Foundation. General wellness information, not medical advice. See [Unofficial](#unofficial).

**Status: version 0.1.0, early.** The whole pipeline (sync, derive, probe, dashboard, replay, export, OTLP, MCP, context connectors, demo site) is built and covered by automated tests on synthetic data. It has run against one real Throne account, which confirmed most of the API schema and exposed engine gaps that are being fixed now. What is verified, what is not and the known replay issues are in [docs/STATUS.md](docs/STATUS.md); what comes next is in [ROADMAP.md](ROADMAP.md).

<!-- Demo GIF goes here once recorded from the synthetic dataset (record in --demo mode so the DEMO watermark is burned in). -->

## What you get beyond the app

- **Per-void flow analysis.** Flow time ($V / Q_{avg}$), shape factor ($Q_{avg} / Q_{max}$), an intermittency proxy (the share of the device's active time that flow time does not cover; the device's usual onset and tail detection keeps it near 0.09 on a continuous void, so it is a timing ratio, not a count of interruptions), and a personal volume-corrected peak-flow fit (adapted from Bray et al., not their method) with its confidence band, so a big void and a small void are compared fairly.
- **Personal baselines, not population norms.** Rolling 28-day median and MAD for every trendable metric. No nomogram centiles, no "normal range" verdicts.
- **Honest daily totals.** Each day total has its own eligibility rule, listed in [docs/METRICS.md](docs/METRICS.md). Urine volume, void count and night void count need the day to pass the coverage check; volume also needs every void to have a volume, and time on the toilet needs every session to have a known length. Session and stool counts are shown for any day outside an observed gap. A day inside an observed gap has no totals at all. A withheld total is `null` with a reason, never a smaller number or a 0 (see [FAQ](docs/FAQ.md)).
- **Stool ledger.** Bristol distribution, rolling regularity and entropy, wipe index against your own history, time-to-first-evacuation z-score.
- **3D session replay.** Each session is compiled to a seeded "flush script" and played by a fixed 120 Hz solver on a three.js (WebGL2) stage: an orbitable fixture with camera presets (hero, section, top, low, trap), a cutaway slider, a quality setting, optional sound and a readout HUD. Without WebGL2 it falls back to the 2D cutaway. Same data, same replay, every time, and everything it draws beyond the measured scalars is labelled modeled. Export as GIF, video (the formats depend on what your browser can encode) or a PNG share card, with the labels burned into the frames. A **what-if playground** replays a made-up void from sliders, with no data of yours involved.
- **Provenance labels.** Every number carries a measured, derived or modeled badge; a missing value shows its reason and no badge. On a session page, expand **Inspect values and provenance**. The **Provenance** button next to each metric opens a dialog with its inputs, formula, guard, citation and the raw series rows it reads (rows of the whole session, not of one void).
- **Late-update markers.** Days on which three or more records were updated more than an hour after they were created are annotated on trends instead of silently bending them. The tool only sees late updates; a score recompute is one possible cause, never a confirmed one.
- **Context view.** If a context bundle is present, the dashboard compares your days with weather, Apple Health or WHOOP context, exploratory only and never as a cause.
- **Optional extras.** OTLP export to an OpenTelemetry collector, a read-only MCP server, and context connectors (weather, Apple Health, WHOOP).
- **A reference page for every metric:** [docs/METRICS.md](docs/METRICS.md), generated from the code.

## The honesty model

The Throne Personal API returns per-session scalars, not waveforms. Anything beyond those scalars is reconstruction, and the tool says so.

| Kind | Meaning | Trended | Band |
|---|---|---|---|
| **measured** | A value the device or the app reported (including your own entries in the app, such as a Bristol type), unit-normalised only. A value you entered is titled "Entered by you in the app" | Most numeric ones (not raw average or peak flow, which depend on volume; the volume-corrected fit is trended instead) | No |
| **derived** | Arithmetic on measured values | Most (not lifetime totals, a z-score or a fit-eligibility flag) | Only where a fit has one |
| **modeled** | Depends on assumed constants or a published physical model | Never | Always |

Headline numbers:

| Number | Kind | Why |
|---|---|---|
| Urine volume | measured | Reported by the device |
| Average and peak flow | measured | Reported by the device (reportedly an acoustic estimate; see [limits](#api-limits-worth-knowing)) |
| Flow time, shape factor | derived | $V / Q_{avg}$ and $Q_{avg} / Q_{max}$ |
| Personal peak flow at 300 mL | derived | OLS fit on your own voids on the square-root scale, squared back to mL/s (near the median peak flow at 300 mL, not the mean), with the 95% confidence interval of the square-root-scale fitted value, both ends squared |
| Urine exit velocity | **modeled** | Flow divided by an assumed exit area (body-mass scaling, Yang et al. 2014) |
| Stool mass band | **modeled** | Size class mapped to an assumed mass range (the class edges are project assumptions; Throne's are unpublished. Anchored on Rose et al. 2015, about 116 g per motion) |
| Stool length | **modeled** | From the mass band and diameter class; not modeled for loose stool (Bristol 6 to 7) or without a Bristol type, which shows the reason instead of a number |
| Stool extrusion speed | **modeled** | Assumed range per Bristol type, scaled heuristically from about 2 cm/s at types 3 to 4 (Yang et al. 2017); none for loose stool (Bristol 6 to 7) |

The full list, with formulas, guards and citations, is in [docs/METRICS.md](docs/METRICS.md).

Rules that follow from the model, as the code applies them now:

- **Daily medians are derived.** A trend of a per-void or per-session metric plots the daily median of that day's observations. That is arithmetic on measurements, so the trend is labelled "daily median of ..., derived" even when each observation is measured. The individual observations keep their own label.
- **Partial day totals are withheld.** A day's urine volume with a void that has no volume, or a day's time on the toilet with a session of unknown length, is `null` with a reason ("1 of 8 voids have no volume"). The chart leaves a gap, not a zero. The lifetime volume is a subtotal of captured volumes and says "k of n voids have a volume".
- **A missing duration is "not measured".** It is never read as 0 seconds, in the data, the HUD or the replay clock. Photo and manual entries were not timed by the device, so their duration is "not measured" and the day and lifetime time on the toilet leave them out, saying how many.
- **Ordinal trends show category ranges.** The Bristol type is a 1 to 7 scale, so its trend shows the daily median plus the lowest and highest type seen in the previous 28 days, not a median plus or minus MAD band.
- **The personal peak-flow fit is adapted from Bray et al. 2016** ([doi:10.1111/iju.13099](https://doi.org/10.1111/iju.13099)), not their method: measured voids only, a free intercept (the paper adds an origin observation), and this project's own 150 mL and 21-void eligibility rules. Details in [docs/METRIC_SPEC.md](docs/METRIC_SPEC.md).
- **A void timestamp may mean its start or its end.** The Personal API does not document which. The replay uses a timestamp as the start and, if that overruns the session but an end reading fits, as the end; otherwise it places the void to fit and says so on the HUD (timing is then modeled). `probe` reports which reading your data fits (day-one question f).
- **Sessions with an unreadable or implausible start time are dropped and counted** (`coverage.sessionsDropped`), and the dashboard says how many and why.

## The dashboard

`serve` opens a local console built with Svelte and three.js (source in `web/`). Its views, from the navigation:

| Group | View | What it shows |
|---|---|---|
| Workspace | Overview | The latest session with a compact 3D replay, lifetime totals and recent sessions |
| Workspace | Timeline | Session traces by local start time, duration and recording coverage, with a per-day session index |
| Workspace | Trends | Daily observations against your rolling personal baseline, with late-update markers |
| Analysis | Flow lab | Per-void flow metrics and the personal peak-flow fit. The reference reads "Peak flow at 300 mL, all eligible voids (n = X)": one fit with no time window. The daily metric `urine.day.qmax_at_300` in Trends refits over the trailing 90 days |
| Analysis | Hydration | Device-captured voids, daily coverage and optical readings |
| Analysis | Stool ledger | Recorded Bristol categories, timing and paper use |
| Tools | Playground | The what-if replay driven by made-up inputs |
| Tools | Context | Weather, sleep and activity context beside your daily readings, when a context bundle is present |
| Tools | Metrics | The metric reference: definition, kind, formula and citation |

Selecting a session opens its page: the full 3D replay with playback, speed, scrubbing and export, and every metric value with its provenance and the raw series rows behind it (rows of the whole session, not of one void; a metric computed from other metrics lists the raw rows of its inputs). With your own data, `serve` prints an address that carries a key for this run only, in its `#k=` part (see [step 6](#using-your-own-data)); `serve --demo` needs none.

## Quick start with the demo

Requires Node 22.18 or newer (native TypeScript type stripping). No token needed: `serve --demo` regenerates a synthetic 180-day dataset in memory from fixed-seed generators. The same dataset is committed in `fixtures/demo/`, but `serve --demo` does not read those files.

```sh
npm ci
npm run build:ui
node bin/opentoiletemetry.js serve --demo
```

`npm run build:ui` builds the 3D dashboard into `dist/web`, which `serve` runs. Open the printed address (`http://127.0.0.1:4173/` by default). Demo data carries a visible DEMO banner in the page and a DEMO watermark in exports. The demo needs no access key; serving your own data does (see step 6 below).

To regenerate the committed synthetic dataset (optional; it is deterministic and already committed): `node bin/opentoiletemetry.js demo`. A run with other `--days` or `--seed` values changes only the files, not what `serve --demo` shows. A test fails when the committed files differ from what the generators and the derive engine produce. To build the static demo site (what the GitHub Pages workflow publishes) into `dist/demo`: `npm run build:demo`. It refuses to run if the privacy guard fails or the committed demo fixtures are not synthetic, and it writes the published data from the fixed-seed generators instead of copying files.

## Using your own data

1. **Create a token** in the Throne app under **Settings > API access**. It is shown once. Tokens reportedly last one year, and creating a new one reportedly replaces the old one (this is reported behaviour, not something this project has verified against Throne's documentation).
2. **Store it in the macOS Keychain.** You are prompted for the value, so it never lands in shell history:

   ```sh
   security add-generic-password -U -s opentoiletemetry -a throne-pat -w
   ```

   On other platforms, or for headless use, read it into `THRONE_TOKEN` without echo instead:

   ```sh
   read -rs THRONE_TOKEN && export THRONE_TOKEN
   ```

   Keep this shell open for step 3, run the sync there, then remove the token with `unset THRONE_TOKEN`. Only `sync` needs the token; the later steps work without it. Never type the token itself into a command line: the shell saves command lines in its history. A secret manager or CI secret that sets `THRONE_TOKEN` works too. `node bin/opentoiletemetry.js token` prints both ways of supplying the token.
3. **Sync.** Downloads sessions into the local store, then derives. The first run is paced to stay under the API limit, so a long history takes a while.

   ```sh
   node bin/opentoiletemetry.js sync
   ```
4. **Probe.** Prints a field-coverage report that tells you what your account actually returns, for example how many urinations carry flow and volume, and whether those in visits that also contain stool ever do. It holds counts, formats, a month range, a coarse calendar-coverage band and quartiles of a flow and timing ratio; no individual measurement, id, tag or exact date. It is for you to read; it describes your own usage pattern, so do not paste it into a public [issue](https://github.com/jkowall/OpenToiletemetry/issues). To report an API-shape problem, name the fields and their types only. See [what it discloses](docs/PRIVACY.md#the-probe-report).

   ```sh
   node bin/opentoiletemetry.js probe
   ```
5. **Set your context** (time zone, body mass, posture) so local-day maths and modeled values fit you, then re-derive:

   ```sh
   node bin/opentoiletemetry.js settings timezone America/New_York
   node bin/opentoiletemetry.js settings bodyMassKg 75
   node bin/opentoiletemetry.js derive
   ```
6. **Serve.**

   ```sh
   node bin/opentoiletemetry.js serve
   ```

   Open the address it prints once, `http://127.0.0.1:<port>/#k=<key>`. The key is random for each run. It is in the URL fragment, which the browser never sends to any server. The page keeps it in this tab's `sessionStorage` (per address and port), removes it from the address bar, and sends it in an `X-OTM-Key` header on its own `/data/...` requests only. Without the key the data routes answer 401, so another account or process on the same machine cannot read your data just by knowing the port. Use the `127.0.0.1` address as printed (`localhost` is refused). A reload keeps working; a new tab needs the printed address again. The browser may keep the address in its history, but the key stops working when `serve` stops. Do not share the printed address. `serve --demo` needs no key.

If the household shares the toilet, other people's sessions may appear under your account. Mark them with `exclude <sessionId>` and re-derive. Until you re-derive, serve, mcp and otlp refuse the derived data.

## Command reference

Run as `node bin/opentoiletemetry.js <command>` (or `opentoiletemetry <command>` when linked).

| Command | What it does |
|---|---|
| `token` | Shows how to store your API token. The token is never passed as an argument. |
| `sync [--force]` | Downloads new and changed sessions into the local store, detects deletions and late updates, then derives. `--force` refetches everything. An empty list from the API never marks stored sessions as removed (exit 1, "Last full sync" unchanged); a list that drops more than half of more than 20 stored sessions marks them and prints a warning. |
| `derive` | Rebuilds `derived/derived.json` from the local store. Pure and repeatable. |
| `probe` | Writes and prints the field-coverage report. Aggregates only; shares over fewer than 5 sessions are not shown. |
| `status` | Shows the data directory, session and version counts, last full sync, and a settings summary. The token is reported only as present or absent, OTLP headers by name, and the endpoint without credentials or query. |
| `serve [--port N] [--demo]` | Serves the built dashboard from `dist/web` at `127.0.0.1` (default port 4173). For your own data, open the printed address with its per-run `#k=...` key. The dashboard sends the key in an `X-OTM-Key` header when fetching `/data/derived.json` and `/data/context.json`. The server rebuilds the context bundle from `<dataDir>/context/<source>/data.json` on each request. `--demo` generates synthetic data in memory and needs no key. Build the dashboard first with `npm run build:ui`. The CLI warns if its sources have changed since the build. |
| `demo [--days N] [--seed N] [--out DIR]` | Regenerates the synthetic demo dataset (sessions, derived data and context bundle) in `fixtures/demo/`, or in `--out`. Deterministic for a given seed. `serve --demo` does not read these files. |
| `settings [key value]` | Shows settings, or sets one: `timezone`, `bodyMassKg`, `posture` (`auto`, `standing`, `seated`), `dropHeightCm`, `sleepStart`, `sleepEnd`, `skin` (`cutaway`, `blueprint`, `clay`), `otlpEndpoint` (or `off`; a URL with embedded credentials, a query string or a fragment is refused, because `settings.json` is not a place for secrets: put collector auth in `OTEL_EXPORTER_OTLP_HEADERS`). A `settings.json` that cannot be read or has invalid fields is not overwritten; every command that reads it prints a `warning:` line and uses defaults. |
| `exclude <sessionId>` | Marks a session as not yours. It stays in the raw store and is dropped from derived data at the next derive; until then serve, mcp and otlp refuse the old derived data. |
| `otlp [--include-modeled] [--allow-remote]` | Exports derived metrics to the configured OTLP/HTTP endpoint. Auth headers come from `OTEL_EXPORTER_OTLP_METRICS_HEADERS` or `OTEL_EXPORTER_OTLP_HEADERS` only. |
| `context <openmeteo\|applehealth\|whoop> [path]` | Runs an optional context connector. |
| `context <source> --set key=value [--set key=value ...]` | Merges values into that connector's `config.json` (mode `0600`). Allowed keys: `openmeteo` latitude, longitude, startDate, endDate, timezone (an IANA name; defaults to the dataset time zone); `whoop` startDate; `applehealth` exportPath, since. Unknown keys, keys named like a credential and any value that contains a Throne API token are refused without echoing the value; a secret of another shape typed into an ordinary setting cannot be recognised. Credentials come from environment variables only. |
| `mcp [--include-untrusted-text]` | Runs the read-only MCP server on stdio. Free text from the API (insights, tags, notes) is withheld by default; with `--include-untrusted-text` it is returned only inside capped `untrusted_text` fields, to be treated as third-party data, never as instructions. |
| `--version` | Prints the version. |
| `help` | Prints usage. |

Exit codes: `0` success, `1` general failure or incomplete sync (what was stored is still derived), `2` authentication failure (missing, expired or rejected token), `3` the data directory is locked by another sync, `4` the token belongs to a different account than the store. Error text from the server is never printed.

## Where data lives

Everything is stored under `~/.opentoiletemetry`, outside the repository. Override with `OTM_DATA_DIR` (a leading `~` is your home directory, a relative path resolves against home). A directory inside a git work tree, inside this program's own tree, or the home directory itself is refused. Directories are created `0700` and files `0600`.

```
~/.opentoiletemetry/
  settings.json            your settings
  raw/index.json           the commit point: which versions of which sessions exist
  raw/blobs/<sha256>.json  verbatim API responses (one per distinct canonical JSON), content-addressed, never edited
  derived/derived.json     what the dashboard, MCP server and OTLP exporter read
  context/<source>/        optional connector config and data
  probe-report.md          the last probe report
```

By default nothing leaves the machine except the sync requests to Throne: your raw sessions, derived data and settings stay on disk, and the dashboard is served on loopback only. The token goes only to `https://api.thronescience.com`. `THRONE_API_BASE` can point elsewhere only for tests: a loopback host over http, and only with a `thr_pat_test_` token. For the Throne API the base must be exactly `https://api.thronescience.com`, with no path, and any base containing a token-shaped value is refused. There is no telemetry.

Derived data leaves the machine only through paths you open yourself: **OTLP export** sends derived metric values to the endpoint you configure (loopback unless you pass `--allow-remote`); the **MCP server** answers whatever MCP client you connect, which may be a hosted model provider; **context connectors** send request parameters (coordinates and dates for Open-Meteo, your credentials for WHOOP) but no toilet data; and **exports, screenshots and probe reports** leave only if you share them. The raw store and settings are never sent anywhere. Details for each are in [docs/PRIVACY.md](docs/PRIVACY.md).

## Optional extras

### OTLP export

Ship derived metrics to any OpenTelemetry-compatible backend. Off until you set an endpoint. The default guard is **loopback only**; a remote collector requires `--allow-remote` and https. Modeled metrics are excluded unless you pass `--include-modeled`. Metrics are gauges named `otm.<metric id>`. Count units name what they count (`{session}`, `{void}`, `{evacuation}`, `{wad}`). The Bristol type is an ordinal class, so it is not exported as a gauge to average: it goes out as `otm.stool.day.bristol.session_count` (unit `{session}`, provenance derived), one point per local day per Bristol type seen, with the type in the `otm.stool.bristol` attribute. Attributes are low-cardinality only (`otm.provenance`, `otm.session.type`, `otm.void.index`, `otm.stool.bristol`); a modeled value's band goes out as companion gauges `otm.<metric id>.lo` and `otm.<metric id>.hi`, not as an attribute. Resource attributes are `service.name`, `service.version` and `otm.demo`. A null value is never exported. No session ids or free text. Auth headers, if your collector needs them, are read from the standard `OTEL_EXPORTER_OTLP_METRICS_HEADERS` (or `OTEL_EXPORTER_OTLP_HEADERS`) environment variable, never from `settings.json`; a header value that looks like a Throne token is refused before anything is sent. Points carry their historical timestamps (up to the sync window); some backends refuse old or out-of-order samples, for example Prometheus OTLP ingestion needs `out_of_order_time_window`.

```sh
node bin/opentoiletemetry.js settings otlpEndpoint http://localhost:4318/v1/metrics
node bin/opentoiletemetry.js otlp
```

A minimal local collector to receive it:

```yaml
receivers:
  otlp:
    protocols:
      http:
        endpoint: 127.0.0.1:4318
exporters:
  debug:
    verbosity: basic
service:
  pipelines:
    metrics:
      receivers: [otlp]
      exporters: [debug]
```

Metric names follow OpenTelemetry style under the `otm.` namespace (`otm.urine.flow.shape_factor`) with UCUM units.

### MCP server

A read-only Model Context Protocol (MCP) server over stdio that answers from `derived.json` only: no network, no token, no raw store. Tools: `list_metrics`, `get_overview`, `get_daily`, `get_sessions`, `get_session`, `compare_periods`. Modeled metrics are refused for trend queries. `get_daily` and `compare_periods` serve per-void and per-session metrics as a daily median (kind `derived`, `aggregate: daily_median`, with the observation kind kept separately); the Bristol type returns counts per category instead of a median. `get_daily` lists every day in the range: `n` 0 means sessions were recorded but no stool with a type, and a day in an observed gap has `n` and counts `null`, `inGap` true and a reason; the period summary reports `gapDays`. The osmolality estimate carries `unitVerified: false` and a note that its unit (believed mOsm/kg) is as the device reports it. An unknown duration comes back as `null` with a reason. A day value that carries a note comes back with it as `src`; the daily time on the toilet uses it to say how many photo or manual entries were left out. Point your MCP client at:

```json
{ "command": "node", "args": ["/path/to/OpenToiletemetry/bin/opentoiletemetry.js", "mcp"] }
```

### Context connectors

Opt-in, exploratory comparison only, never a claim about cause. Each reads its config from `<dataDir>/context/<source>/config.json` and writes `data.json` beside it.

| Connector | Sends to | Credentials |
|---|---|---|
| `openmeteo` | `archive-api.open-meteo.com`, `api.open-meteo.com`: coordinates rounded to about 1 km, a date range and your time zone name | None |
| `applehealth` | Nothing; reads an export file you provide | None |
| `whoop` | `api.prod.whoop.com` | Environment variables only (`WHOOP_ACCESS_TOKEN` and friends); a value that holds a Throne API token is refused before any request |

Example: `node bin/opentoiletemetry.js context applehealth ~/Downloads/export.zip`. The WHOOP setup steps are in [src/context/whoop/README.md](src/context/whoop/README.md).

## API limits worth knowing

These shape what the tool can and cannot show.

- **Rate limit:** not documented in the material this project has. The sync client paces itself at about one request per second, honours `Retry-After` in full for waits up to 5 minutes, and backs off on server errors. When the server asks for a longer wait, sync does not retry early: it stops and prints the earliest time it may run again.
- **Reportedly one token at a time, with a one-year expiry.** This is reported behaviour; no primary source for it is in this repository. Revoke and recreate in the app if a token is lost; sync reports an authentication failure (exit code 2) when it is rejected.
- **No flow curve.** The API gives average and peak flow, not flow over time. The replay's flow shape is a modeled reconstruction, labelled as such.
- **Stool size is a class** (small, medium, large), not a measurement. Mass and length are modeled bands; loose stool (Bristol 6 to 7) has no modeled length.
- **No flow or volume when stool is present.** On the one real account checked so far, flow and volume arrive only on urination-only visits; a urination in a visit that also contains stool has colour, osmolality and active time but no volume and no flow. Those voids are left out of flow and volume metrics with that reason rather than guessed. About 18% of flow voids carry an average flow without a peak; the average is still used.
- **Browsers cannot call the API directly** (no CORS), which is why sync is a local CLI and the token never reaches the page.

More in [docs/FAQ.md](docs/FAQ.md).

## Replay skins and the particle solver

Session replay uses the three.js stage when WebGL2 is available and the cutaway skin otherwise. In the what-if playground, expand **Replay controls** and use **Presentation** to try any of these 2D skins with the same inputs.

| Skin | Look |
|---|---|
| `cutaway` | Flat infographic cross-section with a provenance HUD |
| `blueprint` | Technical blueprint style |
| `clay` | Cartoon claymation style |

The deterministic kinematic solver runs by default. To try the experimental 2D MLS-MPM particle solver, open the playground at `#/playground?experimental=1` and select it under **Replay controls**. Both solvers reconstruct the scene from the same inputs, and the HUD identifies modeled quantities. See the [particle solver notes](src/sim-mpm/README.md) for its limits.

## Development

```sh
npm ci
npm run typecheck         # tsc --noEmit for tsconfig.json and web/tsconfig.json
npm test                  # vitest: the root suite (unit, determinism, doc and contract tests) and the web/ suite
npx playwright install chromium  # once, before running the browser suite
npm run e2e               # Chromium tests for the dashboard (e2e-web/)
npm run docs:metrics      # regenerate docs/METRICS.md from the registry
npm run dev               # Vite dev server for the 3D dashboard (web/)
npm run build:ui          # build the 3D dashboard into dist/web (what serve runs)
```

The Vite dev server reads `fixtures/demo/` by default. `OTM_DERIVED_PATH` points it at another `derived.json`. Use `serve` for your own data because it protects data requests with a per-run key.

`node scripts/gen-metrics-doc.ts --check` exits 1 when `docs/METRICS.md` is stale; a test enforces it. `npm run check:fixtures` is the privacy guard CI runs; `npm run build:demo` builds the demo site.

The browser suite builds `dist/web` and serves it with the synthetic dataset and context from `fixtures/demo/`. It ignores `OTM_DERIVED_PATH` and `OTM_CONTEXT_PATH`. The test server binds to port 5283 by default. Set `OTM_E2E_PORT` to a free port for concurrent runs, for example `OTM_E2E_PORT=5687 npm run e2e`.

Architecture is in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md), design decisions in [docs/adr/](docs/adr/README.md), contribution rules in [CONTRIBUTING.md](CONTRIBUTING.md). AI coding assistants working in this repository follow [AGENTS.md](AGENTS.md). User-visible changes get an entry under Unreleased in [CHANGELOG.md](CHANGELOG.md). Bugs and feature requests go to [GitHub issues](https://github.com/jkowall/OpenToiletemetry/issues); never attach real data.

## Unofficial

- **Not affiliated with or endorsed by** Throne Science, OpenTelemetry, the CNCF or the Linux Foundation. "Throne" is used only descriptively, as in "client for the Throne Personal API". No logos of any of them are used.
- **The name is a pun.** It borrows the shape of "OpenTelemetry" because the project exports OpenTelemetry-style metrics and treats a bathroom visit as a trace worth looking at. That is the whole joke, and it is on us.
- **General wellness information, not medical advice.** This tool describes your own trends against your own baseline. It does not diagnose, screen for or treat anything, and it does not say what is normal. Talk to a clinician about health concerns.
- It uses only the documented Personal API, for personal, non-commercial use of your own data.

## License

[Apache License 2.0](LICENSE). See [NOTICE](NOTICE). Release checklist for the owner: [docs/RELEASING.md](docs/RELEASING.md). Security reports go through [private vulnerability reporting](https://github.com/jkowall/OpenToiletemetry/security/advisories/new), never a public issue (see [SECURITY.md](SECURITY.md)). Conduct: [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).
