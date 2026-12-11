# Releasing

Pre-publication checklist for the repository owner. As of 2026-12-10 the repository has not been created and nothing has been pushed. The items under [Done](#done) were completed in the working tree before the first push; every unchecked item is still open and is a task for a human. The repository is planned at <https://github.com/jkowall/OpenToiletemetry>, with the demo at <https://jkowall.github.io/OpenToiletemetry/>.

## Done

- [x] Pin gitleaks to version 8.30.1 in `.github/workflows/ci.yml` with its SHA-256 digest (`GITLEAKS_SHA256`). The digest matches the SHA-256 that GitHub records for the release asset `gitleaks_8.30.1_linux_x64.tar.gz` (release `v8.30.1` of `gitleaks/gitleaks`, read through the GitHub API). Repeat the check whenever `GITLEAKS_VERSION` changes, and change the two values together.
- [x] Consolidate the frontend. `serve` runs the three.js dashboard from `dist/web`. Shared presentation modules live in the `ui-core/` directory under `src/`. See [ADR 0004](adr/0004-3d-dashboard.md).
- [x] Add the repository URL and the security contact (GitHub private vulnerability reporting) to [SECURITY.md](../SECURITY.md).
- [x] Add the repository URL and an enforcement contact (the maintainer, through their GitHub profile) to [CODE_OF_CONDUCT.md](../CODE_OF_CONDUCT.md).
- [x] Update the comment above the gitleaks step in `.github/workflows/ci.yml` to describe the pinned `GITLEAKS_SHA256` digest.
- [x] Add `repository`, `homepage`, `bugs` and `keywords` to `package.json`, and the CI, CodeQL and licence badges plus the demo, roadmap, status and changelog links to the README.

## Repository and hosting

- [ ] Create the GitHub repository (public) and push `main`. Do this only after the history checks below pass.
- [ ] Set the Pages source: Settings > Pages > Build and deployment > Source = **GitHub Actions**. The demo workflow fails at the deploy step otherwise.
- [ ] Enable private vulnerability reporting (Settings > Code security).
- [ ] Turn on branch protection for `main` and require the `CI` jobs (`verify`, `e2e`).
- [ ] Decide whether the repository lives under a personal account or an organisation. The gitleaks step uses the CLI, so no licence secret is needed either way.
- [ ] After the first CI run, confirm that the gitleaks step ran and that `.gitleaks.toml` parsed; it has never run on GitHub. CI runs after the push, so the first push relies on the local checks under [History and data checks](#history-and-data-checks-before-the-first-push).
- [ ] Optional, stronger check of the gitleaks digest: download the 8.30.1 tarball on a trusted machine, run `sha256sum` (or `shasum -a 256`) on it, and compare the result with the value in `ci.yml` and with the release's signature or attestation where available. The digest must never be taken from a checksum file that CI fetches from the same release.

## Documents to complete

- [ ] Check the README links and badges once the repository exists (CI and CodeQL badges, issues, Pages demo URL), and the ROADMAP link in `.github/ISSUE_TEMPLATE/feature_request.yml`. None of them resolve before the first push.
- [ ] Record the demo GIF from the synthetic dataset only (`serve --demo`, so the DEMO watermark is burned in) and add it to the README placeholder.

## Names and permissions

- [ ] Send a courtesy note to the OpenTelemetry governance committee about the project name, which is a pun on theirs, and say plainly that it is unofficial and unaffiliated.
- [ ] Ask Throne Science for written consent to use their name (their terms ask for it for trademark-style use), and ask whether a flow-curve endpoint is planned or possible.
- [ ] Confirm the licence of each direct dependency in `package.json` and mirror any required notices in [NOTICE](../NOTICE). A test (`test/docs/notice.test.ts`) fails when NOTICE does not list exactly the direct runtime dependencies with the licence each declares, or when the lockfile's runtime tree has a licence NOTICE does not name. The browser builds also list vite and rolldown in their `THIRD_PARTY_NOTICES.txt`, for the runtime helpers the bundler injects into the output.
- [ ] Record the distribution decision for the GIF quantizer that gifenc 1.0.3 (the locked version) embeds (`src/pnnquant2.js`, modified from PnnQuant.js, header 2018-2021). The evidence: PnnQuant.js carries an MPL-2.0 licence today, and an Internet Archive capture of its repository page from 6 November 2020 already shows MPL-2.0; its history was restarted in July 2023, so the exact revision gifenc copied cannot be compared. NOTICE, `scripts/vite-third-party-notices.ts` (and so each build's `THIRD_PARTY_NOTICES.txt`) and the tests treat the file as MPL-2.0, unmodified, with the full MPL-2.0 text. Decide whether that evidence is enough to distribute the browser bundle, or replace the quantizer first.

## History and data checks (before the first push)

- [ ] `npm run check:fixtures` passes (privacy guard over every file that would be committed: tokens, email addresses, home paths, non-demo user ids in any JSON file, and the shape of session ids under `fixtures/`; the demo fixtures are pinned to their generator by the freshness test below). Read the list of skipped binary files it prints and check each by hand.
- [ ] `npx vitest run test/scripts/generated-fresh.test.ts` passes: the demo fixtures, `docs/METRICS.md` and the UI sample match their generators. If not, run the command its message names.
- [ ] `node scripts/gen-metrics-doc.ts --check` passes.
- [ ] Before the first commit, scan the exact publication candidates (the files `git ls-files -co --exclude-standard` lists, the same set `check:fixtures` scans). A history scan finds nothing while there are no commits, so stage the candidates and scan the index: `git add -A`, check `git status --short` against the expected inventory, then `gitleaks git --pre-commit --staged --config .gitleaks.toml --redact --verbose .`. Do not use `gitleaks dir .` on the working tree: it also walks ignored directories such as `node_modules/`, `dist/` and `.render/`, which are not published.
- [ ] After the first local commit and before the push, run gitleaks over the full history with the repository config: `gitleaks git --config .gitleaks.toml --redact .`
- [ ] Search the history for absolute home paths and for the real data directory name; none may appear.
- [ ] Confirm that no real session, user id, token or screenshot of real data was ever committed. If one was, rewrite the history before publishing; it cannot be un-published afterwards.
- [ ] Run `npm run typecheck`, `npm test`, `npm run build:ui` and `npm run build:demo` on a clean checkout.
- [ ] Run `npx playwright install chromium`, then `npm run e2e`. The suite serves the production dashboard with the synthetic fixtures.
- [ ] Review the citations in [docs/METRIC_SPEC.md](METRIC_SPEC.md) once more against the primary sources (DOIs, titles, and what each source actually defines). Several were written from memory and not all were opened.
