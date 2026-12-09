'use strict'

const { maxSeverity, render, SEV_RANK } = require('./util')
const { SUMMARY_PLACEHOLDERS } = require('./rules/loader')

const MAX_SAMPLES = 50
const ESCALATE_FROM = ['digest', 'digested', 'suppressed', 'cooldown', 'storm']

function mergeSamples(existing, add) {
  const ids = [...existing, ...add.filter(id => !existing.includes(id))]
  if (ids.length <= MAX_SAMPLES) return ids
  return [...ids.slice(0, 10), ...ids.slice(-(MAX_SAMPLES - 10))]   // keep the first and the latest
}

// mail summary: only the allowed placeholders, everything else is removed (defense in depth,
// the loader already rejects such rules)
function renderSummary(template, vars, fallback) {
  const safe = Object.fromEntries(SUMMARY_PLACEHOLDERS.map(k => [k, vars[k]]))
  return render(template || fallback, safe)
}

// One open alert per rule + group: further hits raise count/last_ts (concept 04, "Aggregieren").
// -> { id, created }
function raiseAlert(db, { ruleId, groupKey, severity, title, summary, ts, eventIds = [], count = 1, increment = true }) {
  const open = db.prepare("SELECT * FROM alerts WHERE rule_id = ? AND group_key = ? AND status = 'open'").get(ruleId, groupKey)
  if (open) {
    const samples = mergeSamples(JSON.parse(open.event_ids || '[]'), eventIds)
    const newSeverity = maxSeverity(open.severity, severity)
    // escalation: an alert that was only meant for the digest is decided again with the higher severity
    const remail = SEV_RANK[newSeverity] > SEV_RANK[open.severity] && ESCALATE_FROM.includes(open.mail_state)
    db.prepare(`UPDATE alerts SET count = ?, last_ts = ?, severity = ?, title = ?, event_ids = ?${remail ? ", mail_state = 'pending'" : ''} WHERE id = ?`).run(
      increment ? open.count + 1 : Math.max(open.count, count),   // count: the caller's new total
      ts > open.last_ts ? ts : open.last_ts,
      newSeverity,
      title,
      JSON.stringify(samples),
      open.id,
    )
    return { id: open.id, created: false }
  }
  const r = db.prepare(`INSERT INTO alerts (rule_id, group_key, severity, title, summary, first_ts, last_ts, count, event_ids)
                        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(ruleId, groupKey, severity, title, summary, ts, ts, count, JSON.stringify(mergeSamples([], eventIds)))
  return { id: Number(r.lastInsertRowid), created: true }
}

function setStatus(db, id, status, { by = null, note = null, now = new Date().toISOString() } = {}) {
  const alert = db.prepare('SELECT * FROM alerts WHERE id = ?').get(id)
  if (!alert) return { error: 'not found', code: 404 }
  if (alert.status === status) return { error: `already ${status}`, code: 409 }
  if (alert.status === 'resolved') return { error: 'already resolved', code: 409 }
  // a newer open alert for the same rule+group would collide with the unique index - only for
  // re-opening, which is not offered; ack/resolve always leave 'open'
  db.prepare('UPDATE alerts SET status = ?, acked_by = ?, acked_at = ?, note = COALESCE(?, note) WHERE id = ?')
    .run(status, by, now, note, id)
  return { alert: db.prepare('SELECT * FROM alerts WHERE id = ?').get(id) }
}

module.exports = { raiseAlert, setStatus, renderSummary, mergeSamples }
