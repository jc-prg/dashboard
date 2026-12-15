'use strict'

// SQLite storage (node:sqlite, built into Node 22 - no native module to compile on the Pi).
const { DatabaseSync } = require('node:sqlite')

const MIGRATIONS = [
  // 1: schema from concept 04
  `
  CREATE TABLE events (
    id          INTEGER PRIMARY KEY,
    ts          TEXT NOT NULL,            -- ISO-8601 UTC with Z (string compare works)
    received_at TEXT NOT NULL,
    source TEXT, host TEXT, app TEXT, event TEXT, severity TEXT,
    src_ip TEXT, ip_scope TEXT, user TEXT, vhost TEXT, method TEXT, path TEXT,
    status INTEGER, ua TEXT, request_id TEXT, msg TEXT,
    tags TEXT,                            -- JSON array
    data TEXT                             -- JSON object
  );
  CREATE INDEX ev_ts       ON events(ts);
  CREATE INDEX ev_ip_ts    ON events(src_ip, ts);
  CREATE INDEX ev_app_ts   ON events(app, ts);
  CREATE INDEX ev_event_ts ON events(event, ts);
  CREATE INDEX ev_req      ON events(request_id) WHERE request_id IS NOT NULL;

  CREATE TABLE alerts (
    id INTEGER PRIMARY KEY,
    rule_id TEXT NOT NULL, group_key TEXT NOT NULL,
    severity TEXT NOT NULL, title TEXT NOT NULL,
    summary TEXT NOT NULL,
    first_ts TEXT NOT NULL, last_ts TEXT NOT NULL, count INTEGER NOT NULL DEFAULT 1,
    status TEXT NOT NULL DEFAULT 'open',
    acked_by TEXT, acked_at TEXT, note TEXT,
    mail_state TEXT NOT NULL DEFAULT 'pending',
    event_ids TEXT
  );
  CREATE UNIQUE INDEX al_open ON alerts(rule_id, group_key) WHERE status = 'open';
  CREATE INDEX al_status ON alerts(status, last_ts);

  CREATE TABLE stats_hourly (hour TEXT, vhost TEXT, requests INT, errors_4xx INT, errors_5xx INT,
                             unique_ips INT, PRIMARY KEY (hour, vhost));
  CREATE TABLE seen_values (rule_id TEXT, key TEXT, first_ts TEXT, PRIMARY KEY (rule_id, key));
  CREATE TABLE cursors (path TEXT PRIMARY KEY, inode INTEGER, offset INTEGER, updated_at TEXT,
                        app TEXT, last_line_at TEXT, lines INTEGER NOT NULL DEFAULT 0,
                        errors INTEGER NOT NULL DEFAULT 0);
  CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT);
  `,
  // 2: P3 mail alerting. Alerts from before P3 are not mailed afterwards.
  `
  ALTER TABLE alerts ADD COLUMN mail_sent_at TEXT;
  ALTER TABLE alerts ADD COLUMN mail_attempts INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE alerts ADD COLUMN mail_next_at TEXT;
  ALTER TABLE alerts ADD COLUMN mail_error TEXT;
  UPDATE alerts SET mail_state = 'suppressed' WHERE mail_state = 'pending';
  CREATE INDEX al_mail ON alerts(mail_state);
  CREATE INDEX al_mail_sent ON alerts(mail_sent_at) WHERE mail_sent_at IS NOT NULL;
  `,
  // 3: alerts from the webhook (security-check skills): Markdown report + name of the API key
  `
  ALTER TABLE alerts ADD COLUMN report TEXT;
  ALTER TABLE alerts ADD COLUMN report_ts TEXT;
  ALTER TABLE alerts ADD COLUMN origin TEXT;
  `,
]

function migrate(db) {
  const current = db.prepare('PRAGMA user_version').get().user_version
  for (let v = current; v < MIGRATIONS.length; v++) {
    transaction(db, () => {
      db.exec(MIGRATIONS[v])
      db.exec(`PRAGMA user_version = ${v + 1}`)
    })
  }
}

function transaction(db, fn) {
  db.exec('BEGIN IMMEDIATE')
  try {
    const result = fn()
    db.exec('COMMIT')
    return result
  } catch (err) {
    db.exec('ROLLBACK')
    throw err
  }
}

function openDb(file) {
  const db = new DatabaseSync(file)
  if (file !== ':memory:') db.exec('PRAGMA journal_mode = WAL')
  db.exec('PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 5000')
  migrate(db)
  return db
}

function getSetting(db, key, fallback = null) {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key)
  if (!row) return fallback
  try { return JSON.parse(row.value) } catch { return fallback }
}

function setSetting(db, key, value) {
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .run(key, JSON.stringify(value))
}

// events row <-> object
function rowToEvent(row) {
  if (!row) return null
  return { ...row, tags: row.tags ? JSON.parse(row.tags) : [], data: row.data ? JSON.parse(row.data) : {} }
}

const EVENT_COLUMNS = ['ts', 'received_at', 'source', 'host', 'app', 'event', 'severity', 'src_ip', 'ip_scope',
  'user', 'vhost', 'method', 'path', 'status', 'ua', 'request_id', 'msg', 'tags', 'data']

function insertEvent(db, ev) {
  const stmt = db.prepare(`INSERT INTO events (${EVENT_COLUMNS.join(',')}) VALUES (${EVENT_COLUMNS.map(() => '?').join(',')})`)
  const values = EVENT_COLUMNS.map(c => {
    if (c === 'tags') return JSON.stringify(ev.tags || [])
    if (c === 'data') return JSON.stringify(ev.data || {})
    const v = ev[c]
    return v === undefined ? null : v
  })
  return Number(stmt.run(...values).lastInsertRowid)
}

module.exports = { openDb, transaction, getSetting, setSetting, rowToEvent, insertEvent }
