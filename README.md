# dashboard

A personal developer dashboard for tracking projects, servers, and tools — with live status indicators and remote SSH actions (restart / reboot).

## Features

- Card grid with live online/offline status per item
- Category and filter views (Projects, Servers, Tools)
- Remote actions via SSH: `reboot` for servers, `restart` for Docker Compose services
- Add, edit, and delete items through the UI — changes write back to `items.yml`
- HTTP Basic Auth on all routes
- Two-factor authentication via email code for access from outside the intranet, with trusted devices
- Dark mode, PWA support, connection loss detection
- Action audit log

## Quick start

```bash
cp .env.example .env
# edit .env: set DASHBOARD_USER and DASHBOARD_PASSWORD,
#            plus INTRANET_CIDR, TWO_FA_EMAIL and SMTP_* for two-factor authentication
cp config/items.yml.sample config/items.yml
# edit config/items.yml to add your items
docker compose up -d
```

Frontend is available on port 80 (configurable via `FRONTEND_PORT` in `.env`).

## Configuration

All items are defined in `config/items.yml`. This file is not committed to version control — copy `config/items.yml.sample` to get started. Changes made through the UI are written back to this file automatically.

### Example `items.yml`

```yaml
items:
  # Plain item — no remote actions
  - id: portainer
    name: Portainer
    category: tool
    description: Docker container management UI
    url: https://portainer.example.com

  # Server — enables "Reboot" action via SSH
  - id: rpi-home
    name: Home Pi
    category: server
    description: Raspberry Pi 4
    url: https://rpi-home.local
    management:
      type: ssh-server
      host: rpi-home.local
      port: 22
      user: pi
      ssh_key: /app/config/secrets/rpi_home_key

  # Docker Compose service — enables "Restart" action via SSH
  - id: my-api
    name: My API
    category: project
    description: REST API on the Home Pi
    url: https://api.rpi-home.local
    health_check: https://api.rpi-home.local/health
    security_sources: [my-api, api.rpi-home.local]   # optional — open security alerts of these
                                                     # seclog sources (app or domain) warn on the item
    management:
      type: ssh-compose
      server_id: rpi-home        # resolves SSH credentials from this server item
      compose_dir: /home/pi/apps/my-api
      compose_service: api       # optional — omit to restart all services
```

### Management types

| Type          | Action  | SSH command                        |
|---------------|---------|------------------------------------|
| `ssh-server`  | Reboot  | `sudo reboot`                      |
| `ssh-compose` | Restart | `docker compose restart [service]` |

Items without a `management` block show no action buttons.

### SSH keys

Place SSH private keys in `config/secrets/` on the host (permissions: `chmod 600`). They are mounted into the backend container read-only. Reference them by filename in the UI — the full path `/app/config/secrets/<filename>` is assembled automatically.

```
config/
├── items.yml
└── secrets/
    ├── rpi_home_key
    └── rpi_office_key
```

`config/secrets/` and `.env` are excluded from version control.

For server reboot to work, the SSH user needs passwordless sudo for reboot:

```
# /etc/sudoers.d/dashboard on the target host
pi ALL=(ALL) NOPASSWD: /sbin/reboot
```

### Two-factor authentication

Access from outside the intranet requires a second factor in addition to the Basic Auth login:

1. After a successful login, the dashboard asks for a verification code.
2. A 6-digit code is sent to `TWO_FA_EMAIL` via SMTP. It is valid for 10 minutes.
3. Once the code is entered, the device is trusted for `TWO_FA_VALIDITY_DAYS` days (HttpOnly cookie)
   and no further codes are needed on it until then.

Requests from `INTRANET_CIDR` and from localhost skip the second factor. If `INTRANET_CIDR` is
empty, 2FA is required for all other addresses. Trusted devices are stored in
`config/2fa-tokens.json`; delete this file to revoke all of them.

Settings in `.env`:

| Variable               | Description                                                     |
|------------------------|-----------------------------------------------------------------|
| `INTRANET_CIDR`        | Range(s) that bypass 2FA, comma separated, IPv4/IPv6 (static), e.g. `192.168.1.0/24,fd00::/8` |
| `TRUSTED_PROXY_CIDR`   | Reverse proxy allowed to pass on the client IP (see below)      |
| `TWO_FA_EMAIL`         | Recipient of the verification codes                             |
| `TWO_FA_VALIDITY_DAYS` | How long a verified device stays trusted (default: 30)          |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM` | Mail server used to send the codes |

### Running under a subpath / behind a reverse proxy

The frontend uses only relative URLs, so it works at the domain root or under any path prefix
(e.g. `https://subdomain.domain.de/folder/`) without rebuilding. The proxy may either strip the
prefix or pass it through — the bundled nginx handles both. Example (nginx):

```nginx
location = /folder { return 301 /folder/; }
location /folder/ {
    proxy_pass http://dashboard-host:80/;   # trailing slash strips /folder
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
}
```

If the proxy doesn't redirect `/folder` to `/folder/`, the page adds the trailing slash itself.

**Client IP behind a proxy:** set `TRUSTED_PROXY_CIDR` in `.env` to the address the proxy connects
from (as the frontend container sees it — check the first field in `docker compose logs frontend`).
Only that address may pass on the client IP and scheme. Without it, every request through the proxy
appears to come from the proxy: all internet clients share one rate-limit bucket, `INTRANET_CIDR`
is matched against the proxy's address, and the 2FA cookie is set without the `Secure` flag. Never
put the proxy's address into `INTRANET_CIDR`, or 2FA is skipped for everyone coming through it.

### Security logging (seclog)

The `seclog` container collects security-relevant logs, stores them as events in its own SQLite database
and raises alerts by rules (concept and roadmap: `concepts/security-logging/`). Menu **Security**:
overview (KPIs, timeline, open alerts, top IPs), alerts (detail report, acknowledge/resolve), events
(filters incl. `intern` / `extern` / `router` in the ip field, paging; ips coloured: external blue,
router dark green, internal grey), sources (inputs, rules, fail2ban jails), settings (mail alerting). A badge in the header
shows open alerts and "Mail failing" when alert mails cannot be sent.
Deep links: `#security`, `#security/alerts`, `#security/alert/<id>`, `#security/events`, `#security/ip/<ip>`,
`#security/settings`.

| Source | File (in the container) | Normalizer |
|--------|-------------------------|------------|
| Proxy JSON access log | `/logs/proxy/access.json` | `nginx-json` – every request counts into hourly stats, only suspicious ones become events; the hourly life signal (`/.well-known/seclog-heartbeat`, 204) only keeps the source alive |
| Host journal export (sshd, sudo, FW-WATCH, heartbeat) | `/logs/seclog/host/host-journal.jsonl` | `journal` |
| fail2ban status | `/logs/seclog/host/f2b-status.json` | bans/unbans derived by comparison |
| Own apps | `/logs/seclog/apps/<app>/*.jsonl` | `secevent` – the app name comes from the directory |
| Dashboard itself (failed logins, 2FA, rate limit) | `/logs/seclog/apps/dashboard/dashboard.jsonl` (written by the backend via `backend/src/seclog.js`) | `secevent` |
| Home Nextcloud (optional) | `/logs/nextcloud/{nextcloud,audit}.log` | `nextcloud` |
| Remote Nextcloud on webhosting (optional, pulled by the `logpull` container, see `logpull/README.md`) | `/logs/remote/<app>/*.log` | `nextcloud` – app from the directory |

Rules: `config/seclog/security-rules.yml` (reloaded on change; an invalid file is rejected and shown under
Sources), inputs: `config/seclog/inputs.yml`. Database and daily backups (7): `config/seclog-state/`.
Query strings are never stored, Nextcloud share tokens and WebDAV file paths are redacted, sudo keeps only
the program name.

| Variable                | Purpose                                                                 |
|-------------------------|-------------------------------------------------------------------------|
| `SECLOG_API_TOKEN`      | Shared secret backend ↔ seclog, required (`openssl rand -hex 32`)        |
| `SECLOG_PROXY_LOGS`     | Directory with the proxy's `access.json` (prod: `/projects/prod/proxy/log`) |
| `SECLOG_DIR`            | `/var/log/seclog` with `host/` and `apps/` (replaces `SECLOG_HOST_LOGS` of phase 1) |
| `SECLOG_NEXTCLOUD_LOGS` | Home Nextcloud log directory (optional)                                 |
| `LOGPULL_URL`, `LOGPULL_TOKEN` | Remote Nextcloud: url of `seclog-tail.php` and its token (empty = logpull idle) |
| `SECLOG_WAN_HOST`       | DynDNS name(s) of the own connection: its A/AAAA address counts as router (hairpin), the IPv6 prefix around the AAAA as LAN |
| `SECLOG_WAN_PREFIX6`    | Length of that own IPv6 prefix (default `64`; `56` = whole delegated prefix) |
| `SECLOG_LAN_CIDRS`      | Ranges counted as LAN, IPv4 and IPv6 (default: the private IPv4 ranges; ULA/link-local always count) |
| `SECLOG_GID`            | Group that may read the log directories (default 1500 = `seclog`)       |
| `SECLOG_ROUTER_IPS`     | Router address(es), IPv4/IPv6, shown dark green like the own WAN ip (default `192.168.178.1`) |

**Mail alerting** uses the same SMTP account as the 2FA mails. A mail is only a pointer: severity, rule,
summary, count, period and a link to the alert – never ips, user names or paths (those are only in the
dashboard, behind login and 2FA). `high` and above are mailed at once, `medium` goes into the daily digest
(07:30, also "alles ruhig" without alerts), `low`/`info` stay in the dashboard. Quiet hours, cooldown, an
hourly limit with one summary mail, per-rule overrides and a test mail are in **Security → Settings**; the
recipient can only be changed in `.env`. Failed mails are retried after 5, 15 and 60 minutes.

| Variable                       | Default          | Purpose                                              |
|--------------------------------|------------------|------------------------------------------------------|
| `SEC_ALERT_EMAIL`              | `TWO_FA_EMAIL`   | Recipient(s), comma separated (not changeable in the UI) |
| `SEC_DASHBOARD_URL`            | `https://ctrl.jean-claude.de` | Base url of the links in the mails      |
| `SEC_ALERT_MIN_SEVERITY`       | `medium`         | Below: no mail                                       |
| `SEC_ALERT_IMMEDIATE_SEVERITY` | `high`           | From here: mail at once, below: digest               |
| `SEC_DIGEST_ENABLED`           | `true`           | Daily digest on/off (also switchable in the UI)      |
| `SEC_DIGEST_TIME`              | `07:30`          | Daily digest (local time), empty = none              |
| `SEC_DIGEST_EMPTY`             | `true`           | Digest also without alerts                           |
| `SEC_QUIET_HOURS`              | –                | e.g. `22:00-07:00`, only `critical` at once           |
| `SEC_ALERT_COOLDOWN_MIN`       | `60`             | Same rule + group at most once per cooldown          |
| `SEC_ALERT_MAX_PER_HOUR`       | `10`             | Storm protection                                     |

**Security warnings on items:** an item can name seclog sources (`security_sources`, in the item form
under "Security log sources", with suggestions): app names like `nextcloud-home`, `host`, `sshd`, `sudo`,
`firewall` or domains like `todo.example.com`. Open alerts whose events come from such a source are shown
as a warning on the item, like storage warnings; the warning links to the alert. Only alerts from
`SECLOG_ITEM_MIN_SEVERITY` (default `medium`) on – `scan-burst` (`low`) would otherwise warn on every
domain. Use domains rather than `proxy`, which would match every proxy alert.

Without the directory variables, `config/seclog-dev/*` is used (local testing, gitignored). The host side
(proxy JSON log, fail2ban, journal export, FW-WATCH, status timer) is set up by `host/debian/install.sh` in
the proxy repo. `seclog` has no published port, mounts the logs read-only and does not see
`config/secrets`; the backend forwards an allowlist of endpoints and does not see `security.db`.

## Architecture

```
┌───────────────────────────────────────────────────────-──┐
│                   Docker Compose Stack                   │
│                                                          │
│  ┌──────────────┐  REST +   ┌────────────────────-────┐  │
│  │   Frontend   │◄─Basic───►│      Backend API        │  │
│  │ (React/Vite) │   Auth    │    (Node/Express)       │  │
│  └──────────────┘           └──────────┬──────────────┘  │
│                                        │                 │
│                             reads/writes config/items.yml│
│                             runs HTTP health checks      │
│                             executes SSH commands ───────┼──► servers
│                                        │                 │
│                              ┌─────────▼──────────┐      │
│                              │  config/items.yml  │      │
│                              │  config/secrets/   │      │
│                              └────────────────────┘      │
└────────────────────────────────────────────────────-─────┘
```

- **Frontend** — React + Vite + Tailwind CSS, served by Nginx
- **Backend** — Node.js + Express; reads and writes `items.yml` directly (no database)
- **Health checks** — HTTP polling on a configurable interval (default: 60 s); results cached in memory
- **SSH actions** — fresh connection per action via the `ssh2` library, closed immediately after
- **seclog** — Node.js 22 + Express + `node:sqlite`; tails security logs read-only, rules, alerts, internal API on port 3002 (only inside `dashboard_net`)

## Development

```bash
# Backend (in backend/)
npm run dev        # run with --watch
npm test           # run all tests

# Frontend (in frontend/)
npm run dev        # Vite dev server
npm test           # run all tests (vitest)

# seclog (in seclog/)
npm test           # run all tests (jest)
```

Source code is copied into the images at build time, so `docker compose restart` does not pick up
code changes — rebuild instead:

```bash
docker compose up -d --build backend    # after backend changes
docker compose up -d --build frontend   # after frontend changes
docker compose up -d --build seclog     # after seclog changes
```

## API

All endpoints require `Authorization: Basic <token>`.

| Method   | Path                            | Description                |
|----------|---------------------------------|----------------------------|
| `GET`    | `/api/auth/check`               | Validate credentials       |
| `POST`   | `/api/auth/2fa/send`            | Email a 2FA code           |
| `POST`   | `/api/auth/2fa/verify`          | Verify code, trust device  |
| `GET`    | `/api/items`                    | List all items with status |
| `POST`   | `/api/items`                    | Create item                |
| `PUT`    | `/api/items/:id`                | Update item                |
| `DELETE` | `/api/items/:id`                | Delete item                |
| `GET`    | `/api/items/:id/status`         | Poll single item status    |
| `POST`   | `/api/items/:id/action/:action` | Trigger SSH action         |
| `GET`    | `/api/security/stats`           | KPIs (`range=1h/24h/7d/30d`)  |
| `GET`    | `/api/security/timeline`        | Events per hour/day and severity |
| `GET`    | `/api/security/events`          | Events (filters, `cursor` paging) |
| `GET`    | `/api/security/alerts`          | Alerts (`status=open/acked/resolved/all`) |
| `GET`    | `/api/security/alerts/:id`      | Alert detail report        |
| `POST`   | `/api/security/alerts/:id/ack`  | Acknowledge (`{note}`)     |
| `POST`   | `/api/security/alerts/:id/resolve` | Resolve (`{note}`)      |
| `GET`    | `/api/security/ip/:ip`          | Everything about one IP    |
| `GET`    | `/api/security/sources`         | Inputs, rules, fail2ban state |
| `GET`    | `/api/security/f2b`             | fail2ban jail status       |
| `GET`    | `/api/security/settings`        | Mail alerting settings, mail status |
| `PUT`    | `/api/security/settings`        | Change thresholds / rule overrides (not the recipient) |
| `POST`   | `/api/security/test-alert`      | Create a test alert and mail it at once (`{severity}`) |

## Security notes

- Run behind a reverse proxy with TLS — HTTP Basic Auth is only safe over HTTPS.
- Credentials are stored in `sessionStorage` (cleared on tab close, never in `localStorage`).
- SSH key paths are restricted to `/app/config/secrets/` — arbitrary paths are rejected by the backend.
- Only `reboot` and `docker compose restart` are permitted as SSH actions; all other action names are rejected.
- Outside the intranet, a valid 2FA device cookie is required for all API requests (see [Two-factor authentication](#two-factor-authentication)).
- The backend refuses to start if `DASHBOARD_USER` or `DASHBOARD_PASSWORD` are not set.