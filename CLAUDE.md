# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Running the app

The app runs via Docker Compose. Copy `.env.example` to `.env` and fill in credentials before starting.

```bash
docker compose up -d                    # start everything
docker compose up -d --build backend    # rebuild/restart backend after backend changes
docker compose up -d --build frontend   # rebuild/restart frontend after frontend changes
```

Source code is copied into the images at build time (not volume-mounted), so `docker compose restart` does not pick up code changes — always rebuild with `--build`. Only `config/` is mounted at runtime.

Frontend is served on port 80. Backend runs on port 3001 (internal only).

## Backend commands (in `backend/`)

```bash
npm run dev        # run with --watch (auto-restart on file change)
npm test           # run all tests
npm test -- --testPathPattern=configWriter  # run a single test file
npm run test:watch # watch mode
```

## seclog commands (in `seclog/`)

```bash
npm test           # run all tests (jest)
docker compose up -d --build seclog   # rebuild/restart after seclog changes
```

## logpull commands (in `logpull/`)

```bash
npm test           # run all tests (jest; PHP endpoint tests need `php` or LOGPULL_PHP)
docker compose up -d --build logpull   # rebuild/restart after logpull changes
```

## Frontend commands (in `frontend/`)

```bash
npm run dev        # Vite dev server
npm test           # run all tests (vitest)
npm run test:watch # watch mode
```

## Architecture

### Config-driven

All items are defined in `config/items.yml`, which is volume-mounted into the backend container. The backend reads and writes this file directly — there is no database. SSH private keys are stored as files in `config/secrets/` (gitignored).

### Backend (`backend/src/`)

- **`config.js`** — reads and validates `items.yml` with `loadConfig()`. Called on every request (no caching). Fails fast on startup if the file is invalid.
- **`configWriter.js`** — writes item changes back to `items.yml` (`addItem`, `updateItem`, `deleteItem`). Validates input and checks cross-references before writing.
- **`healthcheck.js`** — polls item URLs on a configurable interval and keeps results in an in-memory `statusCache`. Status is attached to every item response.
- **`actions.js`** — executes remote actions (reboot, restart) over SSH via `ssh.js`.
- **`routes/items.js`** — CRUD for items. `managementInfo()` strips sensitive fields before returning to the client.
- **`routes/actions.js`** — triggers SSH actions; passes the full `allItems` list to `executeAction` so ssh-compose items can resolve their server's credentials. Also `POST /:id/switches/:device/on|off` for zigbee switches (same job/polling mechanism).
- **`zigbee.js`** — Zigbee2MQTT client: one persistent WebSocket per `zigbee-gateway` item (`<url>/api`, `?token=` from `token_file`), reconnect with backoff, state cache fed by `bridge/devices` + device topics (`startZigbeeSync` in `index.js`, resync after item writes). `switchPower()`: switching off a plug linked to an online ssh-server shuts it down over SSH first (Linux/macOS: announced shutdown, see below; windows: `shutdown /s /t 0`), waits until the SSH port is closed (`ZIGBEE_SHUTDOWN_TIMEOUT_MS`, default 180 s, counted after the announcement, else power stays on), waits `ZIGBEE_POWER_OFF_DELAY_S` (15 s), then sends `<device>/set {state:OFF}`. Refuses servers that are the local host.
- **`shutdownAnnounce.js`** + `shutdown/` — announced shutdown for Linux (GNOME) and macOS ssh-servers: `shutdown/announce.sh` is sent on every run over SSH stdin (`sh -s -- <seconds> [test]`, `runSshCommand({stdin})`), nothing is installed except a sudoers rule. Nobody logged in → `sudo -n shutdown -h now` at once; otherwise `wall` (root via sudoers, else plain) + a dialog on the SSH user's own desktop session (GNOME: `zenity --switch` with env from `loginctl`; macOS: `osascript` → System Events, needs the Automation permission for `sshd-keygen-wrapper`), terminal users cancel with `touch /tmp/dashboard-shutdown.cancel`. Exit 3 = cancelled → 409 "power left on"; status lines `users:/gui:/console:/result:` go into the job output. Lead time `power_switch.shutdown_warning` (minutes 1–5, default 1, only written for ssh-servers when ≠ 1). `shutdown/install-<linux|macos>.sh` (sudoers rule for `shutdown -h now` + `wall ""`, zenity / permission hints) and `shutdown/uninstall-<os>.sh` (removes the rule, plus zenity / the created `sudoers.d` only when the rule file carries the `# dashboard-installed: zenity` / `# dashboard-created: <dir>` note written by install.sh) are downloaded from the Switch sheet (`ShutdownAnnouncePanel.jsx`, `GET /api/shutdown-setup/:os[/uninstall]`); `POST /api/items/:id/shutdown-test` shows the announcement for 15 s without shutting down.

### Security logging (`seclog/`)

Separate container (concept: `concepts/security-logging/`, phases P0–P5 in `08-umsetzung-roadmap.md`,
deviations in `04-collector-und-regeln.md` "Umsetzung P2"). Pipeline: `inputs/manager.js` + `inputs/fileTail.js`
(polling, rotation/truncate, cursor stored in the same DB transaction as the events) → `normalizers/*`
(nginx-json, journal, nextcloud, secevent → SecEvent v1, UTC, `redact.js`) → `enrich.js` (ip_scope
loopback/router/lan/wan for IPv4 and IPv6 via `net.BlockList`; own WAN ip from A/AAAA of `SECLOG_WAN_HOST`, the
IPv6 prefix around the AAAA (`SECLOG_WAN_PREFIX6`) is lan; ULA/link-local always lan)
→ `rules/classify.js` → `db.js` (`node:sqlite`, schema migrations via `user_version`) → `rules/detect.js`
(threshold and sequence in memory, rebuilt by `collector.replay()` on start; new_value with the persistent
`seen_values` table and a learning period that starts at activation, `settings` key `new_value_start:<rule>`;
absence) → `alerts.js` (one open alert per
rule+group) → `notifier.js` (every 15 s: mail decision via `decide()`, cooldown, hourly limit + storm mail,
quiet hours, retries 5/15/60 min, daily digest; `mail_state` per alert). Mail texts only from `mailText.js`,
which sees just severity/rule_id/summary/count/period/id – never title, ips, users or paths. Settings:
`alertSettings.js` (defaults from `SEC_*` env, overrides in the `settings` table; recipient only via env).
`mailer.js` is a copy of `backend/src/mailer.js` (also used by the 2FA mail) – keep both in sync.
Items may name seclog sources (`security_sources`: app names or vhosts); `backend/src/securityAlerts.js`
polls `GET /alerts?status=open&sources=1` every minute (seclog adds the apps/vhosts of each alert's events,
plus the group key for absence rules) and `routes/items.js` appends matching alerts (≥ `SECLOG_ITEM_MIN_SEVERITY`)
to the item's `warnings` with `type: 'security'` and `alert_id` (the warning links to `#security/alert/<id>`).
The backend writes its own SecEvents with `backend/src/seclog.js` (copy of the module in concept 07, keep in
sync): failed Basic-auth logins (`middleware/auth.js`, same wrong credentials per ip once per 10 min because
the frontend polls `/api/auth/check`), `auth.2fa_failed` / `auth.success` (`routes/auth.js`), rate limits
(`index.js`); `2FA_REQUIRED` and requests without credentials are `secQuiet`. `seclogAdmin.js` writes
`admin.change` for successful item/import/export/action/settings requests (route table). Tests write nothing unless
`SECLOG_FILE` is set. `f2bStatus.js` derives bans from the host's status file, `maintenance.js` does retention/backup.
Remote Nextcloud on webhosting (no root/SSH): `logpull/` container pulls new lines from
`logpull/php/seclog-tail.php` (token header, offset + file id, follows rotation) over HTTPS into
`config/seclog-remote/<app>/*.log` (+ `heartbeat.log`, recognized by the nextcloud normalizer as liveness);
seclog tails `/logs/remote/*/*.log` (app from the directory, `host` per input). logpull has its own network,
offsets in `config/logpull-state/`, idle without `LOGPULL_URL`. Setup: `logpull/README.md`.
**Alert webhook** (concept `09-webhook-alerts.md`): security-check skills report findings with a Markdown report
via `POST /api/hooks/alerts` (key `X-API-Key`/Bearer). Keys: `backend/src/alertHooks.js`, one named key per skill,
only the sha256 hash in `config/state/alert-hooks.json` (mode 600, shown once), managed in Security → Settings
(`AlertHookKeys.jsx`, `GET|POST /api/alert-hooks`, `DELETE /api/alert-hooks/:name`). `routes/hooks.js` checks the key,
30 calls/min per key, and forwards to seclog `POST /external-alerts` (`seclogFetch` from `routes/security.js`,
`X-Hook-Name` = key name; 300 kb body limit only there). `seclog/src/externalAlerts.js`: event `check.alert`/`check.ok`
(`source: hook`, `app` = key name), `raiseAlert` with rule `ext.<check>` + group `target` (repeat: count +1, report
replaced, severity only rises; `status: ok` resolves), `alerts.report/report_ts/origin` (migration 3); the mail summary
is only `Check <check>: <target>`. `GET /alerts` omits the report (`has_report`), the detail has it; `ext.*` rules
appear in the per-rule mail settings. Frontend renders it with `MarkdownReport.jsx` (react-markdown + remark-gfm, no
raw HTML, no images, safe links only).
Rules in `config/seclog/security-rules.yml` (hot reload; `summary` may only use `{{app}}`, `{{apps}}`,
`{{vhost}}`, `{{count}}` — it becomes the mail text in P3). Internal API `api.js` with bearer token, no published port.
Rights separation: seclog mounts only log directories read-only plus `config/seclog` (ro) and
`config/seclog-state`; never `config/secrets` or `config/state`; the backend never sees the logs or the DB.
The backend's `routes/security.js` forwards an allowlist; GETs answer `200 {available:false}` when seclog is
down (so `apiLimiter` is not hit). Frontend: `SecurityView.jsx` (tabs, hash deep links `#security/…`),
`components/security/*`, `SecurityBadge.jsx`, `hooks/useSecurity.js`.

### Management types

Two types, stored in `management:` block of each item in the YAML (zigbee gateways keep their own `zigbee:` block, see below):

- **`ssh-server`** — stores `host`, `port`, `user`, `ssh_key` directly. Used for server items. Action: `reboot`.
- **`ssh-compose`** — stores `server_id` (reference to an `ssh-server` item), `compose_dir`, and optionally `compose_service`. SSH credentials are resolved at runtime from the referenced server. Action: `restart`.
- **Zigbee gateways** (category `zigbee-gateway`, not a management type) — the item `url` is the Zigbee2MQTT frontend; its `zigbee:` block only holds the optional `token_file` (under `config/secrets/`), so the item can also have ssh-server/ssh-compose management. **Power switches** live on the powered item: `power_switch: {gateway_id, device}` (`device` = Zigbee2MQTT friendly name), allowed on server (with or without management), ssh-server and workplace items only; the Switch sheet is shown for them even before a plug is connected, one plug per item and each plug powers at most one item. Edit form: servers/workplaces have a "Switch" sheet (add/edit/remove/test the plug); a gateway has a read-only "Switches" sheet listing the connected items plus the token file. Old shapes (`management: {type: zigbee-gateway, …}`, `zigbee.switches: [{device, name, server_id}]`) are converted on read by `backend/src/itemShape.js` `normalizeItems` (unlinked switches are dropped) and written in the new shape on the next save. The switches are not generic actions: the gateway card lists its connected plugs, a powered item's card gets a power button (`item.zigbee` / `item.powerSwitch` in the item response; `item.zigbeeConfig` and `item.powerSwitchConfig` for the edit form). Deleting a gateway (or making it another category) removes the `power_switch` of the items it powered. **Schedule**: `power_switch.schedule: [{time: 'HH:MM', days: daily | [mon, …], action: on|off}]` (Switch sheet); `powerSchedule.js` (`startPowerScheduler` in `index.js`, every 20 s, local time from `TZ`, set for the backend in docker-compose) runs each due entry once per minute: on only if the plug is not already ON, off only if not already OFF, via `switchPower` (so an online ssh-server is shut down first); skipped with an audit-log error when the switch is unavailable; every run is written to the audit log as `scheduled power-on|off`. **Power history**: `powerHistory.js` (`startPowerHistory` in `index.js`) samples `powerSwitchInfo().power` of every powered item every `POWER_SAMPLE_INTERVAL_S` (60 s) — only plugs that report `power`; OFF without a value counts 0 W once the plug has history, unavailable = gap. Kept `POWER_HISTORY_DAYS` (max 7) in memory, saved to `config/state/power-history.json` every 10 min and on SIGTERM; history of unlinked/re-linked items is dropped. `item.powerSwitch.hasPowerHistory`; the details dialog shows `PowerChart.jsx` (inline SVG, 6 h/24 h/3 d/7 d, avg/max buckets, kWh). **Webhook**: per item with `power_switch` an optional API key (`switchHooks.js`, `config/state/switch-hooks.json`, mode 600, not in items.yml/export; pruned in `resyncGateways` when the switch/item is gone). `routes/hooks.js` is mounted at `/api/hooks` after `apiLimiter` but before Basic auth/2FA: `POST /api/hooks/switch/:id/on|off`, `GET /api/hooks/switch/:id` (state), key only via `X-API-Key` or `Authorization: Bearer` (never the URL); every key problem is the same 401 (`auth.failed` once per ip+item/10 min). Switching goes through `switchPower` (shutdown first), waits `HOOK_WAIT_MS` (15 s) then answers 202; 409 while running; audit log `power-on|off (webhook)`. Key management `GET|POST|DELETE /api/items/:id/switch-hook`, UI `SwitchHookPanel.jsx` on the Switch sheet (only for a saved switch).

Category **`workplace`** (power, light etc.): only the main fields — no url, health check, security sources or management (config/writer strip or reject them). It can be the target of a zigbee switch; switching it off just cuts the power (no SSH), and its status is the switch state (ON → online, OFF → offline). In the dashboard filter, `zigbee-gateway` items ("Tool: Zigbee") are listed under Tool (`filterCategoryOf` in `frontend/src/data/categories.js`).

### Frontend (`frontend/src/`)

Single-page React app with no router. State flow:
- `App.jsx` holds auth state; renders `LoginForm` or `Dashboard`
- `Dashboard.jsx` owns item list state via `useItems` hook and opens `ItemFormModal`
- `ItemDetailsModal.jsx` is the one details dialog, opened by (i)/Details and — for servers, workplaces and ssh-server items (`iconOpensDetails`) — by the card icon. Sheets (`detailSheets`): Overview; Usage (`ServerUsage.jsx`: OS/CPU/memory/storage over SSH, `GET /api/items/:id/details`) for ssh-servers; Power (plug, state, schedule, `PowerChart`) for items with a power switch. Items with only an overview (and not server/workplace) have no tab bar
- Dashboard filters (category, online only, tags) are kept per browser in localStorage (`dashboard.category`, `dashboard.filters`) via `hooks/useStoredState.js`; tags no item has any more are ignored
- `useItems.js` — all API calls for items (fetch, create, update, delete, trigger action)
- `useAuth.js` — stores the Basic auth token in sessionStorage

Element ids (to find elements in the HTML source): containers and controls that are rendered once get a static
kebab-case id `<area>-<element>[-<type>]` (`dashboard-refresh-btn`, `item-form-mgmt-host-input`, `security-tab-alerts`;
types `-btn`, `-input`, `-select`, `-checkbox`, `-modal`, `-sheet`, `-list`, …). Elements repeated per item/alert/event/row
(`ItemCard`, `IconCard`, `ActionButton`, `PowerSwitchButton`, list rows) get no id, only their list container does.
`DeleteButton`, `CopyButton` and the settings `Switch` take an optional `id` for single instances.
`__tests__/uniqueIds.test.jsx` checks uniqueness and the pattern.

### API

All endpoints require Basic auth, except `/api/hooks/*` (item API key / alert webhook key). Prefix: `/api`

- `GET /api/items` — list all items with status
- `POST /api/items` — create item
- `PUT /api/items/:id` — update item
- `DELETE /api/items/:id` — delete item
- `GET /api/items/:id/status` — poll single item status
- `POST /api/items/:id/action/:action` — trigger SSH action (202 + job, poll `GET /api/items/:id/action-jobs/:jobId`)
- `POST /api/items/:id/switches/:device/on|off` — zigbee plug of a gateway item that powers an item (job like actions)
- `GET /api/items/:id/power-history?hours=1…168` — recorded power of an item with a zigbee plug: ≤ 300 buckets `{t, avg, max}` + stats (current, avg, max, kWh); `{available:false}` without data
- `GET|POST|DELETE /api/items/:id/switch-hook` — webhook API key of an item's power switch (show / create or replace / remove)
- `POST /api/hooks/switch/:id/on|off`, `GET /api/hooks/switch/:id` — **no Basic auth**: item API key in `X-API-Key` / `Authorization: Bearer`
- `POST /api/items/:id/shutdown-test` — test of the announced shutdown (terminal message + desktop dialog for 15 s, never shuts down)
- `GET /api/shutdown-setup/linux|macos` — `install.sh` that prepares a server for the announced shutdown; `…/linux|macos/uninstall` — `uninstall.sh` that undoes it
- `GET /api/items/:id/zigbee/devices` — switch-capable devices of a gateway (edit form suggestions)
- `POST /api/items/:id/zigbee/devices/:device/on|off` — test toggle in the Switch sheet (any switch the gateway knows, no shutdown sequence; refuses OFF while a linked server is online)
- `POST /api/hooks/alerts` — **no Basic auth**: alert of a security-check skill (key of `/api/alert-hooks` in `X-API-Key` / `Authorization: Bearer`), body `{check, target?, status?: alert|ok, severity, title, report?}`
- `GET|POST /api/alert-hooks`, `DELETE /api/alert-hooks/:name` — named API keys of the alert webhook (key shown once on POST)
- `GET /api/auth/check` — validate credentials
- `/api/security/*` — allowlist forwarded to seclog (stats, timeline, events, alerts, ack/resolve — single or bulk `POST /alerts/ack|resolve {ids, note}`, ip, sources, f2b, settings GET/PUT, test-alert)
- `GET /api/settings`, `PUT /api/settings` — UI settings (e.g. `iconMode`), stored in `config/state/settings.json`
- `GET /api/items/:id/details` — server details over SSH; the last successful result is stored in `config/state/server-details.json` and returned with `offline: true` (server offline, no SSH attempt) or `stale: true` + `error` (SSH failed)
