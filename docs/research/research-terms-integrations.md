# Throne Personal API: constraints and integration brief

> **Research notes for contributors.** These are source notes taken from the literature and from planning, kept so contributors can check where a design decision came from. They are not product claims and they do not describe what the software does. The product makes no diagnostic statements: it shows no clinical thresholds, names no condition and compares you only with your own baseline. Where these notes name a clinical concept, criterion or threshold, it is to record why the product does not use it. General wellness information, not medical advice.

Sources were read on 2026-12-09. Legal section numbers come from page summaries, so verify them against the originals before relying on them. This is not legal advice.

## 1. Throne terms and policies

**[Terms of Service](https://thronescience.com/pages/terms-of-service) (updated Dec 1 2026)**
- **API, third-party clients, scraping:** not mentioned at all. No separate API terms are linked from any of the four pages.
- **License (4.1):** personal, non-commercial use only. Keep the project free, with no hosted multi-user service.
- **Reverse engineering (4.2(d)):** prohibited. Use only the documented Personal API; do not sniff the app's private API, BLE, or firmware.
- **Derivative works and redistribution of "the Services" (4.2(b), (c)):** prohibited. Do not copy app UI, insight text style, or score algorithms.
- **Competitive analysis and benchmarking (4.2(g)):** prohibited. Avoid framing the project as "better than the Throne app" or publishing accuracy teardowns.
- **Trademarks (4.3):** no use of the name or logo with a non-Throne product, or in a confusing way, without written consent. This is a contract term stricter than baseline trademark law.
- **Data ownership (6.1):** you own Your Content, including device-generated data. Publishing your own derived analyses is not restricted.
- **Medical (10.2):** general wellness only, not FDA reviewed.

**[Privacy Policy](https://thronescience.com/pages/privacy-policy) (Dec 1 2026)**
- No restriction on sharing your own data, and no mention of tokens or the API.
- Data is treated as consumer health data (Washington and Nevada laws); HIPAA is not mentioned.
- With Automatic Activation, sessions may belong to guests or household members. Never publish those.

**[Support guide](https://support.thronescience.com/en/articles/17680564-how-to-use-the-throne-api) and [announcement](https://thronescience.com/blogs/signals/throne-api-get-more-out-of-your-data)**
- No acceptable-use terms and no statement on open source or third-party clients.
- Throne's own examples are personal scripts joining WHOOP and Strava data, plus a scheduled Google Sheets append, so the intended use matches this project.
- Deleted sessions are excluded from results, and all timestamps are UTC.

## 2. Naming and health claims

- **Naming:** pick a distinctive primary name with no "Throne" in the repo, package, or domain. Use the mark only descriptively ("unofficial client for the Throne Personal API"). No logo, brand colors, or app screenshots.
- **Disclaimer:** put "Not affiliated with or endorsed by Throne Science" at the top of the README and in the UI footer. Disclaimers help but do not cure a confusing name ([nominative use](https://en.wikipedia.org/wiki/Nominative_use), [Ninth Circuit instruction 15.26](https://www.ce9.uscourts.gov/jury-instructions/civil/chapter-15/15-26-defenses-nominative-fair-use/)).
- **Cheapest de-risk:** email Throne for written consent, since 4.3 asks for it.
- **Health claims:** FDA reissued its [General Wellness guidance](https://www.fda.gov/regulatory-information/search-fda-guidance-documents/general-wellness-policy-low-risk-devices) on Jan 6 2026 with the core policy unchanged ([Covington summary](https://www.cov.com/news-and-insights/insights/2026/01/fda-issues-revised-guidance-on-general-wellness-products)). Describe trends and personal baselines only.
- **My inference on derived metrics:** max flow and voided volume are clinical uroflowmetry measures. Do not show clinical nomogram percentiles, "abnormal" labels, or disease names (BPH, UTI, IBS, dehydration diagnosis).

## 3. Token and data security

- **Storage:** OS keychain first (macOS Keychain via `keyring` or `security`). Fall back to an env var or Docker secret for headless use, or a 0600 file outside the repo.
- **Never:** in the repo, in a URL, in browser storage, or sent to any host other than api.thronescience.com.
- **Logs:** redact `thr_pat_[A-Za-z0-9_]+` and the Authorization header in logs, error traces, and bug-report bundles.
- **Repo hygiene:** add a gitleaks rule and pre-commit hook for the `thr_pat_live_` prefix.
- **Runtime:** bind the server to 127.0.0.1, rely on FileVault or SQLCipher for the database, and treat a 401 as a re-auth prompt. Warn at about 11 months, since tokens last one year.
- **Synthetic demo data:**
  - Use a seeded generator that emits schema-identical session JSON, including string-typed values and microsecond active times.
  - Parameterize it from published physiology ranges, not fitted to or jittered from real data.
  - Add a `--demo` mode with a visible "DEMO DATA" watermark, and record every GIF in that mode.
  - Have CI fail if fixtures contain a real userId or token prefix.

## 4. Sync design

- **Backfill:** page `/me/sessions` with pageSize=200 sequentially, then fetch detail per id (N+1). At an assumed 10 sessions a day, a year is about 19 list calls plus 3,650 detail calls, roughly an hour at 1 request per second.
- **Incremental:** `startAfter` filters on start time, not on `updated`, so recomputed scores on old sessions are invisible to a naive cursor. Use `startAfter = last_seen_start - overlap` (start at 7 days).
- **Reconcile:** run a weekly full re-list. It is cheap, catches recomputes, and detects deletions by diffing ids; soft-tombstone those rows.
- **Check with a real token:** whether SessionSummary carries `updated`. If not, compare a score hash or refetch detail inside the overlap window.
- **Storage:** upsert by session id. Keep the raw detail JSON verbatim with `fetched_at` and a content hash, and append a new raw version when the hash changes. Derive metric tables from raw so they can be rebuilt.
- **Metric key:** use (session_id, series, timestamp), which survives if a series turns out to repeat within a session.
- **Rate limits:** one worker, a token bucket at about 60 per minute, honor Retry-After on 429, exponential backoff with jitter on 5xx, and a persisted page cursor for resume.
- **CORS, tested unauthenticated today:**
  - An OPTIONS preflight to `/personal/v1/me` returned 405 with no Access-Control-Allow headers.
  - A GET with an Origin header returned 401 with no Access-Control-Allow-Origin.
  - A browser must preflight any request carrying Authorization, so direct browser calls are blocked. A pure static single-page app will not work.
  - Use a local backend or CLI to sync into SQLite or DuckDB and have the UI read local data. That also keeps the token out of the browser.
  - Re-test later with `curl -i -X OPTIONS -H "Origin: http://localhost:5173" -H "Access-Control-Request-Method: GET" -H "Access-Control-Request-Headers: authorization"`.

## 5. Context data to join

Items marked "from memory" were not verified in this session.

| Source | Access and auth | Effort |
|---|---|---|
| Apple Health | Manual export.xml zip, or the [Health Auto Export](https://apps.apple.com/us/app/health-auto-export-to-csv/id1115567069) app pushing JSON to a local REST endpoint (paid feature). No cloud API. | Low to medium |
| WHOOP | [v2 API](https://developer.whoop.com/docs/developing/oauth), OAuth 2.0 with your own free developer app. Recovery, sleep, strain, workouts. | Low to medium |
| Oura | v2 API, OAuth2 only. Personal access tokens were removed in Dec 2025 ([auth docs](https://cloud.ouraring.com/docs/authentication)). A [third-party summary](https://tryterra.co/blog/oura-api-ai-apps-access-permissions-commercial-restrictions) reports AI-processing limits in the June 2026 agreement. | Medium |
| Garmin | [Personal tier](https://developer.garmin.com/gc-developer-program/overview): self-serve API key from Garmin Connect, pull only, activity and health JSON. Rate limits not stated. | Low |
| Strava | Single-athlete app, OAuth2, [200 requests per 15 min and 2,000 per day](https://developers.strava.com/docs/rate-limits/). The [API agreement](https://www.strava.com/legal/api) restricts AI use and display to others, so keep Strava data out of public demos. | Low |
| CGM | [Dexcom API](https://developer.dexcom.com/docs) is OAuth2 with an instant sandbox; individual access to your own production data is unconfirmed. Libre: the unofficial [nightscout-librelink-up](https://github.com/timoschlueter/nightscout-librelink-up) bridge into Nightscout, which is fragile. Easiest path (from memory): CGM app writes glucose to Apple Health. | Medium to high |
| Weather | [Open-Meteo historical API](https://open-meteo.com/en/docs/historical-weather-api): no key for non-commercial use; hourly temperature, apparent temperature, humidity, dew point, wet bulb. ERA5 lags about 5 days. | Trivial |
| Caffeine, alcohol, water, fiber, meals | From memory: no good open personal APIs (MyFitnessPal is closed). Log in any app that writes HealthKit dietary types and ingest through the Apple Health path. Also ship a built-in quick-log form and CSV import. | Low |
| Medications | iOS 26 added a HealthKit Medications API ([WWDC25 session 321](https://developer.apple.com/wwdc25/321/)), reachable through exporter apps. Otherwise manual start and stop intervals. | Medium |

**Recommendation:** make Apple Health the hub for nutrition, CGM, and medications. Add WHOOP, Garmin, and Open-Meteo as direct connectors, and treat Strava as optional and local-only.