# Changelog

## Unreleased

- No changes yet.

## 0.1.0 - 2026-12-10

First public release. Unofficial, local-first observability for the Throne Personal API. Not affiliated with or endorsed by Throne Science, OpenTelemetry, the CNCF or the Linux Foundation. General wellness information, not medical advice. Every behaviour below is covered by tests on synthetic data. Sync, derive and probe have since run against one real Throne account; the API-shape findings from that run, and the fixes they need, are in [docs/STATUS.md](docs/STATUS.md).

- `opentoiletemetry` CLI (Node 22.18 or newer, no build step) with `token`, `sync [--force]`, `derive`, `probe`, `status`, `serve [--port N] [--demo]`, `demo [--days N] [--seed N] [--out DIR]`, `settings [key value]`, `exclude <sessionId>`, `otlp [--include-modeled] [--allow-remote]`, `context <openmeteo|applehealth|whoop>` and `mcp [--include-untrusted-text]`. Exit codes: 0 success, 1 failure or incomplete sync, 2 authentication failure, 3 data directory locked, 4 token for a different account.
- `sync` downloads sessions from `https://api.thronescience.com` at about one request per second, waits out `Retry-After` in full up to 5 minutes and stops with the earliest retry time when asked to wait longer, and stores every distinct response verbatim under `~/.opentoiletemetry/raw` (content-addressed, append-only, `0700` directories and `0600` files). A changed session becomes a new version; upstream deletions and late updates are recorded, not applied. An empty list never marks stored sessions as removed.
- The token is read from the macOS Keychain (service `opentoiletemetry`, account `throne-pat`) or from `THRONE_TOKEN`, never from an argument. It is redacted from all output and sent only to the Throne API.
- `derive` builds `derived/derived.json` from the raw store with 57 registry metrics (19 measured, 32 derived, 6 modeled) at void, session, day and lifetime scope, rolling 28-day personal baselines (median and MAD), a personal volume-corrected peak-flow fit, coverage-checked day totals and late-update markers. Every value is labelled measured, derived or modeled; a withheld value is `null` with a reason. The reference page [docs/METRICS.md](docs/METRICS.md) is generated from the registry.
- `probe` writes a field-coverage report of aggregates only (shares need at least 5 sessions, quartiles at least 8 values, no ids, measurements or exact dates).
- 3D dashboard in `web/` (Svelte 5, Observable Plot, three.js on WebGL2), served by `serve` on `127.0.0.1` only, with a per-run key in the `#k=` fragment for your own data. Views: Overview, Timeline, Trends, Flow lab, Hydration, Stool ledger, Playground, Context and Metrics, plus a session page with a Provenance drawer per metric.
- Session replay: each session compiles to a seeded flush script played by a fixed 120 Hz kinematic solver on a three.js stage with camera presets, a cutaway slider, a quality setting, optional synthesised sound and a provenance HUD. Without WebGL2 it falls back to a 2D cutaway. The Playground replays made-up inputs from sliders. Same data, same replay, every time.
- Replay export to GIF, MP4 or WebM (depending on what the browser can encode) and a PNG share card, with the disclaimer burned into the frames and a DEMO watermark on demo data.
- `otlp` exports derived metrics as `otm.<metric id>` gauges over OTLP/HTTP with UCUM units and low-cardinality attributes. Loopback only unless `--allow-remote` (https required); modeled metrics only with `--include-modeled`, with their bands as `.lo` and `.hi` gauges. Collector headers come from `OTEL_EXPORTER_OTLP_METRICS_HEADERS` or `OTEL_EXPORTER_OTLP_HEADERS` only.
- `mcp` runs a read-only MCP server on stdio with `list_metrics`, `get_overview`, `get_daily`, `get_sessions`, `get_session` and `compare_periods`. It reads `derived.json` only and withholds free text from the API unless `--include-untrusted-text` is passed.
- Context connectors for Open-Meteo, an Apple Health export file and WHOOP, compared with your days in the Context view as exploratory context only.
- Synthetic demo: `serve --demo` regenerates a 180-day dataset in memory from fixed-seed generators and needs no token or key; the same dataset is committed in `fixtures/demo/`. `npm run build:demo` builds the static demo site that the GitHub Pages workflow publishes, after the privacy guard passes.
- Experimental 2D particle solver (`src/sim-mpm`), off by default and offered in the replay only after opting in with `experimental=1` in the hash query (for example `#/playground?experimental=1`).

### Removed

- The classic 2D dashboard (`src/ui`), together with `serve --classic`, `npm run dev:classic`, `npm run build:ui:classic` and `npm run e2e:classic`. The 3D dashboard in `web/` is the only frontend; the presentation logic both used now lives in `src/ui-core/`.

[0.1.0]: https://github.com/jkowall/OpenToiletemetry/releases/tag/v0.1.0
