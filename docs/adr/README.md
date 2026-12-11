# Architecture decision records

One file per decision, MADR style, numbered in the order the decision was taken. Copy
[0000-template.md](0000-template.md), give it the next free number, and never renumber or rewrite
history: a decision that turns out wrong gets a new ADR that supersedes the old one, and the old
one moves to status `Superseded by NNNN`.

Statuses: `Proposed`, `Accepted`, `Rejected`, `Deprecated`, `Superseded by NNNN`.

A decision belongs here when reversing it would cost more than a day, when it constrains later
work, when it changes where health data or the token can go, or when a reviewer would otherwise
ask "why not the obvious alternative". Everything else belongs in a code comment or in
[ARCHITECTURE.md](../ARCHITECTURE.md).

## Index

| ADR                                      | Title                                                            | Status   |
| ---------------------------------------- | ---------------------------------------------------------------- | -------- |
| [0000](0000-template.md)                 | Template                                                         | n/a      |
| [0001](0001-local-first.md)              | Local-first: a sync CLI and a local store                        | Accepted |
| [0002](0002-provenance.md)               | Every value is measured, derived or modeled; nulls carry a reason | Accepted |
| [0003](0003-metric-naming.md)            | Metric names in OpenTelemetry style with UCUM units              | Accepted |
| [0004](0004-3d-dashboard.md)             | The three.js dashboard replaces the classic 2D dashboard         | Accepted |
| [0005](0005-no-human-body.md)            | The replay never depicts a human body                            | Accepted |
| [0006](0006-hosted-mode.md)              | Hosted mode: opt-in, single-user self-hosting on Cloudflare      | Proposed |

0001 to 0005 record decisions taken while the project was built (see
[PLAN.md](../../PLAN.md) and [BUILD_PLAN.md](../BUILD_PLAN.md)) and were written down for the
0.1.0 release on 2026-12-10. 0006 is a proposal tracked in [ROADMAP.md](../../ROADMAP.md); nothing
in it is implemented.
