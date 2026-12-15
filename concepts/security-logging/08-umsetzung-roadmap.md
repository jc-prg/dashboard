# 08 – Umsetzung: Phasen und Akzeptanzkriterien

Jede Phase bringt für sich schon Nutzen und lässt sich getrennt ausrollen. Entwickelt wird in
`/projects/test/*`, ausgerollt nach `/projects/prod/*`.

## P0 – Client-IP-Kette im Dashboard (bestehendes Problem, zuerst)

Unabhängig vom Security Logging: Das Backend sieht heute statt der Client-IP die IP des zentralen
Proxys. Details in [06](06-dashboard-integration.md), „Voraussetzung (P0)“.

**Aufgaben**
- [x] Frontend-nginx löst die Client-IP selbst auf (`TRUSTED_PROXY_CIDR`, realip), Backend bleibt `trust proxy 1`
- [x] `X-Forwarded-Proto` nur vom vertrauten Proxy übernehmen (Secure-Cookie)
- [ ] prod: `TRUSTED_PROXY_CIDR` setzen (Adresse aus `docker compose logs frontend`), Frontend neu bauen
- [ ] prod-`.env`: `INTRANET_CIDR` prüfen. Weder die Absender-IP des Proxys noch ein Docker-Netz darf darin liegen
- [ ] Optional: Port 85 per Host-Firewall auf LAN und Proxy beschränken

**Akzeptanz**
- Zugriff über Mobilfunk: `req.ip` ist die Mobilfunk-IP, nicht `172.x` oder `192.168.1.41`
- Zugriff über Mobilfunk verlangt 2FA
- Das 2FA-Cookie hat das Flag `Secure` (Browser-Devtools)
- Fehlversuche von einer IP sperren nicht den Zugang von einer anderen IP

## P1 – Proxy-JSON-Log und fail2ban (Abwehr)

**Aufgaben**
- [x] `nginx.conf`: `log_format sec_json` plus zweites `access_log` ([03](03-quellen-proxy-host.md) §1.1)
- [x] `domain.conf` und `domain-no-ssl.conf`: `X-Request-ID`. Danach `./create` (prod offen)
- [x] `docker-compose.yml`: Mount `${NGINX_LOGS:-./log}:/var/log/nginx`. `.env.sample` ergänzen
- [x] Host: Gruppe `seclog` (GID 1500) anlegen, `log/` mit `chgrp seclog`, Modus `2750` – per `host/debian/install.sh` im Proxy-Repo (Ausführen auf .41 offen)
- [x] Logrotate für `log/*.json` (+ `*.log`), Containername wird von `install.sh` eingesetzt
- [x] fail2ban installieren. Filter `nginx-sec-auth` (nur Login-Pfade) und `nginx-sec-scan`, beide mit
      `%%z` im `datepattern`. Jails inkl. `sshd` und `recidive`, `ignorecommand` für die eigene WAN-IP
      (Dateien in `host/debian/`, geprüft mit `test-filters.sh` gegen echte nginx-Zeilen)
- [ ] **Erste Woche nur protokollieren** (`banaction = dummy`, so ausgeliefert), täglich `fail2ban-client status`
      bzw. Dashboard → Security → fail2ban prüfen.
      Danach auf `DOCKER-USER` umstellen, zuerst mit `bantime = 5m`
- [ ] Heim-Nextcloud: `trusted_proxies` (nur Proxy-IP, feste Container-IP), eigenes Log-Verzeichnis,
      Jail `nextcloud`. Upstream-IP in `PROXY_DOMAINS` prüfen (.54 → .41?)
- [x] Proxy-README aktualisieren (Rate-Limit-Werte, Logs, Host-Setup)
- [x] **Sichtbarkeit im Dashboard (vorgezogen aus P2):** `seclog`-Grundgerüst (Tail mit Rotation/Truncate,
      Schwärzen, Ringpuffer im Speicher, Status-Datei von fail2ban), Backend-Route `/api/security/{stats,raw/proxy,f2b}`,
      Menü „Security“ mit Rohdaten. Host-Timer `seclog-f2b-status` schreibt `/var/log/seclog/host/f2b-status.json`
- [ ] Rollout auf .41: `sudo host/debian/install.sh`, Proxy `./create && ./start`, Dashboard-`.env`
      (`SECLOG_API_TOKEN`, `SECLOG_PROXY_LOGS`, `SECLOG_HOST_LOGS`), `docker compose up -d --build`

**Akzeptanz**
- Dashboard → Security zeigt neue Proxy-Zeilen nach höchstens 5 s, ohne Query-Werte; der Tab „fail2ban“ zeigt
  alle Jails mit „log only (dummy)“ und einen Stand, der höchstens 1–2 min alt ist
- `tail -1 log/access.json | jq .` liefert gültiges JSON mit `vhost`, `request_id` und `limit_req`
- `fail2ban-regex log/access.json /etc/fail2ban/filter.d/nginx-sec-auth.conf` findet Testzeilen mit
  korrekter Zeit (nicht eine Stunde versetzt)
- Ein abgelaufenes 2FA-Cookie im Dashboard (viele 403 beim Polling) führt **nicht** zu einem Treffer
  in `nginx-sec-auth`
- Ein Zugriff aus dem LAN über den öffentlichen Namen (Hairpin, Quelle = eigene WAN-IP) wird nicht gesperrt
- Nach der Umstellung: `curl https://todo.example.com/.env` von einer WAN-IP dreimal hintereinander →
  IP steht in `fail2ban-client status nginx-sec-scan`, der vierte Request läuft in einen Timeout
- Nextcloud-Log zeigt bei `remoteAddr` die Client-IP und nicht `172.x`
- `docker compose logs proxy` funktioniert weiterhin (stdout unverändert)

## P2 – Collector, Speicherung und Security-Ansicht

**Aufgaben**
- [x] `dashboard/seclog/` ausbauen: Offset-Persistenz (Cursor in der DB, in derselben Transaktion wie die Events),
      Normalizer `nginx-json`, `nextcloud`, `journal`, `secevent`
- [x] UTC-Umrechnung, Schwärzen von Pfaden und sudo-Argumenten (`redact.js`), `app` aus dem Verzeichnisnamen
- [x] SQLite-Schema (`node:sqlite`), Retention, Backup in `config/seclog-state/backup/`
- [x] Regel-Engine mit `classify`, `threshold` (inkl. Duplikat-Abgleich per `request_id`) und `absence`,
      `config/seclog/security-rules.yml` mit Startregeln. `sequence`/`new_value` werden geladen, bleiben aber inaktiv
- [x] Host: `/var/log/seclog/host` und `/var/log/seclog/apps` (Gruppe `seclog`), Unit `seclog-journal`
      mit Cursor-Datei, nftables `FW-WATCH` (Proxy-Repo `host/debian/`, Ausführen auf .41 offen)
- [x] Interne API und Service im Dashboard-Compose, `config/seclog-state/` (in `.gitignore`).
      `config/seclog-secrets/` entfällt vorerst (nur für den Ingest nötig, siehe 04 „Umsetzung P2“)
- [x] Backend: `routes/security.js`, Env `SECLOG_URL`/`SECLOG_API_TOKEN`
- [x] Frontend: `useSecurity`, `SecurityView` mit Tabs, `AlertDetail`, `SecurityBadge`, Menüeintrag,
      Deep-Links `#security…` auch über den Login hinweg
- [x] Tests: Normalizer-Fixtures, Schwärzen, Regel-Engine, Backend-Route, UI-Komponenten
- [x] Rollout auf .41: `sudo host/debian/install.sh` (Proxy-Repo), in der Dashboard-`.env` `SECLOG_HOST_LOGS`
      durch `SECLOG_DIR=/var/log/seclog` ersetzen, `SECLOG_WAN_HOST` setzen, `docker compose up -d --build`
- [x] Heim-Nextcloud (aus P1 offen): eigenes Log-Verzeichnis, `SECLOG_NEXTCLOUD_LOGS`, ACL für Gruppe `seclog`

Lokal geprüft (Testinstanz, 2026-12-09): alle Punkte unten außer denen, die den echten Host brauchen
(`seclog-journal`-Neustart, Mobilfunk-Hotspot, 2FA von außen). Die Host-Teile sind mit Wegwerf-Containern
getestet (nftables-Datei lädt idempotent).

**Akzeptanz**
- Ein Scanner-Request erscheint nach höchstens 5 s als `http.scan` in der Event-Liste
- 10 Fehllogins in 5 min von einer IP ergeben genau **einen** offenen Alert `auth-bruteforce-ip`
  mit steigendem `count`. Proxy-401 und App-Event desselben Requests zählen einmal
- Ein Neustart von `seclog` erzeugt weder doppelte noch fehlende Events (Cursor greift)
- Nach Logrotate (inkl. `copytruncate`) liest `seclog` weiter
- Ein Neustart von `seclog-journal` hinterlässt keine Lücke im Host-Journal-Export
- `/api/security/*` liefert ohne Basic-Auth 401, von außen ohne 2FA-Cookie 403
- Ist `seclog` gestoppt, zeigt das Dashboard „seclog nicht erreichbar“, und nach 15 min Polling ist der
  eigene Zugang nicht durch `apiLimiter` gesperrt
- `seclog` ist von außerhalb von `dashboard_net` nicht erreichbar (`curl 192.168.1.41:3002` schlägt fehl)
- `docker compose exec seclog ls /app/config/secrets` zeigt keine SSH-Keys; das Backend sieht `security.db` nicht
- Ein Nextcloud-Freigabelink (`/s/<token>`) mit 404 erscheint in der Datenbank als `/s/[token]`
- `sudo mysql -pgeheim` erscheint als `priv.sudo` mit `data.cmd=/usr/bin/mysql`, ohne Argumente
- SSH-Login von außen über einen Mobilfunk-Hotspot erzeugt `ssh.login` mit `ip_scope=wan` und severity high

## P3 – Mail-Alerting (Zusammenfassung + Link)

**Aufgaben**
- [x] `mailer.js` aus `backend/src/twoFactor.js` extrahieren. 2FA-Versand darauf umstellen und Tests anpassen
- [x] seclog: Entscheidung Sofort/Digest/Unterdrücken, Cooldown, Stundenlimit, Ruhezeit, Retries
- [x] `mailText.js`: Mails nur aus `severity`, `rule_id`, `summary`, `count`, Zeitraum und Link
- [x] Loader: `summary` mit unerlaubten Platzhaltern ablehnen
- [x] Digest-Scheduler inklusive „Alles ruhig“-Mail
- [x] UI: Tab „Einstellungen“ mit Test-Mail-Button, Regel-Overrides, Empfänger nur als Anzeige
- [x] `summary`- und `advice`-Texte für alle Startregeln

Umgesetzt 2026-12-09 (seclog 0.3.0), Abweichungen in [05](05-alerting.md) „Umsetzung P3“. Lokal geprüft mit
Mailpit statt SMTP: Test-Mail, echter `high`-Alert (SSH aus dem WAN) binnen 15 s ohne IP/Benutzer/Key in der
Mail, falsche SMTP-Daten → `mail_state=failed` und „Mail failing“. Offen auf .41: Stichprobe im echten Postfach,
`SEC_DASHBOARD_URL` setzen, Link nach Login + 2FA prüfen.

**Akzeptanz**
- Test-Alert `high` kommt binnen 1 min als Mail an. Der Link öffnet nach Login und 2FA genau diesen Alert
- Keine Mail (Sofort, Sammel, Digest, Test) enthält eine IP-Adresse, einen Benutzernamen oder einen Pfad
  (automatischer Test und Stichprobe im Postfach)
- Ein `medium`-Alert erscheint erst im Digest am nächsten Morgen
- Während der Ruhezeit kommt ein `high` nicht sofort, ein `critical` schon
- 50 Alerts in 10 min führen zu höchstens 10 Einzelmails plus einer Sammelmail
- `PUT /api/security/settings` mit geändertem Empfänger ändert den Empfänger nicht
- Bei falschen SMTP-Daten zeigt der Header „Mailversand gestört“, und der Alert hat `mail_state=failed`
- Die 2FA-Mail des Dashboards funktioniert unverändert

## P4 – Weitere Regeltypen und eigene Apps

**Aufgaben**
- [x] Regeltypen `sequence` und `new_value` umgesetzt (2026-12-09): `login-after-failures` (5× `auth.failed`,
      dann `auth.success`/`ssh.login` von einer **WAN**-IP in 30 min → `critical`, eine Serie = ein Alert) und
      `new-login-origin` (Lernphase 14 Tage ab Aktivierung, die bis dahin gespeicherten Logins sind die
      Basis; Lernstand unter Sources). `new-country` bleibt inaktiv (`requires: geo`, GeoIP erst in P5)
- [x] todo: ist dieselbe App wie kanban (siehe kanban-Zeilen unten)
- [x] Login-Pfad im fail2ban-Filter `nginx-sec-auth` (Proxy-Repo): `/api/auth` (kanban) ergänzt, ein
      `BASE_PATH`-Präfix ist erlaubt; `test-filters.sh` erwartet 5 Treffer
- [x] Dashboard-Backend Logins (2026-12-09): `seclog.js` eingebaut; `auth.failed` (Basic-Auth, mit eingegebenem
      Benutzernamen, gleiche falsche Zugangsdaten je IP nur alle 10 min wegen des Verbindungs-Pollings),
      `auth.2fa_failed`, `auth.success` (nach 2FA), `auth.locked` (apiLimiter), `http.ratelimited` (2FA-Mail);
      Volume nur `/var/log/seclog/apps/dashboard`
- [x] Dashboard-Backend: `admin.change` (`backend/src/seclogAdmin.js`, Tabelle Methode + Pfad → feste `msg`):
      Eintrag angelegt/geändert (`low`), gelöscht, Import, Export, Remote-Aktion (`medium`), UI-Einstellungen
      (`info`); nur nach Erfolg. Hinweis: Aus dem Internet löst jede dieser Aktionen `admin-change-from-wan`
      (`high`, Sofort-Mail) aus – bei Bedarf in Security → Settings pro Regel anpassen
- [x] Event-Details: Beim Aufklappen eines Events zeigt die Eventliste die anderen Events desselben
      Requests (`request_id`, z. B. Proxy-401 + `auth.failed` der App)
- [ ] todo/kanban: Node-Prozess nur an `127.0.0.1` bzw. das Docker-Netz binden (Rest-Empfehlung zu F-08) –
      auf dem Server prüfen (`HOST` in der kanban-`.env`)
- [x] `source-silent` für kanban und dashboard: bewusst **nicht** – beide schreiben nur bei Ereignissen,
      Stille ist dort der Normalfall
- [x] kanban: `seclog.js` + `seclog-admin.js` eingebaut (v1.25.1, 2026-12-09) — Login, 2FA, API-Key,
      Limiter, Admin-Aktionen, `input.rejected`; Erfahrungen in [07](07-anleitung-apps-anbinden.md) §11
- [x] kanban: auf dem Server `/var/log/seclog/apps/kanban` anlegen, `.env` (`SECLOG_DIR`, `SECLOG_HOST`,
      `TRUST_PROXY`), Test-Prozedur §9; Login-Pfad `/api/auth` in `nginx-sec-auth` und `source-silent` prüfen
- [ ] Test-Prozedur aus [07](07-anleitung-apps-anbinden.md) §9 für beide Apps durchspielen

**Akzeptanz**
- Proxy-Event und App-Event desselben Requests lassen sich über `request_id` verknüpfen
  (Ansicht „Event-Details“)
- Sequenz „5× falsch, dann richtig“ von einer WAN-IP ergibt einen `critical`-Alert mit Sofort-Mail
- Ein Event mit `"app":"dashboard"` in der todo-Datei wird als `app=todo` gespeichert
- In keiner Datei unter `/var/log/seclog` steht ein Passwort oder Token
  (`grep -Ei 'pass|token' /var/log/seclog/apps/*/*.jsonl` findet nur Feldnamen wie `msg`, keine Werte)

## P5 – Log-Integrität und Strato-Härtung

**Aufgaben**
- [ ] Zweitablage: täglicher Export der SQLite-Datei und der Rohlogs (`rsync` auf NAS oder extern), mit
      Schreibrechten nur für den Export-User (append-only bzw. Snapshots)
- [ ] Strato (manuell, **ohne** Anbindung an `seclog`): 2FA erzwingen, `admin_audit` und `suspicious_login`
      aktivieren, `status.php` sperren (F-12, per `.htaccess`)
- [ ] FRITZ!Box: Push-Service und Auto-Update aktivieren (manuell)
- [ ] Optional: GeoIP-Datenbank für `new-country`

**Akzeptanz**
- Die Zweitablage enthält die Daten von gestern. Ein Löschen auf .41 betrifft sie nicht
- Auf `cloud.example.org/next` ist 2FA für alle Konten erzwungen, `status.php` liefert von außen 403/404

**Derzeit nicht umgesetzt:** Log-Pull der Strato-Nextcloud (SFTP, `logreader` oder Access-Logs). Begründung
und mögliche spätere Wege in [03](03-quellen-proxy-host.md) §6.2.

## Laufender Betrieb

| Intervall | Tätigkeit |
|-----------|-----------|
| täglich | Digest lesen, offene Alerts im Dashboard prüfen und quittieren |
| monatlich | Regeln mit vielen False Positives nachjustieren, GeoIP-DB aktualisieren, `fail2ban-client status` auf eigene IPs prüfen |
| quartalsweise | Externer Portscan (nur 80/443/8089 erwartet), Test-Prozedur stichprobenhaft, Restore der Zweitablage testen, Strato-Nextcloud manuell prüfen (Admin-Übersicht, Logs) |
| bei neuer App | [07](07-anleitung-apps-anbinden.md) durchgehen, Checkliste abhaken |

## Risiken und offene Punkte

| Punkt | Umgang |
|-------|--------|
| Dashboard sieht Proxy-IP statt Client-IP, 2FA-Ausnahme könnte für das Internet greifen | P0, vor allem anderen |
| fail2ban sperrt eigene Nutzer (Polling-403, DAV-401) | `nginx-sec-auth` nur auf Login-Pfade, erste Woche nur protokollieren |
| fail2ban sperrt den eigenen Haushalt (Hairpin über WAN-IP) | `ignorecommand` mit DynDNS-Auflösung, `ignoreip` mit LAN |
| fail2ban sperrt nie (Zeitzone) | `%%z` im `datepattern`, Akzeptanztest mit `fail2ban-regex` |
| Kompromittierte App fälscht Events oder kürzt das Host-Journal | Ein Verzeichnis pro App, `app` aus dem Pfad, Host-Journal in eigenem Verzeichnis |
| Collector liest Dashboard-Secrets | Eigene Verzeichnisse `seclog-secrets`/`seclog-state` |
| Geheimnisse oder Dateinamen in Pfaden und sudo-Kommandos | Schwärzen im Normalizer, Akzeptanztests in P2 |
| Details in Mails beim Provider | Mails nur mit Zusammenfassung und Link |
| Proxy-Upstream der Heim-Nextcloud zeigt auf `.54` | In P1 prüfen und korrigieren |
| Host-OS (Debian vs. NixOS) | Snippets sind für beide angegeben. Unter NixOS deklarativ in `configuration.nix` umsetzen |
| Angreifer mit Root auf .41 löscht Logs | Mail-Alerts (bereits verschickt) und Zweitablage. Vollständig verhindern lässt sich das nicht |
| Strato-Nextcloud ohne zentrale Erkennung | Bewusst in Kauf genommen. Nextcloud-eigene Drossel und `suspicious_login`, quartalsweise manuelle Prüfung |
| Zu viele Mails | Mit Profil „Ruhig“ starten. `new_value` erst ab P4 mit 14 Tagen Lernphase |
