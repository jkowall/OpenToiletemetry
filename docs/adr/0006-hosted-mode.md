# 0006. Hosted mode: opt-in, single-user self-hosting on Cloudflare

- Status: Proposed
- Date: 2026-12-10
- Deciders: @jkowall
- Supersedes: none
- Superseded by: none

## Context

Local-first ([0001](0001-local-first.md)) means the dashboard is only reachable while `serve`
runs on the user's machine, and sync runs only when the user runs it. Some users want the
dashboard on their phone and a sync that runs on a schedule. The API still has no CORS, so any
remote option needs a server-side component that holds the token. Running that component for other
people would likely make the operator a vendor of personal health records under the US FTC Health Breach
Notification Rule (16 CFR Part 318) and likely exceeds the personal API's intended use; that is out
of scope (see [ROADMAP.md](../../ROADMAP.md)). A deployment the user owns, in their own account,
for their own data, avoids the operator role but still moves health data to a cloud processor.

## Decision

We propose an opt-in, self-hosted, single-user deployment to the user's own Cloudflare account,
with local-first remaining the default and the only mode documented as the primary path.

Proposed design:

- **Serving.** A Worker with static assets serves the `web/` build and the data routes.
- **Access control.** Cloudflare Access in front, plus verification of the
  `Cf-Access-Jwt-Assertion` JWT inside the Worker (issuer, audience, signature against the team
  keys), so a request that reaches the Worker another way is refused. The `workers.dev` route and
  preview URLs are disabled.
- **Sync.** A Cron Trigger starts a Cloudflare Workflow for the paced sync. The Workflow honours
  `Retry-After` the way the CLI does, and uses a deterministic instance id per sync window so two
  syncs never overlap.
- **Storage.** D1 holds the raw session store (id, `updated`, canonical hash, payload) and the
  derived dataset.
- **Token.** The Throne token is a Worker secret and is still sent only to
  `https://api.thronescience.com`.
- **Optional.** The cron run can also export to an OTLP endpoint the user configures.

## Consequences

- **Prerequisite:** a storage adapter seam, with the filesystem store and a D1 store behind one
  interface, and confirmation that `derive` runs without Node APIs. A static search of
  `src/derive` and `src/contracts` finds no `node:` imports outside tests; no run in the Workers
  runtime has been made.
- **CPU budget:** derive CPU time has not been measured. The Workers free plan allows 10 ms of CPU
  per invocation, so the Workers Paid plan is likely needed; measure before committing to it.
- **Privacy and security:** Cloudflare becomes a processor of the user's health data.
  Application-level encryption adds little, because the Worker that decrypts also holds the key.
  SECURITY.md and docs/PRIVACY.md each need a hosted-mode section before this ships, covering the
  processor role, Access configuration, secret handling, deletion and what the user is responsible
  for.
- **Surface:** a second deployment target to test (Access bypass attempts, the JWT check,
  overlapping cron runs, D1 migrations) and to document.
- Reversibility: high while Proposed. Once users deploy it, removing it needs a migration path back
  to the local store.

## Alternatives considered

| Option | Why not |
| --- | --- |
| Multi-user hosted service run by the project | Likely makes the operator a vendor of personal health records under the FTC rule; likely beyond the personal API's intended use |
| Generic VPS or container image | More for the user to secure and patch; no built-in identity-aware proxy |
| Expose local `serve` through a tunnel | Keeps sync manual and puts a laptop on the internet |
| Calling the API from the browser | Impossible (no CORS) and would put the token in the page |

## References

- [Workers static assets](https://developers.cloudflare.com/workers/static-assets/)
- [Validating the Access JWT](https://developers.cloudflare.com/cloudflare-one/identity/authorization-cookie/validating-json/)
- [workers.dev routing](https://developers.cloudflare.com/workers/configuration/routing/workers-dev/) and [preview URLs](https://developers.cloudflare.com/workers/configuration/previews/)
- [Cron Triggers](https://developers.cloudflare.com/workers/configuration/cron-triggers/), [Workflows](https://developers.cloudflare.com/workflows/), [D1](https://developers.cloudflare.com/d1/), [Secrets](https://developers.cloudflare.com/workers/configuration/secrets/)
- [Workers limits](https://developers.cloudflare.com/workers/platform/limits/)
- [16 CFR Part 318, Health Breach Notification Rule](https://www.ecfr.gov/current/title-16/chapter-I/subchapter-C/part-318)
