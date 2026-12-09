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
- **`routes/actions.js`** — triggers SSH actions; passes the full `allItems` list to `executeAction` so ssh-compose items can resolve their server's credentials.

### Security logging (`seclog/`)

Separate container (concept: `concepts/security-logging/`, phases P0–P5 in `08-umsetzung-roadmap.md`). P1 state:
tails the proxy's `access.json` (`src/tail.js`, handles rotation/truncate), redacts paths and drops query strings
(`src/redact.js`) before keeping records in an in-memory ring buffer (`src/proxyLog.js`), and reads the host's
fail2ban status file (`src/f2bStatus.js`). Internal API on port 3002 with a bearer token (`SECLOG_API_TOKEN`), no
published port. Rights separation: seclog mounts only the log directories read-only (never `config/secrets` or
`config/state`); the backend never mounts the logs. The backend's `routes/security.js` forwards an allowlist of
GET endpoints and answers `200 {available:false}` when seclog is down (so `apiLimiter` is not hit). Frontend:
`SecurityView.jsx` + `useSecurity.js` (menu "Security"), polls every 5 s while open.

### Management types

Two types, stored in `management:` block of each item in the YAML:

- **`ssh-server`** — stores `host`, `port`, `user`, `ssh_key` directly. Used for server items. Action: `reboot`.
- **`ssh-compose`** — stores `server_id` (reference to an `ssh-server` item), `compose_dir`, and optionally `compose_service`. SSH credentials are resolved at runtime from the referenced server. Action: `restart`.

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
- `POST /api/items/:id/action/:action` — trigger SSH action
- `GET /api/auth/check` — validate credentials
- `GET /api/security/{stats,raw/proxy,f2b}` — forwarded to seclog
- `GET /api/settings`, `PUT /api/settings` — UI settings (e.g. `iconMode`), stored in `config/state/settings.json`
