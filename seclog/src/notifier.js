'use strict'

// Mail alerting (concept 05). Runs every 15 s: decides for new alerts (mail_state 'pending') whether
// they are mailed now, wait for the digest or are only shown in the dashboard; retries failed mails;
// sends the storm mail and the daily digest.
//
// mail_state of an alert:
//   pending    new, not decided yet              off        mail not configured (SMTP_HOST / recipient)
//   suppressed below MIN, rule "never", closed   digest     waits for the daily digest
//   digested   was listed in a digest            quiet      quiet hours - decided again when they end
//   cooldown   same rule+group mailed recently   storm      hourly limit reached - in the storm mail
//   sent       mailed                            failed     sending failed (mail_next_at = next retry)
const { getSetting, setSetting, transaction } = require('./db')
const { SEVERITIES, SEV_RANK, maxSeverity, localParts, hmToMinutes } = require('./util')
const { inQuietHours } = require('./alertSettings')
const { immediateMail, stormMail, digestMail } = require('./mailText')
const { sourceStates, isProblem } = require('./sources')

const RETRY_MIN = [5, 15, 60]           // after the 1st, 2nd and 3rd failure
const STORM_BATCH_MS = 2 * 60e3          // collect for 2 min before the storm mail goes out
const DIGEST_RETRY_MS = 15 * 60e3
const DIGEST_MAX_LINES = 20
const TEST_RULE = 'test-alert'

// Pure decision for one alert (concept 05, flow chart). -> state
function decide({ alert, settings, override, quiet, cooldownHit, hourLimitHit, stormActive }) {
  if (alert.status !== 'open') return 'suppressed'
  const mode = override?.mode || 'default'
  const severity = override?.severity || alert.severity
  if (mode === 'never') return 'suppressed'
  if (mode !== 'immediate' && SEV_RANK[severity] < SEV_RANK[settings.min_severity]) return 'suppressed'
  if (mode !== 'immediate' && SEV_RANK[severity] < SEV_RANK[settings.immediate_severity]) return 'digest'
  if (quiet && severity !== 'critical') return 'quiet'
  if (cooldownHit) return 'cooldown'
  if (stormActive || hourLimitHit) return 'storm'
  return 'send'
}

class Notifier {
  constructor({ db, settings, collector, inputs, rulesStore, send, now = () => Date.now(), tz = process.env.TZ || undefined, log = console }) {
    Object.assign(this, { db, settings, collector, inputs, rulesStore, send, now, tz, log })
    this.running = false
    this.digestRetryAt = 0
  }

  iso(ms = this.now()) { return new Date(ms).toISOString() }

  mailContext() {
    return { baseUrl: this.settings.env.dashboard_url, tz: this.tz }
  }

  // --- mail status for the header ("Mailversand gestört") ---
  status() {
    return getSetting(this.db, 'mail_status', null) || { state: this.settings.mailEnabled ? 'unknown' : 'off' }
  }

  recordResult(ok, error = null) {
    const s = this.status()
    const now = this.iso()
    setSetting(this.db, 'mail_status', ok
      ? { state: 'ok', last_ok_at: now, last_attempt_at: now, last_error: null, last_error_at: s.last_error_at || null }
      : { state: 'failing', last_ok_at: s.last_ok_at || null, last_attempt_at: now, last_error: String(error).slice(0, 200), last_error_at: now })
  }

  async deliver(mail) {
    try {
      await this.send({ to: this.settings.env.recipients.join(', '), subject: mail.subject, text: mail.text })
      this.recordResult(true)
      return { ok: true }
    } catch (err) {
      this.recordResult(false, err.message)
      return { ok: false, error: err.message }
    }
  }

  async tick() {
    if (this.running) return
    this.running = true
    try {
      if (!this.settings.mailEnabled) {
        this.db.prepare("UPDATE alerts SET mail_state = 'off' WHERE mail_state IN ('pending', 'quiet')").run()
        return
      }
      await this.retryFailed()
      await this.processPending()
      await this.checkStorm()
      await this.checkDigest()
    } catch (err) {
      this.log.error(`[seclog] notifier: ${err.message}`)
    } finally {
      this.running = false
    }
  }

  // --- immediate mails ---
  async processPending() {
    const values = this.settings.values()
    const quiet = inQuietHours(values.quiet_hours, localParts(this.now(), this.tz).minutes)
    const states = quiet ? ['pending'] : ['pending', 'quiet']
    const rows = this.db.prepare(`SELECT * FROM alerts WHERE mail_state IN (${states.map(() => '?').join(',')}) ORDER BY id`).all(...states)
    for (const alert of rows) {
      const hourAgo = this.iso(this.now() - 3600e3)
      const cooldownFrom = this.iso(this.now() - values.cooldown_min * 60e3)
      const cooldownHit = values.cooldown_min > 0 && !!this.db.prepare(`SELECT 1 FROM alerts WHERE rule_id = ? AND group_key = ?
        AND id != ? AND mail_sent_at >= ? LIMIT 1`).get(alert.rule_id, alert.group_key, alert.id, cooldownFrom)
      const sentLastHour = this.db.prepare(`SELECT count(*) AS n FROM alerts WHERE mail_sent_at >= ? AND rule_id != ?`).get(hourAgo, TEST_RULE).n
      const storm = this.storm()
      const state = decide({
        alert, settings: values, override: this.settings.ruleOverride(alert.rule_id), quiet, cooldownHit,
        hourLimitHit: sentLastHour >= values.max_per_hour, stormActive: !!storm && this.now() < Date.parse(storm.until),
      })
      if (state === 'send') await this.sendAlert(alert)
      else {
        if (state === 'storm') this.addToStorm(alert)
        this.db.prepare('UPDATE alerts SET mail_state = ? WHERE id = ?').run(state, alert.id)
      }
    }
  }

  async sendAlert(alert, { test = false } = {}) {
    const result = await this.deliver(immediateMail(alert, { ...this.mailContext(), test }))
    const attempts = (alert.mail_attempts || 0) + 1
    if (result.ok) {
      this.db.prepare(`UPDATE alerts SET mail_state = 'sent', mail_sent_at = ?, mail_attempts = ?, mail_next_at = NULL,
        mail_error = NULL WHERE id = ?`).run(this.iso(), attempts, alert.id)
      return result
    }
    const retryIn = test ? null : RETRY_MIN[attempts - 1]
    this.db.prepare(`UPDATE alerts SET mail_state = 'failed', mail_attempts = ?, mail_next_at = ?, mail_error = ? WHERE id = ?`)
      .run(attempts, retryIn ? this.iso(this.now() + retryIn * 60e3) : null, String(result.error).slice(0, 200), alert.id)
    if (!retryIn && !test) {
      transaction(this.db, () => this.collector.internalEvent('seclog.error', 'medium',
        `Alert-Mail für Alert #${alert.id} nach ${attempts} Versuchen nicht zugestellt: ${result.error}`, { component: 'mail', alert_id: alert.id }))
    }
    return result
  }

  async retryFailed() {
    const due = this.db.prepare(`SELECT * FROM alerts WHERE mail_state = 'failed' AND mail_next_at IS NOT NULL AND mail_next_at <= ?
      ORDER BY id`).all(this.iso())
    for (const alert of due) {
      if (alert.status !== 'open') {
        this.db.prepare('UPDATE alerts SET mail_next_at = NULL WHERE id = ?').run(alert.id)
        continue
      }
      await this.sendAlert(alert)
    }
  }

  // --- storm protection ---
  storm() {
    return getSetting(this.db, 'mail_storm', null)
  }

  addToStorm(alert) {
    let storm = this.storm()
    if (!storm || this.now() >= Date.parse(storm.until)) {
      storm = { since: this.iso(), until: this.iso(this.now() + 3600e3), count: 0, max_severity: 'info', notified: false }
    }
    storm.count += 1
    storm.max_severity = maxSeverity(storm.max_severity, alert.severity)
    setSetting(this.db, 'mail_storm', storm)
  }

  async checkStorm() {
    const storm = this.storm()
    if (!storm || storm.notified) return
    const ended = this.now() >= Date.parse(storm.until)
    if (!ended && this.now() - Date.parse(storm.since) < STORM_BATCH_MS) return
    storm.notified = true
    setSetting(this.db, 'mail_storm', storm)
    await this.deliver(stormMail({ count: storm.count, since: storm.since, until: storm.until, maxSeverity: storm.max_severity }, this.mailContext()))
  }

  // --- daily digest ---
  async checkDigest() {
    const values = this.settings.values()
    const time = hmToMinutes(values.digest_time)
    if (!values.digest_enabled || time === null) return
    const local = localParts(this.now(), this.tz)
    let state = getSetting(this.db, 'digest_state', null)
    if (!state) {
      // first start: no digest for a day that has already passed its digest time
      const maxId = this.db.prepare('SELECT max(id) AS id FROM alerts').get().id || 0
      state = { date: local.minutes >= time ? local.date : null, max_id: maxId, sent_at: null }
      setSetting(this.db, 'digest_state', state)
    }
    if (state.date === local.date || local.minutes < time || this.now() < this.digestRetryAt) return

    const data = this.digestData(state)
    const maxId = this.db.prepare('SELECT max(id) AS id FROM alerts').get().id || 0
    const empty = data.openAlerts.length === 0 && data.newAlerts === 0
    if (!empty || values.digest_empty) {
      const result = await this.deliver(digestMail(data, this.mailContext()))
      if (!result.ok) { this.digestRetryAt = this.now() + DIGEST_RETRY_MS; return }
    }
    this.db.prepare(`UPDATE alerts SET mail_state = 'digested' WHERE mail_state IN ('digest', 'cooldown', 'storm') AND id <= ?`).run(maxId)
    setSetting(this.db, 'digest_state', { date: local.date, max_id: maxId, sent_at: this.iso() })
  }

  digestData(state) {
    const dayAgo = this.iso(this.now() - 86400e3)
    const sevOrder = `CASE severity ${SEVERITIES.map((s, i) => `WHEN '${s}' THEN ${i}`).join(' ')} END`
    const open = this.db.prepare(`SELECT * FROM alerts WHERE status = 'open' ORDER BY ${sevOrder} DESC, last_ts DESC`).all()
    const counts = Object.fromEntries(this.db.prepare('SELECT severity, count(*) AS n FROM events WHERE ts >= ? GROUP BY severity').all(dayAgo).map(r => [r.severity, r.n]))
    const sources = this.inputs ? sourceStates({ inputs: this.inputs, rulesStore: this.rulesStore, now: this.now() }) : []
    return {
      now: this.now(),
      openAlerts: open.slice(0, DIGEST_MAX_LINES),
      moreOpen: Math.max(0, open.length - DIGEST_MAX_LINES),
      newAlerts: this.db.prepare('SELECT count(*) AS n FROM alerts WHERE id > ? AND rule_id != ?').get(state.max_id || 0, TEST_RULE).n,
      counts,
      bans: this.db.prepare("SELECT count(*) AS n FROM events WHERE ts >= ? AND event = 'f2b.ban'").get(dayAgo).n,
      sourceProblems: sources.filter(isProblem).length,
      settingsChanged: this.db.prepare("SELECT count(*) AS n FROM events WHERE ts >= ? AND app = 'seclog' AND event = 'admin.change'").get(dayAgo).n > 0,
      mailFailures: this.db.prepare("SELECT count(*) AS n FROM alerts WHERE mail_state = 'failed' AND last_ts >= ?").get(dayAgo).n,
    }
  }

  // --- test alert (button in the settings) ---
  async testAlert(severity, by) {
    if (!this.settings.mailEnabled) return { error: 'mail is not configured (SMTP_HOST and SEC_ALERT_EMAIL / TWO_FA_EMAIL)', code: 400 }
    const { raiseAlert } = require('./alerts')
    const ts = this.iso()
    const { id } = transaction(this.db, () => raiseAlert(this.db, {
      ruleId: TEST_RULE, groupKey: `test-${this.now()}`, severity,
      title: `Test-Alert (ausgelöst von ${by})`, summary: 'Test-Alert aus den Einstellungen', ts,
    }))
    const alert = this.db.prepare('SELECT * FROM alerts WHERE id = ?').get(id)
    const result = await this.sendAlert(alert, { test: true })
    return { alert_id: id, sent: result.ok, error: result.error || null }
  }
}

module.exports = { Notifier, decide, TEST_RULE, RETRY_MIN }
