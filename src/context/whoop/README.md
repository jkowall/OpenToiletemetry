# WHOOP context connector

Optional, off by default. Pulls recovery, sleep, cycle (daily strain) and workout data from the WHOOP developer API (v2) so it can be compared with toilet metrics. Exploratory context only; it is not a measurement of anything the Throne API reports.

- Host contacted: `api.prod.whoop.com` only (requests use `redirect: 'error'`).
- Output: `<dataDir>/context/whoop/data.json` (mode 0600, rewritten atomically each run).
- Credentials: environment variables only. Nothing credential-related is written to disk or logs, and values are redacted in errors.

## Configuration

Create `<dataDir>/context/whoop/config.json`:

```json
{ "startDate": "2026-01-01" }
```

`startDate` must be a real calendar date (UTC) before the current time.

## Getting tokens

This connector does not run an interactive OAuth flow. Obtain tokens yourself once:

1. Sign in at https://developer-dashboard.whoop.com and create a Team if prompted, then create an App.
2. Add a redirect URI you control, for example `http://localhost:3000/callback`.
3. Enable scopes: `read:recovery`, `read:cycles`, `read:sleep`, `read:workout`, and `offline` (needed to receive a refresh token).
4. Note the Client ID and Client Secret.
5. Open the authorization URL in your browser (state must be 8 or more characters):

   ```
   https://api.prod.whoop.com/oauth/oauth2/auth?response_type=code&client_id=CLIENT_ID&redirect_uri=REDIRECT_URI&scope=read:recovery%20read:cycles%20read:sleep%20read:workout%20offline&state=abcd1234
   ```

6. Approve access. The browser lands on your redirect URI with `?code=...`. Copy the code.
7. Exchange it for tokens:

   ```
   curl -X POST https://api.prod.whoop.com/oauth/oauth2/token \
     -d grant_type=authorization_code -d code=CODE \
     -d client_id=CLIENT_ID -d client_secret=CLIENT_SECRET \
     -d redirect_uri=REDIRECT_URI
   ```

8. Export the values:

   ```
   export WHOOP_ACCESS_TOKEN=...        # required
   export WHOOP_REFRESH_TOKEN=...       # optional, enables refresh on 401
   export WHOOP_CLIENT_ID=...           # optional, needed with the refresh token
   export WHOOP_CLIENT_SECRET=...       # optional, needed with the refresh token
   ```

Access tokens are short lived (about an hour). On a 401 the connector refreshes once per run if all three optional variables are set. WHOOP rotates refresh tokens, and this connector never stores credentials, so a refresh token is effectively single use: after a refresh the run reports a warning and you must obtain new tokens for the next run. Run this connector with fresh tokens each time.

## Output metrics

| Metric | Unit | Source field |
|---|---|---|
| `whoop.recovery.score` | `%` | recovery `recovery_score` |
| `whoop.hrv.rmssd` | `ms` | recovery `hrv_rmssd_milli` |
| `whoop.resting_heart_rate` | `{beats}/min` | recovery `resting_heart_rate` |
| `whoop.sleep.duration` | `h` | sleep light + slow wave + REM stage time; if those are missing, in-bed minus awake and no-data time (naps skipped) |
| `whoop.sleep.performance` | `%` | `sleep_performance_percentage` |
| `whoop.strain.day` | `1` | cycle `strain` |
| `whoop.workout.strain` | `1` | workout `strain` |

Only records with `score_state` SCORED are used. Recovery points are timestamped at the record's `created_at`. The current, unfinished cycle has no `tEnd`.

## Rate limits

Requests are sequential and each one times out after 60 s. On HTTP 429 the connector waits for `Retry-After` (seconds or HTTP date, capped at 120 s) and retries up to 5 times.
