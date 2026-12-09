# 02 – Event-Schema „SecEvent v1“

Alle Quellen werden auf dieses Format gebracht. Das geschieht entweder **direkt**, wenn eine App selbst
SecEvents schreibt, oder durch einen **Normalizer** im Collector (für nginx, Nextcloud, journald und
fail2ban). Gespeichert wird **eine Zeile pro Event (JSON Lines, UTF-8)**.

## Felder

| Feld | Typ | Pflicht | Beschreibung |
|------|-----|:------:|--------------|
| `v` | int | ✔ | Schema-Version, immer `1` |
| `ts` | string | ✔ | Zeitstempel ISO-8601 **mit Zeitzone**, z. B. `2026-12-09T14:03:11.512+01:00`. Der Collector rechnet beim Einlesen nach UTC um |
| `source` | string | ✔ | Quellentyp: `proxy`, `app`, `nextcloud`, `host`, `fail2ban`, `firewall`, `seclog` |
| `host` | string | ✔ | Rechner, z. B. `srv41`, `strato` |
| `app` | string | ✔ | Logischer Dienst, z. B. `proxy`, `todo`, `dashboard`, `nextcloud-home`, `sshd`. Bei App-Dateien **überschreibt** der Collector den Wert mit dem Verzeichnisnamen (`apps/<app>/`) |
| `event` | string | ✔ | Event-Typ aus dem Katalog unten (`bereich.aktion`) |
| `severity` | string | ✔ | `info` · `low` · `medium` · `high` · `critical`. Bei Apps ein **Vorschlag**, Regeln dürfen ihn anheben |
| `src_ip` | string | (✔) | Echte Client-IP. Bei Web-Events Pflicht |
| `user` | string | | Benutzername bzw. Login-Versuch. **Nie** das Passwort, auch kein falsches (Einordnung stattdessen: siehe „Zusatzfelder für `auth.failed`“) |
| `vhost` | string | | Angefragter Host, z. B. `todo.jean-claude.de` |
| `method` | string | | HTTP-Methode |
| `path` | string | | Pfad **ohne Query-String** (Tokens!), sensible Segmente geschwärzt (siehe unten) |
| `status` | int | | HTTP-Status |
| `ua` | string | | User-Agent, auf 256 Zeichen gekürzt |
| `request_id` | string | | `X-Request-ID` vom Proxy, verknüpft Proxy- und App-Event |
| `msg` | string | | Kurzer, menschenlesbarer Text |
| `tags` | string[] | | Freie Schlagworte, z. B. `["admin","2fa"]` |
| `data` | object | | Quellspezifische Zusatzfelder (klein halten) |

Vom Collector ergänzt (nicht von Quellen setzen):
`id`, `received_at`, `rule_ids` (Klassifizierungsregeln, die gegriffen haben), `geo` (Land, optional),
`ip_scope` (`lan`, `wan`, `loopback`).

## Event-Katalog

| Event | Bedeutung | Typische Quelle | Default-Severity |
|-------|-----------|-----------------|------------------|
| `auth.success` | Erfolgreicher Login | App, Nextcloud, sshd | info |
| `auth.failed` | Fehlgeschlagener Login (falsches Passwort, unbekannter User) | App, Nextcloud, sshd | low |
| `auth.2fa_failed` | Falscher 2FA-Code | Dashboard, Nextcloud | low |
| `auth.locked` | Konto/IP durch Brute-Force-Schutz gedrosselt | App, Nextcloud | medium |
| `auth.logout` | Abmeldung | App | info |
| `authz.denied` | Angemeldet, aber keine Berechtigung (403 auf Ressource) | App | medium |
| `admin.change` | Admin-Aktion: User angelegt, Rechte geändert, Config geändert | App, Nextcloud-Audit | medium |
| `account.change` | Passwort/2FA/E-Mail eines Kontos geändert | App, Nextcloud-Audit | medium |
| `http.unauthorized` | 401 ohne App-Kontext (nur Proxy-Sicht) | Proxy | info |
| `http.forbidden` | 403 ohne App-Kontext | Proxy | info |
| `http.scan` | Zugriff auf typische Scanner-Pfade (`/.env`, `/.git`, `/wp-login.php` …) | Proxy | low |
| `http.recon` | Versions-/Info-Endpunkte (`status.php`, `capabilities`) ohne Berechtigung | Proxy | low |
| `http.ratelimited` | Rate-Limit gegriffen (429) | Proxy, App | low |
| `http.error` | 5xx-Häufung (möglicher Exploit-Versuch, Fehlkonfiguration) | Proxy | low |
| `input.rejected` | Validierung schlug fehl auf sicherheitsrelevantem Feld (Pfad-Traversal, Injection-Muster) | App | medium |
| `fw.unexpected_port` | Neue Verbindung von außen auf Port ≠ 80/443 | Firewall | high |
| `ssh.login` | SSH-Login (Benutzer, Key-Fingerprint) | sshd | info (WAN: high) |
| `priv.sudo` | sudo-Nutzung bzw. sudo-Fehler | journald | info / medium |
| `f2b.ban` / `f2b.unban` | fail2ban hat gesperrt/entsperrt | fail2ban | info |
| `source.silent` | Eine Quelle liefert länger keine Events (Ausfall oder Manipulation) | seclog | medium |
| `seclog.error` | Interner Fehler, z. B. Mailversand fehlgeschlagen oder Regeldatei ungültig | seclog | medium |

Neue Event-Typen sind erlaubt, wenn sie dem Muster `bereich.aktion` folgen. Sie sollten hier im Katalog
nachgetragen werden, damit Regeln und Filter sie kennen.

## Schweregrade

| Stufe | Bedeutung | Beispiel | Reaktion (Default) |
|-------|-----------|----------|--------------------|
| `info` | Normaler, aber sicherheitsrelevanter Vorgang | Login ok, Ban | nur Dashboard |
| `low` | Hintergrundrauschen, automatisierte Scans | `/.env`-Abfrage, einzelner Fehllogin | nur Dashboard |
| `medium` | Gezielter Versuch oder ungewöhnlich | Brute-Force-Schwelle, Login von neuer IP, Admin-Änderung | Tages-Digest |
| `high` | Wahrscheinlicher Angriff oder Fehlkonfiguration mit Risiko | Zugriff auf unerwarteten Port, SSH-Login aus dem WAN, Login nach Fehlversuchsserie | **Sofort-Mail** |
| `critical` | Hinweis auf Kompromittierung | neuer Admin-User außerhalb Wartung, Log-Quelle gelöscht/verstummt + Login, sudo von unbekanntem User | **Sofort-Mail, auch in Ruhezeit** |

Die Zuordnung „Stufe → Reaktion“ ist einstellbar, siehe [05-alerting.md](05-alerting.md).

## Zusatzfelder für `auth.failed` (Passwort-Einordnung)

Das eingegebene Passwort wird **nie** gespeichert, auch nicht bei Fehlversuchen. Fehlversuche sind oft
Tippfehler des echten Passworts oder Passwörter anderer Dienste. Damit trotzdem erkennbar ist, ob ein
Angreifer mit Wortliste probiert oder der Besitzer sich vertippt hat, ordnet die App den Versuch ein und
schreibt nur das Ergebnis in `data`. Alle Felder sind optional. Apps, die das echte Passwort nicht
vergleichen können (z. B. Benutzerkonten mit Hash), lassen `near_miss` weg.

| Feld | Typ | Beschreibung |
|------|-----|--------------|
| `data.pw_class` | string | `near_miss`: höchstens 2 Zeichen Abstand (Levenshtein) zum echten Passwort, wahrscheinlich ein Tippfehler · `common`: steht in einer öffentlichen Liste häufiger Passwörter, also Wortliste oder Brute-Force · `other`: alles andere · `empty`: leer oder fehlt |
| `data.pw_len` | int | Länge des Versuchs. Bei `near_miss` **weggelassen**, weil sie die Länge des echten Passworts verraten würde |
| `data.pw_common` | string | Nur bei `common`: der Listeneintrag in Kleinbuchstaben (z. B. `"admin123"`). Öffentliche Wortlisten-Passwörter sind kein Geheimnis |

Prüfreihenfolge: `empty` → `near_miss` → `common` → `other`. `near_miss` hat Vorrang, damit ein echtes
Passwort, das zufällig auf der Liste steht, nicht über `pw_common` im Klartext landet.

Ideen für Regeln: Mehrere `common` von einer IP deuten auf eine Wortliste hin (`medium`). Ein
`near_miss` aus dem WAN von einer unbekannten IP deutet darauf hin, dass jemand das Passwort ungefähr
kennt (`high`).

Beispiel:
```json
{"v":1,"ts":"2026-12-09T19:51:10.204Z","source":"app","host":"srv41","app":"kanban",
 "event":"auth.failed","severity":"low","src_ip":"198.51.100.23","user":"app","status":401,
 "msg":"invalid password","data":{"consecutive":2,"pw_class":"common","pw_len":8,"pw_common":"admin123"}}
```

## Beispiele

App meldet fehlgeschlagenen Login:
```json
{"v":1,"ts":"2026-12-09T14:03:11.512+01:00","source":"app","host":"srv41","app":"todo",
 "event":"auth.failed","severity":"low","src_ip":"203.0.113.7","user":"admin",
 "vhost":"todo.jean-claude.de","method":"POST","path":"/api/login","status":401,
 "ua":"python-requests/2.32","request_id":"9f1c2e0d4b7a4e21","msg":"invalid password"}
```

Proxy-Zeile, vom Collector normalisiert (Scanner):
```json
{"v":1,"ts":"2026-12-09T03:12:40+01:00","source":"proxy","host":"srv41","app":"proxy",
 "event":"http.scan","severity":"low","src_ip":"198.51.100.23","vhost":"nextcloud.jean-claude.de",
 "method":"GET","path":"/.git/config","status":404,"ua":"Mozilla/5.0 zgrab/0.x",
 "data":{"rt":0.001,"upstream_status":"404","limit_req":"PASSED"}}
```

Nextcloud-Audit, normalisiert:
```json
{"v":1,"ts":"2026-12-09T09:41:02+01:00","source":"nextcloud","host":"srv41","app":"nextcloud-home",
 "event":"admin.change","severity":"medium","src_ip":"192.168.1.20","user":"christoph",
 "msg":"User created: \"test\"","tags":["admin_audit"]}
```

## Regeln für die Felder

- **Keine Geheimnisse:** keine Passwörter, Tokens, Session-IDs, Cookies, Authorization-Header,
  2FA-Codes, Query-Strings oder Request-Bodies.
- **Pfade schwärzen:** Manche Geheimnisse und Personendaten stehen im Pfad selbst, nicht im Query-String.
  Der Normalizer ersetzt sie vor dem Speichern:

  | Muster | gespeichert als |
  |--------|-----------------|
  | `/s/<token>`, `/index.php/s/<token>` (Nextcloud-Freigaben) | `/s/[token]` |
  | `/remote.php/dav/files/<user>/<pfad…>`, `/remote.php/webdav/<pfad…>` | `/remote.php/dav/files/<user>/[path]` |
  | `/index.php/apps/files/…?dir=` u. ä. | Query entfällt ohnehin |
  | weitere App-spezifische Muster | per Liste `redact_paths` in `security-rules.yml` |
- **sudo-Kommandos kürzen:** Bei `priv.sudo` wird nur das Programm gespeichert (`data.cmd = "/usr/bin/mysql"`),
  **nicht** die Argumente. Kommandozeilen enthalten oft Passwörter oder Tokens.
- **Längen begrenzen:** `ua` ≤ 256, `msg` ≤ 512, `path` ≤ 512 Zeichen. Eine Zeile ist höchstens 4 KB lang.
- **Zeit:** Systemzeit per NTP synchron halten. Ohne korrekte Zeit funktionieren Zeitfenster-Regeln nicht.
  Jeder Zeitstempel braucht einen Offset (`Z` oder `+01:00`). Zeitstempel **ohne** Offset lehnt der
  Collector ab und zählt sie als `seclog.error`. Gespeichert wird immer UTC.
- **IP:** Immer die echte Client-IP (siehe [07](07-anleitung-apps-anbinden.md), „trust proxy“). Eine
  Docker-Bridge-IP (`172.x`) als `src_ip` ist ein Konfigurationsfehler.
