# Demo data

`sessions.json` is **synthetic**. It was produced by a seeded generator and is not derived from,
and does not resemble, any real person's data. Every demo, test and README screenshot in this
repository uses it.

- 180 local days ending 2026-12-08, time zone `America/New_York`, seed `20261209`.
- Shape: an array of Throne Personal API session detail bodies (`GET /me/sessions/{id}`), oldest first.
- Includes by design: weekday and weekend rhythm, night visits, double voids, combined visits, a
  slow hydration drift, a short run of looser days, a 5-day gap, a couple of sparse days, sessions
  without flow, non-device (`APP_IMAGE`, `MANUAL`) entries, and one day on which several older
  sessions were updated late.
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
