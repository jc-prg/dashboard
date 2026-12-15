# 09 – Alerts per Webhook (Security-Check-Skills)

Skills und Skripte, die Sicherheitsprüfungen machen (SSH-Härtung, TLS, Nextcloud-Konfiguration, …),
melden ihre Befunde an das Dashboard. Die Alerts landen in seclog neben den Log-Alerts: gleiche Liste,
Quittieren/Erledigen, Mail-Regeln und Zuordnung zu Items. Jeder Aufruf kann einen ausführlichen
Bericht in Markdown mitbringen, der auf der Detailseite des Alerts angezeigt wird.

## Schlüssel

Security → Settings → **Alert webhook**: ein Schlüssel pro Skill (Name `a-z 0-9 -`, z. B. `ssh-audit`).
Der Schlüssel wird nur beim Anlegen angezeigt; gespeichert ist nur sein SHA-256-Hash
(`config/state/alert-hooks.json`, Modus 600, nicht im Export). Der Name erscheint als Quelle
(`origin`) am Alert und als `app` der Events – so lässt er sich auch als `security_sources` eines
Items eintragen, damit der Alert dort als Warnung erscheint.

## Aufruf

```
POST https://<dashboard>/api/hooks/alerts
X-API-Key: dah_…              (oder Authorization: Bearer dah_…, nie in der URL)
Content-Type: application/json
```

| Feld | Pflicht | Inhalt |
|---|---|---|
| `check` | ja | Name der Prüfung, `A-Z a-z 0-9 _ . -`, max. 48 → Regel `ext.<check>` |
| `target` | nein | geprüftes System, `A-Z a-z 0-9 _ . : -`, max. 64, Standard `default` |
| `status` | nein | `alert` (Standard) oder `ok` |
| `severity` | bei `alert` | `info`, `low`, `medium`, `high`, `critical` |
| `title` | bei `alert` | Kurztext, max. 200 Zeichen |
| `report` | nein | Markdown, max. 256 KB |

- Gleicher `check` + `target`, solange der Alert offen ist: derselbe Alert, `count` +1, der Bericht
  wird durch den neuen ersetzt (ohne `report` bleibt der alte), die Stufe steigt nur.
- `status: "ok"`: der offene Alert zu `check` + `target` wird erledigt (`acked_by` = Schlüsselname,
  Notiz „check passed“). Der nächste Befund öffnet einen neuen Alert.
- Mails: wie bei allen Alerts nach Stufe und Mail-Einstellungen; pro Check einstellbar unter
  „Per rule“ (`ext.<check>`, erscheint nach dem ersten Alert). Die Mail nennt nur
  `Check <check>: <target>` – nie Titel oder Bericht.

Antworten: `201 {id, created: true, url}` neu, `200 {id, created: false, url}` aktualisiert,
`200 {resolved: <id> | null}` bei `ok`, `400 {error, fields}` ungültig, `401` Schlüssel fehlt/falsch,
`413` zu groß, `429` mehr als 30 Aufrufe pro Minute und Schlüssel, `503` seclog nicht erreichbar.

## Beispiel für einen Skill

```bash
# Bericht als Datei erzeugt, JSON mit jq bauen (escaped Zeilenumbrüche und Anführungszeichen)
jq -n --arg title "PermitRootLogin yes on $HOST" --arg target "$HOST" --rawfile report report.md \
  '{check: "ssh-hardening", target: $target, severity: "high", title: $title, report: $report}' |
curl -fsS -X POST "$DASHBOARD_URL/api/hooks/alerts" \
  -H "X-API-Key: $DASHBOARD_ALERT_KEY" -H 'Content-Type: application/json' --data-binary @-

# alles in Ordnung: offenen Alert erledigen
curl -fsS -X POST "$DASHBOARD_URL/api/hooks/alerts" -H "X-API-Key: $DASHBOARD_ALERT_KEY" \
  -H 'Content-Type: application/json' -d "{\"check\":\"ssh-hardening\",\"target\":\"$HOST\",\"status\":\"ok\"}"
```

Den Schlüssel nicht in den Skill schreiben, sondern aus einer Umgebungsvariable oder einer Datei
mit Modus 600 lesen.

## Darstellung und Sicherheit

- Der Bericht ist fremder Text: kein rohes HTML, keine Bilder (nur der Alt-Text – sonst würde der
  Browser externe URLs laden), Links nur `http(s)`, `mailto`, `#…`, in neuem Tab ohne Referrer.
- Auf der Detailseite: Kopieren und „Download .md“. Die Alert-Liste lädt die Berichte nicht mit
  (`has_report`).
- Ablauf: Backend (`routes/hooks.js`, Schlüssel prüfen, Rate-Limit) → seclog
  `POST /external-alerts` mit internem Token und `X-Hook-Name` → `externalAlerts.js`
  (Event `check.alert` / `check.ok` mit `source: hook`, `raiseAlert`, Bericht in `alerts.report`).
  seclog sieht die Schlüssel nie.
