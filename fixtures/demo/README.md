# Demo data

`sessions.json` is **synthetic**. It was produced by a seeded generator and is not derived from,
and does not resemble, any real person's data. Every demo, test and README screenshot in this
repository uses it.

- 180 local days ending 2026-12-08, time zone `America/New_York`, seed `20261209`.
- Shape: an array of Throne Personal API session detail bodies (`GET /me/sessions/{id}`), oldest first.
- Includes by design: weekday and weekend rhythm, night visits, combined visits, a slow hydration
  drift, a short run of looser days, a 5-day gap, a couple of sparse days, non-device
  (`APP_IMAGE`, `MANUAL`) entries, and one day on which several older sessions were updated late.
- Follows the API shape of the one real account checked so far:
  - **Visits with neither activity** (about 12%): the three `active-time.*` rows, all `'0'`.
    Every device visit carries all three rows, with `'0'` for an activity that did not happen.
  - **Combined visits** (stool and urination) have no `urine.volume` and no flow; volume and
    flow arrive only on urination-only visits. About 5% of those have no flow, and about 18%
    of the flow voids have an average without a peak.
  - **Colour is a within-void series**: 24 to 60 `urine.color.avg` rows per urination (median
    about 32), strictly inside the visit, and four voids at the real maximum of 488 rows. Every
    other series has one row at `startTime` (Bristol and gut score occasionally two).
  - **`bathroomHabits`** is all null on visits without stool and on about 29% of stool visits;
    its counts are strings. Some stool visits carry empty (`'[]'`) user-input arrays.
  - **Timestamps** carry 0, 3 or 6 fractional digits; `created` and `updated` carry 6.
  - No double voids: one urination per visit, as observed. The generator can still produce
    them (`doubleVoidRate`) for tests.
- Parameters come from published physiology ranges (see `docs/research/`). Osmolality and colour
  are illustrative, not lab values.

## Regenerate

```sh
node src/synth/cli.ts --seed 20261209 --days 180 --end 2026-12-08 --out fixtures/demo/sessions.json
```

The output is byte-for-byte reproducible for the same options; a test (`npx vitest run src/synth`)
fails if this file drifts from the generator.

## Serve it as a mock API

```ts
import { startMockThroneServer } from '../../src/synth/index.ts'
const server = await startMockThroneServer({ sessions, token: 'thr_pat_test_demo' })
// server.url + '/personal/v1/me/sessions'
```
