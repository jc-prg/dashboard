'use strict'

// Alerts from the webhook of the dashboard (POST /api/hooks/alerts): security-check skills report
// findings with a Markdown report. The dashboard backend checks the API key and passes its name
// (hook) - seclog never sees the keys.
//
// One open alert per check + target (rule_id "ext.<check>", group_key = target): a repeated report
// raises count, replaces the report, severity only rises. status "ok" resolves the open alert.
// The mail summary is built here from check and target only - no free text of the caller (title,
// report) reaches a mail (mailText.js only sees the summary).

const { transaction } = require('./db')
const { raiseAlert } = require('./alerts')
const { SEVERITIES } = require('./util')

const CHECK_RE = /^[A-Za-z0-9_.-]{1,48}$/
const TARGET_RE = /^[A-Za-z0-9_.:-]{1,64}$/
const HOOK_RE = /^[a-z0-9-]{1,32}$/
const MAX_TITLE = 200
const MAX_REPORT = 256 * 1024

// -> { value } | { errors: { field: message } }
function validate(body, hook) {
  const errors = {}
  const b = body && typeof body === 'object' && !Array.isArray(body) ? body : {}
  if (!HOOK_RE.test(hook || '')) errors.hook = 'missing or invalid hook name'
  if (typeof b.check !== 'string' || !CHECK_RE.test(b.check)) errors.check = 'required, 1-48 of A-Z a-z 0-9 _ . -'
  const target = b.target === undefined || b.target === null || b.target === '' ? 'default' : b.target
  if (typeof target !== 'string' || !TARGET_RE.test(target)) errors.target = 'optional, 1-64 of A-Z a-z 0-9 _ . : -'
  const status = b.status === undefined ? 'alert' : b.status
  if (!['alert', 'ok'].includes(status)) errors.status = 'alert or ok'
  if (status === 'alert') {
    if (!SEVERITIES.includes(b.severity)) errors.severity = `required, one of ${SEVERITIES.join(', ')}`
    if (typeof b.title !== 'string' || !b.title.trim()) errors.title = 'required'
    else if (b.title.length > MAX_TITLE) errors.title = `at most ${MAX_TITLE} characters`
  }
  if (b.report !== undefined && b.report !== null) {
    if (typeof b.report !== 'string') errors.report = 'Markdown text'
    else if (Buffer.byteLength(b.report, 'utf8') > MAX_REPORT) errors.report = `at most ${MAX_REPORT / 1024} KB`
  }
  if (Object.keys(errors).length) return { errors }
  return {
    value: {
      hook, check: b.check, target, status,
      severity: b.severity, title: status === 'alert' ? b.title.replace(/\s+/g, ' ').trim() : null,
      report: typeof b.report === 'string' && b.report.trim() ? b.report : null,
    },
  }
}

const ruleIdOf = check => `ext.${check}`

// -> alert: { id, created } | ok: { resolved: id | null }
function reportExternal(db, collector, { hook, check, target, status, severity, title, report }, now = Date.now()) {
  const ts = new Date(now).toISOString()
  const ruleId = ruleIdOf(check)
  return transaction(db, () => {
    const base = { v: 1, ts, source: 'hook', host: null, app: hook, tags: [], data: { check, target } }
    if (status === 'ok') {
      collector.ingest({ ...base, event: 'check.ok', severity: 'info', msg: `check ${check} passed (${target})` }, { detect: false })
      const open = db.prepare("SELECT id FROM alerts WHERE rule_id = ? AND group_key = ? AND status = 'open'").get(ruleId, target)
      if (!open) return { resolved: null }
      db.prepare("UPDATE alerts SET status = 'resolved', acked_by = ?, acked_at = ?, note = 'check passed' WHERE id = ?")
        .run(hook, ts, open.id)
      return { resolved: open.id }
    }
    const eventId = collector.ingest({
      ...base, event: 'check.alert', severity, msg: title,
      data: { check, target, report_bytes: report ? Buffer.byteLength(report, 'utf8') : 0 },
    }, { detect: false })
    const r = raiseAlert(db, {
      ruleId, groupKey: target, severity, title, ts,
      summary: target === 'default' ? `Check ${check}` : `Check ${check}: ${target}`,
      eventIds: eventId ? [eventId] : [],
    })
    // a repeat without a report keeps the last one
    if (report) db.prepare('UPDATE alerts SET report = ?, report_ts = ?, origin = ? WHERE id = ?').run(report, ts, hook, r.id)
    else db.prepare('UPDATE alerts SET origin = ? WHERE id = ?').run(hook, r.id)
    return r
  })
}

module.exports = { validate, reportExternal, ruleIdOf, MAX_REPORT }
