# 04 – Collector `seclog` und Regel-Engine

## Überblick

`seclog` ist ein kleiner Node.js-Dienst (Express, CommonJS, wie das Dashboard-Backend). Er läuft als
eigener Container im Dashboard-Stack.

```
Inputs ──▶ Normalizer ──▶ Enrichment ──▶ Klassifizierung ──▶ Speicher ──▶ Detektion ──▶ Alerts ──▶ Mailer
(Dateien,   (pro Quelle    (ip_scope,      (match-Regeln:      (SQLite      (threshold,    (Dedupe,    (Zusammen-
 Ingest)     → SecEvent,    geo, WAN-IP,    event/severity)     events,      sequence,      Cooldown)   fassung +
             UTC, Pfade     request_id-                         stats)       new_value,                 Link)
             schwärzen)     Abgleich)                                        absence)
```

## Verzeichnisstruktur (im Dashboard-Repo)

```
dashboard/
├── seclog/
│   ├── Dockerfile
│   ├── package.json            # express, better-sqlite3, js-yaml, nodemailer, ipaddr.js
│   └── src/
│       ├── index.js            # startup: db, inputs, scheduler, api
│       ├── db.js               # schema, migrations, retention
│       ├── inputs/
│       │   ├── fileTail.js     # tail with offset/inode persistence
│       │   └── ingest.js       # POST /ingest (optional, token per app)
│       ├── normalizers/
│       │   ├── nginxJson.js
│       │   ├── journal.js
│       │   ├── nextcloud.js
│       │   └── secEvent.js     # validate events from apps (schema v1)
│       ├── redact.js           # strip query, redact share tokens / webdav paths / sudo args
│       ├── enrich.js           # ip_scope, wan-ip detection, optional geoip
│       ├── rules/
│       │   ├── loader.js       # read + validate security-rules.yml, hot reload
│       │   ├── classify.js     # match rules
│       │   └── detect.js       # threshold / sequence / new_value / absence
│       ├── alerts.js           # create, dedupe, ack
│       ├── mailer.js           # nodemailer transport (same SMTP_* as backend)
│       ├── mailText.js         # summary-only mail bodies (no ip/user/path)
│       ├── digest.js           # daily digest scheduler
│       └── api.js              # internal REST API for the dashboard backend
├── config/
│   ├── security-rules.yml      # rules (new)
│   ├── seclog-inputs.yml       # inputs (new)
│   ├── seclog-secrets/         # ingest tokens (new, NOT config/secrets)
│   └── seclog-state/           # security.db + backups (new, NOT config/state)
```

`seclog-secrets/` und `seclog-state/` sind getrennt von den Verzeichnissen des Backends. So sieht
`seclog` keine SSH-Keys, und das Backend kann die Datenbank nicht lesen oder verändern. Beide
Verzeichnisse kommen in `.gitignore`.

## Inputs

### Datei-Tail (`fileTail.js`)
- Konfiguration über `SECLOG_INPUTS` bzw. `config/seclog-inputs.yml`. Jede Zeile hat
  `path` (Glob erlaubt), `normalizer` und `app`. Statt `app` kann `app_from: dir` stehen: Dann ist
  `app` der Name des Verzeichnisses, in dem die Datei liegt. Ein `app` im Event selbst wird in diesem
  Fall **überschrieben**.
- Jeder Zeitstempel wird nach UTC umgerechnet. Zeilen ohne Zeitzonen-Offset werden verworfen.
- Offsets pro Datei (`inode`, `offset`) werden in `security.db` (Tabelle `cursors`) gespeichert. Nach einem
  Neustart liest der Collector nahtlos weiter.
- Rotation erkennt er an einer **anderen Inode** (dann Rest der alten Datei lesen, neue von 0) oder an
  einer **kleineren Größe** (`copytruncate`, von 0 lesen).
- Ungültige Zeilen werden verworfen und gezählt (`seclog.error`, höchstens 1 pro Minute und Quelle).
- Polling alle 2 s per `fs.stat`. Das ist robuster als `fs.watch` auf Bind-Mounts.

```yaml
# config/seclog-inputs.yml
files:
  - { path: /logs/proxy/access.json,             normalizer: nginx-json, app: proxy }
  - { path: /logs/seclog/apps/*/*.jsonl,         normalizer: secevent,   app_from: dir }  # one dir per app
  - { path: /logs/seclog/host/host-journal.jsonl, normalizer: journal,   app: host }
  - { path: /logs/nextcloud/nextcloud.log,       normalizer: nextcloud,  app: nextcloud-home }
  - { path: /logs/nextcloud/audit.log,           normalizer: nextcloud,  app: nextcloud-home }
# pull: not implemented at the moment (strato nextcloud, see 03 §6)
```

Host-Journal und App-Dateien liegen in getrennten Verzeichnissen. Die Globs überschneiden sich nicht,
eine Sonderregel „spezifischere Zeile gewinnt“ ist nicht nötig.

### Ingest (optional)
`POST /ingest` mit Header `Authorization: Bearer <app-token>` und einem SecEvent oder einem Array davon.
Gedacht für Apps, die keine Datei schreiben können, z. B. auf einem anderen Host im LAN. Die Tokens stehen in
`config/seclog-secrets/seclog-tokens.yml` (`app → sha256(token)`). Der Collector setzt `app` aus dem Token und
**nicht** aus dem Body. Eine App kann sich so nicht als andere ausgeben.

## Enrichment

| Feld | Herkunft |
|------|----------|
| `ip_scope` | `lan` (192.168.1.0/24, Docker-Netze, aktuelle WAN-IP wegen Hairpin), `loopback` oder `wan` |
| `wan_ip` | Alle 5 min per DNS `nextcloud.example.com` ermittelt (DynDNS) |
| `geo.country` | optional: DB-IP Lite / GeoLite2 `.mmdb`, monatlich aktualisiert. Ohne Datei wird das Feld nicht gesetzt |
| `data.dup_of` | Proxy-Events (`http.unauthorized`, `http.forbidden`), zu deren `request_id` es ein App-Event gibt, werden als Duplikat markiert und von Detektionsregeln **nicht** mitgezählt. Der Abgleich wartet bis zu 10 s auf das App-Event |

**Hinweis WAN-IP:** Nach einem IP-Wechsel der FRITZ!Box dauert es bis zur nächsten DNS-Abfrage, bis die
neue IP als `lan` gilt. Die alte IP wird sofort nicht mehr als `lan` behandelt (sie kann inzwischen einem
anderen Anschluss gehören).

## Regeln (`config/security-rules.yml`)

Es gibt zwei Stufen:
1. **Klassifizierung (`match`):** Sie wirkt auf jedes einzelne Event. Sie kann `event` und `severity`
   setzen bzw. anheben, Tags vergeben, Events verwerfen (`drop`) und bei Bedarf sofort einen Alert erzeugen.
2. **Detektion:** Sie erkennt Muster über mehrere Events und erzeugt **Alerts**.

Die Datei wird bei Änderung neu geladen (hot reload). Eine ungültige Datei wird abgelehnt. Dann bleiben
die alten Regeln aktiv, und es gibt ein `seclog.error`-Event.

```yaml
version: 1

lists:
  scanner_paths: '^/(\.env|\.git|\.aws|\.ssh|\.DS_Store|wp-login\.php|wp-admin|xmlrpc\.php|phpmyadmin|pma|vendor/phpunit|cgi-bin|actuator|server-status|boaform|HNAP1|owa|autodiscover)'
  scanner_ua: '(zgrab|masscan|nuclei|sqlmap|nikto|gobuster|dirbuster|ffuf|httpx|curl/|python-requests|Go-http-client|^-?$)'
  admin_users: [ christoph, admin ]
  # path segments replaced before storing (in addition to the built-in nextcloud patterns)
  redact_paths:
    - { regex: '^(/(index\.php/)?s/)[^/]+', replace: '$1[token]' }
    - { regex: '^(/remote\.php/dav/files/[^/]+/).+', replace: '$1[path]' }

# ---------- stage 1: classification (per event) ----------
classify:
  - id: proxy-scanner-path
    match: { source: proxy, path_regex: $scanner_paths }
    set:   { event: http.scan, severity: low }

  - id: proxy-scanner-ua
    match: { source: proxy, ua_regex: $scanner_ua, status: [400-499] }
    add_tags: [ scanner-ua ]

  - id: unexpected-port
    match: { event: fw.unexpected_port }
    set:   { severity: high }
    alert: true                       # every hit is an alert
    summary: "Zugriff von außen auf unerwarteten Port"

  - id: ssh-from-wan
    match: { event: ssh.login, ip_scope: wan }
    set:   { severity: high }
    alert: true
    summary: "SSH-Login aus dem Internet"

  - id: nc-suspicious-login
    match: { app: nextcloud-home, tags: [suspicious] }
    set:   { severity: high }
    alert: true
    summary: "Verdächtiger Login ({{app}})"

  - id: admin-change-from-wan
    match: { event: admin.change, ip_scope: wan }
    set:   { severity: high }
    alert: true
    summary: "Admin-Änderung aus dem Internet ({{app}})"

# ---------- stage 2: detection (patterns -> alerts) ----------
detect:
  - id: auth-bruteforce-ip
    type: threshold
    match: { event: [auth.failed, auth.2fa_failed, http.unauthorized] }
    exclude_duplicates: true             # proxy 401 + app auth.failed of one request count once
    group_by: [ src_ip ]
    threshold: { count: 10, window: 5m }
    severity: medium
    summary: "Fehlanmeldungen über Schwelle ({{apps}})"
    title: "{{count}} Fehlanmeldungen von {{src_ip}} ({{apps}})"

  - id: auth-bruteforce-user
    # distributed attack on one account
    type: threshold
    match: { event: auth.failed }
    group_by: [ app, user ]
    distinct: src_ip
    threshold: { count: 5, window: 30m }   # 5 different IPs
    severity: high
    summary: "Verteilter Angriff auf ein Konto ({{app}})"
    title: "Verteilter Angriff auf Konto {{user}} ({{app}}) aus {{count}} IPs"

  - id: scan-burst
    type: threshold
    match: { event: [http.scan, http.recon], ip_scope: wan }
    group_by: [ src_ip ]
    threshold: { count: 20, window: 10m }
    severity: low
    summary: "Scan-Welle"
    title: "Scan von {{src_ip}}: {{count}} Probe-Requests"

  # --- from P4 on (rule types sequence / new_value) ---
  - id: login-after-failures
    # strongest indicator: guessing succeeded
    type: sequence
    group_by: [ src_ip ]
    steps:
      - { match: { event: auth.failed }, min_count: 5 }
      - { match: { event: auth.success } }
    window: 30m
    severity: critical
    summary: "Erfolgreicher Login nach Fehlversuchsserie ({{app}})"
    title: "Erfolgreicher Login von {{src_ip}} nach {{count}} Fehlversuchen ({{user}}@{{app}})"

  - id: new-login-origin
    type: new_value
    match: { event: [auth.success, ssh.login], ip_scope: wan }
    key: [ app, user, src_ip ]           # first time this combination is seen
    learning_period: 14d                 # no alerts in the first 14 days (baseline)
    severity: medium
    summary: "Login von neuer IP ({{app}})"
    title: "Login von neuer IP: {{user}}@{{app}} von {{src_ip}} {{geo.country}}"

  - id: new-country
    type: new_value
    match: { event: auth.success, ip_scope: wan }
    key: [ user, geo.country ]
    requires: geo
    severity: high
    summary: "Login aus neuem Land ({{app}})"
    title: "Login aus neuem Land {{geo.country}}: {{user}}@{{app}}"

  - id: ratelimit-storm
    type: threshold
    match: { event: http.ratelimited }
    group_by: [ vhost ]
    threshold: { count: 200, window: 5m }
    severity: medium
    summary: "Rate-Limit-Sturm ({{vhost}})"
    title: "Rate-Limit-Sturm auf {{vhost}} ({{count}}× 429)"

  - id: source-silent
    type: absence
    sources:
      - { app: proxy,            max_silence: 90m }   # heartbeat every 60 min (seclog-proxy-heartbeat)
      - { app: host,             max_silence: 24h }
      - { app: nextcloud-home,   max_silence: 24h }
    severity: medium
    summary: "Quelle {{app}} liefert keine Daten"
    title: "Quelle {{app}} liefert seit {{silence}} keine Daten"
```

**`summary` und `title`:** `title` ist die ausführliche Überschrift im Dashboard und darf IP, Benutzer und
Pfad enthalten. `summary` ist der Text für **Mails** und darf nur `{{app}}`, `{{apps}}`, `{{vhost}}` und
`{{count}}` verwenden. Der Loader lehnt eine Regel ab, deren `summary` andere Platzhalter enthält. Fehlt
`summary`, nimmt die Mail die Regel-ID. Klassifizierungsregeln mit `alert: true` brauchen ebenfalls ein
`summary` (z. B. `unexpected-port`: „Zugriff auf unerwarteten Port“). `advice` („Was tun?“) erscheint nur
im Dashboard.

### Regeltypen

| Typ | Bedeutung | Pflichtfelder |
|-----|-----------|---------------|
| `match` (classify) | Einzelnes Event klassifizieren, verwerfen oder direkt alarmieren | `match` + `set`/`add_tags`/`drop`/`alert` |
| `threshold` | ≥ N Events (oder N **verschiedene** Werte bei `distinct`) pro Gruppe im Zeitfenster | `match`, `group_by`, `threshold` |
| `sequence` | Schritt A (min_count) gefolgt von Schritt B innerhalb des Fensters, gleiche Gruppe | `steps`, `group_by`, `window` |
| `new_value` | Erstes Auftreten einer Wertekombination (mit Lernphase) | `match`, `key` |
| `absence` | Quelle liefert zu lange nichts | `sources` |

**Reihenfolge der Umsetzung:** `match`, `threshold` und `absence` kommen in P2. `sequence` und
`new_value` folgen in P4, wenn die ersten Wochen Betrieb zeigen, welche Events zuverlässig ankommen.
Bis dahin lehnt der Loader Regeln dieser Typen nicht ab, sondern lädt sie als „inaktiv“.

**`match`-Syntax:** Ein Feld mit Liste bedeutet ODER. Mehrere Felder bedeuten UND. `*_regex` ist ein
Regex auf das Feld. `status: [400-499]` ist ein Bereich. `$name` verweist auf `lists`.

**Implementierung:**
- `threshold` und `sequence` arbeiten mit Zählern im Speicher (Map `ruleId|groupKey →` Ringpuffer der
  Zeitstempel). Beim Start werden sie aus den Events der letzten `window`-Dauer rekonstruiert.
- `new_value` nutzt die Tabelle `seen_values`.
- `absence` läuft jede Minute als Scheduler, im selben `setInterval`-Muster wie
  `startHealthCheckScheduler` im Backend.

## Speicherung (SQLite, `better-sqlite3`, WAL-Modus)

```sql
CREATE TABLE events (
  id          INTEGER PRIMARY KEY,
  ts          TEXT NOT NULL,           -- ISO-8601 UTC, always 'Z' (string compare must work)
  received_at TEXT NOT NULL,
  source TEXT, host TEXT, app TEXT, event TEXT, severity TEXT,
  src_ip TEXT, ip_scope TEXT, user TEXT, vhost TEXT, method TEXT, path TEXT,
  status INTEGER, ua TEXT, request_id TEXT, msg TEXT,
  tags TEXT,                           -- JSON array
  data TEXT                            -- JSON object
);
CREATE INDEX ev_ts       ON events(ts);
CREATE INDEX ev_ip_ts    ON events(src_ip, ts);
CREATE INDEX ev_app_ts   ON events(app, ts);
CREATE INDEX ev_event_ts ON events(event, ts);

CREATE TABLE alerts (
  id INTEGER PRIMARY KEY,
  rule_id TEXT NOT NULL, group_key TEXT NOT NULL,
  severity TEXT NOT NULL, title TEXT NOT NULL,
  summary TEXT NOT NULL,                        -- mail text, without ip/user/path
  first_ts TEXT NOT NULL, last_ts TEXT NOT NULL, count INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'open',          -- open | acked | resolved
  acked_by TEXT, acked_at TEXT, note TEXT,
  mail_state TEXT NOT NULL DEFAULT 'pending',   -- pending | sent | digest | suppressed | failed
  event_ids TEXT                                -- JSON array (max 50 samples)
);
CREATE UNIQUE INDEX al_open ON alerts(rule_id, group_key) WHERE status = 'open';

CREATE TABLE stats_hourly (hour TEXT, vhost TEXT, requests INT, errors_4xx INT, errors_5xx INT,
                           unique_ips INT, PRIMARY KEY (hour, vhost));
CREATE TABLE seen_values (rule_id TEXT, key TEXT, first_ts TEXT, PRIMARY KEY (rule_id, key));
CREATE TABLE cursors (path TEXT PRIMARY KEY, inode INTEGER, offset INTEGER, updated_at TEXT);
CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT);   -- alert settings from UI
```

- **Aggregieren statt Fluten:** Ein offener Alert pro `rule_id + group_key`. Weitere Treffer erhöhen
  `count` und `last_ts`. Dazu gehört der Unique-Index `al_open`.
- **Retention** (täglich 03:30): Events 90 Tage, `stats_hourly` 1 Jahr, quittierte Alerts 1 Jahr. Danach
  läuft `VACUUM` einmal pro Woche. Die Werte sind per `SECLOG_RETENTION_*` einstellbar.
- **Backup / Zweitablage:**
  - Täglich `sqlite3 .backup` nach `config/seclog-state/backup/` (7 Generationen).
  - Optional per Host-Cronjob mit `rsync` auf NAS/extern. So ist der Audit-Trail nach einer
    Kompromittierung von .41 nicht einfach weg.

## Interne API (nur `dashboard_net`, Port 3002)

Alle Aufrufe erfordern `Authorization: Bearer ${SECLOG_API_TOKEN}`. Das Token kennt nur das Backend.

| Methode | Pfad | Zweck |
|---------|------|-------|
| GET | `/stats?range=24h` | KPIs: Events je Severity, offene Alerts, Top-IPs, Top-vHosts, Bans, Quellen-Status |
| GET | `/timeline?range=7d&bucket=1h` | Zeitreihe Events je Severity (für Diagramm) |
| GET | `/events?from=&to=&severity=&app=&event=&src_ip=&q=&limit=100&cursor=` | Gefilterte Event-Liste, Cursor-Pagination |
| GET | `/alerts?status=open` | Alerts |
| GET | `/alerts/:id` | Detailbericht eines Alerts: Titel, Regel, `advice`, beteiligte IPs/Benutzer, Beispiel-Events, fail2ban-Status. Ziel des Mail-Links |
| POST | `/alerts/:id/ack` | Quittieren (`{note}`), `acked_by` setzt das Backend |
| POST | `/alerts/:id/resolve` | Schließen |
| GET | `/ip/:ip` | Alle Events, Alerts, fail2ban-Status (aus Events), Geo, erste/letzte Sichtung |
| GET / PUT | `/settings` | Alarm-Einstellungen (siehe [05](05-alerting.md)). Der Empfänger (`SEC_ALERT_EMAIL`) ist nur lesbar, `PUT` ignoriert ihn |
| POST | `/test-alert` | Erzeugt einen Test-Alert der gewählten Stufe (prüft Mailweg) |
| GET | `/sources` | Status je Quelle: letztes Event, Cursor, Fehler |
| GET | `/health` | Liveness für Docker-Healthcheck (ohne Token) |

## Container (`dashboard/docker-compose.yml`)

```yaml
  seclog:
    build: ./seclog
    restart: always
    read_only: true
    tmpfs: [ /tmp ]
    security_opt: [ "no-new-privileges:true" ]
    cap_drop: [ ALL ]
    user: "1000:1000"
    group_add: [ "1500" ]                # group seclog: read access to the log dirs
    volumes:
      - ./config/security-rules.yml:/app/config/security-rules.yml:ro
      - ./config/seclog-inputs.yml:/app/config/seclog-inputs.yml:ro
      - ./config/seclog-state:/app/config/state             # security.db (NOT the backend's config/state)
      - ./config/seclog-secrets:/app/config/secrets:ro      # ingest tokens only (NOT config/secrets = ssh keys)
      - ${PROXY_LOG_DIR:-/projects/prod/proxy/log}:/logs/proxy:ro
      - ${SECLOG_DIR:-/var/log/seclog}:/logs/seclog:ro      # host/ and apps/<app>/
      - ${NEXTCLOUD_LOG_DIR:-/srv/nextcloud/log}:/logs/nextcloud:ro
    environment:
      - PORT=3002
      - SECLOG_API_TOKEN=${SECLOG_API_TOKEN}
      - TZ=Europe/Berlin
      # alerting (see 05-alerting.md)
      - SEC_ALERT_EMAIL=${SEC_ALERT_EMAIL:-${TWO_FA_EMAIL}}
      - SEC_ALERT_MIN_SEVERITY=${SEC_ALERT_MIN_SEVERITY:-medium}
      - SEC_ALERT_IMMEDIATE_SEVERITY=${SEC_ALERT_IMMEDIATE_SEVERITY:-high}
      - SEC_DIGEST_TIME=${SEC_DIGEST_TIME:-07:30}
      - SEC_QUIET_HOURS=${SEC_QUIET_HOURS:-}
      - SMTP_HOST=${SMTP_HOST:-}
      - SMTP_PORT=${SMTP_PORT:-587}
      - SMTP_SECURE=${SMTP_SECURE:-}
      - SMTP_USER=${SMTP_USER:-}
      - SMTP_PASS=${SMTP_PASS:-}
      - SMTP_FROM=${SMTP_FROM:-}
      - SEC_DASHBOARD_URL=${SEC_DASHBOARD_URL:-https://dashboard.example.com/ctrl/}   # base url for mail links
    healthcheck:
      test: ["CMD", "wget", "-qO-", "http://127.0.0.1:3002/health"]
      interval: 60s
    networks:
      - dashboard
```

Die Leserechte auf Host-Logs über die Gruppe `seclog` (GID 1500) vergeben, die der Container per
`group_add` bekommt. Für Nextcloud-Logs, die UID 33 gehören, eine ACL setzen:
`setfacl -m g:seclog:rx /srv/nextcloud/log && setfacl -d -m g:seclog:r /srv/nextcloud/log`
(Default-ACL, damit auch rotierte Dateien lesbar bleiben). Den Collector **nicht** als root laufen lassen.

## Umsetzung P2 – Abweichungen vom Konzept (2026-12-09)

| Thema | Umgesetzt | Grund |
|-------|-----------|-------|
| SQLite-Modul | `node:sqlite` (in Node 22 eingebaut) statt `better-sqlite3` | Kein natives Modul, das im Image auf dem Raspberry Pi kompiliert werden müsste |
| Konfiguration | `config/seclog/security-rules.yml` und `config/seclog/inputs.yml`, als **Verzeichnis** gemountet | Ein einzeln gemounteter File-Bind behält nach dem Speichern mit einem Editor die alte Inode, Hot Reload würde nicht greifen |
| fail2ban-Bans | `f2b.ban`/`f2b.unban` aus dem Vergleich der Status-Datei (`f2b-status.json`, jede Minute) | fail2ban schreibt unter Debian nach `/var/log/fail2ban.log`, nicht ins Journal. Der erste Lauf merkt sich nur den Stand |
| Quelle `proxy` | Heartbeat alle 60 min: Host-Timer `seclog-proxy-heartbeat` ruft `http://127.0.0.1/.well-known/seclog-heartbeat` auf, `00-default.conf` antwortet nur privaten Quell-IPs mit 204 (sonst 444). Der Normalizer zählt die Zeile nur als Lebenszeichen (keine Statistik, kein Event), `max_silence: 90m` | Nachts gibt es stundenlang keinen Verkehr, `max_silence: 30m` meldete dann einen stillen Proxy (Meldung nach 7 h Ruhe). Die Zeile kommt von nginx selbst, belegt also, dass der Proxy läuft und `access.json` schreibt. Docker-Netze sind je nach Daemon-Konfiguration 172.16/12 oder 10.x, daher alle privaten Netze |
| Quelle `host` | Heartbeat jede Minute (`SyslogIdentifier=seclog-heartbeat` am Status-Timer), `max_silence: 30m` | Ohne Heartbeat wäre der Journal-Export an ruhigen Tagen still, und `source-silent` könnte einen toten Export nicht von „keine SSH-Logins“ unterscheiden |
| sshd unter Debian | Journal-Filter auf `ssh.service` **und** `sshd.service`, Identifier `sshd`/`sshd-session` | Debian nennt die Unit `ssh.service`, OpenSSH ≥ 9.8 loggt als `sshd-session` |
| FW-WATCH | Eigene Unit `seclog-fw-watch.service` (`nft -f`), **nicht** `nftables.service`. LAN-Set alle RFC1918-Netze | `/etc/nftables.conf` beginnt mit `flush ruleset` und würde die Docker-Regeln löschen |
| Duplikate Proxy/App | Zählung per `request_id` direkt in der Threshold-Regel, kein 10-s-Warten. `data.dup_of` nur zur Anzeige | Einfacher und unabhängig von der Reihenfolge, in der die Dateien gelesen werden |
| Offener Alert | Weitere gezählte Treffer erhöhen `count` auch unterhalb der Schwelle | „Mit steigendem count“: der laufende Angriff bleibt ein Alert |
| `unexpected-port` | Nur `ip_scope: wan` | Hairpin-Zugriffe über die eigene WAN-IP sind kein Fremdzugriff |
| Startregel `sudo-failed` | Neu: fehlgeschlagenes sudo → Alert (medium) | Fehlte im Konzept, obwohl `priv.sudo` medium erzeugt wird |
| Ingest (`POST /ingest`) | Nicht umgesetzt, `config/seclog-secrets/` entfällt vorerst | Optional, aktuell keine Quelle außerhalb von .41 |
| GeoIP | Nicht umgesetzt (P5) | – |
| Ansicht | Tabs Overview · Alerts · Events · Sources. fail2ban-Jails im Tab Sources. „Einstellungen“ kommt mit P3 | – |
