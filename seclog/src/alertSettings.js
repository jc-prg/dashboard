'use strict'

// Mail alerting settings (concept 05, "Einstellungen"): defaults from the environment, overrides from
// the settings table (changed in the dashboard). Recipient and dashboard url come from the environment
// only - someone with dashboard access must not be able to redirect the warnings.
const { getSetting, setSetting } = require('./db')
const { SEVERITIES, hmToMinutes } = require('./util')

const OVERRIDES_KEY = 'alerting'
const RULE_OVERRIDES_KEY = 'alerting_rules'
const RULE_MODES = ['default', 'never', 'immediate']

function int(value, fallback) {
  const n = parseInt(value, 10)
  return Number.isNaN(n) ? fallback : n
}

function fromEnv(env = process.env) {
  const digestTime = env.SEC_DIGEST_TIME === undefined ? '07:30' : String(env.SEC_DIGEST_TIME).trim()
  return {
    recipients: String(env.SEC_ALERT_EMAIL || env.TWO_FA_EMAIL || '').split(',').map(s => s.trim()).filter(Boolean),
    dashboard_url: String(env.SEC_DASHBOARD_URL || 'https://ctrl.jean-claude.de').replace(/\/+$/, ''),
    smtp_configured: !!env.SMTP_HOST,
    defaults: {
      min_severity: SEVERITIES.includes(env.SEC_ALERT_MIN_SEVERITY) ? env.SEC_ALERT_MIN_SEVERITY : 'medium',
      immediate_severity: SEVERITIES.includes(env.SEC_ALERT_IMMEDIATE_SEVERITY) ? env.SEC_ALERT_IMMEDIATE_SEVERITY : 'high',
      // off with SEC_DIGEST_ENABLED=false or an empty SEC_DIGEST_TIME (older setups)
      digest_enabled: env.SEC_DIGEST_ENABLED !== 'false' && digestTime !== '',
      // unset -> 07:30, set but empty -> no digest
      digest_time: digestTime,
      digest_empty: env.SEC_DIGEST_EMPTY !== 'false',
      quiet_hours: String(env.SEC_QUIET_HOURS || '').trim(),
      cooldown_min: int(env.SEC_ALERT_COOLDOWN_MIN, 60),
      max_per_hour: int(env.SEC_ALERT_MAX_PER_HOUR, 10),
    },
  }
}

const VALIDATORS = {
  min_severity: v => SEVERITIES.includes(v) || `one of ${SEVERITIES.join(', ')}`,
  immediate_severity: v => SEVERITIES.includes(v) || `one of ${SEVERITIES.join(', ')}`,
  digest_enabled: v => typeof v === 'boolean' || 'true or false',
  digest_time: v => v === '' || hmToMinutes(v) !== null || 'HH:MM or empty (no digest)',
  digest_empty: v => typeof v === 'boolean' || 'true or false',
  quiet_hours: v => v === '' || parseQuietHours(v) !== null || 'HH:MM-HH:MM or empty',
  cooldown_min: v => (Number.isInteger(v) && v >= 0 && v <= 1440) || 'whole number 0-1440',
  max_per_hour: v => (Number.isInteger(v) && v >= 1 && v <= 100) || 'whole number 1-100',
}

// '22:00-07:00' -> { start, end } in minutes (null if invalid or start = end)
function parseQuietHours(value) {
  const m = /^\s*(\d{2}:\d{2})\s*-\s*(\d{2}:\d{2})\s*$/.exec(String(value || ''))
  if (!m) return null
  const start = hmToMinutes(m[1])
  const end = hmToMinutes(m[2])
  if (start === null || end === null || start === end) return null
  return { start, end }
}

function inQuietHours(value, minutes) {
  const q = parseQuietHours(value)
  if (!q) return false
  return q.start < q.end ? minutes >= q.start && minutes < q.end : minutes >= q.start || minutes < q.end
}

class AlertSettings {
  constructor(db, env = process.env) {
    this.db = db
    this.env = fromEnv(env)
  }

  get mailEnabled() {
    return this.env.smtp_configured && this.env.recipients.length > 0
  }

  overrides() {
    return getSetting(this.db, OVERRIDES_KEY, {}) || {}
  }

  ruleOverrides() {
    return getSetting(this.db, RULE_OVERRIDES_KEY, {}) || {}
  }

  values() {
    const v = { ...this.env.defaults, ...this.overrides() }
    // an empty time switched the digest off before there was a switch for it
    if (v.digest_time === '') v.digest_enabled = false
    return v
  }

  ruleOverride(ruleId) {
    return this.ruleOverrides()[ruleId] || null
  }

  // body: { values: {...}, rule_overrides: { <rule>: { mode, severity } } }. Recipient and url are
  // ignored on purpose. Only values that differ from the environment are stored, so a later .env
  // change still applies to everything not overridden. -> { changes } | { errors }
  update(body, knownRules = null) {
    const errors = {}
    const before = this.values()
    const newOverrides = { ...this.overrides() }
    for (const [key, value] of Object.entries(body?.values || {})) {
      if (!(key in VALIDATORS)) continue
      if (value === null) { delete newOverrides[key]; continue }
      const v = typeof value === 'string' ? value.trim() : value
      const ok = VALIDATORS[key](v)
      if (ok !== true) { errors[key] = ok; continue }
      if (v === this.env.defaults[key]) delete newOverrides[key]
      else newOverrides[key] = v
    }

    const beforeRules = this.ruleOverrides()
    const newRules = { ...beforeRules }
    for (const [ruleId, o] of Object.entries(body?.rule_overrides || {})) {
      if (!/^[\w.-]{1,64}$/.test(ruleId) || (knownRules && !knownRules.includes(ruleId))) { errors[`rule:${ruleId}`] = 'unknown rule'; continue }
      const mode = o?.mode || 'default'
      const severity = o?.severity || ''
      if (!RULE_MODES.includes(mode)) { errors[`rule:${ruleId}`] = `mode: one of ${RULE_MODES.join(', ')}`; continue }
      if (severity && !SEVERITIES.includes(severity)) { errors[`rule:${ruleId}`] = `severity: one of ${SEVERITIES.join(', ')}`; continue }
      if (mode === 'default' && !severity) delete newRules[ruleId]
      else newRules[ruleId] = { mode, ...(severity ? { severity } : {}) }
    }
    // The digest needs a time. An empty time without switching the digest on explicitly
    // switches it off (as before the switch existed).
    const merged = { ...this.env.defaults, ...newOverrides }
    if (!errors.digest_time && merged.digest_enabled && merged.digest_time === '') {
      if (body?.values?.digest_enabled === true) errors.digest_time = 'a time is needed while the digest is on'
      else if (this.env.defaults.digest_enabled === false) delete newOverrides.digest_enabled
      else newOverrides.digest_enabled = false
    }
    if (Object.keys(errors).length) return { errors }

    setSetting(this.db, OVERRIDES_KEY, newOverrides)
    setSetting(this.db, RULE_OVERRIDES_KEY, newRules)
    const after = this.values()
    const changes = []
    for (const key of Object.keys(VALIDATORS)) {
      if (before[key] !== after[key]) changes.push(`${key}: ${JSON.stringify(before[key])} → ${JSON.stringify(after[key])}`)
    }
    for (const id of new Set([...Object.keys(beforeRules), ...Object.keys(newRules)])) {
      const a = JSON.stringify(beforeRules[id] || null)
      const b = JSON.stringify(newRules[id] || null)
      if (a !== b) changes.push(`rule ${id}: ${a} → ${b}`)
    }
    return { changes }
  }

  view() {
    return {
      recipients: this.env.recipients,
      dashboard_url: this.env.dashboard_url,
      smtp_configured: this.env.smtp_configured,
      mail_enabled: this.mailEnabled,
      values: this.values(),
      defaults: this.env.defaults,
      overridden: Object.keys(this.overrides()),
      rule_overrides: this.ruleOverrides(),
    }
  }
}

module.exports = { AlertSettings, fromEnv, parseQuietHours, inQuietHours, RULE_MODES }
