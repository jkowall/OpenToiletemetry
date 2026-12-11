# Builder conventions

Every builder agent reads this first. Several agents are working in this repository at the same time, each in its own directory.

## Ownership

- Edit files only inside the paths assigned to you.
- Never edit `src/contracts/**`, `package.json`, `package-lock.json`, `tsconfig.json`, `vitest.config.ts`, or another builder's directory.
- Never run `npm install` or any command that changes `node_modules`. Use only the dependencies already in `package.json`.
- No git commands that change state (no commit, add, stash, checkout, reset, clean).
- If you need a contract change or a new dependency, do not make it. Work around it and list it under **REQUESTS** in your final report.
- Importing from `src/contracts/**` is always fine. Import from another builder's directory only where your brief says so, and only through the entry point named there.

## TypeScript

- ESM, Node 24, run with native type stripping. Erasable syntax only: no `enum`, no `namespace`, no constructor parameter properties.
- `import type` for types. Relative imports carry the `.ts` extension (`./foo.ts`).
- `strict` and `noUncheckedIndexedAccess` are on.
- Keep the core pure: no `Date.now()`, no `Math.random()`, no I/O inside functions that compute. Pass the clock, the seed and the data in.
- Tolerate unknowns from the API: unknown keys, unknown series, unknown enum values and missing fields must never throw.

## Tests and checks

- Colocate Vitest tests as `*.test.ts`. Use `npx vitest run <your dir>` for engine and shared modules. For dashboard tests, use `npx vitest run --config vitest.web.config.ts <your dir>`.
- Run `npm run typecheck` to check both the engine and dashboard TypeScript configurations. For dashboard behavior, `npm run e2e` tests the production build in Chromium against the synthetic fixtures.
- Report exactly which commands you ran and what they printed. If something was not run, say so.

## Privacy and security

- Never print, log or persist the API token. Redact with `redactThroneTokens` (src/contracts/throne.ts): `thr_pat_` followed by any non-whitespace, non-quote characters.
- The token may be sent only to `https://api.thronescience.com` (or a loopback host in tests).
- No telemetry and no network calls other than those your brief names.
- Only synthetic data in the repository. No real names, ids or tokens in fixtures or tests. Fake tokens in tests use the prefix `thr_pat_test_`. The one exception is negative-control tokens, which prove that a token without that prefix is refused, redacted or detected. They must be built at run time (for example `['thr', 'pat', 'Zq7RealShape0042'].join('_')`), should carry an obvious marker such as RealShape or REALSHAPED where the test does not depend on the exact shape (detection tests that need a specific tail, such as one starting with `-` or `live_`, may omit it), and must never appear as a literal in a committed file. That includes a test prefix cut short before `test_` is complete; the privacy guard exempts only `thr_pat_test_...` and the bare word `thr_pat_test`.

## Wording

- This is a general wellness hobby project. No disease names, no "abnormal", no diagnosis or treatment language. Describe trends and personal baselines.
- Scope of that rule: everything the product shows or says (UI, replay, CLI, MCP, exports, synthetic insight text) and the user documentation (README, docs/*.md). The contributor research notes under `docs/research/` summarise the literature the formulas come from and may name clinical concepts; each carries a banner saying it is not a product claim and not medical advice, and nothing in the product links a number to a condition.
- Use "Throne" only descriptively ("unofficial client for the Throne Personal API"). No Throne or OpenTelemetry logos.
- No em dashes in docs or user-facing strings.
- Label every modeled number as modeled. Never present a reconstruction as a measurement.
- A missing value shows its reason and no provenance badge.

## Final report

End with: files created, public exports with signatures, how you verified (commands and results), known gaps, and **REQUESTS**.
