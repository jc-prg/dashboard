# 03 – Quellen: Proxy, Host, Nextcloud, FRITZ!Box

Dieses Dokument beschreibt, **was** an jeder Quelle geändert wird und **wie** sie im Collector ankommt.
Pfade beziehen sich auf das Produktivverzeichnis des Proxys `/projects/prod/proxy`. Entwickelt wird in
`/projects/test/proxy`.

| # | Quelle | Datei/Kanal | Normalizer in `seclog` |
|---|--------|-------------|------------------------|
| 1 | nginx-Proxy | `/projects/prod/proxy/log/access.json` | `nginx-json` |
| 2 | Host-Firewall | journald (`FW-WATCH`) → `host/host-journal.jsonl` | `journal` |
| 3 | sshd, sudo | journald → `host/host-journal.jsonl` | `journal` |
| 4 | fail2ban | journald bzw. `/var/log/fail2ban.log` → `host/host-journal.jsonl` | `journal` |
| 5 | Heim-Nextcloud | `nextcloud.log`, `audit.log` (eigenes Log-Verzeichnis) | `nextcloud` |
| 6 | Strato-Nextcloud | **derzeit nicht umgesetzt** (nur Härtung) | – |
| 7 | FRITZ!Box | Push-Mail (ohne Integration) | – |
| – | Eigene Apps | `/var/log/seclog/apps/<app>/<app>.jsonl` | keiner (schreiben SecEvent direkt), siehe [07](07-anleitung-apps-anbinden.md) |

---

## 1. nginx-Proxy

Der Proxy ist der zentrale Aussichtspunkt. Heute fehlen im Log der vHost, die Antwortzeiten, der
Upstream und der Rate-Limit-Status, und es gibt keine Datei, die fail2ban lesen könnte.

### 1.1 JSON-Logformat (`config/nginx/nginx.conf`, im `http`-Block)

```nginx
# security log (JSON lines) - read by fail2ban and seclog
# NOTE: field order matters for fail2ban filters (ts, src_ip first)
log_format sec_json escape=json
  '{"v":1,"ts":"$time_iso8601","src_ip":"$remote_addr",'
  '"vhost":"$host","method":"$request_method","uri":"$request_uri",'
  '"status":$status,"bytes":$body_bytes_sent,"rt":$request_time,'
  '"ua":"$http_user_agent","referer":"$http_referer",'
  '"upstream":"$upstream_addr","upstream_status":"$upstream_status",'
  '"urt":"$upstream_response_time","limit_req":"$limit_req_status",'
  '"tls":"$ssl_protocol","request_id":"$request_id"}';

access_log /dev/stdout main;                       # unchanged: docker logs
access_log /var/log/nginx/access.json sec_json;    # new: security log
```

Anmerkungen:
- `$request_uri` enthält Query-Strings. Das ist für die Scanner-Erkennung nützlich, es können aber Tokens
  darin stehen. Deshalb gilt: Die **Datei** bleibt nur 14 Tage auf dem Host (Logrotate). Der **Collector**
  speichert nur `path` ohne Query und setzt `data.has_query=true`.
- Der Default-Server (`00-default.conf`) lehnt fremde SNI schon beim Handshake ab. Diese Verbindungen
  erzeugen **keine** Logzeile. Port-80-Zugriffe mit fremdem Host (Antwort 444) werden dagegen geloggt.
  Sie sind gute Scanner-Indikatoren.
- Das Error-Log bleibt auf stderr. Rate-Limit-Treffer sind über `status=429` und `limit_req=REJECTED`
  bereits im Access-Log enthalten.
- **Zeitzone:** `$time_iso8601` enthält den Offset der Container-Zeitzone. Der nginx-Container läuft
  vermutlich in UTC (`+00:00`). Das ist in Ordnung, **solange** der fail2ban-Filter den Offset auswertet
  (`%%z`, siehe 4.1). Ohne Offset-Auswertung liest fail2ban die Zeit als Ortszeit, alle Treffer wirken
  eine Stunde alt, liegen außerhalb von `findtime` – und es wird **nie** gesperrt. Optional zusätzlich
  `TZ=Europe/Berlin` im Proxy-Container setzen, damit die Datei für Menschen lesbarer ist.

### 1.2 Request-ID an die Backends (`config/templates/domain.conf`, alle `location`-Templates)

```nginx
proxy_set_header X-Request-ID ${D}request_id;
```

Die vorhandenen Header `X-Real-IP` und `X-Forwarded-For` (wird mit `$remote_addr` überschrieben,
nicht angehängt) bleiben, wie sie sind. Das ist gut so: Ein Client kann keine falsche IP einschleusen.

### 1.3 Log-Volume (`docker-compose.yml`)

Der Container ist `read_only`. Er braucht daher einen beschreibbaren Bind-Mount:

```yaml
    volumes:
      # ... existing mounts ...
      - ${NGINX_LOGS:-./log}:/var/log/nginx     # writable: access.json for fail2ban/seclog
```

`.env.sample` bekommt `NGINX_LOGS=./log`. `log/` steht schon in `.gitignore`. Das Verzeichnis muss für
den nginx-Master (root im Container) beschreibbar und für den Collector (Gruppe `seclog`, GID 1500)
lesbar sein:

```bash
mkdir -p log && chgrp seclog log && chmod 2750 log   # setgid: new files inherit group seclog
```

nginx legt `access.json` mit Modus `0644` an. Ohne `chgrp` bleibt das Verzeichnis `root:root` und der
Collector kann die Datei nicht öffnen.

### 1.4 Logrotate (Host)

```conf
# /etc/logrotate.d/proxy-seclog
/projects/prod/proxy/log/*.json {
    daily
    rotate 14
    compress
    delaycompress
    missingok
    notifempty
    copytruncate
}
```

`copytruncate` statt Umbenennen + `USR1`: Die nginx-Worker (User `nginx`) öffnen die Logs nach einem
`USR1` selbst neu und kommen nicht in `log/` (2750, Gruppe `seclog`). Sie schrieben deshalb nach jeder
Rotation in `access.json.1` weiter, und `seclog`/fail2ban sahen eine leere `access.json`. Mit
`copytruncate` behält nginx seine Datei, ein Containername wird nicht gebraucht.

NixOS-Variante: `services.logrotate.settings."/projects/prod/proxy/log/*.json" = { frequency = "daily"; rotate = 14; compress = true; delaycompress = true; copytruncate = true; };`

### 1.5 Einbindung in `create`/`start`

- `nginx.conf` wird direkt gemountet und nicht von `./create` generiert. Die Änderung wirkt nach
  `./start` (Restart mit vorgeschaltetem `nginx -t`).
- Die Änderung in `domain.conf` wirkt erst nach `./create`, weil die vHosts neu erzeugt werden.
- README des Proxys anpassen: Rate-Limit-Werte (burst 300, conn 100) und den neuen Log-Pfad dokumentieren.

### 1.6 Was der Collector daraus macht (Normalizer `nginx-json`)

Vor der Zuordnung entfernt der Normalizer den Query-String und schwärzt sensible Pfadsegmente
(Nextcloud-Freigabe-Tokens, WebDAV-Dateipfade, siehe [02](02-event-schema.md), „Regeln für die Felder“).

| Bedingung | Event |
|-----------|-------|
| Pfad passt auf Scanner-Liste (siehe Regeln) | `http.scan` |
| `status.php` / `ocs/v[12].php/cloud/capabilities` mit 404 | `http.recon` |
| `status=401` | `http.unauthorized` |
| `status=403` | `http.forbidden` |
| `status=429` oder `limit_req=REJECTED` | `http.ratelimited` |
| `status>=500` | `http.error` |
| alles andere | kein Event, nur `stats_hourly` |

---

## 2. Host-Firewall: unerwartete Ports (FW-WATCH)

Ziel: Jede Verbindung **von außen** auf einen anderen Port als 80/443 fällt auf. Ursache wäre eine
vergessene oder versehentliche Portfreigabe in der FRITZ!Box (vgl. F-03 FTP, F-08 Port 3000).

Die Regel hängt am `prerouting`-Hook **vor** dem Docker-DNAT. So greift sie auch für veröffentlichte
Container-Ports:

```nft
# /etc/nftables.d/seclog-watch.nft  (NixOS: networking.nftables.tables.seclog)
table inet seclog {
  set lan4 { type ipv4_addr; flags interval; elements = { 192.168.1.0/24, 127.0.0.0/8, 172.16.0.0/12 } }

  chain pre {
    type filter hook prerouting priority -150; policy accept;
    # only log, never drop - blocking is done by the real firewall
    # tcp: nur Verbindungsversuche (SYN ohne ACK), siehe unten
    ct state new ip saddr != @lan4 tcp flags & (syn | ack) == syn tcp dport != { 80, 443 } \
      limit rate 10/minute log prefix "FW-WATCH " level warn
    ct state new ip saddr != @lan4 udp dport != { 53, 123, 5353 } \
      limit rate 10/minute log prefix "FW-WATCH " level warn
  }
}
```

- Port 8089 (TR-069, F-01) endet **auf der FRITZ!Box** und erreicht den Server nie. Er ist von hier aus
  **nicht beobachtbar**, siehe Abschnitt 7.
- **Hairpin-NAT:** Rufen Geräte im LAN die öffentlichen Namen auf, kann je nach FRITZ!Box-Verhalten die
  öffentliche IP als Quelle erscheinen. Die eigene WAN-IP ist dynamisch. Der Collector markiert deshalb
  Events, deren `src_ip` der aktuellen WAN-IP entspricht (per DynDNS-Auflösung ermittelt), als `lan`.
- **Nur SYN:** `ct state new` trifft auch verspätete Pakete eigener *ausgehender* Verbindungen
  (ACK/FIN/RST), wenn conntrack die Verbindung schon vergessen hat (`nf_conntrack_tcp_loose=1`), z. B.
  ein später FIN von `imap.example.net` (SPT=993) an einen ephemeren Port (DPT 32768–60999). Die
  FRITZ!Box lässt sie über ihr NAT-Mapping durch – ohne Portfreigabe. Das ist kein Zugriff von außen
  (Anlass: Alarm vom 10.12.2026 von 192.0.2.10 = imap.example.net auf Port 60220), daher loggt die TCP-Regel nur `SYN` ohne `ACK`.
- IPv6: Wenn die FRITZ!Box IPv6-Freigaben für .41 hat, die Regel analog mit `ip6 saddr` ergänzen.

Der Normalizer `journal` macht aus Kernel-Meldungen mit Präfix `FW-WATCH` ein Event `fw.unexpected_port`
(severity **high**, `data.dport`, `data.sport`, `data.proto`; bei TCP zusätzlich `data.flags` und
`data.syn` – `false` heißt: kein Verbindungsaufbau, meist ein verspätetes Antwortpaket, steht dann auch in `msg`).

---

## 3. sshd und sudo (journald → `seclog-journal`)

Unter NixOS (und modernem Debian) liegen sshd- und sudo-Meldungen im Journal, oft ohne `auth.log`.
Eine kleine systemd-Unit exportiert die relevanten Einträge als JSON-Lines in das Verzeichnis, das
`seclog` liest:

```ini
# /etc/systemd/system/seclog-journal.service
[Unit]
Description=Export security-relevant journal entries for seclog
After=systemd-journald.service

[Service]
# cursor file: continue after restart without gaps (systemd >= 242)
ExecStart=/bin/sh -c 'exec journalctl -f -o json --cursor-file=/var/lib/seclog/journal.cursor \
  _SYSTEMD_UNIT=sshd.service + SYSLOG_IDENTIFIER=sudo + SYSLOG_IDENTIFIER=kernel + \
  _SYSTEMD_UNIT=fail2ban.service >> /var/log/seclog/host/host-journal.jsonl'
Restart=always
User=root
StateDirectory=seclog
# hardening
ProtectSystem=strict
ReadWritePaths=/var/log/seclog/host /var/lib/seclog
NoNewPrivileges=yes

[Install]
WantedBy=multi-user.target
```

- Die Cursor-Datei sorgt dafür, dass nach einem Neustart ab dem letzten exportierten Eintrag
  weitergelesen wird. `StateDirectory=seclog` legt `/var/lib/seclog` an, und `ReadWritePaths` gibt es
  trotz `ProtectSystem=strict` frei. Beim allerersten Start ohne Cursor liest `journalctl` das ganze
  Journal. Wer das nicht will, legt die Cursor-Datei vorher mit `journalctl -n 0 --show-cursor` an.
- Die Unit schreibt **nur** in `/var/log/seclog/host/`. App-Verzeichnisse liegen daneben unter
  `/var/log/seclog/apps/`.
- Kernel-Meldungen filtert der Normalizer auf `FW-WATCH`. Alles andere aus `kernel` verwirft er.
- Unter NixOS die Unit als `systemd.services.seclog-journal` deklarieren. `/var/log/seclog/host` und
  `/var/log/seclog/apps` per `systemd.tmpfiles.rules` anlegen (Gruppe `seclog`, Modus `2750` bzw. `2775`).
- Logrotate für `/var/log/seclog/host/*.jsonl /var/log/seclog/apps/*/*.jsonl` mit `copytruncate`,
  `daily` und `rotate 14`.

Erkannte Muster (Normalizer `journal`):

| Journal-Meldung | Event |
|-----------------|-------|
| `Accepted publickey for X from IP` | `ssh.login` (`data.key_fp`) |
| `Failed password` / `Invalid user` / `Connection closed by authenticating user` | `auth.failed` (app `sshd`) |
| `sudo: X : TTY=… ; COMMAND=…` | `priv.sudo` (info). Gespeichert wird nur das Programm (`data.cmd`), **ohne Argumente** |
| `sudo: … authentication failure` / `user NOT in sudoers` | `priv.sudo` (medium) |
| fail2ban `Ban IP` / `Unban IP` (mit Jail-Name) | `f2b.ban` / `f2b.unban` |

---

## 4. fail2ban (Host .41)

fail2ban sperrt aktiv. `seclog` zeigt die Sperren nur an und korreliert sie.

### 4.1 Filter für das JSON-Log

**Nicht** auf alle 401/403 sperren. Im normalen Betrieb entstehen davon viele:
- Das Dashboard pollt mehrere Endpunkte alle paar Sekunden. Ist das 2FA-Cookie abgelaufen, antwortet
  jeder Poll mit `403 2FA_REQUIRED`. Man wäre nach Sekunden selbst gesperrt.
- Nextcloud-Desktop-, Mobil- und DAV-Clients erzeugen routinemäßig 401 (Challenge vor dem Login).

Deshalb zählt `nginx-sec-auth` nur **`POST` auf bekannte Login-Pfade** mit 401/403, dazu die
Passwortprüfung des Dashboards (`GET /api/auth/check` mit 401, das ruft das Login-Formular auf). Brute-Force auf
Nextcloud deckt die Jail `nextcloud` über das Nextcloud-Log ab.

```ini
# /etc/fail2ban/filter.d/nginx-sec-auth.conf
[Definition]
# failed logins only: POST on known login endpoints with 401/403
# add a path here when a new app with its own login is published
failregex = ^\{"v":1,(?:"ts":"[^"]*)?","src_ip":"<HOST>","vhost":"[^"]*","method":"POST","uri":"/(api/login|login|api/auth/2fa/verify)(\?[^"]*)?","status":(401|403),
            ^\{"v":1,(?:"ts":"[^"]*)?","src_ip":"<HOST>","vhost":"dashboard\.example\.com","method":"GET","uri":"/api/auth/check","status":401,
# %%z: the offset must be parsed, otherwise every hit looks 1 h old and nobody is banned
datepattern = "ts":"%%Y-%%m-%%dT%%H:%%M:%%S%%z
```

```ini
# /etc/fail2ban/filter.d/nginx-sec-scan.conf
[Definition]
failregex = ^\{"v":1,(?:"ts":"[^"]*)?","src_ip":"<HOST>",.*"uri":"/(\.env|\.git|\.aws|\.ssh|wp-login\.php|wp-admin|xmlrpc\.php|phpmyadmin|pma|vendor/phpunit|cgi-bin|actuator|server-status|boaform|HNAP1)
            ^\{"v":1,(?:"ts":"[^"]*)?","src_ip":"<HOST>",.*"status":444,
datepattern = "ts":"%%Y-%%m-%%dT%%H:%%M:%%S%%z
```

**Wichtig:** fail2ban schneidet den per `datepattern` gefundenen Zeitstempel (`"ts":"…`) aus der Zeile,
**bevor** `failregex` angewendet wird. Ein verankertes `"ts":"[^"]+"` im Regex trifft deshalb nie (in der
ersten Fassung dieses Konzepts so enthalten, beim Test mit `fail2ban-regex` aufgefallen). Der Teil ist darum
optional: `(?:"ts":"[^"]*)?`.

Der Filter `nginx-sec-auth` hängt an der Feldreihenfolge aus 1.1 (`v`, `ts`, `src_ip`, `vhost`,
`method`, `uri`, `status`). Die Reihenfolge im `log_format` deshalb nicht ändern. Testen mit
`fail2ban-regex /projects/prod/proxy/log/access.json /etc/fail2ban/filter.d/nginx-sec-auth.conf`.

### 4.2 Jails

```ini
# /etc/fail2ban/jail.d/seclog.local
[DEFAULT]
ignoreip  = 127.0.0.1/8 ::1 192.168.1.0/24
# own (dynamic) WAN ip: LAN devices using public names may appear with it (hairpin NAT)
ignorecommand = /etc/fail2ban/is-own-wan-ip.sh <ip>
# proxy publishes ports via docker -> bans must hit the DOCKER-USER chain
banaction = iptables-multiport[chain="DOCKER-USER"]
bantime   = 1h
findtime  = 10m

[nginx-sec-auth]
enabled  = true
filter   = nginx-sec-auth
logpath  = /projects/prod/proxy/log/access.json
port     = http,https
maxretry = 10

[nginx-sec-scan]
enabled  = true
filter   = nginx-sec-scan
logpath  = /projects/prod/proxy/log/access.json
port     = http,https
maxretry = 3
bantime  = 24h

[nextcloud]
enabled  = true
# official filter: https://docs.nextcloud.com/server/latest/admin_manual/installation/harden_server.html
filter   = nextcloud
logpath  = /srv/nextcloud/log/nextcloud.log
port     = http,https
maxretry = 5

[sshd]
enabled  = true
banaction = iptables-multiport
maxretry = 5

[recidive]
enabled  = true
bantime  = 1w
findtime = 1d
maxretry = 3
```

```bash
#!/bin/sh
# /etc/fail2ban/is-own-wan-ip.sh - exit 0 (= ignore) if $1 is our current public ip
wan=$(getent ahostsv4 nextcloud.example.com | awk 'NR==1{print $1}')
[ -n "$wan" ] && [ "$1" = "$wan" ]
```

- **Eigene WAN-IP:** Sie wechselt (DynDNS), passt also nicht in `ignoreip`. Ohne `ignorecommand` sperrt
  ein Ban über Hairpin-Zugriffe den **ganzen Haushalt** aus.
- **Einführung in zwei Schritten:** In der ersten Woche alle neuen Jails nur protokollieren lassen
  (`banaction = dummy`, die Aktion sperrt nichts, fail2ban zählt und meldet aber) und
  `fail2ban-client status <jail>` täglich prüfen. Erst wenn keine eigenen oder familiären IPs
  auftauchen, auf `iptables-multiport[chain="DOCKER-USER"]` umstellen, zunächst mit `bantime = 5m`.
- **Wichtig:** Damit ein Ban über `DOCKER-USER` greift, muss die echte Client-IP am Container ankommen.
  Das ist hier der Fall, weil die FRITZ!Box per Portfreigabe NAT macht und nicht proxyt.
- Hinter iptables-nft oder reinem nftables: `banaction = nftables-multiport` mit passender Chain,
  bzw. unter NixOS `services.fail2ban` mit `jails.*` und `banaction-allports`.
- Mit `fail2ban-client set <jail> banip/unbanip <ip>` lässt sich das per Hand testen.
- Der Nextcloud-Pfad `/srv/nextcloud/log` ist ein Platzhalter, siehe Abschnitt 5.

---

## 5. Heim-Nextcloud (`nextcloud.example.com`, auf .41)

> **Zu prüfen:** In `config_prod` des Proxys zeigt `nextcloud.example.com` noch auf
> `192.168.1.54:9080`. Wenn die Instanz auf .41 läuft, den Upstream in `PROXY_DOMAINS` korrigieren und
> `./create` ausführen.

### 5.1 Echte Client-IP (Voraussetzung für alles Weitere)

Ohne diese Einstellung stehen im Nextcloud-Log nur die Proxy-IP und der Brute-Force-Schutz. Ein fail2ban
würde dann im schlimmsten Fall den **Proxy** sperren.

```php
// config/config.php
'trusted_proxies'       => ['<IP des Proxy-Containers>/32'],  // only the proxy, see below
'forwarded_for_headers' => ['HTTP_X_FORWARDED_FOR'],
'overwriteprotocol'     => 'https',
```

Nur die tatsächliche Absender-IP des Proxys eintragen. Ein ganzes Netz wie `172.16.0.0/12` würde jedem
Container auf dem Host erlauben, per `X-Forwarded-For` eine beliebige IP vorzutäuschen. Welche IP
ankommt, zeigt das Nextcloud-Log vor der Umstellung (`remoteAddr`). Damit sie stabil bleibt, dem
Proxy-Container im Docker-Netz eine feste IP geben (`ipv4_address`).

Prüfen lässt sich das unter Einstellungen → Verwaltung → Übersicht. Es darf keine Warnung zu „reverse proxy
headers“ erscheinen, und im Log muss bei `remoteAddr` die Client-IP stehen.

### 5.2 Logs in ein eigenes Verzeichnis

Den Collector nicht auf das ganze Datenverzeichnis zugreifen lassen, denn dort liegen die Nutzerdateien.
Stattdessen ein separates Log-Volume anlegen:

```php
'log_type'        => 'file',
'logfile'         => '/var/log/nextcloud/nextcloud.log',
'loglevel'        => 2,                         // warning; Login failed is logged at warning level
'log_type_audit'  => 'file',
'logfile_audit'   => '/var/log/nextcloud/audit.log',
'log_rotate_size' => 104857600,                 // 100 MB, Nextcloud rotates itself
```

Im Compose-File der Nextcloud: `- /srv/nextcloud/log:/var/log/nextcloud` (Besitzer `www-data`/UID 33).
`seclog` mountet `/srv/nextcloud/log` read-only.

Der Normalizer übernimmt aus dem Feld `url` nur den geschwärzten Pfad (Freigabe-Tokens, WebDAV-Dateipfade,
siehe [02](02-event-schema.md)). Dateinamen der Nutzer landen nicht in der Datenbank.

### 5.3 Apps aktivieren

```bash
docker exec -u www-data nextcloud php occ app:enable admin_audit
docker exec -u www-data nextcloud php occ app:enable suspicious_login
docker exec -u www-data nextcloud php occ twofactorauth:enforce --on
```

### 5.4 Normalizer `nextcloud`

Nextcloud schreibt JSON pro Zeile (`reqId, level, time, remoteAddr, user, app, method, url, message`).

| Meldung (`message`) | Event |
|---------------------|-------|
| `Login failed: '<user>' (Remote IP: '<ip>')` | `auth.failed` |
| `Bruteforce attempt from <ip> detected` / `throttled` | `auth.locked` |
| audit: `Login successful: "<user>"` | `auth.success` |
| audit: `User created`, `User deleted`, `added to group admin`, `App enabled`, `config` | `admin.change` |
| audit: `Password of user … changed`, `two-factor … disabled` | `account.change` |
| suspicious_login: `Detected a login from a suspicious IP` | `auth.success` mit Tag `suspicious`, severity high |
| `level` ≥ 3 (error) mit `remoteAddr` aus dem WAN | `http.error` (low) |

---

## 6. Strato-Nextcloud (`cloud.example.org/next`, extern)

> **Status: Log-Anbindung derzeit nicht umgesetzt.** Umgesetzt wird nur die Härtung in 6.1. Die
> Strato-Instanz erscheint nicht in `seclog`, nicht in der Security-Ansicht und nicht in den Mails.

Shared Hosting ohne Root bedeutet: kein fail2ban, keine Firewall-Logs und keine Echtzeit. Was trotzdem
geht:

### 6.1 Nextcloud-intern absichern (Pflicht, unabhängig vom Logging)
- Brute-Force-Schutz aktiv lassen (Standard).
- `twofactorauth:enforce --on` setzen. Ohne SSH-Zugang per Admin-UI unter Sicherheit → „Zwei-Faktor-Authentifizierung erzwingen“.
- `admin_audit` und `suspicious_login` aktivieren. „Suspicious Login“ benachrichtigt selbst per
  Nextcloud-Notification bzw. Mail.
- Log-Dateien im Datenverzeichnis: `logfile` und `logfile_audit` wie oben, Pfad innerhalb des Webspace,
  aber **außerhalb** des Web-Roots.

Bis auf Weiteres ist die Erkennung auf dieser Instanz die eingebaute von Nextcloud: Brute-Force-Drossel
und die Benachrichtigung von `suspicious_login`.

### 6.2 Pull in den Collector – derzeit nicht umgesetzt

**Begründung:** Für einen Pull müsste auf .41 ein Zugang gespeichert werden, der bei Strato-Shared-Hosting
in der Regel **Schreibrechte auf den ganzen Webspace** hat (SFTP-Nutzer ohne Nur-Lese-Option) oder
Admin-Rechte in Nextcloud (`logreader` per App-Passwort). Wer .41 übernimmt, hätte damit auch
`cloud.example.org`. Dieses Risiko ist größer als der Nutzen der zusätzlichen Logs.

Mögliche Wege für später, falls sich die Lage ändert (z. B. Strato bietet Nur-Lese-Zugänge oder die
Instanz zieht auf .41 um):
- **SFTP-Pull** mit einem Nur-Lese-Zugang, Offset pro Datei, Normalizer `nextcloud`, Quelle
  `nextcloud-strato` in `source-silent`.
- **Push von Strato aus** per Cron-Skript an `POST /ingest` (siehe [04](04-collector-und-regeln.md)). Dafür
  müsste `seclog` von außen erreichbar sein, was dem Konzept widerspricht. Nur über einen eigenen,
  stark eingeschränkten Proxy-Pfad denkbar.
- **Strato-Access-Logs** als manueller Download mit Normalizer `apache-combined`.

Für keinen dieser Wege gibt es derzeit Code, Konfiguration oder Container-Variablen.

---

## 7. FRITZ!Box

- Unter *System → Push Service*: „Änderungsnotiz“, „Verbindungsinformationen“ und „Ereignisse“ an eine
  Admin-Adresse schicken. Anmeldungen an der Box, Firmware-Updates und Änderungen an Portfreigaben
  fallen so auf.
- Unter *System → Update*: automatische Updates aktivieren. Das ist der wichtigste Schutz für den nicht
  abschaltbaren TR-069-Port 8089 (F-01).
- **Keine Integration in `seclog`.** Die FRITZ!Box bietet kein brauchbares Verbindungs-Log, und
  Push-Mails per IMAP einzulesen lohnt den Aufwand nicht. Optional später: die Mails in einen eigenen
  Ordner filtern.
- Regelmäßige Kontrolle: Ein externer Portscan einmal im Quartal (wie im Assessment) bestätigt, dass nur
  80/443 und 8089 offen sind.
