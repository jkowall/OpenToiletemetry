# 0002. Every value is measured, derived or modeled; nulls carry a reason

- Status: Accepted
- Date: 2026-12-10
- Deciders: @jkowall
- Supersedes: none
- Superseded by: none

## Context

The API gives summary scalars per session: no flow curve, no images, stool size only as a
three-level class. Some of the most interesting numbers the project shows (exit velocity, stool
mass and length bands, the replay itself) rest on assumed constants or literature models. A
missing field is common (for example a void with volume but no flow), and a silently imputed 0
would bend every daily total and trend. The project's credibility rests on a reader always
knowing which kind of number they are looking at.

## Decision

We will tag every value with a provenance kind (`measured`, `derived` or `modeled`) through
`MetricDef.kind` with a per-value override, and every failed guard will yield `{ v: null, reason }`
instead of a guess.

## Consequences

- Only numeric measured and derived metrics may be trendable, and each definition's `trendable`
  flag decides. Modeled registry metrics are never trended and always carry a `lo`/`hi` band;
  replay drawing values that are single numbers say "no band available" with the reason.
- `derived.json` never contains NaN or Infinity. A withheld day total is `null` with a reason, never
  a smaller number or a 0, and the OTLP exporter never exports a null.
- A consumer that meets an unknown kind treats it as modeled. Exports burn the labels into the
  pixels, and OTLP points carry `otm.provenance`.
- Every new metric needs a guard, a citation (or a statement that it is plain arithmetic) and a
  worked-number test; `docs/METRICS.md` is generated from the registry so the labels cannot drift.
- Reversibility: low. Dropping the tags would remove the project's main honesty guarantee and break
  the contract every consumer relies on.

## Alternatives considered

| Option | Why not |
| --- | --- |
| Show best estimates without labels | Passes reconstruction off as measurement |
| Impute 0 or a carried-forward value for missing fields | Bends totals and baselines; a reader cannot tell a gap from a real low |
| Two kinds only (measured, estimated) | Hides the difference between arithmetic on measurements and a model with assumed constants |

## References

- [docs/ARCHITECTURE.md](../ARCHITECTURE.md), "Honesty is structural"
- [docs/METRIC_SPEC.md](../METRIC_SPEC.md)
- [docs/METRICS.md](../METRICS.md) (generated)
- `src/contracts/derived.ts`
