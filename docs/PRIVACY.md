# Privacy

Toilet data is health data. This project treats it that way: local by default, nothing sent anywhere you did not configure, nothing to opt out of because nothing is on.

## Data flow

```
Throne API  --(token, HTTPS)-->  sync  -->  ~/.opentoiletemetry/raw  -->  derive  -->  derived.json
                                                                                          |
                          loopback only (127.0.0.1)  <-- serve  <---------------------------+
                          optional, off by default   <-- otlp, mcp, context connectors ------+
```

- The only automatic network call is `sync`, to `https://api.thronescience.com`.
- By default nothing else leaves the machine. Derived data leaves only through a path you open yourself: OTLP export to an endpoint you set, an MCP client you connect (which may be a hosted model provider), and exports, screenshots or probe reports you choose to share. Context connectors send request parameters to their own hosts but no toilet data. The raw store and `settings.json` are never sent anywhere. Each path is described in [What each optional feature sends, and where](#what-each-optional-feature-sends-and-where).
- `derive`, `probe`, `serve`, `status`, `settings`, `exclude`, `demo` and the replay make no network calls.
- `serve` serves the static dashboard in `dist/web` from `127.0.0.1`. When it serves your own data, the data routes (`/data/derived.json`, `/data/context.json`) need a random key created for that run. `serve` prints the address as `http://127.0.0.1:<port>/#k=<key>`. The key is in the URL fragment, which the browser never sends to any server. The page keeps it in `sessionStorage` (per tab and per origin, so another port on `127.0.0.1` cannot read it), removes it from the address bar, and sends it in an `X-OTM-Key` header on its own `/data/...` requests; a request without it gets 401. There is no cookie, because a cookie for `127.0.0.1` reaches every port on that host. Only the `127.0.0.1` address is served (`localhost` is refused), and a cross-origin request to `/data/...` is refused. Loopback is shared by every account and process on the machine, so without the key anyone on it who knew the port could read your data while `serve` runs. The browser may keep the printed address in its history, but the key stops working when that `serve` run ends. Do not paste the printed address anywhere. `serve --demo` serves the synthetic demo, regenerated in memory from the fixed-seed generators (it reads no file), and needs no key. The page loads `derived.json` and, if present, the context bundle, from the same server. It makes no third-party requests on its own and has no analytics, and the server's Content-Security-Policy enforces that: `default-src 'none'`, scripts only from `'self'`, `connect-src 'self'`, no remote origins, no frames, no forms, no media, fonts or workers. The only relaxations are `style-src 'unsafe-inline'` (Svelte and the chart library write inline styles) and `img-src data:` (the inline favicon). The server also sends `Referrer-Policy: no-referrer`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, cross-origin isolation headers, a restrictive `Permissions-Policy` and `Cache-Control: no-store`. The session provenance dialog displays citation text from the metric registry.
- There is no telemetry, crash reporting or update check.

## What is stored where

Default location: `~/.opentoiletemetry`, or `OTM_DATA_DIR`. `OTM_DATA_DIR` may start with `~` (your home directory); a relative value is resolved against your home directory, never the current directory. The location is refused if it is inside a git work tree, inside this program's own directory tree, or is the home directory itself (or above it). The check follows symlinks and runs before anything is created. As a second line of defence the repository's `.gitignore` excludes `/data/` and `/.opentoiletemetry/`. Directories are `0700`, files `0600`; writes are atomic (temp file, fsync, rename).

| Path | Contents | Sensitivity |
|---|---|---|
| `raw/blobs/<sha256>.json` | Verbatim API responses, one per version of a session. File names are content hashes; session ids never appear in names. | High: full health data |
| `raw/index.json` | Which versions of which sessions exist; your Throne user id; `syncedAt`, the time of the last full sync | High |
| `derived/derived.json` | Everything the UI, MCP server and OTLP exporter read | High |
| `settings.json` | Time zone, body mass, posture, sleep window, skin, excluded session ids, OTLP endpoint | Medium |
| `settings.exclusions.json` | The last known-good list of excluded session ids, written before `settings.json` on every save | Medium |
| `context/<source>/` | Optional connector config and fetched context data | Medium |
| `probe-report.md` | The last probe report (aggregates only) | Low |
| `sync.lock` | JSON record of the running sync: pid, a random nonce, start time, process identity. Removed on exit; a stale lock is reclaimed through an exclusive guard file | None |
| `settings.lock` | The same kind of JSON record (pid, random nonce, start time, process identity), held while a command writes the settings files. Brief `.settings.lock.<nonce>.tmp` and `.settings.lock.reclaim.*` files can appear while it is taken and are removed again | None |

`derived.json` carries an allowlisted subset of settings only (time zone, body mass, posture, drop height, sleep window, skin). The OTLP endpoint and excluded session ids never reach it, so they never reach the UI, an export or the MCP server. derived.json carries exclusionRevision, a SHA-256 over the sorted excluded ids, so that every publication point can check it was built from the current list; the ids themselves are not in it.

Disk encryption (FileVault or equivalent) is your protection against a lost laptop; this tool does not add its own.

## The token

- Stored in the macOS Keychain (service `opentoiletemetry`, account `throne-pat`), or supplied for one command through `THRONE_TOKEN`, set without typing the value into a command line (`read -rs`, a secret manager or a CI secret), because shells save command lines in their history. Never accepted as an argument, never written to the data directory, never in the repository.
- Sent only to `https://api.thronescience.com`. `THRONE_API_BASE` exists for tests: it accepts only the Throne origin (exactly `https://api.thronescience.com`, with no path) or a loopback host (`127.0.0.1`, `localhost`, `[::1]`) over plain http, and a loopback base is accepted only together with a test token (prefix `thr_pat_test_`). Any base containing a token-shaped value is refused. The base is checked before the token is loaded, and the client checks again, so a real token cannot be sent to another host or a local listener by a stray environment variable. Redirects are refused, so the token is never forwarded.
- Redacted from all CLI output and error messages: first the literal token (and any other registered secret), then anything matching the contract pattern, which is `thr_pat_` followed by any run of characters that are not whitespace or quotes. The replacement is `thr_pat_[REDACTED]`. The MCP server applies the same pattern to results and errors, and scrubs known literals too when it is given them (it never loads the token itself). A failure to load `derived.json` reaches the MCP client as a fixed message with no path or file content.
- Never reaches the browser: the dashboard reads derived data, and the API cannot be called from a browser regardless.
- Tokens reportedly last one year (reported behaviour, not verified against Throne's documentation). Revoke one in the Throne app under Settings > API access.

## Hardening decisions

- **Test base, test token.** A non-Throne API base must be a loopback host over http, and is accepted only with a token that starts with `thr_pat_test_`. Anything else is refused before the Keychain or the network is touched.
- **Data directory rules.** `OTM_DATA_DIR` may start with `~`, and a relative path resolves against your home directory. The result (symlinks resolved) is refused if any ancestor holds a `.git`, if it is inside this program's own directory tree, or if it is your home directory itself or a directory above it. The same checks apply to the default location, so a home directory that is itself a git work tree needs an explicit `OTM_DATA_DIR` outside it.
- **Server error text is never shown.** Failures print a fixed, actionable line (for example, create a new token under Settings > API access). The server's free-form message is never read; at most its machine error code is shown, and only when it uses a restricted safe alphabet, because a message could echo a credential or personal data.
- **Token-bearing responses are rejected.** A successful response that contains the token itself or anything shaped like one (`thr_pat_` followed by non-whitespace, non-quote characters) is discarded as a unit and not stored, so a token cannot be written into the raw store by a misbehaving server or proxy. Responses that are not JSON, too large (32 MiB) or nested too deeply are rejected the same way.
- **Sync only moves forward when it was complete.** `syncedAt` (shown as "Last full sync") advances only when a run finished with nothing left to retry. A well-formed list with zero sessions, while sessions are stored, never marks anything as removed: the run warns, exits 1 and leaves `syncedAt` alone. If the list drops more than half of more than 20 stored sessions they are marked as no longer upstream, with a warning that gives the counts. If a user really did delete everything upstream, local sessions stay current until a later list contains at least one session.
- **Single writer.** `sync.lock` is a JSON record (pid, nonce, start time, process identity) published atomically, so an empty or half-written lock never exists. A lock whose pid is dead, whose pid now belongs to another process, or that records this process's pid from before this process started, is stale and is reclaimed through an exclusive guard file. A lock whose owner is alive is never taken over, however old. `settings.lock`, which every writer of the settings files takes, follows the same rules. Both need a filesystem with hard links: without them `sync`, `exclude` and `settings <key> <value>` refuse to run (exit 1), and the settings files are left unchanged. Reading settings takes no lock.
- **Settings problems are loud.** A `settings.json` that cannot be read, or has invalid fields, falls back to defaults and every command that reads it prints a `warning:` line on stderr (field names only). It is never overwritten.
- **OTLP headers come from the environment.** Collector auth headers are read from the standard `OTEL_EXPORTER_OTLP_METRICS_HEADERS` or `OTEL_EXPORTER_OTLP_HEADERS` variables and are never read from, or written to, `settings.json`. `status` shows header names only. `settings otlpEndpoint` refuses a URL with embedded credentials, a query string or a fragment, so a key cannot be stored in the endpoint either.
- **Probe thresholds.** See [The probe report](#the-probe-report) for the full rules. In short: a share needs a denominator of at least 5 (otherwise it prints `n < 5: not shown (of d)`), and any share, row count or magnitude summary of metric rows needs at least 5 contributing sessions; a categorical value is named only when it occurs in at least 5 sessions and is documented or enum-shaped; tags are never named. Quartiles, ranges and ratio summaries need at least 8 values. The final scrub also removes anything matching the Throne token pattern.
- **Repository guard.** `npm run check:fixtures` scans every file that would be committed (the tree walked with every `.gitignore` honoured; text files of any extension; binary files are skipped and named in its output). It fails on any `thr_pat_` string that is not a `thr_pat_test_` token or a documented placeholder (a `thr_pat_` string counts as a token when the character after the prefix is a letter, digit, `-`, `_` or `+`), any email address outside the example and noreply domains, any absolute home path (macOS, Linux or Windows; except in the guard itself and its test, `scripts/check-fixtures.ts` and `test/scripts/check-fixtures.test.ts`, which must contain the patterns) or path into the real data directory's contents, any `userId` or `user_id` other than `demo-user` in any JSON file, and, in JSON under `fixtures/`, any session id that does not have the generator's shape. The session-id check is shape-only, because a real id has the same shape; the demo fixtures count as synthetic because `test/scripts/generated-fresh.test.ts` pins them byte for byte to their generator. A test also fails when the committed demo fixtures, `docs/METRICS.md` or the UI sample differ from what their generators produce.
- **The public demo is generated, not copied.** `npm run build:demo` writes the published data from the fixed-seed generators and validates it (demo flag, synthetic user and session ids, a ContextBundle from the synthetic sources only). It refuses, with a non-zero exit, when the committed demo fixtures fail the same checks, so a personal file placed in `fixtures/demo` is never published.

## What each optional feature sends, and where

| Feature | Enabled by | Leaves the machine | Goes to |
|---|---|---|---|
| OTLP export | `settings otlpEndpoint <url>`, then `otlp` | Derived metric values as gauges named `otm.<metric id>` (for example `otm.urine.volume`) with their timestamps. Point attributes: `otm.provenance` (measured, derived or modeled), `otm.session.type` (a documented type, else `other`), `otm.void.index` and `otm.stool.bristol` (class 1 to 7, on stool metrics and on `otm.stool.day.bristol.session_count`, the per-day count of stool sessions of each type; the Bristol type itself is not exported as a gauge). A modeled value's band is not an attribute; it is exported as two companion gauges, `otm.<metric id>.lo` and `otm.<metric id>.hi`, with the same attributes and timestamp. Resource attributes: `service.name`, `service.version` and `otm.demo`; no host, process, user or session identifier. Modeled metrics only with `--include-modeled`, and only with a band. A null value (unknown duration, withheld day total) is never exported, so there is never a 0 in its place. No session ids, user ids, tags or free text. Lifetime totals are not exported. | The endpoint you set. Loopback by default; a remote host needs `--allow-remote` and https |
| MCP server | Your MCP client launching `opentoiletemetry mcp` | Nothing by itself. It answers from `derived.json` over stdio. **Whatever the MCP client is, it sees the answers**, so if the client is a hosted model, that provider sees what it asks for. Use a local client if that matters. | Your MCP client |
| Open-Meteo connector | `context openmeteo` with a config | Latitude and longitude rounded to 2 decimals (about 1 km), a date range, the list of weather variables and your time zone name (the dataset time zone unless the connector config sets `timezone`) | `archive-api.open-meteo.com`, `api.open-meteo.com` |
| WHOOP connector | `context whoop` with credentials in the environment | Your WHOOP OAuth credentials and refresh requests, to WHOOP only (credentials are read from environment variables only and scrubbed from output; a `WHOOP_*` value that holds a Throne API token is refused before any request); no toilet data is sent | `api.prod.whoop.com` |
| Apple Health connector | `context applehealth <path>` | Nothing. Reads an export file you point at and stores daily aggregates | None |

Connectors are the only code allowed to contact hosts other than the Throne API. Each has a fixed host allowlist.

Replay export (GIF, MP4, WebM, PNG) is produced in the browser and handed to you as a local download. Nothing is uploaded; a file leaves the machine only if you share it. Every exported frame carries the disclaimer, and demo frames carry the DEMO watermark.

## The probe report

`probe` summarises how your account's data is shaped so the open questions about the API can be answered without sharing your data. The rules below are the ones `src/probe` applies; the report prints the same rules in its opening lines.

- **Shares.** A share needs a denominator of at least 5 (otherwise it prints `n < 5: not shown (of d)`). Any share, row count or magnitude summary of metric rows also needs at least 5 contributing sessions.
- **Names.** Tags are never named. A categorical value (session type, status, class value) is named only when it occurs in at least 5 sessions and is documented or enum-shaped; everything else is folded into a count of other values. An undocumented key or series name is printed only when it occurs in at least 5 sessions and looks like a schema identifier; otherwise it is only counted.
- **Class vocabularies.** For a stool class series (size, buoyancy and the like) the report lists the values that may be named, without counts or shares, and only when at least 2 values may be named: a count per value would be your own profile, and naming the only value would give every visit's value.
- **Summaries.** Quartiles, ranges and ratio summaries need at least 8 values; with fewer, only the count is printed.
- **Calendar coverage.** Shown as a month range (`YYYY-MM` to `YYYY-MM`, UTC, from each session's start time) and a coarse band of the days with a session as a share of the days in those months (under 25%, 25% to under 50%, 50% to under 75%, 75% or more), plus the number of runs of 3 or more empty days. The exact day count and the first and last dates are never printed, and the section is withheld below 8 sessions with a readable start time.
- **Timestamps without a zone.** A timestamp with no `Z` and no offset is unusable under the data contract. The report counts such timestamps and excludes them from every placement and ordering statistic.

It never contains a measurement value, a score, an id, a name, insight text, a user-entered value, a token, or an exact date or time. Two layers enforce that: names are printed only when they look like plain identifiers (and, for undocumented ones, occur in at least 5 sessions), and a final scrub removes any known id, insight sentence, timestamp or token-shaped string that slipped through (the footer says how often it fired; normally never). It still describes your own usage pattern (the month range, the calendar-coverage band and the ratio quartiles above), and posted under your name it would be tied to you. It is for your own reading: do not paste a report from a real account into a public issue or pull request. To report an API-shape problem, name the fields and their types only, or reproduce it on the synthetic demo dataset.

## Delete everything

```sh
rm -rf ~/.opentoiletemetry          # or the directory in OTM_DATA_DIR
security delete-generic-password -s opentoiletemetry -a throne-pat   # remove the Keychain item
```

Then revoke the token in the Throne app (Settings > API access) so a copy elsewhere is useless. If you exported to an OTLP backend, delete the data there too; this tool cannot reach into it. Deleting the data directory does not delete your data held by Throne Science; see their privacy policy for that.

## Household caveat

With automatic activation, sessions can belong to other people in your home or to guests, and they will appear under your account. Their data is not yours to analyse or publish.

```sh
node bin/opentoiletemetry.js exclude <sessionId>
node bin/opentoiletemetry.js derive
```

An excluded session stays in the raw store (it is append-only) and is dropped from the derived data the next time derive runs. derived.json records a SHA-256 revision of the exclusion list it was built from (never the ids). Until derive runs again, or if it fails, otlp refuses to send, every MCP tool call is refused, and serve refuses to start and answers 409 for /data/derived.json, including a serve that is already running. A dashboard tab opened before the exclusion keeps what it loaded until you reload it, so reload before exporting; the dashboard also asks the server again before every image or video export and refuses the export when the answer is not 200. Never share screenshots or exports that include someone else's sessions.
