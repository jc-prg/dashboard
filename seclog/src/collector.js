'use strict'

const { insertEvent, rowToEvent, getSetting, setSetting } = require('./db')
const { classify } = require('./rules/classify')
const { ThresholdDetector, SequenceDetector, checkAbsence, valueKey } = require('./rules/detect')
const { raiseAlert, renderSummary } = require('./alerts')
const { render, formatDuration } = require('./util')

const DUP_EVENTS = new Set(['http.unauthorized', 'http.forbidden'])
const DUP_WINDOW_MS = 60 * 1000

// Hourly request counters per vhost for ALL proxy requests (only suspicious ones become events).
class HourlyStats {
  constructor() {
    this.pending = new Map()   // hour|vhost -> { requests, e4, e5 }
    this.ips = new Map()       // hour|vhost -> Set (unique ips, current hours only)
  }

  add({ ts, vhost, status, src_ip }) {
    const key = `${ts.slice(0, 13)}:00:00Z|${vhost || '-'}`
    const p = this.pending.get(key) || { requests: 0, e4: 0, e5: 0 }
    p.requests++
    if (status >= 400 && status < 500) p.e4++
    if (status >= 500) p.e5++
    this.pending.set(key, p)
    let set = this.ips.get(key)
    if (!set) { set = new Set(); this.ips.set(key, set) }
    if (src_ip && set.size < 50000) set.add(src_ip)
  }

  flush(db) {
    const stmt = db.prepare(`INSERT INTO stats_hourly (hour, vhost, requests, errors_4xx, errors_5xx, unique_ips)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(hour, vhost) DO UPDATE SET requests = requests + excluded.requests,
        errors_4xx = errors_4xx + excluded.errors_4xx, errors_5xx = errors_5xx + excluded.errors_5xx,
        unique_ips = MAX(unique_ips, excluded.unique_ips)`)
    for (const [key, p] of this.pending) {
      const [hour, vhost] = key.split('|')
      stmt.run(hour, vhost, p.requests, p.e4, p.e5, this.ips.get(key)?.size || 0)
    }
    this.pending.clear()
    // unique ip sets only for the last two hours (a restart within the hour undercounts - accepted)
    const keep = new Date(Date.now() - 2 * 3600e3).toISOString().slice(0, 13)
    for (const key of this.ips.keys()) if (key.slice(0, 13) < keep) this.ips.delete(key)
  }
}

// normalize -> enrich -> classify -> store -> detect -> alerts
class Collector {
  constructor({ db, rulesStore, enricher, normalizers, host = 'srv41', now = () => Date.now(), log = console }) {
    this.db = db
    this.rulesStore = rulesStore
    this.enricher = enricher
    this.normalizers = normalizers
    this.host = host
    this.now = now
    this.log = log
    this.detector = new ThresholdDetector()
    this.sequences = new SequenceDetector()
    this.stats = new HourlyStats()
    this.lastError = new Map()      // input -> ms of the last seclog.error event (max 1/min)
  }

  get rules() { return this.rulesStore.rules }

  // lines of one input file. Runs inside the caller's transaction. -> { events, errors, heartbeats }
  processLines(input, lines) {
    const normalize = this.normalizers[input.normalizer]
    const ctx = { host: input.host || this.host, app: input.app, rules: this.rules }
    const result = { events: 0, errors: 0, lastError: null }
    for (const line of lines) {
      let out
      try {
        out = normalize(line, ctx)
      } catch (err) {
        out = { error: `normalizer failed: ${err.message}` }
      }
      if (out.stats) this.stats.add(out.stats)
      if (out.error) { result.errors++; result.lastError = out.error; continue }
      if (out.event) {
        if (input.appFromDir) out.event.app = input.app   // the directory decides, not the event
        if (this.ingest(out.event)) result.events++
      }
    }
    this.stats.flush(this.db)
    if (result.errors) this.reportInputErrors(input, result)
    return result
  }

  reportInputErrors(input, { errors, lastError }) {
    const last = this.lastError.get(input.path) || 0
    if (this.now() - last < 60 * 1000) return
    this.lastError.set(input.path, this.now())
    this.internalEvent('seclog.error', 'low', `${errors} invalid line(s) in ${input.path}: ${lastError}`, { input: input.path })
  }

  internalEvent(event, severity, msg, data = {}, extra = {}) {
    return this.ingest({
      v: 1, ts: new Date(this.now()).toISOString(), source: 'seclog', host: this.host, app: 'seclog',
      event, severity, msg: String(msg).slice(0, 512), tags: [], data, ...extra,
    })
  }

  // one normalized event -> stored id (or null when dropped)
  ingest(ev, { detect = true } = {}) {
    this.enricher.enrich(ev)
    const { event, alerts } = classify(ev, this.rules)
    if (!event) return null
    event.received_at = new Date(this.now()).toISOString()
    this.markDuplicate(event)
    const id = insertEvent(this.db, event)

    for (const rule of alerts) {
      const vars = { ...event, apps: event.app, count: 1 }
      const key = render(rule.group_key || '{{src_ip}}', event)
      raiseAlert(this.db, {
        ruleId: rule.id,
        groupKey: key === '?' ? event.app : key,
        severity: rule.set?.severity || event.severity,
        title: render(rule.title || `${rule.summary} – {{src_ip}}`, vars),
        summary: renderSummary(rule.summary, vars, rule.id),
        ts: event.ts, eventIds: [id],
      })
    }
    if (detect) this.detect(event, id)
    if (event.request_id) this.linkAppEvent(event, id)
    return id
  }

  detect(event, id, { replay = false } = {}) {
    for (const hit of this.sequences.observe(event, this.rules, id)) {
      if (replay) continue
      const { rule, groupKey, count } = hit
      const vars = { ...event, apps: event.app, count }
      raiseAlert(this.db, {
        ruleId: rule.id, groupKey, severity: rule.severity || 'high',
        title: render(rule.title || rule.summary || rule.id, vars),
        summary: renderSummary(rule.summary, vars, rule.id),
        ts: event.ts, eventIds: hit.ids, count,
      })
    }
    if (!replay) this.newValue(event, id)
    for (const hit of this.detector.observe(event, this.rules, id)) {
      if (replay) continue
      const { rule, groupKey, bucket } = hit
      const apps = [...new Set(bucket.map(e => e.app).filter(Boolean))]
      const vars = { ...event, apps, count: hit.count, vhost: event.vhost }
      const isOpen = this.db.prepare("SELECT count, id FROM alerts WHERE rule_id = ? AND group_key = ? AND status = 'open'").get(rule.id, groupKey)
      // open alert: every further counted hit raises its count, even below the threshold (the same
      // attack goes on). A duplicate of an already counted request (same request_id) only adds its
      // app and sample, not to the count.
      if (!isOpen && !hit.reached) continue
      const total = isOpen ? isOpen.count + (hit.counted ? 1 : 0) : hit.count
      raiseAlert(this.db, {
        ruleId: rule.id, groupKey, severity: rule.severity || 'medium',
        title: render(rule.title || rule.summary || rule.id, { ...vars, count: total }),
        summary: renderSummary(rule.summary, vars, rule.id),
        ts: event.ts,
        eventIds: isOpen ? [id] : bucket.map(e => e.id),
        count: total,
        increment: false,
      })
    }
  }

  // new_value rules: the first occurrence of a value combination raises an alert - after the
  // learning period. Seen values are stored in seen_values (persistent).
  newValue(event, id) {
    for (const rule of this.rules?.detect || []) {
      if (!rule.active || rule.type !== 'new_value' || !rule.test(event)) continue
      const key = valueKey(rule, event)
      if (key === null) continue
      const known = this.db.prepare('SELECT 1 FROM seen_values WHERE rule_id = ? AND key = ?').get(rule.id, key)
      if (known) continue
      this.db.prepare('INSERT INTO seen_values (rule_id, key, first_ts) VALUES (?, ?, ?)').run(rule.id, key, event.ts)
      const start = this.newValueStart(rule)
      if (Date.parse(event.ts) < start + rule.learningMs) continue        // still learning
      const vars = { ...event, apps: event.app, count: 1 }
      raiseAlert(this.db, {
        ruleId: rule.id, groupKey: key, severity: rule.severity || 'medium',
        title: render(rule.title || rule.summary || rule.id, vars),
        summary: renderSummary(rule.summary, vars, rule.id),
        ts: event.ts, eventIds: [id],
      })
    }
  }

  // start of the learning period = first time the rule was active. On activation the stored events
  // are taken as known values (baseline), so after the learning period only really new ones alert.
  newValueStart(rule) {
    const key = `new_value_start:${rule.id}`
    const start = getSetting(this.db, key, null)
    if (start) return Date.parse(start)
    const now = this.now()
    setSetting(this.db, key, new Date(now).toISOString())
    const insert = this.db.prepare('INSERT OR IGNORE INTO seen_values (rule_id, key, first_ts) VALUES (?, ?, ?)')
    for (const row of this.db.prepare('SELECT * FROM events ORDER BY id').iterate()) {
      const ev = rowToEvent(row)
      if (!rule.test(ev)) continue
      const k = valueKey(rule, ev)
      if (k !== null) insert.run(rule.id, k, ev.ts)
    }
    return now
  }

  // learning state of the new_value rules (for the Sources view)
  newValueState() {
    return (this.rules?.detect || []).filter(r => r.active && r.type === 'new_value').map(r => {
      const start = getSetting(this.db, `new_value_start:${r.id}`, null)
      const until = start ? new Date(Date.parse(start) + r.learningMs).toISOString() : null
      return {
        id: r.id, learning_since: start, learning_until: until,
        learning: !start || Date.parse(until) > this.now(),
        known_values: this.db.prepare('SELECT count(*) AS n FROM seen_values WHERE rule_id = ?').get(r.id).n,
      }
    })
  }

  // proxy 401/403 whose request also produced an app event -> data.dup_of (display only; the
  // threshold rules deduplicate via request_id themselves)
  markDuplicate(ev) {
    if (!ev.request_id || ev.source !== 'proxy' || !DUP_EVENTS.has(ev.event)) return
    const other = this.findByRequestId(ev.request_id, ev.ts, "source = 'app'")
    if (other) ev.data = { ...(ev.data || {}), dup_of: other.id }
  }

  linkAppEvent(ev, id) {
    if (ev.source !== 'app') return
    const proxy = this.findByRequestId(ev.request_id, ev.ts, `source = 'proxy' AND event IN ('http.unauthorized','http.forbidden')`)
    if (!proxy) return
    const data = { ...JSON.parse(proxy.data || '{}'), dup_of: id }
    this.db.prepare('UPDATE events SET data = ? WHERE id = ?').run(JSON.stringify(data), proxy.id)
  }

  findByRequestId(requestId, ts, where) {
    const t = Date.parse(ts)
    return this.db.prepare(`SELECT id, data FROM events WHERE request_id = ? AND ${where} AND ts BETWEEN ? AND ? LIMIT 1`)
      .get(requestId, new Date(t - DUP_WINDOW_MS).toISOString(), new Date(t + DUP_WINDOW_MS).toISOString())
  }

  // rebuild the threshold counters from the stored events (after a restart, no new alerts)
  replay() {
    // new_value rules: start their learning period (and baseline) as soon as they are active
    for (const rule of this.rules?.detect || []) if (rule.active && rule.type === 'new_value') this.newValueStart(rule)
    const windows = (this.rules?.detect || []).filter(r => r.active && (r.type === 'threshold' || r.type === 'sequence')).map(r => r.windowMs)
    this.detector.reset()
    this.sequences.reset()
    if (!windows.length) return 0
    const since = new Date(this.now() - Math.max(...windows)).toISOString()
    const rows = this.db.prepare('SELECT * FROM events WHERE ts >= ? ORDER BY ts, id').all(since)
    for (const row of rows) this.detect(rowToEvent(row), row.id, { replay: true })
    return rows.length
  }

  // absence rules (every minute). lastSeen: Map app -> { last_line_at, configured, since }
  checkSources(lastSeen) {
    const now = this.now()
    for (const s of checkAbsence(this.rules, lastSeen, now)) {
      const open = this.db.prepare("SELECT id FROM alerts WHERE rule_id = ? AND group_key = ? AND status = 'open'").get(s.rule.id, s.app)
      const ts = new Date(now).toISOString()
      if (s.silent && !open) {
        const vars = { app: s.app, silence: formatDuration(s.silenceMs), count: 1 }
        const id = this.internalEvent('source.silent', s.rule.severity || 'medium',
          `source ${s.app} silent for ${vars.silence}`, { app: s.app, silence_s: Math.round(s.silenceMs / 1000) })
        raiseAlert(this.db, {
          ruleId: s.rule.id, groupKey: s.app, severity: s.rule.severity || 'medium',
          title: render(s.rule.title || 'Quelle {{app}} liefert seit {{silence}} keine Daten', vars),
          summary: renderSummary(s.rule.summary, vars, s.rule.id), ts, eventIds: id ? [id] : [],
        })
      } else if (!s.silent && open) {
        this.db.prepare("UPDATE alerts SET status = 'resolved', acked_by = 'seclog', acked_at = ?, note = 'source delivers data again' WHERE id = ?")
          .run(ts, open.id)
      }
    }
  }
}

module.exports = { Collector, HourlyStats }
