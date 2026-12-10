# logpull – remote Nextcloud logs for seclog

For a Nextcloud on webhosting (e.g. Strato) without root, daemons or SSH keys: a small PHP
endpoint on the webspace hands out new log lines, the `logpull` container at home fetches them
over HTTPS every minute and appends them to `config/seclog-remote/<app>/`. seclog tails these
files with the normal `nextcloud` normalizer (`config/seclog/inputs.yml`, `/logs/remote/*/*.log`).

```
Strato: nextcloud.log / audit.log ──► seclog-tail.php ◄── HTTPS pull (token) ── logpull ──► config/seclog-remote/<app>/*.log ──► seclog
```

- Pull, not push: no inbound port at home, nothing running permanently on the webhosting.
- The token can read exactly the two configured files – far less than a Nextcloud admin app password.
- At-least-once: offsets in `config/logpull-state/<app>.json`; after an outage it catches up as long
  as the remote log was rotated at most once meanwhile (otherwise a `gap` warning in the logs).
- `heartbeat.log` gets a line every 5 minutes after successful pulls, so `source-silent`
  (`max_silence: 30m`) notices a dead pipeline even when Nextcloud is quiet.

## Setup

1. **Token**: `openssl rand -hex 32` → `LOGPULL_TOKEN` in `.env`. Hash for the PHP script:
   `printf '%s' '<token>' | sha256sum`
2. **Find the log paths** in the Nextcloud `config/config.php`: `logfile` (default
   `<datadirectory>/nextcloud.log`) and `logfile_audit` (default `<datadirectory>/audit.log`,
   only with the *Auditing / Logging* app `admin_audit` enabled). Strato shows the absolute path of the
   webspace e.g. in phpinfo (`DOCUMENT_ROOT`).
3. **Deploy** `php/seclog-tail.php` to the webspace, **outside** the Nextcloud directory (an update
   of Nextcloud must not remove it, and Nextcloud's integrity check must not complain), e.g.
   `https://example.com/ops/seclog-tail-<random>.php`. Fill in the CONFIG block: `TOKEN_SHA256`,
   `FILES` (empty string for `audit` if not used), optionally `ALLOWED_IPS` with the home WAN ip.
4. **Test** from home:
   `curl -s -H "X-Seclog-Token: <token>" 'https://…/seclog-tail.php?file=nextcloud&offset=-1&id='`
   → `{"id":"…","offset":…,"data":"",…}`. Wrong token → 401, wrong path → 404 `file not found`.
5. `.env`: `LOGPULL_URL=https://…/seclog-tail.php`, optionally `LOGPULL_APP` (default
   `nextcloud-strato`, must match `source-silent` in `security-rules.yml` and the items'
   `security_sources`) and `LOGPULL_START_AT=end` to skip the existing remote log.
6. `docker compose up -d --build logpull` (and `seclog` once, for the new input + mount).
   Check: `docker compose logs logpull`, Security → Sources shows `nextcloud-strato`.

## Notes

- **Client ip**: verify once that a failed login appears with your real ip. If Nextcloud logs a proxy
  address instead, set `trusted_proxies` / `forwarded_for_headers` in its `config.php`.
- **Log level**: failed logins are logged at level 2 (warning) – `loglevel` must be ≤ 2.
- **Rotation**: Nextcloud rotates at `log_rotate_size` (default 100 MB) to `.1`; the script finishes the
  old file first. logpull rotates its own output at `LOGPULL_MAX_MB` (default 20).
- **Not configured** (`LOGPULL_URL` empty): the container stays idle and healthy.
- PHP ≥ 7.1. The token is sent as `X-Seclog-Token` because CGI setups often drop `Authorization`.

## Tests

```bash
npm test                                   # puller unit tests; PHP tests only if `php` is installed
LOGPULL_PHP=/path/to/php npm test          # include seclog-tail.php against PHP's built-in server
```
