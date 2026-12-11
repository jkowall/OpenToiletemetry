# 0001. Local-first: a sync CLI and a local store

- Status: Accepted
- Date: 2026-12-10
- Deciders: @jkowall
- Supersedes: none
- Superseded by: none

## Context

The Throne Personal API is three read-only GET endpoints behind a long-lived bearer token, and it
returns personal health data. The browser cannot call it: an `OPTIONS` preflight returns 405 with
no `Access-Control-Allow-Origin` (tested while planning; recorded in [PLAN.md](../../PLAN.md)
section 1). The API returns per-session scalars, a vendor can update an old session after the
fact, and a year of history is in the low thousands of sessions.

## Decision

We will fetch data with a local Node CLI (`sync`) that writes every distinct API response
verbatim into a content-addressed, append-only store outside the repository, and every consumer
(dashboard, MCP server, OTLP exporter, replay compiler) will read only the derived dataset built
from that store.

## Consequences

- The token lives in the macOS Keychain or in `THRONE_TOKEN` for one command, and is sent only to
  `https://api.thronescience.com` (see [SECURITY.md](../../SECURITY.md)). It never reaches a
  browser.
- `derive` is a pure rebuild from the raw store, so a formula fix or a vendor re-score never
  rewrites history; a changed body becomes a new version under `raw/blobs/<sha256>.json`, and
  `raw/index.json` is the commit point.
- The dashboard is served on `127.0.0.1` with a per-run key. The public demo on GitHub Pages
  serves synthetic data only, generated from fixed-seed generators.
- Users need Node 22.18 or newer and a terminal. There is no zero-install path for real data.
- Reversibility: medium. The store layout is a contract (`src/contracts/settings.ts`); a hosted
  option ([0006](0006-hosted-mode.md)) would add a second store behind an adapter, not replace
  this one.

## Alternatives considered

| Option | Why not |
| --- | --- |
| Browser-only app calling the API | Blocked by CORS, and it would put a one-year health-data token in a web page |
| Hosted CORS proxy | A third party would see the token and every response |
| A database for the raw store | Overhead at this volume; flat, content-addressed files rebuild everything and are easy to audit |
| Incremental cursor on start time | `startAfter` filters on start time, so re-scored old sessions would be missed; a full re-list also detects deletions |

## References

- [Throne Personal API OpenAPI document](https://api.thronescience.com/personal/v1/docs)
- [docs/ARCHITECTURE.md](../ARCHITECTURE.md), "The pipeline"
- [docs/PRIVACY.md](../PRIVACY.md), "Data flow"
