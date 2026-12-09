# 06 – Integration ins Dashboard (`/projects/test/dashboard`)

Die Integration folgt den vorhandenen Mustern. Es gibt **keinen Router und keine Plugin-Registry**. Neue
Ansichten sind Modals bzw. Vollbild-Views, die `Dashboard.jsx` per `useState` öffnet und die über einen
Eintrag in `HeaderMenu.jsx` erreichbar sind (Vorbild: `AuditLogModal`).

## Voraussetzung (P0): Client-IP-Kette im Backend korrigieren

Dieser Punkt betrifft das Dashboard **schon heute**, unabhängig vom Security Logging.

**Ist-Zustand:** Aus dem Internet läuft ein Request so: Client → zentraler Proxy (setzt
`X-Forwarded-For` überschreibend auf die Client-IP) → `192.168.1.41:85` → Frontend-nginx
(`proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for`, hängt die Proxy-IP an) → Backend.
Im Backend steht `X-Forwarded-For: <client>, <proxy>`. Mit `app.set('trust proxy', 1)` ist `req.ip`
deshalb die **IP des Proxys**, nicht die des Clients.

**Folgen heute:**
- `apiLimiter` zählt alle Internet-Clients in **einem** Topf. 200 Fehlversuche eines Angreifers in
  15 Minuten sperren auch den eigenen Zugang.
- `isIntranet(req.ip)` prüft die Proxy-IP. Liegt sie in `INTRANET_CIDR` (z. B. weil dort
  `192.168.1.0/24` oder ein Docker-Netz eingetragen ist), entfällt die **2FA für alle Zugriffe aus dem
  Internet**.
- `X-Forwarded-Proto` setzt der Frontend-nginx auf `$scheme`, also `http` (der zentrale Proxy spricht
  HTTP mit Port 85). `req.secure` ist damit `false`, und das 2FA-Cookie (`routes/auth.js`) wird ohne
  `Secure`-Flag gesetzt.

**Umgesetzt (2026-12-09):** Die Client-IP wird im **Frontend-nginx** aufgelöst, nicht über
`trust proxy 2` im Backend. `trust proxy 2` hätte LAN-Clients, die Port 85 direkt ansprechen, erlaubt,
per `X-Forwarded-For: 127.0.0.1` eine Loopback-Adresse vorzutäuschen – und Loopback überspringt die 2FA
immer.

| Datei | Änderung |
|-------|----------|
| `frontend/40-tls-setup.sh` | Erzeugt aus `TRUSTED_PROXY_CIDR` die Datei `conf.d/00-trusted-proxy.conf`: `set_real_ip_from` + `real_ip_header X-Forwarded-For` (Modul realip) und `$forwarded_proto` (Header nur vom vertrauten Proxy). Ungültige Einträge → Container startet nicht |
| `frontend/nginx.conf`, `nginx.https.conf` | `X-Forwarded-For $remote_addr` (überschreiben statt anhängen), `X-Forwarded-Proto $forwarded_proto` (HTTP-Variante) |
| `backend/src/index.js` | bleibt `trust proxy 1`, Kommentar erklärt warum |
| `docker-compose.yml`, `.env.example`, `README.md` | neue Variable `TRUSTED_PROXY_CIDR` |

Getestet mit Wegwerf-Containern: Über den vertrauten Proxy kommt die Client-IP und `https` an. Ein
direkter Client mit gefälschtem `X-Forwarded-For: 127.0.0.1` wird mit seiner echten IP weitergegeben.
Ohne `TRUSTED_PROXY_CIDR` bleibt alles wie bisher (Proxy-IP).

**Noch offen (Deployment):**
- In prod `TRUSTED_PROXY_CIDR` auf die Adresse setzen, mit der der zentrale Proxy beim Frontend
  ankommt (erstes Feld in `docker compose logs frontend`, typischerweise das Gateway von `dashboard_net`).
- prod-`.env`: `INTRANET_CIDR` darf weder diese Adresse noch ein Docker-Netz enthalten.
- Optional: Port 85 per Host-Firewall auf LAN und Proxy beschränken.

**Prüfen:** Nach dem Deployment einen Zugriff über Mobilfunk ansehen. Es muss die Mobilfunk-IP
erscheinen, nicht eine Docker- oder `192.168.1.41`-Adresse, und die 2FA muss abgefragt werden.

## Backend: Proxy-Route `/api/security/*`

Neue Datei `backend/src/routes/security.js`. Sie leitet nur weiter und enthält keine eigene Logik. Damit
gilt automatisch die vorhandene Kette in `backend/src/index.js`: `apiLimiter` → `auth` (Basic-Auth) →
`twoFactorMiddleware()`.

```js
'use strict'
const express = require('express')
const router = express.Router()

const SECLOG_URL = process.env.SECLOG_URL || 'http://seclog:3002'
const TOKEN = process.env.SECLOG_API_TOKEN

// whitelist of forwarded endpoints (no generic passthrough)
const ROUTES = [
  ['get', '/stats'], ['get', '/timeline'], ['get', '/events'], ['get', '/alerts'],
  ['get', '/alerts/:id'], ['post', '/alerts/:id/ack'], ['post', '/alerts/:id/resolve'],
  ['get', '/ip/:ip'], ['get', '/settings'], ['put', '/settings'],
  ['post', '/test-alert'], ['get', '/sources'],
]

// polled endpoints: answer 200 when seclog is down. Every status >= 400 counts towards
// apiLimiter (skipSuccessfulRequests), so a seclog outage must not lock out the dashboard.
const POLLED = new Set(['/stats', '/alerts'])

for (const [method, path] of ROUTES) {
  router[method](path, async (req, res) => {
    const url = SECLOG_URL + req.originalUrl.replace(/^\/api\/security/, '')
    try {
      const r = await fetch(url, {
        method: req.method,
        headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json',
                   'X-Acting-User': req.auth?.user || 'dashboard' },
        body: ['POST', 'PUT'].includes(req.method) ? JSON.stringify(req.body ?? {}) : undefined,
        signal: AbortSignal.timeout(5000),
      })
      res.status(r.status).type('application/json').send(await r.text())
    } catch (err) {
      if (method === 'get' && POLLED.has(path)) return res.json({ available: false })
      res.status(503).json({ error: 'seclog unavailable' })
    }
  })
}

module.exports = router
```

In `index.js` direkt nach den bestehenden Routen:
```js
app.use('/api/security', require('./routes/security'))
```

Das Backend bekommt in `docker-compose.yml` die Variablen `SECLOG_URL` und `SECLOG_API_TOKEN`. Das Token
erzeugt man mit `openssl rand -hex 32` in `.env`. `.env.example` wird um einen Abschnitt „Security logging“
erweitert.

**Das Dashboard als eigene Quelle (Phase 4):**
- `express-basic-auth` bekommt einen `unauthorizedResponse`-Hook bzw. eine kleine Middleware nach dem
  Fehlschlag. Sie ruft `secEvent('auth.failed', …)` auf. Wie das geht, steht in
  [07](07-anleitung-apps-anbinden.md).
- Ebenso `auth.2fa_failed` in `routes/auth.js` (`/2fa/verify`) und `admin.change` bei CRUD und Aktionen.
  Das ist praktisch derselbe Hook wie `auditLog.js`.
- Voraussetzung ist die korrigierte IP-Kette aus P0 (siehe oben). Sonst tragen alle Dashboard-Events
  die IP des Proxys.
- Das Backend bekommt dafür **nur** sein eigenes Verzeichnis gemountet:
  `/var/log/seclog/apps/dashboard:/var/log/seclog` (siehe [07](07-anleitung-apps-anbinden.md) §5).

## Frontend

### Neue Dateien

| Datei | Zweck |
|-------|-------|
| `frontend/src/hooks/useSecurity.js` | Fetch-Funktionen (`stats`, `events`, `alerts`, `alert(id)`, `ack`, `settings`). Polling der `stats` alle 60 s. Gleiches `Authorization: Basic ${token}`-Muster wie `useItems.js`. Bei `{available:false}` zeigt die UI „seclog nicht erreichbar“ |
| `frontend/src/components/SecurityView.jsx` | Vollbild-Ansicht mit Tabs: Übersicht · Alerts · Events · Quellen · Einstellungen |
| `frontend/src/components/security/KpiTiles.jsx` | Kacheln: Events 24 h je Severity, offene Alerts, Bans, Quellenstatus |
| `frontend/src/components/security/Timeline.jsx` | Gestapeltes Balkendiagramm 7 Tage/1 h als **inline SVG** (keine neue Chart-Bibliothek) |
| `frontend/src/components/security/AlertList.jsx` | Offene/quittierte Alerts, Quittieren mit Notiz |
| `frontend/src/components/security/AlertDetail.jsx` | **Detailbericht eines Alerts, Ziel des Mail-Links.** Titel, Schweregrad, Regel, Zeitraum, Trefferzahl, beteiligte IPs (Klick → `IpDetailModal`) und Benutzer, Beispiel-Events, fail2ban-Status, „Was tun?“ (`advice`), Copy-Button für den Sperrbefehl, Quittieren/Schließen. Da die Mail keine Details enthält, muss diese Seite alles zeigen, was für eine Entscheidung nötig ist |
| `frontend/src/components/security/EventTable.jsx` | Filter (Zeitraum, Severity, App, Event, IP, Freitext), Cursor-Paging, Zeile aufklappbar (wie `EntryRow` in `AuditLogModal.jsx`) |
| `frontend/src/components/security/IpDetailModal.jsx` | Alles zu einer IP: Events, Alerts, Bans, Geo, Copy-Button für `fail2ban-client`-Befehl |
| `frontend/src/components/security/SourcesPanel.jsx` | Quellen mit letztem Event, Lag und Fehlern |
| `frontend/src/components/security/AlertSettings.jsx` | Schwellen (MIN/IMMEDIATE), Digest-Zeit, Ruhezeit, Regel-Overrides, Button „Test-Mail“. Empfänger nur als Anzeige (änderbar nur in `.env`) |
| `frontend/src/components/SecurityBadge.jsx` | Header-Ampel mit Anzahl offener Alerts und Farbe der höchsten Severity (Muster `WarningBadge.jsx`) |

### Änderungen an bestehenden Dateien

`HeaderMenu.jsx`: neue Prop `onShowSecurity` und ein Menüeintrag „Security“ neben „Log“.

```jsx
export default function HeaderMenu({ onAddItem, onRefreshStatus, onShowCompose, onShowLog,
                                     onShowSecurity, onExport, onImport, onLogout, ... }) {
  ...
  <MenuItem onClick={() => action(onShowSecurity)} icon={<ShieldIcon />}>Security</MenuItem>
```

`Dashboard.jsx`:
```jsx
import SecurityView from './SecurityView'
import SecurityBadge from './SecurityBadge'
...
const [showSecurity, setShowSecurity] = useState(() => window.location.hash.startsWith('#security'))
...
<SecurityBadge token={token} onClick={() => setShowSecurity(true)} />
<HeaderMenu ... onShowSecurity={() => setShowSecurity(true)} />
...
{showSecurity && <SecurityView token={token} onClose={() => { setShowSecurity(false); history.replaceState(null, '', ' ') }} />}
```

Deep-Links aus der Mail – es wird nur der Hash gelesen, ein Router ist nicht nötig:

| Hash | Ziel |
|------|------|
| `#security/alert/<id>` | `AlertDetail` des Alerts (Sofort-Mail, Test-Mail) |
| `#security/alerts` | Tab „Alerts“ (Sammelmail) |
| `#security` | Tab „Übersicht“ (Digest) |

Ist der Nutzer noch nicht angemeldet, muss der Hash den Login und die 2FA-Abfrage überstehen:
`App.jsx` merkt sich `window.location.hash` beim Start und stellt ihn nach erfolgreichem Login wieder
her. Eine ungültige oder gelöschte Alert-ID zeigt „Alert nicht gefunden“ und den Tab „Alerts“.

### UI-Skizze

```
┌─ jc://dashboard/ ─────────────────────────────────── [● 2 ▲ HIGH]  [≡] ┐
│ Security                                                    [× Schließen] │
│ [Übersicht] [Alerts (2)] [Events] [Quellen] [Einstellungen]   Zeitraum: 24h ▾ │
├──────────────────────────────────────────────────────────────────────────┤
│ ┌ critical ┐ ┌ high ┐ ┌ medium ┐ ┌ low ┐ ┌ offene Alerts ┐ ┌ Bans 24h ┐   │
│ │    0     │ │  1   │ │   14   │ │ 455 │ │       2       │ │    17    │   │
│ └──────────┘ └──────┘ └────────┘ └─────┘ └───────────────┘ └──────────┘   │
│                                                                          │
│ Events / Stunde (7 Tage)                                                 │
│ ▁▁▂▁▁▃▁▁▁▂▇▂▁▁▁▂▁▁▁▃▁▁▁▂▁▁▅▁▁▁  ■ low ■ medium ■ high ■ critical          │
│                                                                          │
│ Offene Alerts                                                            │
│ ▲ HIGH    new-login-origin   christoph@todo von 203.0.113.7 (NL)  14:03 [✓] │
│ ● MEDIUM  auth-bruteforce-ip 41× Fehllogin 198.51.100.4 (todo)    03:12 [✓] │
│                                                                          │
│ Top-IPs (24h)                    │ Quellen                               │
│ 198.51.100.4   212  ⛔ gebannt   │ ✔ proxy             vor 3 s           │
│ 45.13.10.2     180  ⛔ gebannt   │ ✔ todo              vor 12 min        │
│ 203.0.113.7     4               │ ✔ nextcloud-home    vor 2 min         │
│                                  │ ⚠ host              seit 26 h still   │
└──────────────────────────────────────────────────────────────────────────┘
```

Detailbericht (`AlertDetail`, Ziel des Mail-Links):

```
┌─ Security › Alert #123 ───────────────────────────────────── [× Schließen] ┐
│ ▲ HIGH  Login von neuer IP: christoph@nextcloud-home von 203.0.113.7 (NL)    │
│ Regel new-login-origin · 09.12.2026 14:03 · 1 Treffer · Status: offen        │
├──────────────────────────────────────────────────────────────────────────┤
│ IP        203.0.113.7 (NL) · erste Sichtung 13:58 · fail2ban: nicht gesperrt │
│           [IP-Details] [Sperrbefehl kopieren]                               │
│ Benutzer  christoph                                                         │
│                                                                          │
│ Events                                                                    │
│ 14:03:11  auth.success  christoph  POST /login  200                         │
│ 13:58:40  auth.failed   christoph  POST /login  401  (3×)                   │
│                                                                          │
│ Was tun?                                                                  │
│ Warst du das? Dann quittieren. Sonst: Sessions in Nextcloud beenden,         │
│ Passwort ändern, 2FA prüfen, IP sperren.                                    │
│                                                                          │
│ Notiz [______________________]   [✓ Quittieren]  [Schließen]               │
└──────────────────────────────────────────────────────────────────────────┘
```

- Farben nach Severity, einheitlich in Badge, Kacheln, Timeline und Listen: info grau, low blau,
  medium gelb, high orange, critical rot. Dark Mode wie im übrigen Dashboard über Tailwind `dark:`.
- Klick auf eine IP öffnet `IpDetailModal`, Klick auf einen Alert öffnet `AlertDetail`.
- Mobil: Kacheln umbrechen, die Event-Tabelle wird zur Kartenliste.

## Tests (bestehende Toolchains)

- **Backend (Jest + supertest + nock):** `__tests__/security.routes.test.js`. Prüft: Route ist geschützt
  (401 ohne Auth), leitet mit Token weiter (nock auf `http://seclog:3002`), liefert 503, wenn seclog
  nicht erreichbar ist (bei `/stats` und `/alerts` stattdessen 200 mit `{available:false}`), und lässt
  nicht gelistete Pfade nicht durch. Dazu der P0-Test für `req.ip` mit zwei Hops.
- **Frontend (Vitest + Testing Library + msw):** `SecurityView`, `AlertList` (Quittieren),
  `AlertDetail` (Deep-Link `#security/alert/<id>`, auch nach Login), `SecurityBadge` (Farbe/Anzahl),
  `useSecurity` (Polling, `available:false`).
- **seclog:** eigene Jest-Suite. Normalizer mit Fixture-Logzeilen (echte, anonymisierte Zeilen aus nginx,
  Nextcloud und journald), Schwärzen von Pfaden und sudo-Argumenten, UTC-Umrechnung, Regel-Engine
  (Threshold mit Duplikat-Abgleich, Absence, ab P4 Sequence und New Value, mit simulierter Zeit), Tail
  (Rotation, Truncate) und Mail-Entscheidung (Schwellen, Ruhezeit, Cooldown). **Mail-Inhalt:** Test, dass
  `mailText.js` für Alerts mit IP, Benutzer und Pfad im Titel keinen dieser Werte in Betreff oder Text
  ausgibt.
