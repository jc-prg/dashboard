'use strict'

// Mail texts (concept 05, "Mail-Inhalte"). A mail is a pointer, not a report: severity, rule id,
// summary, count, period and a link. This module only ever sees the fields picked by pickAlert() -
// never title, events, ips, users or paths - so no detail can slip into a mail by accident.
// scrub() removes anything that still looks like an ip address (defense in depth).

const MAIL_FIELDS = ['id', 'severity', 'rule_id', 'summary', 'count', 'first_ts', 'last_ts']

function pickAlert(alert) {
  return Object.fromEntries(MAIL_FIELDS.map(k => [k, alert[k]]))
}

const IPV4 = /\b(?:\d{1,3}\.){3}\d{1,3}\b/g
// any hex/colon token with at least two colons (times are printed as HH:MM, never with seconds)
const IPV6 = /(?<![\w:.])[0-9a-f]*:[0-9a-f]*:[0-9a-f:.]*[0-9a-f](?![\w:])/gi

function scrub(text) {
  return String(text).replace(IPV4, '[ip]').replace(IPV6, '[ip]')
}

function oneLine(text, max = 90) {
  const s = String(text || '').replace(/\s+/g, ' ').trim()
  return s.length > max ? `${s.slice(0, max - 1)}…` : s
}

function fmt(ts, tz, { date = true, time = true } = {}) {
  const opts = { timeZone: tz }
  if (date) Object.assign(opts, { day: '2-digit', month: '2-digit', year: 'numeric' })
  if (time) Object.assign(opts, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
  return new Intl.DateTimeFormat('de-DE', opts).format(new Date(ts)).replace(',', '')
}

function period(a, tz) {
  const from = fmt(a.first_ts, tz)
  const sameDay = fmt(a.first_ts, tz, { time: false }) === fmt(a.last_ts, tz, { time: false })
  const to = a.last_ts && a.last_ts !== a.first_ts ? ` – ${sameDay ? fmt(a.last_ts, tz, { date: false }) : fmt(a.last_ts, tz)}` : ''
  return `${from}${to} (${a.count} Treffer)`
}

const SEV = s => String(s || '').toUpperCase()

// link into the dashboard; without SEC_DASHBOARD_URL only the hash path with a hint
function link(baseUrl, hash) {
  return baseUrl ? `${baseUrl}/${hash}` : `${hash} (Basis-URL fehlt: SEC_DASHBOARD_URL in der .env setzen)`
}

function finish({ subject, lines }) {
  return { subject: scrub(oneLine(subject, 140)), text: scrub(`${lines.join('\n')}\n`) }
}

// immediate mail (also used for the test alert)
function immediateMail(alert, { baseUrl, tz, test = false }) {
  const a = pickAlert(alert)
  return finish({
    subject: `[SEC][${SEV(a.severity)}]${test ? '[TEST]' : ''} ${oneLine(a.summary)}`,
    lines: [
      ...(test ? ['Dies ist ein Test aus den Security-Einstellungen des Dashboards.', ''] : []),
      `Schweregrad: ${SEV(a.severity)}`,
      `Regel:       ${a.rule_id}`,
      `Zeitraum:    ${period(a, tz)}`,
      '',
      'Details im Dashboard:',
      link(baseUrl, `#security/alert/${a.id}`),
    ],
  })
}

// storm protection: one mail instead of many single mails
function stormMail({ count, since, until, maxSeverity }, { baseUrl, tz }) {
  return finish({
    subject: `[SEC][${SEV(maxSeverity)}] ${count} weitere Alert${count === 1 ? '' : 's'} in der letzten Stunde`,
    lines: [
      `Seit ${fmt(since, tz, { date: false })} sind ${count} weitere Alert${count === 1 ? '' : 's'} entstanden (höchste Stufe: ${SEV(maxSeverity)}).`,
      `Einzelmails sind bis ${fmt(until, tz, { date: false })} pausiert.`,
      '',
      'Übersicht im Dashboard:',
      link(baseUrl, '#security/alerts'),
    ],
  })
}

const pad = (s, n) => (s.length >= n ? s : s + ' '.repeat(n - s.length))

// daily digest: only counts and summary lines
function digestMail({ now, openAlerts, moreOpen = 0, newAlerts, counts, bans, sourceProblems, settingsChanged, mailFailures }, { baseUrl, tz }) {
  const n = openAlerts.length + moreOpen
  const today = fmt(now, tz, { time: false })
  const lines = []
  if (n) {
    lines.push(`Offene Alerts (${n})`)
    for (const raw of openAlerts) {
      const a = pickAlert(raw)
      const since = fmt(a.first_ts, tz, { time: false }) === today ? fmt(a.first_ts, tz, { date: false }) : fmt(a.first_ts, tz)
      lines.push(`  ${pad(SEV(a.severity), 8)} ${pad(oneLine(a.summary, 48), 48)} ${pad(`${a.count} Treffer`, 12)} seit ${since}`)
    }
    if (moreOpen) lines.push(`  … und ${moreOpen} weitere`)
  } else {
    lines.push('Alles ruhig: keine offenen Alerts.')
  }
  lines.push('')
  lines.push('Letzte 24 h')
  lines.push(`  Neue Alerts: ${newAlerts}`)
  lines.push(`  Events: ${['info', 'low', 'medium', 'high', 'critical'].map(s => `${s} ${counts[s] || 0}`).join(' · ')}`)
  lines.push(`  fail2ban: ${bans} Sperre${bans === 1 ? '' : 'n'}`)
  lines.push(`  Quellen: ${sourceProblems ? `${sourceProblems} Quelle${sourceProblems === 1 ? '' : 'n'} ohne Daten oder mit Fehlern` : 'alle aktiv'}`)
  if (mailFailures) lines.push(`  Mailversand: ${mailFailures} Alert-Mail${mailFailures === 1 ? '' : 's'} fehlgeschlagen`)
  if (settingsChanged) lines.push('', 'Hinweis: Die Alarm-Einstellungen wurden geändert (Details in den Events, App seclog).')
  lines.push('', 'Details im Dashboard:', link(baseUrl, '#security'))
  return finish({
    subject: `[SEC] Tagesbericht ${today} – ${n ? `${n} offene${n === 1 ? 'r' : ''} Alert${n === 1 ? '' : 's'}` : 'alles ruhig'}`,
    lines,
  })
}

module.exports = { immediateMail, stormMail, digestMail, pickAlert, scrub, MAIL_FIELDS }
