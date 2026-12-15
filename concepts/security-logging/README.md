# Security Logging – Konzept

**Stand:** 2026-12-09 (überarbeitet nach Review) · **Status:** Konzept (noch nicht umgesetzt)
**Bezug:** Security-Assessment vom 11.10.2026 (`Bericht`, `Findings`) und Notiz „Idee – Security Logging“

## Worum es geht

Das externe Assessment hat gezeigt: Die Angriffsfläche ist inzwischen deutlich kleiner. Zugriffe werden aber
**kaum ausgewertet**. Der nginx-Proxy schreibt nur nach stdout, ohne vHost-Feld. Es gibt kein fail2ban und
keine Korrelation über Quellen hinweg, und niemand wird alarmiert.

Dieses Konzept beschreibt ein **schlankes, selbst betriebenes Security Logging**. Es hat vier Teile:

1. **Sammeln:** Verdächtige Zugriffe kommen aus dem Proxy, den eigenen Apps, dem Host und der
   Heim-Nextcloud. Alle Quellen liefern ein **einheitliches Event-Format** (SecEvent v1). Die
   Strato-Nextcloud wird **derzeit nicht angebunden** (siehe unten).
2. **Auswerten:** Ein kleiner Collector-Dienst `seclog` im Dashboard-Stack erkennt Muster per Regeln
   (Schwellwerte, Sequenzen, „neu gesehen“, „Quelle verstummt“).
3. **Anzeigen:** Eine **Security-Ansicht im Dashboard** (`dashboard.example.com`) zeigt Kennzahlen,
   Alerts, Events und Detailinfos pro IP.
4. **Warnen:** Der Collector schickt **E-Mails nach einstellbarem Schweregrad**. Ab einer Stufe kommt
   die Mail sofort, darunter als täglicher Digest. Dedupe und eine Ruhezeit sind eingebaut. Die Mails
   enthalten **nur eine Zusammenfassung und einen Link** auf den Detailbericht im Dashboard, keine IPs,
   Benutzernamen oder Pfade.

Ergänzend **sperrt fail2ban** auffällige IPs automatisch. Erkennen (seclog) und Abwehren (fail2ban)
sind bewusst getrennt.

## Rahmenbedingungen

| Thema | Festlegung |
|-------|------------|
| Server | Proxy (nginx), Dashboard, todo und Heim-Nextcloud laufen auf **192.168.1.41** |
| Perimeter | FRITZ!Box leitet 80/443 an den Proxy auf .41 weiter |
| Externe Instanz | Nextcloud `cloud.example.org/next` bei Strato (Shared Hosting, kein Root). Härtung ja, **Log-Pull derzeit nicht umgesetzt** |
| Ansatz | Eigener schlanker Collector (Node, SQLite) statt Loki/Grafana |
| Mail | Vorhandener SMTP-Transport des Dashboards (`SMTP_*`) |

## Dokumente

| Datei | Inhalt |
|-------|--------|
| [01-architektur.md](01-architektur.md) | Komponenten, Datenfluss, Netz/Ports, Architekturskizze |
| [architektur.drawio](architektur.drawio) | Editierbare Architekturskizze (draw.io / diagrams.net) |
| [02-event-schema.md](02-event-schema.md) | SecEvent v1: Felder, Event-Katalog, Schweregrade |
| [03-quellen-proxy-host.md](03-quellen-proxy-host.md) | nginx, Host-Firewall, SSH, fail2ban, beide Nextclouds, FRITZ!Box |
| [04-collector-und-regeln.md](04-collector-und-regeln.md) | Aufbau `seclog`, Regel-Engine, Speicherung, API |
| [05-alerting.md](05-alerting.md) | E-Mail-Warnungen, Schwellen, Digest, Dedupe |
| [06-dashboard-integration.md](06-dashboard-integration.md) | Backend-Route, Frontend-Komponenten, UI-Mockup |
| [07-anleitung-apps-anbinden.md](07-anleitung-apps-anbinden.md) | **Anleitung:** weitere Apps anbinden bzw. anpassen |
| [08-umsetzung-roadmap.md](08-umsetzung-roadmap.md) | Phasen, Aufgaben, Akzeptanzkriterien, Tests |
| [09-webhook-alerts.md](09-webhook-alerts.md) | Alerts mit Markdown-Bericht per Webhook (Security-Check-Skills) |

## Bezug zu den Findings

| Finding | Beitrag des Security Loggings |
|---------|-------------------------------|
| F-01 TR-069 / 8089 | **Nicht** vom Server aus sichtbar, weil der Port auf der FRITZ!Box endet. Abgedeckt nur über FRITZ!Box-Push-Mail und Firmware-Stand (siehe 03, Abschnitt 7) |
| F-03 FTP 21, F-08 Port 3000 | Firewall-Watch auf .41 meldet jeden Zugriff von außen auf andere Ports als 80/443 als **high**. Eine vergessene Portfreigabe fällt damit sofort auf |
| F-04 Proxy | Proxy wird zentraler Aussichtspunkt (JSON-Log mit vHost, Upstream, Rate-Limit-Status) |
| F-12 status.php | Gesperrte Zugriffe (404 durch den Snippet `nextcloud.conf`) werden als `http.recon` gezählt |
| F-16 Nextcloud Strato | Nur Härtung (2FA erzwingen, `suspicious_login`, Brute-Force-Schutz). Der Pull der Strato-Logs ist **derzeit nicht umgesetzt** (siehe 03, Abschnitt 6) |
| Offene Innen-Härtung | SSH-, sudo- und Admin-Aktionen landen im Audit-Trail |

## Roadmap (Kurzfassung)

| Phase | Inhalt | Nutzen sofort |
|-------|--------|---------------|
| P0 | Client-IP-Kette im Dashboard korrigieren (`trust proxy`, `INTRANET_CIDR`, Secure-Cookie) | Behebt ein bestehendes Problem, Voraussetzung für alles Weitere |
| P1 | Proxy-JSON-Log und fail2ban (erst eine Woche nur protokollieren) | Automatisches Sperren, auswertbare Logs |
| P2 | Collector, SQLite, Security-Ansicht, Heim-Nextcloud (`classify`, `threshold`, `absence`) | Überblick im Dashboard |
| P3 | Mail-Alerting (Zusammenfassung + Link) | Aktive Warnung |
| P4 | Regeltypen `sequence`/`new_value`, App-Anbindung (todo, Dashboard selbst) | Erkennung auf Anwendungsebene |
| P5 | Logs zusätzlich auf zweites System, Strato-Härtung (ohne Log-Pull) | Manipulationsschutz |

Details stehen in [08-umsetzung-roadmap.md](08-umsetzung-roadmap.md).

## Änderungen nach dem Review (2026-12-09)

| Thema | Änderung | Dokument |
|-------|----------|----------|
| Client-IP im Dashboard | Heute ist `req.ip` die IP des zentralen Proxys. Neue Phase P0 | 06, 08 |
| fail2ban sperrt eigene Nutzer | `nginx-sec-auth` nur noch für `POST` auf Login-Pfade, eigene WAN-IP per `ignorecommand` ausgenommen, erste Woche nur protokollieren | 03, 08 |
| Zeitzone | `datepattern` mit `%z`, alle Zeitstempel werden beim Einlesen nach UTC umgerechnet | 02, 03, 04 |
| Rechte | `seclog` mountet nicht mehr `config/secrets` und `config/state`, sondern eigene Verzeichnisse. Jede App bekommt nur ihr eigenes Unterverzeichnis, `app` ergibt sich aus dem Pfad | 01, 04, 07 |
| Geheimnisse / Personendaten | sudo-Kommandozeilen und Nextcloud-Share-Tokens/WebDAV-Pfade werden geschwärzt | 02, 03 |
| Strato-Nextcloud | Log-Pull per SFTP **derzeit nicht umgesetzt** (Schreibzugriff auf den ganzen Webspace wäre auf .41 gespeichert) | 03, 04, 08 |
| Mails | Nur Zusammenfassung + Link, Details ausschließlich im Dashboard. Empfänger nicht per UI änderbar | 05, 06 |
| Regeln | Doppelzählung Proxy/App per `request_id` entfernt, wirkungslose Regel `lan-noise` gestrichen | 04 |
| Umfang P2 | `sequence` und `new_value` nach P4 verschoben | 08 |
