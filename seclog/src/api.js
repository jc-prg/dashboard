'use strict'

const crypto = require('crypto')
const express = require('express')
const { rowToEvent, getSetting, transaction } = require('./db')
const { setStatus } = require('./alerts')
const { readF2bStatus, bannedIn } = require('./f2bStatus')
const { SEVERITIES, SEV_RANK, parseDuration } = require('./util')
const { sourceStates: sourceStatesOf, isProblem } = require('./sources')
const { validate: validateExternal, reportExternal } = require('./externalAlerts')

const RANGES = { '1h': 3600e3, '24h': 86400e3, '7d': 7 * 86400e3, '30d': 30 * 86400e3 }
const IP_RE = /^[0-9a-fA-F:.]{2,45}$/
const IP_SCOPES = ['wan', 'router', 'lan', 'loopback']
const MAX_BULK_IDS = 200 // the alert list shows at most 200 alerts

function tokenMatches(header, token) {
  const m = /^Bearer (.+)$/.exec(header || '')
  if (!m) return false
  const a = crypto.createHash('sha256').update(m[1]).digest()
  const b = crypto.createHash('sha256').update(token).digest()
  return crypto.timingSafeEqual(a, b)
}

function clampInt(value, min, max, fallback) {
  const n = parseInt(value, 10)
  return Number.isNaN(n) ? fallback : Math.min(max, Math.max(min, n))
}

const sevOrder = `CASE severity ${SEVERITIES.map((s, i) => `WHEN '${s}' THEN ${i}`).join(' ')} ELSE -1 END`

function parseAlert(row) {
  return row && { ...row, event_ids: JSON.parse(row.event_ids || '[]') }
}

// list rows: without the (up to 256 KB) Markdown report of webhook alerts
function listAlert(row) {
  const { report, ...rest } = parseAlert(row)
  return { ...rest, has_report: !!report }
}

// Internal API - only reachable inside dashboard_net, only via the dashboard backend.
function createApi({ token, db, inputs, rulesStore, enricher, f2bPath, settings = null, notifier = null, collector = null, now = () => Date.now() }) {
  if (!token) throw new Error('SECLOG_API_TOKEN is not set')
  const app = express()
  app.disable('x-powered-by')
  app.get('/health', (req, res) => res.json({ ok: true }))

  app.use((req, res, next) => {
    if (tokenMatches(req.get('authorization'), token)) return next()
    res.status(401).json({ error: 'unauthorized' })
  })

  // webhook alerts carry a Markdown report (<= 256 KB); everything else stays small
  const smallJson = express.json({ limit: '16kb' })
  const reportJson = express.json({ limit: '300kb' })
  app.use((req, res, next) => (req.path === '/external-alerts' ? reportJson : smallJson)(req, res, next))

  const since = range => new Date(now() - (RANGES[range] || RANGES['24h'])).toISOString()
  const f2b = () => readF2bStatus(f2bPath, now())

  const sourceStates = () => sourceStatesOf({ inputs, rulesStore, now: now() })

  app.get('/stats', (req, res) => {
    const range = RANGES[req.query.range] ? req.query.range : '24h'
    const from = since(range)
    const bySev = Object.fromEntries(SEVERITIES.map(s => [s, 0]))
    for (const r of db.prepare('SELECT severity, count(*) AS n FROM events WHERE ts >= ? GROUP BY severity').all(from)) bySev[r.severity] = r.n
    const openAlerts = db.prepare(`SELECT severity, count(*) AS n FROM alerts WHERE status = 'open' GROUP BY severity`).all()
    const openTotal = openAlerts.reduce((s, r) => s + r.n, 0)
    const openMax = openAlerts.map(r => r.severity).sort((a, b) => SEV_RANK[b] - SEV_RANK[a])[0] || null
    const status = f2b()
    const topIps = db.prepare(`SELECT src_ip AS ip, ip_scope, count(*) AS n, max(ts) AS last FROM events
      WHERE ts >= ? AND src_ip IS NOT NULL AND event NOT IN ('f2b.ban','f2b.unban') GROUP BY src_ip ORDER BY n DESC LIMIT 10`).all(from)
      .map(r => ({ ...r, banned: bannedIn(status, r.ip) }))
    const hourFrom = from.slice(0, 13) + ':00:00Z'
    const req24 = db.prepare('SELECT sum(requests) AS requests, sum(errors_4xx) AS e4, sum(errors_5xx) AS e5 FROM stats_hourly WHERE hour >= ?').get(hourFrom)
    const topVhosts = db.prepare(`SELECT vhost, sum(requests) AS requests, sum(errors_4xx) AS e4, sum(errors_5xx) AS e5
      FROM stats_hourly WHERE hour >= ? GROUP BY vhost ORDER BY requests DESC LIMIT 10`).all(hourFrom)
    const topEvents = db.prepare('SELECT event, count(*) AS n FROM events WHERE ts >= ? GROUP BY event ORDER BY n DESC LIMIT 10').all(from)
    const bans = db.prepare("SELECT count(*) AS n FROM events WHERE ts >= ? AND event = 'f2b.ban'").get(from).n
    const sources = sourceStates()
    res.json({
      available: true, range,
      events_by_severity: bySev,
      alerts_open: { total: openTotal, max_severity: openMax, by_severity: Object.fromEntries(openAlerts.map(r => [r.severity, r.n])) },
      requests: { total: req24.requests || 0, errors_4xx: req24.e4 || 0, errors_5xx: req24.e5 || 0 },
      top_ips: topIps, top_vhosts: topVhosts, top_events: topEvents,
      f2b: { state: status.state, bans_in_range: bans, banned_now: status.jails.reduce((s, j) => s + j.banned_ips.length, 0),
        log_only: status.jails.length > 0 && status.jails.every(j => j.log_only) },
      sources: { total: sources.length, problems: sources.filter(isProblem).length },
      rules_error: rulesStore.error,
    })
  })

  app.get('/timeline', (req, res) => {
    const range = RANGES[req.query.range] ? req.query.range : '7d'
    const bucket = req.query.bucket === '1d' ? '1d' : '1h'
    const len = bucket === '1d' ? 10 : 13
    const from = since(range)
    const rows = db.prepare(`SELECT substr(ts, 1, ${len}) AS b, severity, count(*) AS n FROM events WHERE ts >= ? GROUP BY b, severity`).all(from)
    const step = bucket === '1d' ? 86400e3 : 3600e3
    const start = Math.floor(Date.parse(from) / step) * step
    const buckets = []
    const index = new Map()
    for (let t = start; t <= now(); t += step) {
      const key = new Date(t).toISOString().slice(0, len)
      const b = { t: new Date(t).toISOString(), ...Object.fromEntries(SEVERITIES.map(s => [s, 0])) }
      index.set(key, b)
      buckets.push(b)
    }
    for (const r of rows) { const b = index.get(r.b); if (b && r.severity in b) b[r.severity] += r.n }
    res.json({ available: true, range, bucket, buckets })
  })

  app.get('/events', (req, res) => {
    const where = []
    const args = []
    const add = (sql, ...v) => { where.push(sql); args.push(...v) }
    if (req.query.from) add('ts >= ?', String(req.query.from))
    if (req.query.to) add('ts <= ?', String(req.query.to))
    if (req.query.range && RANGES[req.query.range]) add('ts >= ?', since(req.query.range))
    if (req.query.severity) {
      const list = String(req.query.severity).split(',').filter(s => SEVERITIES.includes(s))
      if (list.length) add(`severity IN (${list.map(() => '?').join(',')})`, ...list)
    }
    if (req.query.min_severity && req.query.min_severity in SEV_RANK) add(`${sevOrder} >= ?`, SEV_RANK[req.query.min_severity])
    // app and event: prefix match, case-insensitive ("http." -> all http events, "next" -> nextcloud-home)
    for (const f of ['app', 'event']) {
      if (req.query[f]) { const v = String(req.query[f]); add(`lower(substr(${f}, 1, ?)) = lower(?)`, v.length, v) }
    }
    for (const f of ['src_ip', 'request_id', 'source']) if (req.query[f]) add(`${f} = ?`, String(req.query[f]))
    if (req.query.ip_scope) {
      const list = String(req.query.ip_scope).split(',').filter(x => IP_SCOPES.includes(x))
      if (list.length) add(`ip_scope IN (${list.map(() => '?').join(',')})`, ...list)
    }
    if (req.query.q) {
      const q = `%${String(req.query.q).slice(0, 100).replace(/[%_\\]/g, m => '\\' + m)}%`
      add(`(path LIKE ? ESCAPE '\\' OR msg LIKE ? ESCAPE '\\' OR user LIKE ? ESCAPE '\\' OR vhost LIKE ? ESCAPE '\\' OR ua LIKE ? ESCAPE '\\' OR src_ip LIKE ? ESCAPE '\\')`, q, q, q, q, q, q)
    }
    if (req.query.cursor) add('id < ?', clampInt(req.query.cursor, 0, Number.MAX_SAFE_INTEGER, 0))
    const limit = clampInt(req.query.limit, 1, 500, 100)
    const rows = db.prepare(`SELECT * FROM events ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY id DESC LIMIT ?`).all(...args, limit + 1)
    const more = rows.length > limit
    const events = rows.slice(0, limit).map(rowToEvent)
    res.json({ available: true, events, next_cursor: more ? events[events.length - 1].id : null })
  })

  app.get('/alerts', (req, res) => {
    const status = ['open', 'acked', 'resolved', 'all'].includes(req.query.status) ? req.query.status : 'open'
    const limit = clampInt(req.query.limit, 1, 500, 100)
    const rows = db.prepare(`SELECT * FROM alerts ${status === 'all' ? '' : 'WHERE status = ?'}
      ORDER BY CASE status WHEN 'open' THEN 0 ELSE 1 END, ${sevOrder} DESC, last_ts DESC LIMIT ?`)
      .all(...(status === 'all' ? [] : [status]), limit)
    const alerts = rows.map(listAlert)
    if (req.query.sources) for (const a of alerts) a.sources = alertSources(a)
    res.json({ available: true, alerts, mail: mailState() })
  })

  // Sources of an alert = apps and vhosts of its events (the dashboard maps alerts to items by them).
  // Alerts about a source itself (source-silent) name it in the group key.
  const sourceRule = id => (rulesStore.rules?.detect || []).some(r => r.id === id && r.type === 'absence')
  function alertSources(alert) {
    const ids = alert.event_ids.slice(0, 50)
    const out = new Set()
    if (ids.length) {
      for (const r of db.prepare(`SELECT DISTINCT app, vhost FROM events WHERE id IN (${ids.map(() => '?').join(',')})`).all(...ids)) {
        if (r.app && r.app !== 'seclog') out.add(r.app)
        if (r.vhost) out.add(r.vhost)
      }
    }
    if (sourceRule(alert.rule_id)) out.add(alert.group_key)
    return [...out].sort()
  }

  // known source names for the item form: apps and vhosts of the last 30 days
  app.get('/source-names', (req, res) => {
    const from = new Date(now() - RANGES['30d']).toISOString()
    const apps = db.prepare("SELECT DISTINCT app FROM events WHERE ts >= ? AND app IS NOT NULL AND app != 'seclog' ORDER BY app").all(from).map(r => r.app)
    const vhosts = db.prepare(`SELECT vhost FROM (SELECT vhost, sum(requests) AS n FROM stats_hourly WHERE hour >= ? AND vhost IS NOT NULL AND vhost != ''
      GROUP BY vhost) ORDER BY n DESC LIMIT 100`).all(from.slice(0, 13) + ':00:00Z').map(r => r.vhost)
    res.json({ available: true, apps, vhosts })
  })

  app.get('/alerts/:id', (req, res) => {
    const alert = parseAlert(db.prepare('SELECT * FROM alerts WHERE id = ?').get(clampInt(req.params.id, 0, Number.MAX_SAFE_INTEGER, 0)))
    if (!alert) return res.status(404).json({ error: 'alert not found' })
    const ids = alert.event_ids.slice(0, 50)
    const events = ids.length
      ? db.prepare(`SELECT * FROM events WHERE id IN (${ids.map(() => '?').join(',')}) ORDER BY ts DESC`).all(...ids).map(rowToEvent)
      : []
    const status = f2b()
    const ipCount = new Map()
    for (const e of events) if (e.src_ip) ipCount.set(e.src_ip, (ipCount.get(e.src_ip) || 0) + 1)
    const ips = [...ipCount].map(([ip, n]) => {
      const first = db.prepare('SELECT min(ts) AS first, max(ts) AS last, ip_scope FROM events WHERE src_ip = ?').get(ip)
      return { ip, n, ip_scope: first.ip_scope, first_seen: first.first, last_seen: first.last, banned: bannedIn(status, ip) }
    })
    const rule = [...(rulesStore.rules?.classify || []), ...(rulesStore.rules?.detect || [])].find(r => r.id === alert.rule_id)
    res.json({
      available: true, alert, events, ips,
      users: [...new Set(events.map(e => e.user).filter(Boolean))],
      apps: [...new Set(events.map(e => e.app).filter(Boolean))],
      rule: rule ? { id: rule.id, type: rule.type || 'classify', severity: rule.severity || rule.set?.severity || null,
        threshold: rule.count ? { count: rule.count, window: rule.threshold?.window } : null, advice: rule.advice || null } : { id: alert.rule_id, advice: null },
    })
  })

  for (const action of ['ack', 'resolve']) {
    app.post(`/alerts/:id/${action}`, (req, res) => {
      const note = typeof req.body?.note === 'string' ? req.body.note.slice(0, 500) : null
      const by = String(req.get('x-acting-user') || 'dashboard').slice(0, 64)
      const r = setStatus(db, clampInt(req.params.id, 0, Number.MAX_SAFE_INTEGER, 0), action === 'ack' ? 'acked' : 'resolved', { by, note, now: new Date(now()).toISOString() })
      if (r.error) return res.status(r.code).json({ error: r.error })
      res.json({ alert: parseAlert(r.alert) })
    })

    // Several alerts at once (selection in the alert list): { ids: [..], note? } in one transaction.
    // Alerts that can't change (not found, already in that state, resolved) are reported in
    // `failed`, the others are changed anyway.
    app.post(`/alerts/${action}`, (req, res) => {
      const raw = Array.isArray(req.body?.ids) ? req.body.ids : null
      const ids = raw && [...new Set(raw.map(Number))]
      if (!ids || !ids.length || ids.length > MAX_BULK_IDS || !ids.every(id => Number.isSafeInteger(id) && id > 0)) {
        return res.status(400).json({ error: `ids must be a list of 1-${MAX_BULK_IDS} alert ids` })
      }
      const note = typeof req.body?.note === 'string' && req.body.note.trim() ? req.body.note.slice(0, 500) : null
      const by = String(req.get('x-acting-user') || 'dashboard').slice(0, 64)
      const at = new Date(now()).toISOString()
      const changed = []
      const failed = []
      transaction(db, () => {
        for (const id of ids) {
          const r = setStatus(db, id, action === 'ack' ? 'acked' : 'resolved', { by, note, now: at })
          if (r.error) failed.push({ id, error: r.error })
          else changed.push(id)
        }
      })
      res.json({ changed, failed })
    })
  }

  app.get('/ip/:ip', (req, res) => {
    const ip = String(req.params.ip)
    if (!IP_RE.test(ip)) return res.status(400).json({ error: 'invalid ip' })
    const summary = db.prepare('SELECT count(*) AS total, min(ts) AS first_seen, max(ts) AS last_seen, max(ip_scope) AS ip_scope FROM events WHERE src_ip = ?').get(ip)
    const byEvent = db.prepare('SELECT event, count(*) AS n FROM events WHERE src_ip = ? GROUP BY event ORDER BY n DESC').all(ip)
    const events = db.prepare('SELECT * FROM events WHERE src_ip = ? ORDER BY id DESC LIMIT 100').all(ip).map(rowToEvent)
    const alerts = db.prepare(`SELECT * FROM alerts WHERE group_key = ? OR group_key LIKE ? OR group_key LIKE ? OR title LIKE ?
      ORDER BY last_ts DESC LIMIT 50`).all(ip, `${ip}|%`, `%|${ip}`, `%${ip}%`).map(listAlert)
    const status = f2b()
    res.json({
      available: true, ip, ...summary, by_event: byEvent, events, alerts,
      banned: bannedIn(status, ip), f2b_state: status.state,
      ban_history: events.filter(e => e.event === 'f2b.ban' || e.event === 'f2b.unban'),
    })
  })

  app.get('/sources', (req, res) => {
    res.json({
      available: true,
      sources: sourceStates(),
      rules: rulesStore.summary(),
      learning: collector ? collector.newValueState() : [],
      wan_ip_known: !!enricher.wanIp,
      wan_ip6_known: enricher.wanIps6.length > 0,
      wan_prefix6: enricher.wanIps6.length ? enricher.wanPrefix6 : null,
      f2b: (({ state, updated_at, age_s, error }) => ({ state, updated_at, age_s, error }))(f2b()),
    })
  })

  app.get('/f2b', (req, res) => res.json({ available: true, ...f2b() }))

  // --- mail alerting settings (P3) ---
  function mailState() {
    if (!settings) return { state: 'off' }
    if (!settings.mailEnabled) return { state: 'off' }
    const s = notifier ? notifier.status() : { state: 'unknown' }
    return { state: s.state, last_error_at: s.last_error_at || null }
  }

  function alertingRules() {
    const r = rulesStore.rules
    if (!r) return []
    // checks that reported through the webhook can be muted/raised like rules
    const external = db.prepare("SELECT DISTINCT rule_id FROM alerts WHERE rule_id LIKE 'ext.%' ORDER BY rule_id").all()
      .map(x => ({ id: x.rule_id, type: 'webhook', severity: null, active: true, summary: null }))
    return [
      ...r.classify.filter(c => c.alert).map(c => ({ id: c.id, type: 'classify', severity: c.set?.severity || null, active: true, summary: c.summary })),
      ...r.detect.map(d => ({ id: d.id, type: d.type, severity: d.severity || null, active: d.active !== false, summary: d.summary })),
      ...external,
    ]
  }

  function settingsView() {
    return {
      available: true, ...settings.view(), rules: alertingRules(),
      mail_status: notifier ? notifier.status() : null,
      storm: notifier ? notifier.storm() : null,
      digest: getSetting(db, 'digest_state', null),
    }
  }

  app.get('/settings', (req, res) => {
    if (!settings) return res.status(404).json({ error: 'not found' })
    res.json(settingsView())
  })

  app.put('/settings', (req, res) => {
    if (!settings) return res.status(404).json({ error: 'not found' })
    const by = String(req.get('x-acting-user') || 'dashboard').slice(0, 64)
    const r = settings.update(req.body, alertingRules().map(x => x.id))
    if (r.errors) return res.status(400).json({ error: 'invalid settings', fields: r.errors })
    if (r.changes.length && collector) {
      transaction(db, () => collector.internalEvent('admin.change', 'low', `Alarm-Einstellungen geändert: ${r.changes.join('; ')}`,
        { component: 'alerting', changes: r.changes }, { user: by }))
    }
    res.json({ ...settingsView(), changes: r.changes })
  })

  app.post('/test-alert', async (req, res) => {
    if (!notifier) return res.status(404).json({ error: 'not found' })
    const severity = SEVERITIES.includes(req.body?.severity) ? req.body.severity : 'high'
    const by = String(req.get('x-acting-user') || 'dashboard').slice(0, 64)
    const r = await notifier.testAlert(severity, by)
    if (r.error && r.code) return res.status(r.code).json({ error: r.error })
    res.json(r)
  })

  // alerts of security-check skills; the dashboard backend checked the API key, X-Hook-Name is its name
  app.post('/external-alerts', (req, res) => {
    if (!collector) return res.status(404).json({ error: 'not found' })
    const v = validateExternal(req.body, req.get('x-hook-name'))
    if (v.errors) return res.status(400).json({ error: 'invalid alert', fields: v.errors })
    const r = reportExternal(db, collector, v.value, now())
    if ('resolved' in r) return res.json(r)
    const base = settings?.env?.dashboard_url
    const hash = `#security/alert/${r.id}`
    res.status(r.created ? 201 : 200).json({ id: r.id, created: r.created, url: base ? `${base}/${hash}` : hash })
  })

  app.use((err, req, res, next) => {
    if (err.type === 'entity.too.large') return res.status(413).json({ error: 'request too large' })
    if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'invalid JSON' })
    next(err)
  })

  app.use((req, res) => res.status(404).json({ error: 'not found' }))
  return app
}

module.exports = { createApi, tokenMatches, RANGES, parseDuration }
