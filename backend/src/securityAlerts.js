'use strict'

// Item warnings from the security logging: items name the seclog sources they belong to
// (security_sources: app names like "nextcloud-home" or vhosts like "todo.example.com"). Open alerts
// whose events come from such a source become a warning on the item - like the storage warnings.
// The open alerts are fetched from seclog once a minute; when seclog is down, no security warnings.
const SEVERITIES = ['info', 'low', 'medium', 'high', 'critical']
const rankOf = s => SEVERITIES.indexOf(s)

const SECLOG_URL = () => (process.env.SECLOG_URL || 'http://seclog:3002').replace(/\/$/, '')
const POLL_MS = 60 * 1000

// below this severity an alert does not warn on the item (scan-burst is "low" and hits every vhost)
function minSeverity() {
  const v = process.env.SECLOG_ITEM_MIN_SEVERITY
  return SEVERITIES.includes(v) ? v : 'medium'
}

let openAlerts = []
let timer = null

async function refreshSecurityAlerts() {
  const token = process.env.SECLOG_API_TOKEN
  if (!token) { openAlerts = []; return }
  try {
    const r = await fetch(`${SECLOG_URL()}/alerts?status=open&limit=500&sources=1`, {
      headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(5000),
    })
    if (!r.ok) throw new Error(`HTTP ${r.status}`)
    const body = await r.json()
    openAlerts = Array.isArray(body.alerts) ? body.alerts : []
  } catch {
    openAlerts = []          // seclog down: better no warning than a stale one
  }
}

function sourcesOf(item) {
  return Array.isArray(item.security_sources) ? item.security_sources.map(s => String(s).toLowerCase()) : []
}

function getSecurityWarnings(item) {
  const mine = sourcesOf(item)
  if (!mine.length) return []
  const min = rankOf(minSeverity())
  return openAlerts
    .filter(a => rankOf(a.severity) >= min && (a.sources || []).some(s => mine.includes(String(s).toLowerCase())))
    .map(a => ({
      type: 'security',
      alert_id: a.id,
      severity: a.severity,
      message: `Security alert (${String(a.severity).toUpperCase()}): ${a.title}`,
    }))
}

function startSecurityAlertPoller() {
  refreshSecurityAlerts()
  timer = setInterval(refreshSecurityAlerts, POLL_MS)
  timer.unref?.()
}

// tests
function _setOpenAlerts(list) { openAlerts = list }

module.exports = { getSecurityWarnings, refreshSecurityAlerts, startSecurityAlertPoller, _setOpenAlerts }
