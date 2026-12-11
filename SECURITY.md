# Security policy

This policy covers the OpenToiletemetry repository at <https://github.com/jkowall/OpenToiletemetry>.

## Reporting a vulnerability

Report privately. Do not open a public issue or pull request for a security problem.

Use GitHub private vulnerability reporting: open <https://github.com/jkowall/OpenToiletemetry/security/advisories/new> (or the repository's Security tab, "Report a vulnerability"). That is the only reporting channel; there is no security email address. Include the version or commit, what you did, what you expected and what happened. Do not include a real API token or real health data in the report; a synthetic reproduction is always enough.

You can expect an acknowledgement within a few days. This is a volunteer project, so fixes are best effort, but anything touching the token or health data is treated as the highest priority.

## Scope

In scope:

- Any path by which the API token could be logged, written to disk, put in a URL, stored in the browser or sent to a host other than `https://api.thronescience.com` (or a loopback host in tests).
- The local store, file modes, atomic writes and the single-writer lock.
- The `serve` command (loopback binding, the per-run key on the data routes, path traversal, the Content-Security-Policy and other response headers).
- The OTLP exporter's remote-host guard, the MCP server's read-only guarantee and the context connectors' host allowlists.
- The probe report's redaction (anything that lets a measurement, id or exact timestamp through).
- Supply chain: the dependency set and lockfile.

Out of scope: vulnerabilities in the Throne service or app themselves (report those to Throne Science), issues requiring an attacker who already has your user account on your machine, and the accuracy of modeled values (that is a correctness bug, not a security one). Other accounts on the same machine are in scope: the file modes and the `serve` key exist for them.

## Token handling guarantees

- The token is read from the macOS Keychain (service `opentoiletemetry`, account `throne-pat`) or, for headless use, from the `THRONE_TOKEN` environment variable. It is never accepted as a command-line argument, so it never appears in process argument lists. The Keychain path keeps it out of shell history; if you use `THRONE_TOKEN`, set it without typing the value into a command (for example `read -rs THRONE_TOKEN && export THRONE_TOKEN`, then `unset THRONE_TOKEN` afterwards, or a secret manager or CI secret).
- It is never written to the data directory, settings, logs, the probe report, derived data or any fixture.
- It is sent only to `https://api.thronescience.com`. The API base can be overridden (`THRONE_API_BASE`) only for tests: it must be a loopback host over plain http, and only a token with the `thr_pat_test_` prefix may be sent there. For the Throne API the base must be exactly `https://api.thronescience.com`, with no path; any base containing a token-shaped value is refused, without echoing it. The base is checked before the token is loaded and again when the client is created, so a real token never reaches another host or a local listener. Redirects are refused.
- The literal token is scrubbed first, then anything matching the contract pattern (`thr_pat_` followed by any run of non-whitespace, non-quote characters, replaced by `thr_pat_[REDACTED]`), from every line the CLI prints and from the probe report. MCP results and errors always have the `thr_pat_` pattern scrubbed, and the `mcp` command passes the THRONE_TOKEN value from its environment, when set, as a literal to scrub (`McpOptions.secrets`); the MCP server never loads the token from the Keychain. A failure to load or read `derived.json` is returned to the MCP client as a fixed message with no path or file content; the detail goes only to the server's stderr. A dataset built before the current exclusion list is refused with a fixed message that says to run derive again.
- The browser loads the dashboard from `dist/web` through `serve`. It reads the derived dataset and optional context bundle from the same origin. Only the sync client needs the Throne token.
- Fake tokens in tests use the prefix `thr_pat_test_`, except negative-control tokens that test refusal or redaction, which are built at run time and never committed as literals.

If you suspect a token leaked, revoke it in the Throne app (Settings > API access) and create a new one. Tokens reportedly expire after one year.

## Other guarantees

- The data directory may not live inside a git work tree, inside this program's own directory tree, or be the home directory itself or above it (symlinks resolved first). `OTM_DATA_DIR` may start with `~`; a relative path resolves against the home directory. The context connectors refuse to write when `context/` or `context/<source>/` inside the data directory is a symbolic link or not a directory, and check again right before the file is renamed into place.
- Server free-form error text is never shown (at most a machine error code in a restricted alphabet), and a successful response that contains the token or any token-shaped string is rejected as a unit and not stored.
- `sync.lock` is a JSON record (pid, nonce, start time, process identity) published atomically with `link(2)`; a stale lock is reclaimed only through an exclusive guard file, so two contenders cannot both take over. `settings.lock`, taken by every writer of the settings files, uses the same protocol: owner record published with `link(2)`; a lock whose owner is alive is never taken over, however old; a stale lock is reclaimed only through an exclusive guard file. Both locks need a filesystem with hard links: without them `sync` refuses to run, and so do `exclude` and `settings <key> <value>`, which take `settings.lock` (exit 1, with a message saying the data directory cannot create hard links; the settings files are left unchanged). Reading settings (`settings` with no arguments) takes no lock.
- "Last full sync" (`syncedAt`) advances only when a run completed with nothing left to retry. An empty list from the API never marks a non-empty store as removed (exit 1).
- The dashboard server sends a Content-Security-Policy with `default-src 'none'`, scripts, connections and images from `'self'` (plus `data:` images and inline styles), no frames, forms, media, fonts or workers, and `no-referrer`, `nosniff`, `X-Frame-Options: DENY` and `Cache-Control: no-store`.
- OTLP headers (collector auth) come only from environment variables and are never stored. `settings otlpEndpoint` refuses a URL with embedded credentials, a query string or a fragment, so a key cannot be stored in the endpoint either.
- Data directories are created `0700` and files `0600`. The dashboard server binds to `127.0.0.1` only. Because loopback is shared by every account and process on the machine, `serve` (with your own data) protects the data routes with a random key created for each run. It prints the address as `http://127.0.0.1:<port>/#k=<key>`; the fragment is never sent to any server. The page moves the key into this tab's `sessionStorage` (per origin, so per port), removes it from the address bar, and sends it in an `X-OTM-Key` header on its own `/data/...` requests, which the server compares in constant time; without it they get 401. There is no cookie, because a cookie for `127.0.0.1` is sent to every port on that host. Only `Host: 127.0.0.1:<port>` is served (`localhost` gets 403), and `/data/...` refuses a request whose `Sec-Fetch-Site` or `Origin` says it comes from another origin. The printed address may stay in browser history, but the key stops working when that `serve` run ends. `serve --demo` serves the synthetic demo regenerated in memory from the fixed-seed generators and needs no key; open access is refused for any payload that fails the synthetic checks.
- No telemetry. No network calls except those named in [docs/PRIVACY.md](docs/PRIVACY.md).
- Only synthetic data is committed to this repository. `npm run check:fixtures` scans every file that would be committed for tokens, email addresses, home paths, non-demo user ids in any JSON file and session ids that do not have the generator's shape under `fixtures/` (a shape check; the demo fixtures are pinned to their generator by a freshness test), and the public demo is generated from fixed-seed generators rather than copied from disk.
- CI pins every action by commit SHA and verifies the gitleaks binary against a SHA-256 digest written in the workflow file.
