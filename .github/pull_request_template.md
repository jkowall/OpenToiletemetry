## What and why

<!-- One or two sentences. Link the issue if there is one. -->

## Privacy checklist

- [ ] No real data: no real sessions, user ids, names, photos or screenshots of a real account. Fixtures are synthetic.
- [ ] No tokens: nothing matching `thr_pat_` other than `thr_pat_test_` fakes, in code, tests, logs or docs.
- [ ] Modeled values are labelled as modeled, shown with their band, and never trended.
- [ ] No diagnosis or treatment wording; trends are described against personal baselines.
- [ ] No new network calls, telemetry or third-party requests (or they are called out below).

## Verification

- [ ] `npm run typecheck`
- [ ] `npm test`
- [ ] `npm run check:fixtures`
- [ ] `npm run build:ui` (and `npm run e2e` for dashboard changes)

## Notes for reviewers
