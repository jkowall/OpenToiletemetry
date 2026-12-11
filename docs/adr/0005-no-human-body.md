# 0005. The replay never depicts a human body

- Status: Accepted
- Date: 2026-12-10
- Deciders: @jkowall
- Supersedes: none
- Superseded by: none

## Context

The replay animates urine and stool events from the numbers in a session. Showing where they come
from invites drawing a person or a body part, which would turn a playful data visualisation into
something that reads as explicit, would be shared less, and would add nothing the data supports:
the API reports volumes, flows, classes and timings, not anatomy. The planning decision was a
bowl-only cutaway with no human figure and no anatomy ([PLAN.md](../../PLAN.md) section 9).

## Decision

We will never depict a human body, figure or anything that reads as a body part in the replay,
exports or any other surface; streams and stool emerge from discreet, non-anatomical origins on
the fixture itself.

## Consequences

- The 3D stage releases everything from outlets that belong to the fixture: a port under the
  extended inner lip of the seat and a recess in the underside of the rear return
  (`web/stage/origin.ts`). The 2D skins follow the same rule (see "Adding a skin" in
  [ARCHITECTURE.md](../ARCHITECTURE.md): never draw anatomy).
- Posture changes geometry (standing arc versus seated release) without drawing who is standing
  or seated.
- Every new visual, skin, camera preset or export template is reviewed against this rule, and a
  visual that reads as a body part is a bug, whatever its fidelity.
- Reversibility: not intended to be reversed. Changing it would need a new ADR and a release
  decision.

## Alternatives considered

| Option | Why not |
| --- | --- |
| Stylised or abstract figure | Still reads as a body, and the data says nothing about one |
| Anatomical cross-section for realism | Explicit, unsupported by the data, and against the wellness-only scope |
| No origin at all (matter appears mid-air) | Confusing motion; a fixture outlet gives the eye a source without a body |

## References

- [PLAN.md](../../PLAN.md), section 9 "Decisions that are yours", item 3
- [docs/ARCHITECTURE.md](../ARCHITECTURE.md), "Adding a skin"
