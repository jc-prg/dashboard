# 07 – Anleitung: Apps an das Security Logging anbinden

Diese Anleitung gilt für jede App, die verdächtige Zugriffe sichtbar machen soll. Es gibt drei Fälle:

| Fall | Beispiel | Weg |
|------|----------|-----|
| **A – Eigene App, Code änderbar** | todo, Dashboard, neue Node-/Python-Apps | App schreibt **SecEvents** selbst (Abschnitt 2–4) |
| **B – Fremde App mit eigenem Log** | Nextcloud, Gitea, Vaultwarden, Home Assistant | Log-Datei mounten und **Normalizer** im Collector ergänzen (Abschnitt 6) |
| **C – App ohne brauchbares Log** | statische Seiten, einfache Tools | Nur Proxy-Sicht, ggf. eigene Regeln pro vHost (Abschnitt 7) |

Alle Fälle setzen voraus, dass die App **über den Proxy** veröffentlicht ist und **nicht** zusätzlich per
Direktport (vgl. F-08). Die App lauscht nur auf `127.0.0.1` oder im Docker-Netz.

---

## 1. Checkliste: Was eine App loggen muss

| ✔ | Event | Wann | Severity-Vorschlag |
|---|-------|------|--------------------|
| ☐ | `auth.success` | Erfolgreicher Login (auch Token-/API-Key-Login) | info |
| ☐ | `auth.failed` | Falsches Passwort, unbekannter User, ungültiger API-Key | low |
| ☐ | `auth.2fa_failed` | Falscher 2. Faktor | low |
| ☐ | `auth.locked` | Eigene Sperre/Drossel greift (z. B. express-rate-limit auf Login) | medium |
| ☐ | `authz.denied` | Angemeldeter User greift auf Fremdes zu (403) | medium |
| ☐ | `admin.change` | User/Rechte/Konfiguration geändert, Import, Export | medium |
| ☐ | `account.change` | Passwort, 2FA oder E-Mail geändert | medium |
| ☐ | `http.ratelimited` | Rate-Limit der App (zusätzlich zum Proxy) | low |
| ☐ | `input.rejected` | Pfad-Traversal (`../`), ungültige IDs in sicherheitsrelevanten Routen, Upload mit falschem Typ | medium |
| ☐ | `auth.logout` | Optional | info |

**Nicht** loggen: normale erfolgreiche Requests (sieht der Proxy), Debug-Ausgaben und personenbezogene
Inhalte.

## 2. Voraussetzung: echte Client-IP

Ohne diesen Schritt ist jede `src_ip` die Adresse des Proxys, und alle Regeln laufen ins Leere.

Der Proxy setzt `X-Forwarded-For` **überschreibend** auf `$remote_addr` und `X-Request-ID` auf
`$request_id` (siehe [03](03-quellen-proxy-host.md), 1.2). Die App muss genau den Hops vor ihr vertrauen:

| Aufbau | Express-Einstellung |
|--------|---------------------|
| proxy → App | `app.set('trust proxy', 1)` |
| proxy → App-eigener nginx (z. B. Dashboard-Frontend) → App | `app.set('trust proxy', 2)`, sofern der App-nginx `$proxy_add_x_forwarded_for` verwendet (anhängt). Das Dashboard steht heute fälschlich auf `1`, siehe [06](06-dashboard-integration.md), P0 |
| Python/Flask | `ProxyFix(app.wsgi_app, x_for=1, x_proto=1)` |
| FastAPI/uvicorn | `--proxy-headers --forwarded-allow-ips=<proxy-ip>` |
| PHP | nur `$_SERVER['HTTP_X_FORWARDED_FOR']` lesen, wenn `REMOTE_ADDR` die Proxy-IP ist |

**Nie** `trust proxy = true` setzen. Dann würde jeder Client seine IP selbst bestimmen.

So wird geprüft: `curl -H 'X-Forwarded-For: 1.2.3.4' https://<app>/api/login …`. Im SecEvent muss die
**eigene** IP stehen, nicht `1.2.3.4`, und keine `172.x`-Adresse.

Die echte IP ist auch außerhalb des Loggings wichtig: Rate-Limits und IP-basierte Ausnahmen (z. B. „aus
dem Intranet ohne 2FA“) arbeiten sonst mit der Proxy-IP.

## 3. Node.js / Express: Modul `seclog.js`

Diese Datei unverändert in die App kopieren, z. B. `src/seclog.js`. Sie hat keine Abhängigkeiten.

Im Container ist der Pfad `/var/log/seclog/<app>.jsonl`. Auf dem Host liegt die Datei unter
`/var/log/seclog/apps/<app>/`, weil jede App nur ihr eigenes Verzeichnis gemountet bekommt (§5).

```js
'use strict'
// SecEvent v1 writer - see security-logging/02-event-schema.md
const fs = require('fs')
const os = require('os')
const path = require('path')

const APP = process.env.SECLOG_APP || 'unknown'
const FILE = process.env.SECLOG_FILE || `/var/log/seclog/${APP}.jsonl`
const HOST = process.env.SECLOG_HOST || os.hostname()
const LEVELS = ['info', 'low', 'medium', 'high', 'critical']
const FORBIDDEN = /pass(word)?|token|secret|cookie|authorization|code|otp|session/i

let stream = null
function out() {
  if (!stream) {
    fs.mkdirSync(path.dirname(FILE), { recursive: true })
    stream = fs.createWriteStream(FILE, { flags: 'a' })
    stream.on('error', (e) => { console.error('[seclog] write failed:', e.message); stream = null })
  }
  return stream
}

const cut = (v, n) => (typeof v === 'string' && v.length > n ? v.slice(0, n) : v)

function clean(data) {
  if (!data) return undefined
  const o = {}
  for (const [k, v] of Object.entries(data)) if (!FORBIDDEN.test(k)) o[k] = cut(v, 256)
  return o
}

/** Extract request context (real ip requires app.set('trust proxy', N)). */
function fromReq(req) {
  if (!req) return {}
  return {
    src_ip: req.ip,
    vhost: req.hostname,
    method: req.method,
    path: cut((req.originalUrl || req.url || '').split('?')[0], 512),
    ua: cut(req.get?.('user-agent'), 256),
    request_id: req.get?.('x-request-id'),
  }
}

/**
 * Write one security event.
 * @param {string} event    e.g. 'auth.failed' (see event catalog)
 * @param {object} opts     { req, severity, user, status, msg, tags, data }
 */
function secEvent(event, { req, severity = 'info', user, status, msg, tags, data } = {}) {
  const e = {
    v: 1, ts: new Date().toISOString(), source: 'app', host: HOST, app: APP, event,
    severity: LEVELS.includes(severity) ? severity : 'info',
    ...fromReq(req),
    user: cut(user, 128), status, msg: cut(msg, 512), tags, data: clean(data),
  }
  try { out().write(JSON.stringify(e) + '\n') } catch (err) { console.error('[seclog]', err.message) }
}

/** Middleware: log 401/403/429 responses that were not logged explicitly. */
function secHttpLogger() {
  const MAP = { 401: ['auth.failed', 'low'], 403: ['authz.denied', 'medium'], 429: ['http.ratelimited', 'low'] }
  return (req, res, next) => {
    res.on('finish', () => {
      const m = MAP[res.statusCode]
      if (m && !res.locals.secLogged) secEvent(m[0], { req, severity: m[1], status: res.statusCode, user: req.user?.name })
    })
    next()
  }
}

module.exports = { secEvent, secHttpLogger }
```

### Einbau (Beispiel todo-App)

```js
const { secEvent, secHttpLogger } = require('./seclog')

app.set('trust proxy', 1)
app.use(secHttpLogger())            // early, before routes - catches all 401/403/429

// express-rate-limit: report when limit is reached
const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, limit: 10,
  handler: (req, res, next, opts) => {
    secEvent('auth.locked', { req, severity: 'medium', status: 429, msg: 'login rate limit reached' })
    res.locals.secLogged = true
    res.status(opts.statusCode).json({ error: 'Too many requests' })
  },
})

app.post('/api/login', loginLimiter, async (req, res) => {
  const { username, password } = req.body
  const user = await verify(username, password)
  if (!user) {
    secEvent('auth.failed', { req, severity: 'low', user: username, status: 401, msg: 'invalid credentials' })
    res.locals.secLogged = true     // avoid duplicate from secHttpLogger
    return res.status(401).json({ error: 'Unauthorized' })
  }
  secEvent('auth.success', { req, user: user.name })
  ...
})

// admin actions
secEvent('admin.change', { req, severity: 'medium', user: req.user.name, msg: `board deleted: ${id}` })
```

Für Basic-Auth-Apps wie das Dashboard (`express-basic-auth`) ruft der `unauthorizedResponse`-Callback
`secEvent('auth.failed', { req, … })` auf. Der Callback bekommt `req` als Argument.

## 4. Andere Stacks (gleiches Format, eigenes Verzeichnis)

Wichtig für alle Stacks: Der Zeitstempel braucht einen Zeitzonen-Offset. Zeilen ohne Offset verwirft der
Collector.

**Python:**
```python
import json, os, socket, datetime
APP = os.getenv("SECLOG_APP", "unknown")
FILE = os.getenv("SECLOG_FILE", f"/var/log/seclog/{APP}.jsonl")

def sec_event(event, severity="info", src_ip=None, user=None, path=None, status=None, msg=None, **data):
    e = {"v": 1, "ts": datetime.datetime.now().astimezone().isoformat(), "source": "app",
         "host": socket.gethostname(), "app": APP, "event": event, "severity": severity,
         "src_ip": src_ip, "user": user, "path": (path or "").split("?")[0] or None,
         "status": status, "msg": msg, "data": data or None}
    with open(FILE, "a", encoding="utf-8") as f:
        f.write(json.dumps({k: v for k, v in e.items() if v is not None}) + "\n")
```

**PHP:**
```php
function sec_event(string $event, string $severity = 'info', array $f = []): void {
    $e = array_filter(['v' => 1, 'ts' => date(DATE_ATOM), 'source' => 'app', 'host' => gethostname(),
        'app' => getenv('SECLOG_APP') ?: 'unknown', 'event' => $event, 'severity' => $severity] + $f,
        fn($v) => $v !== null);
    file_put_contents(getenv('SECLOG_FILE') ?: '/var/log/seclog/' . $e['app'] . '.jsonl',
        json_encode($e, JSON_UNESCAPED_SLASHES) . "\n", FILE_APPEND | LOCK_EX);
}
```

**Shell / Cron-Jobs:**
```bash
printf '{"v":1,"ts":"%s","source":"app","host":"%s","app":"backup","event":"admin.change","severity":"info","msg":"%s"}\n' \
  "$(date -Iseconds)" "$(hostname)" "nightly backup restored" >> /var/log/seclog/apps/backup/backup.jsonl
```

Der Cron-Job braucht dafür ein eigenes Verzeichnis `/var/log/seclog/apps/backup/` mit Schreibrecht nur
für seinen Benutzer.

## 5. Deployment: Volume und Umgebung

Im `docker-compose.yml` der App:

```yaml
services:
  app:
    environment:
      - SECLOG_APP=todo                          # unique, lowercase, used in UI and rules
    volumes:
      - /var/log/seclog/apps/todo:/var/log/seclog   # ONLY the app's own dir, never /var/log/seclog
```

Vorher auf dem Host anlegen:

```bash
install -d -o root -g seclog -m 2775 /var/log/seclog/apps/todo
```

- **Ein Verzeichnis pro App:** `/var/log/seclog/apps/<app>/<app>.jsonl`. Die App sieht nur ihr eigenes
  Verzeichnis. Sie kann weder Dateien anderer Apps noch das Host-Journal (`/var/log/seclog/host/`)
  lesen, ändern oder kürzen.
- **App-Name = Verzeichnisname:** Der Collector setzt `app` aus dem Verzeichnisnamen. Ein abweichender
  Wert im Event wird überschrieben. Eine kompromittierte App kann so keine Events im Namen einer anderen
  App schreiben.
- **Rechte:** Das Verzeichnis gehört `root:seclog` mit Modus `2775` (setgid), damit neue Dateien die
  Gruppe erben. Die App läuft mit Gruppe `seclog` (`group_add: ["1500"]`).
- **Rotation:** Die vorhandene Logrotate-Regel `/var/log/seclog/apps/*/*.jsonl` mit `copytruncate` gilt
  automatisch. Die App muss nichts tun, weil sie im Append-Modus schreibt.
- **Nicht auf demselben Host?** Dann `POST /ingest` mit App-Token (siehe [04](04-collector-und-regeln.md)).
  Den Token in `config/seclog-secrets/seclog-tokens.yml` eintragen.
- **Registrieren:** Die App in `config/seclog-inputs.yml` muss **nicht** eingetragen werden, das Glob
  `/logs/seclog/apps/*/*.jsonl` greift. Für die Ausfallüberwachung trägt man die App in der Regel
  `source-silent` ein, sofern sie regelmäßig Events erzeugt.

## 6. Fall B: Fremde App mit eigenem Log anbinden

1. **Log finden und echte IP sicherstellen:** In der App die Reverse-Proxy-Einstellung setzen
   (`trusted_proxies` o. ä.). Das Log nach Möglichkeit in ein **eigenes Verzeichnis** legen, nicht ins
   Datenverzeichnis.
2. **Mount:** Im `seclog`-Service das Verzeichnis read-only einhängen, z. B.
   `- /srv/gitea/log:/logs/gitea:ro`.
3. **Input:** In `config/seclog-inputs.yml` eintragen:
   `- { path: /logs/gitea/gitea.log, normalizer: regex, app: gitea, profile: gitea }`.
4. **Normalizer:**
   - Bei einfachen Zeilenformaten reicht der generische `regex`-Normalizer mit einem Profil in
     `config/seclog-profiles.yml`:
     ```yaml
     gitea:
       - pattern: 'Failed authentication attempt for (?<user>\S+) from (?<src_ip>[\d.:a-f]+)'
         event: auth.failed
         severity: low
       - pattern: 'User (?<user>\S+) logged in from (?<src_ip>[\d.:a-f]+)'
         event: auth.success
     ```
   - Für JSON-Logs mit eigener Struktur (wie Nextcloud) schreibt man eine Datei
     `seclog/src/normalizers/<app>.js` mit der Funktion `(line) => SecEvent | null` plus Fixture-Tests.
5. **fail2ban** (optional): Für viele Apps gibt es offizielle Filter (Nextcloud, Gitea, Vaultwarden,
   Home Assistant). Jail anlegen wie in [03](03-quellen-proxy-host.md), Abschnitt 4.
6. **Docker-Logs auf stdout:** Schreibt die App nur nach stdout, gibt es zwei Möglichkeiten. Entweder
   in der App ein Log-File konfigurieren (bevorzugt), oder auf dem Host per `docker logs -f --since …`
   in einer systemd-Unit nach `/var/log/seclog/raw/<app>.log` umleiten, analog zu `seclog-journal`.
   `seclog` bekommt **keinen** Docker-Socket.

## 7. Fall C: Nur Proxy-Sicht, App-spezifische Regeln

Auch ohne App-Logs lässt sich viel über den vHost erkennen. Beispiel: Für eine App mit Login-Formular
unter `/login` gibt es Regeln in `security-rules.yml`:

```yaml
classify:
  - id: myapp-login-fail
    match: { source: proxy, vhost: myapp.jean-claude.de, method: POST, path_regex: '^/login$', status: [401, 403] }
    set:   { event: auth.failed, severity: low, app: myapp }
  - id: myapp-admin-from-wan
    match: { source: proxy, vhost: myapp.jean-claude.de, path_regex: '^/admin', ip_scope: wan }
    set:   { event: authz.denied, severity: medium, app: myapp }
```

Die generischen Regeln (`auth-bruteforce-ip`, `login-after-failures` …) greifen dann automatisch.
Ein erfolgreicher Login ist so nur über den Status `302`/`200` auf `POST /login` erkennbar, also unschärfer.

Soll fail2ban Fehlanmeldungen dieser App sperren, den Login-Pfad in den Filter `nginx-sec-auth`
aufnehmen ([03](03-quellen-proxy-host.md) §4.1). Der Filter sperrt bewusst nur auf bekannte Login-Pfade.

## 8. Eigene Regel ergänzen

1. Regel in `dashboard/config/security-rules.yml` unter `classify` oder `detect` eintragen. Die `id` ist
   eindeutig und kebab-case. `summary` (Mail, nur mit `{{app}}`, `{{apps}}`, `{{vhost}}`, `{{count}}`),
   `title` (Dashboard) und `advice` (Dashboard, „Was tun?“) ausfüllen.
2. Die Datei wird automatisch neu geladen. Im Dashboard unter Quellen/Regeln erscheint die Regel mit dem
   Zähler „Treffer 24 h“.
3. Ist die Regel fehlerhaft, bleibt die alte Version aktiv, und im Header erscheint ein `seclog.error`.
4. Für die Regel einen Test in `seclog/src/__tests__/rules/<id>.test.js` mit Beispiel-Events anlegen.

## 9. Test-Prozedur für eine neu angebundene App

| Schritt | Aktion | Erwartung |
|---------|--------|-----------|
| 1 | Einmal falsch anmelden | Zeile in `/var/log/seclog/apps/<app>/<app>.jsonl` mit echter IP und ohne Passwort |
| 2 | Nach max. 5 s die Security-Ansicht öffnen, Events filtern (`app=<app>`) | Event sichtbar, `ip_scope` korrekt, kein doppeltes Proxy-Event in den Zählern |
| 3 | Per Mobilfunk (WAN) 10× falsch anmelden | Alert `auth-bruteforce-ip` (medium). Mail im Digest bzw. sofort, je nach Einstellung. Mail enthält keine IP und keinen Benutzernamen, der Link öffnet den Alert |
| 4 | Danach korrekt anmelden (ab P4) | Alert `login-after-failures` (**critical**), Sofort-Mail |
| 5 | `fail2ban-client status nginx-sec-auth` | Mobilfunk-IP gesperrt (nur wenn der Login-Pfad im Filter steht) |
| 6 | Entsperren: `fail2ban-client set nginx-sec-auth unbanip <ip>`, Alert quittieren | Alert `acked` |
| 7 | `curl -H 'X-Forwarded-For: 1.2.3.4' …` | `src_ip` ≠ 1.2.3.4 |

## 10. Do's & Don'ts

**Do**
- Fehlgeschlagene Logins mit dem **versuchten Benutzernamen** loggen. Bei Brute-Force ist das wertvoll.
- Bei jedem Event `req` übergeben, dann sind IP, Pfad und `request_id` automatisch dabei.
- Severity als Vorschlag setzen. Die zentrale Bewertung machen die Regeln.
- Lieber wenige präzise Events als viele unscharfe.

**Don't**
- Keine Passwörter, Tokens, Cookies, Session-IDs, 2FA-Codes, Query-Strings oder Request-Bodies loggen.
  `seclog.js` filtert solche Schlüssel in `data` heraus, verlässt euch aber nicht darauf.
- Keine Inhalte aus Nutzerdaten wie Dateinamen, Kartentitel oder Notizen in `msg` schreiben.
- Keine Geheimnisse oder Dateinamen im **Pfad** loggen (Freigabe-Links, Download-Pfade). Gibt es solche
  Routen, ein Muster in `redact_paths` ergänzen ([04](04-collector-und-regeln.md)).
- Nicht synchron auf den Collector warten. Das Logging darf die App nie blockieren oder abstürzen lassen.
- Keinen eigenen Mailversand aus der App für Security-Ereignisse bauen. Das macht zentral `seclog`.

**Datenschutz:** IP-Adressen und Benutzernamen sind personenbezogen. Deshalb gelten: Speicherdauer
Events 90 Tage, Rohlogs 14 Tage. Zugriff nur über das Dashboard mit 2FA. Mails enthalten nur eine
Zusammenfassung ohne IPs und Benutzernamen. Nutzen auch andere Personen die
Dienste (z. B. Familie in Nextcloud), sollten sie wissen, dass Anmeldungen protokolliert werden.
