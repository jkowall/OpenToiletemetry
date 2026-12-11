# 0003. Metric names in OpenTelemetry style with UCUM units

- Status: Accepted
- Date: 2026-12-10
- Deciders: @jkowall
- Supersedes: none
- Superseded by: none

## Context

The registry defines metrics at void, session, day and lifetime scope, and the same ids appear in
`derived.json`, the dashboard, the MCP server, the OTLP exporter and the generated reference
page. The project name promises OpenTelemetry-grade observability, and the OTLP exporter sends
these metrics to real OpenTelemetry backends, where naming and unit conventions matter for
querying and for unit conversion.

## Decision

We will name derived metrics in OpenTelemetry semantic-convention style (lowercase, dot
separated, for example `urine.flow.shape_factor`), express units in UCUM (with annotations such
as `{session}`, `{void}`, `{evacuation}` and `{wad}` for counts), keep Throne series names
verbatim where a formula refers to a raw input, and prefix exported metrics with `otm.`.

## Consequences

- Every id lives in `src/contracts/metric-ids.ts`, and a test fails when the registry does not
  match it exactly or when `docs/METRICS.md` is stale. A new id is a contract change.
- OTLP gauges are named `otm.<metric id>`; a modeled band is exported as `otm.<metric id>.lo` and
  `otm.<metric id>.hi`; attributes stay low-cardinality (`otm.provenance`, `otm.session.type`,
  `otm.void.index`, `otm.stool.bristol`).
- Ordinal values (the Bristol type) are not exported as a gauge to average; they go out as
  per-category day counts.
- Renaming an id after release breaks saved queries in users' backends, so ids are treated as
  public API from 0.1.0 on.
- Reversibility: medium. A rename needs a deprecation period and a CHANGELOG entry.

## Alternatives considered

| Option | Why not |
| --- | --- |
| Throne series names for everything | They mix hyphens and dots, have no units and do not cover derived metrics |
| Prometheus-style names with unit suffixes | Backend-specific; the OTLP exporter is the integration point, and collectors translate |
| Free-form display names as ids | Not greppable or stable, and they collide with localisation |

## References

- [OpenTelemetry semantic conventions: naming](https://opentelemetry.io/docs/specs/semconv/general/naming/)
- [UCUM](https://ucum.org/)
- [docs/METRICS.md](../METRICS.md) (generated), [README.md](../../README.md) "OTLP export"
