# 05 – Alerting per E-Mail

## Grundprinzip

Nicht jedes Event erzeugt eine Mail. Eine Mail entsteht nur aus **Alerts**: aus Detektionsregeln oder aus
Klassifizierungsregeln mit `alert: true`. Ob und wann sie verschickt wird, hängt von der **Severity des
Alerts** und den Einstellungen ab.

**Die Mail ist nur ein Hinweis, kein Bericht.** Sie enthält eine kurze Zusammenfassung und einen Link
auf den Detailbericht im Dashboard. Alle Details (IP-Adressen, Benutzernamen, Pfade, Events,
fail2ban-Status, Handlungsempfehlung) gibt es **ausschließlich im Dashboard**, hinter Basic-Auth und 2FA.

Gründe:
- **Weniger Personendaten außer Haus:** Mails liegen beim Mail-Provider, auf mehreren Geräten und in
  Backups. IPs und Benutzernamen gehören dort nicht hin.
- **Kein Lagebild für Dritte:** Wer das Postfach liest, erfährt nicht, welche Konten angegriffen werden
  oder welche IPs gesperrt sind.
- **Eine Quelle der Wahrheit:** Der Alert kann sich nach dem Versand ändern (weitere Treffer, quittiert).
  Das Dashboard zeigt immer den aktuellen Stand.

```
Alert erzeugt ──▶ Severity < MIN?            ──ja──▶ nur Dashboard (mail_state = suppressed)
                      │nein
                      ▼
                  Severity ≥ IMMEDIATE?      ──nein──▶ Digest-Warteschlange (mail_state = digest)
                      │ja
                      ▼
                  Ruhezeit aktiv & < critical? ──ja──▶ Digest bzw. Mail nach Ende der Ruhezeit
                      │nein
                      ▼
                  Cooldown / Stundenlimit ok?  ──nein──▶ zusammenfassen (Sammelmail)
                      │ja
                      ▼
                  Sofort-Mail (mail_state = sent | failed)
```

## Einstellungen

Die Defaults kommen aus `.env`. In der Security-Ansicht unter „Einstellungen“ lassen sich die Schwellen
**überschreiben**. Die Werte werden in `security.db` (Tabelle `settings`) gespeichert und gelten ohne
Neustart. **Ausnahme:** Der Empfänger ist nur über `.env` änderbar. Sonst könnte jemand mit
Dashboard-Zugang die Warnungen unbemerkt auf eine eigene Adresse umleiten.

| Variable / Einstellung | Default | In der UI änderbar | Bedeutung |
|------------------------|---------|:------------------:|-----------|
| `SEC_ALERT_EMAIL` | `TWO_FA_EMAIL` | nein (nur Anzeige) | Empfänger, mehrere Adressen durch Komma getrennt |
| `SEC_DASHBOARD_URL` | – (nötig für Links) | nein | Basis-URL für die Links in den Mails |
| `SEC_ALERT_MIN_SEVERITY` | `medium` | ja | Darunter keine Mail, nur Dashboard |
| `SEC_ALERT_IMMEDIATE_SEVERITY` | `high` | ja | Ab hier Sofort-Mail, darunter Digest |
| `SEC_DIGEST_TIME` | `07:30` | ja | Uhrzeit des Tages-Digests. Leer = kein Digest |
| `SEC_DIGEST_EMPTY` | `true` | ja | Digest auch ohne Alerts senden („Alles ruhig“). Fehlt die Mail, stimmt etwas nicht (Deadman) |
| `SEC_QUIET_HOURS` | leer | ja | z. B. `22:00-07:00`. In der Ruhezeit kommen nur `critical`-Alerts sofort |
| `SEC_ALERT_COOLDOWN_MIN` | `60` | ja | Gleicher Alert (`rule_id + group_key`) höchstens einmal je Cooldown per Mail |
| `SEC_ALERT_MAX_PER_HOUR` | `10` | ja | Sturmschutz. Darüber kommt eine Sammelmail und erst nach Ablauf der Stunde wieder Einzelmails |
| Regel-Override | – | ja | Pro Regel: „nie mailen“, „immer sofort“ oder Severity ändern (z. B. `scan-burst` stummschalten) |

Jede Änderung an den Einstellungen wird als `admin.change` (App `seclog`, mit `acted_by`) gespeichert und
erscheint im nächsten Digest als Hinweis „Alarm-Einstellungen geändert“.

Beispiel-Profile:

| Profil | MIN | IMMEDIATE | Digest | Ruhezeit |
|--------|-----|-----------|--------|----------|
| **Ruhig (empfohlen zum Start)** | medium | high | 07:30 | 22:00–07:00 |
| Wachsam | low | medium | 07:30 | – |
| Nur Notfälle | high | high | – | – |

Die ersten zwei Wochen mit „Ruhig“ starten, danach Schwellen nachjustieren. Ab P4 (Regeltyp
`new_value`) beginnt die 14-tägige Lernphase.

## Mail-Inhalte

### Was in eine Mail darf

| Erlaubt | Nicht erlaubt |
|---------|---------------|
| Schweregrad | IP-Adressen, Länder |
| `summary` der Regel (nur mit `{{app}}`, `{{apps}}`, `{{vhost}}`, `{{count}}`, siehe [04](04-collector-und-regeln.md)) | Benutzernamen, auch versuchte |
| Regel-ID | Pfade, User-Agents, Event-Listen |
| Anzahl Treffer, Zeitraum | fail2ban-Status, Befehle zum Sperren |
| Link auf den Alert im Dashboard | Handlungsempfehlung (`advice`), Tokens, Query-Strings |

`mailText.js` baut die Mails **nur** aus den Feldern `severity`, `rule_id`, `summary`, `count`,
`first_ts`, `last_ts` und `id` des Alerts. Auf `title`, Events oder IP-Daten hat das Modul keinen Zugriff.
So kann kein Detail versehentlich in eine Mail rutschen.

### Sofort-Mail

```
Betreff: [SEC][HIGH] Login von neuer IP (nextcloud-home)

Schweregrad: HIGH
Regel:       new-login-origin
Zeitraum:    09.12.2026 14:03 (1 Treffer)

Details im Dashboard:
https://dashboard.example.com/ctrl/#security/alert/123
```

- Der Link zeigt auf den Detailbericht des Alerts. Er enthält **keine** Tokens, der Login läuft wie
  üblich mit Basic-Auth und 2FA.
- Was zu tun ist, steht im Detailbericht (Feld `advice` der Regel), nicht in der Mail.

### Sammelmail (Sturmschutz)

```
Betreff: [SEC][HIGH] 14 weitere Alerts in der letzten Stunde

Seit 14:10 sind 14 weitere Alerts entstanden (höchste Stufe: HIGH).
Einzelmails sind bis 15:10 pausiert.

Übersicht im Dashboard:
https://dashboard.example.com/ctrl/#security/alerts
```

### Digest

```
Betreff: [SEC] Tagesbericht 09.12.2026 – 2 offene Alerts

Offene Alerts (2)
  MEDIUM  Fehlanmeldungen über Schwelle (todo)       41 Treffer  seit 03:12
  MEDIUM  Login von neuer IP (todo)                   1 Treffer  14:03

Letzte 24 h
  Events: info 812 · low 455 · medium 14 · high 3 · critical 0
  fail2ban: 17 Sperren
  Quellen: alle aktiv   (oder: 1 Quelle ohne Daten)

Details im Dashboard:
https://dashboard.example.com/ctrl/#security
```

Der Digest enthält nur Zählwerte und die `summary`-Zeilen. Top-IPs, Jail-Namen und Quellen-Namen mit
Fehlern stehen in der Übersicht des Dashboards.

## Mailversand (Technik)

- **Gleicher SMTP-Weg wie die 2FA-Mails:** `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`,
  `SMTP_PASS` und `SMTP_FROM`.
- Die Transport-Erzeugung steht heute in `dashboard/backend/src/twoFactor.js` → `sendCodeEmail()`. Sie wird
  in ein Modul `mailer.js` ausgelagert. `createTransport()` liefert den Transport, `sendMail({to, subject,
  text})` verschickt. `twoFactor.js` nutzt danach dieses Modul, und `seclog/src/mailer.js` ist eine
  Kopie mit derselben Schnittstelle. Wenn das doppelt stört, später ein gemeinsames Paket `dashboard/shared/`.
- **Nur Text-Mails.** Kein HTML, keine Bilder, keine Tracking-Elemente.
- **Fehler:** Schlägt der Versand fehl, bekommt der Alert `mail_state = failed`. Nach 5, 15 und 60 Minuten
  folgen bis zu drei neue Versuche. Danach entsteht ein `seclog.error`-Event, und im Dashboard-Header
  erscheint ein Hinweis „Mailversand gestört“.
- **Test:** `POST /api/security/test-alert {severity: "high"}` bzw. der Button in den Einstellungen. Die
  Test-Mail hat dasselbe Format wie eine echte Sofort-Mail und verlinkt auf den Test-Alert.

## Umsetzung P3 – Abweichungen und Präzisierungen

| Thema | Umsetzung |
|-------|-----------|
| Ablauf | `seclog/src/notifier.js` prüft alle 15 s neue Alerts (`mail_state = pending`). Die Entscheidung ist die reine Funktion `decide()` (Ablaufdiagramm oben) |
| `mail_state` | `pending`, `suppressed`, `digest`, `digested`, `quiet`, `cooldown`, `storm`, `sent`, `failed`, `off` (Mail nicht konfiguriert). Im Alert-Detail sichtbar |
| Alte Alerts | Migration 2 setzt Alerts aus P2 auf `suppressed` – nach dem Update kommt keine Mailflut |
| Eskalation | Steigt die Severity eines offenen Alerts (z. B. `medium` → `high`), der nur für den Digest vorgesehen war, wird er neu entschieden |
| Ruhezeit | Alerts bekommen `quiet` und werden am Ende der Ruhezeit normal entschieden (Cooldown, Stundenlimit gelten dann) |
| Sammelmail | Geht 2 min nach Erreichen des Stundenlimits raus und zählt die bis dahin gesammelten Alerts. Weitere Alerts in derselben Stunde bekommen `storm`, aber keine zweite Sammelmail; sie stehen im Digest. Einzelmails ab Ende der Pause wieder |
| Cooldown | Gilt für einen neuen Alert mit gleicher `rule_id + group_key` (ein offener Alert wird ohnehin nur hochgezählt) |
| Regel-Override | Ändert nur die Mail-Entscheidung, nicht die Severity des Alerts. „immer sofort“ überspringt MIN/IMMEDIATE, die Ruhezeit gilt trotzdem |
| Digest | Erster Start nach der Digest-Zeit: erst am nächsten Tag. Schlägt der Versand fehl, neuer Versuch nach 15 min. Enthält zusätzlich „Neue Alerts“ und fehlgeschlagene Alert-Mails |
| „Mailversand gestört“ | Ab dem ersten Fehlschlag (nicht erst nach den Retries), bis zum nächsten erfolgreichen Versand. `GET /alerts` liefert `mail.state`, der Header zeigt „Mail failing“ |
| Test-Alert | `rule_id = test-alert`, wird sofort verschickt (ohne Schwellen, Ruhezeit, Limit), bleibt offen bis zum Schließen und zählt nicht ins Stundenlimit |
| Scrub | `mailText.js` ersetzt zusätzlich alles, was wie eine IPv4/IPv6-Adresse aussieht, durch `[ip]` |
| Einstellungen | Gespeichert werden nur Werte, die von `.env` abweichen – eine spätere `.env`-Änderung wirkt also für alles nicht Überschriebene |

## Zusätzliche Kanäle (später, optional)

Das Konzept ist auf weitere Kanäle vorbereitet: `channels:` in den Einstellungen mit `email` als
Standard. Für alle Kanäle gilt dieselbe Regel wie für Mails: nur Zusammenfassung und Link. Möglich sind:
- **ntfy / Gotify:** Push aufs Handy, sinnvoll für `critical`.
- **Webhook:** z. B. an die todo-App, um automatisch eine Karte „Security-Alert prüfen“ anzulegen.
