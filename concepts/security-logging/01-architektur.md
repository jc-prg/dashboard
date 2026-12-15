# 01 – Architektur

## Leitideen

- **Mehrere Aussichtspunkte (Defense in Depth):** Perimeter, Proxy, Anwendung, Host und Nextcloud sehen
  jeweils etwas anderes. Erst die Kombination zeigt, ob ein Zugriff unerlaubt ist.
- **Ein Format für alle:** Jede Quelle wird auf **SecEvent v1** normalisiert ([02](02-event-schema.md)).
  Regeln und UI kennen nur dieses Format.
- **Dateien als Schnittstelle:** Quellen schreiben JSON-Lines-Dateien, der Collector liest sie read-only.
  Die Apps sind damit nicht vom Collector abhängig. Fällt `seclog` aus, gehen keine Events verloren,
  er liest beim Neustart ab dem gespeicherten Offset weiter.
- **Erkennen und Abwehren getrennt:** `seclog` erkennt und meldet. **fail2ban** sperrt, und zwar direkt auf
  dem Host. Gesperrt wird auch dann, wenn Collector oder Dashboard ausfallen.
- **Minimale Rechte:** Der Collector bekommt nur Lese-Mounts auf Log-Verzeichnisse, keinen Docker-Socket
  und keine Root-Rechte. Er veröffentlicht keine Ports nach außen. Er sieht **nicht** die
  Dashboard-Secrets (`config/secrets`, SSH-Keys), sondern nur sein eigenes `config/seclog-secrets/`.
  Umgekehrt sieht das Backend die Datenbank `security.db` nicht.
- **Jede Quelle schreibt nur ihre eigene Datei:** Eine App bekommt nur ihr Unterverzeichnis
  `/var/log/seclog/apps/<app>/` gemountet. Der Collector leitet `app` aus dem Pfad ab, nicht aus dem
  Event. Eine kompromittierte App kann so weder Events anderer Apps fälschen noch das Host-Journal kürzen.

## Komponenten

| Komponente | Ort | Aufgabe |
|------------|-----|---------|
| FRITZ!Box | Perimeter | NAT, Portfreigabe 80/443 → .41. Eigene Ereignisse per Push-Mail |
| `proxy` (nginx, Container) | .41, `/projects/prod/proxy` | TLS, Rate-Limit, schreibt zusätzlich `log/access.json` (SecEvent-nahes JSON) |
| Apps (todo, Dashboard-Backend, weitere) | .41 | Schreiben eigene SecEvents nach `/var/log/seclog/apps/<app>/<app>.jsonl` |
| Heim-Nextcloud | .41 | `nextcloud.log` und `audit.log` (`admin_audit`) in eigenem Log-Verzeichnis |
| Host .41 | OS | nftables-Watch (`FW-WATCH`), sshd/sudo (journald), fail2ban |
| `seclog-journal` (systemd-Unit) | .41 Host | Exportiert relevante journald-Einträge als JSON-Lines nach `/var/log/seclog/host/host-journal.jsonl` |
| **fail2ban** | .41 Host | Liest `access.json`, Nextcloud-Log und sshd. Sperrt per `DOCKER-USER`/`INPUT` |
| **`seclog`** (neu, Container) | .41, Dashboard-Stack | Tail, Normalisierung, Regeln, SQLite, Alerts, Mail, interne API |
| Dashboard-Backend | .41, Dashboard-Stack | Leitet `/api/security/*` an `seclog` weiter (hinter Basic-Auth und 2FA) |
| Dashboard-Frontend | .41, Dashboard-Stack | Security-Ansicht und Alert-Badge im Header |
| SMTP (Strato) | extern | Versand der Warn-Mails (nur Zusammenfassung + Link) |
| Strato-Nextcloud `cloud.example.org/next` | extern | **Derzeit nicht angebunden.** Nur Härtung, siehe [03](03-quellen-proxy-host.md) §6 |
| Zweitablage (NAS/extern) | optional | Tägliche Kopie der Events/Logs, gegen Löschen nach Kompromittierung |

## Architekturskizze

Die editierbare Fassung liegt in [architektur.drawio](architektur.drawio) (öffnen mit diagrams.net oder dem
draw.io-Plugin in VS Code/Obsidian). Die Mermaid-Fassung hier rendert direkt in GitHub, Gitea und Obsidian.

```mermaid
flowchart LR
  subgraph INET[Internet]
    ATT([Clients / Angreifer])
    SMTP[(SMTP Strato)]
    subgraph STRATO[Strato Shared Hosting]
      NCX[Nextcloud cloud.example.org/next<br/>nicht angebunden]
    end
  end

  FB[FRITZ!Box<br/>NAT 80/443 → .41<br/>Push-Mail Ereignisse]

  subgraph HOST[Server 192.168.1.41]
    direction LR
    NFT[nftables FW-WATCH<br/>Ports ≠ 80/443]
    PX[proxy nginx<br/>log/access.json]
    subgraph APPS[Apps]
      TODO[todo<br/>seclog/apps/todo/]
      NCH[Heim-Nextcloud<br/>nextcloud.log / audit.log]
      OTHER[weitere Apps<br/>seclog/apps/APP/]
    end
    JRN[journald<br/>sshd, sudo, kernel FW-WATCH]
    SJ[seclog-journal<br/>systemd-Unit]
    F2B[fail2ban<br/>Jails: nginx-sec, nextcloud,<br/>sshd, recidive]

    subgraph DASH[Dashboard-Stack dashboard_net]
      SEC[seclog Collector<br/>Tail · Normalizer · Regeln<br/>Alerts · Mailer]
      DB[(SQLite<br/>security.db)]
      BE[backend<br/>/api/security/* Proxy<br/>Basic-Auth + 2FA]
      FE[frontend<br/>Security-Ansicht]
    end
  end

  NAS[(Zweitablage<br/>NAS / extern)]
  ADMIN([Admin<br/>Browser + Mail])

  ATT -->|HTTPS| FB -->|80/443| PX
  FB -. andere Ports .-> NFT
  NFT --> JRN
  PX -->|HTTP + X-Forwarded-For<br/>X-Request-ID| TODO & NCH & OTHER
  PX -->|dashboard.example.com<br/>→ .41:85| FE
  JRN --> SJ
  PX -- access.json --> F2B
  NCH -- nextcloud.log --> F2B
  JRN -- sshd --> F2B
  F2B -- fail2ban.log via journald --> SJ

  PX -- access.json ro --> SEC
  TODO -- jsonl ro --> SEC
  OTHER -- jsonl ro --> SEC
  NCH -- logs ro --> SEC
  SJ -- host-journal.jsonl ro --> SEC
  SEC <--> DB
  BE -->|HTTP intern + Token| SEC
  FE --> BE
  SEC -->|Zusammenfassung + Link| SMTP --> ADMIN
  ADMIN -->|HTTPS| FB
  SEC -. täglicher Export .-> NAS
```

## Datenfluss eines Events

```mermaid
sequenceDiagram
  participant C as Client
  participant P as proxy (nginx)
  participant A as App (todo)
  participant F as fail2ban
  participant S as seclog
  participant M as SMTP
  participant D as Dashboard

  C->>P: POST /api/login (falsches Passwort)
  P->>A: weitergeleitet, X-Forwarded-For, X-Request-ID
  A-->>P: 401
  A->>A: secEvent("auth.failed") → todo.jsonl
  P->>P: access.json (status 401, request_id)
  F->>P: liest access.json, ab 10× POST-Login-401 in 10 min: Ban
  S->>S: tail todo.jsonl + access.json, normalisieren, nach request_id zusammenführen
  S->>S: Regel auth-bruteforce-ip: 10× in 5 min → Alert medium
  S->>M: Mail mit Zusammenfassung + Link (sofort oder Digest)
  D->>S: Link öffnen → GET /api/security/alerts/:id (über backend, mit 2FA)
```

Über die `request_id` lassen sich Proxy- und App-Event eines Requests verknüpfen. Der Collector zählt
ein Proxy-401 nicht zusätzlich, wenn es zur selben `request_id` schon ein App-Event gibt.

## Netz und Ports

| Verbindung | Port | Sichtbarkeit |
|------------|------|--------------|
| Internet → FRITZ!Box → proxy | 80, 443 | öffentlich (wie bisher) |
| backend → seclog | 3002/tcp | nur `dashboard_net`, **nicht** veröffentlicht |
| seclog → SMTP | 465/587 ausgehend | – |
| Syslog-Eingang (optional, für spätere Remote-Quellen) | 5514/tcp | nur LAN, standardmäßig **aus** |

Das Frontend erreicht `seclog` nie direkt. Alles läuft über das Backend und damit über die vorhandene
Auth-Kette (Rate-Limit → Basic-Auth → 2FA).

**Client-IP-Kette zum Dashboard:** Client → zentraler Proxy (setzt `X-Forwarded-For` = Client-IP) →
`192.168.1.41:85` → Frontend-nginx (hängt die Proxy-IP an) → Backend. Das Backend muss deshalb **zwei**
Hops vertrauen (`trust proxy 2`). Mit dem heutigen Wert `1` ist `req.ip` für alle Zugriffe aus dem
Internet die IP des Proxys. Das betrifft Rate-Limit, 2FA-Intranet-Ausnahme und später die SecEvents.
Details und Prüfung in [06](06-dashboard-integration.md).

## Warum ein eigener Container und nicht im Dashboard-Backend?

- **Rechte trennen:** `seclog` braucht Lesezugriff auf Logs (Proxy, Nextcloud, Journal-Export).
  Das Backend hat schon SSH-Keys und optional den Docker-Socket. Diese Rechte sollen nicht in einem Prozess
  zusammenkommen. Deshalb teilen sich beide Container auch keine Volumes: `seclog` nutzt
  `config/seclog-secrets/` und `config/seclog-state/`, nicht `config/secrets/` und `config/state/`.
- **Robustheit:** Ein hängender Tail oder eine große Regelauswertung bremst das Dashboard nicht aus.
  Beide Dienste lassen sich getrennt neu starten.
- **Gleiches Ökosystem:** Node, Express und nodemailer wie im Backend. Der Code liegt im selben Repo
  (`dashboard/seclog/`) und nutzt dieselbe `.env`.

## Mengengerüst und Speicher

- Der Proxy liefert **alle** Requests als JSON-Datei. fail2ban braucht sie vollständig.
- `seclog` speichert davon **nur auffällige Requests** als Event (Status ≥ 400, Scanner-Pfade,
  Auth-Endpunkte, Rate-Limit). Für alle übrigen Requests führt er **stündliche Zähler**
  (`stats_hourly`: Requests, Fehler, eindeutige IPs pro vHost).
- Schätzung für einen privaten Server: einige tausend Events pro Tag, bei 90 Tagen Aufbewahrung also
  deutlich unter 500 MB SQLite.
