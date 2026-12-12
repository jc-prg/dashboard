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
- **`zigbee.js`** — Zigbee2MQTT client: one persistent WebSocket per `zigbee-gateway` item (`<url>/api`, `?token=` from `token_file`), reconnect with backoff, state cache fed by `bridge/devices` + device topics (`startZigbeeSync` in `index.js`, resync after item writes). `switchPower()`: switching off a plug linked to an online ssh-server runs `sudo shutdown -h now` (windows: `shutdown /s /t 0`) over SSH, waits until the SSH port is closed (`ZIGBEE_SHUTDOWN_TIMEOUT_MS`, default 180 s, else power stays on), waits `ZIGBEE_POWER_OFF_DELAY_S` (15 s), then sends `<device>/set {state:OFF}`. Refuses servers that are the local host.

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
- **Zigbee gateways** (category `zigbee-gateway`, not a management type) — the item `url` is the Zigbee2MQTT frontend; its `zigbee:` block only holds the optional `token_file` (under `config/secrets/`), so the item can also have ssh-server/ssh-compose management. **Power switches** live on the powered item: `power_switch: {gateway_id, device}` (`device` = Zigbee2MQTT friendly name), allowed on ssh-server and workplace items only, one plug per item and each plug powers at most one item. Edit form: servers/workplaces have a "Switch" sheet (add/edit/remove/test the plug); a gateway has a read-only "Switches" sheet listing the connected items plus the token file. Old shapes (`management: {type: zigbee-gateway, …}`, `zigbee.switches: [{device, name, server_id}]`) are converted on read by `backend/src/itemShape.js` `normalizeItems` (unlinked switches are dropped) and written in the new shape on the next save. The switches are not generic actions: the gateway card lists its connected plugs, a powered item's card gets a power button (`item.zigbee` / `item.powerSwitch` in the item response; `item.zigbeeConfig` and `item.powerSwitchConfig` for the edit form). Deleting a gateway (or making it another category) removes the `power_switch` of the items it powered.

Category **`workplace`** (power, light etc.): only the main fields — no url, health check, security sources or management (config/writer strip or reject them). It can be the target of a zigbee switch; switching it off just cuts the power (no SSH), and its status is the switch state (ON → online, OFF → offline). In the dashboard filter, `zigbee-gateway` items ("Tool: Zigbee") are listed under Tool (`filterCategoryOf` in `frontend/src/data/categories.js`).

### Frontend (`frontend/src/`)

Single-page React app with no router. State flow:
- `App.jsx` holds auth state; renders `LoginForm` or `Dashboard`
- `Dashboard.jsx` owns item list state via `useItems` hook and opens `ItemFormModal`
- `useItems.js` — all API calls for items (fetch, create, update, delete, trigger action)
- `useAuth.js` — stores the Basic auth token in sessionStorage

### API

All endpoints require Basic auth. Prefix: `/api`

- `GET /api/items` — list all items with status
- `POST /api/items` — create item
- `PUT /api/items/:id` — update item
- `DELETE /api/items/:id` — delete item
- `GET /api/items/:id/status` — poll single item status
- `POST /api/items/:id/action/:action` — trigger SSH action (202 + job, poll `GET /api/items/:id/action-jobs/:jobId`)
- `POST /api/items/:id/switches/:device/on|off` — zigbee plug of a gateway item that powers an item (job like actions)
- `GET /api/items/:id/zigbee/devices` — switch-capable devices of a gateway (edit form suggestions)
- `POST /api/items/:id/zigbee/devices/:device/on|off` — test toggle in the Switch sheet (any switch the gateway knows, no shutdown sequence; refuses OFF while a linked server is online)
- `GET /api/auth/check` — validate credentials
- `/api/security/*` — allowlist forwarded to seclog (stats, timeline, events, alerts, ack/resolve — single or bulk `POST /alerts/ack|resolve {ids, note}`, ip, sources, f2b, settings GET/PUT, test-alert)
- `GET /api/settings`, `PUT /api/settings` — UI settings (e.g. `iconMode`), stored in `config/state/settings.json`
- `GET /api/items/:id/details` — server details over SSH; the last successful result is stored in `config/state/server-details.json` and returned with `offline: true` (server offline, no SSH attempt) or `stale: true` + `error` (SSH failed)
