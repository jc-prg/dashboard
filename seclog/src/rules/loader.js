'use strict'

const fs = require('fs')
const yaml = require('js-yaml')
const { compileMatch, resolve } = require('./match')
const { parseDuration, SEVERITIES } = require('../util')

const TYPES = ['threshold', 'sequence', 'new_value', 'absence']
// requirements that are not available yet -> the rule is loaded, but inactive
const MISSING_REQUIREMENTS = { geo: 'needs a GeoIP database (P5)' }
// mail texts must not contain ip, user or path (concept 05)
const SUMMARY_PLACEHOLDERS = ['app', 'apps', 'vhost', 'count']

function checkSummary(rule) {
  for (const m of String(rule.summary || '').matchAll(/\{\{\s*([\w.]+)\s*\}\}/g)) {
    if (!SUMMARY_PLACEHOLDERS.includes(m[1])) {
      throw new Error(`${rule.id}: placeholder {{${m[1]}}} not allowed in summary (only ${SUMMARY_PLACEHOLDERS.join(', ')})`)
    }
  }
}

function checkSeverity(rule, value, where = 'severity') {
  if (value !== undefined && !SEVERITIES.includes(value)) throw new Error(`${rule.id}: invalid ${where} "${value}"`)
}

function compileRules(doc) {
  if (!doc || typeof doc !== 'object') throw new Error('empty rules file')
  if (doc.version !== 1) throw new Error('version must be 1')
  const lists = { ...(doc.lists || {}) }
  const ids = new Set()
  const unique = id => {
    if (!id || typeof id !== 'string') throw new Error('every rule needs an id')
    if (ids.has(id)) throw new Error(`duplicate rule id "${id}"`)
    ids.add(id)
  }

  let scannerPaths = null
  if (lists.scanner_paths) {
    try { scannerPaths = new RegExp(String(lists.scanner_paths), 'i') } catch (err) { throw new Error(`lists.scanner_paths: ${err.message}`) }
  }
  const redactPaths = (lists.redact_paths || []).map((r, i) => {
    try { return { re: new RegExp(r.regex), replace: String(r.replace) } } catch (err) { throw new Error(`lists.redact_paths[${i}]: ${err.message}`) }
  })

  const classify = (doc.classify || []).map(rule => {
    unique(rule.id)
    if (!rule.set && !rule.add_tags && !rule.drop && !rule.alert) throw new Error(`${rule.id}: needs set, add_tags, drop or alert`)
    checkSeverity(rule, rule.set?.severity)
    if (rule.alert && !rule.summary) throw new Error(`${rule.id}: alert: true needs a summary`)
    checkSummary(rule)
    return { ...rule, kind: 'classify', test: compileMatch(rule.match || {}, lists, rule.id) }
  })

  const detect = (doc.detect || []).map(rule => {
    unique(rule.id)
    if (!TYPES.includes(rule.type)) throw new Error(`${rule.id}: unknown type "${rule.type}"`)
    checkSeverity(rule, rule.severity)
    checkSummary(rule)
    if (rule.requires && MISSING_REQUIREMENTS[rule.requires]) {
      return { ...rule, kind: 'detect', active: false, inactive_reason: MISSING_REQUIREMENTS[rule.requires] }
    }
    if (rule.type === 'sequence') {
      // two steps: A (min_count times) followed by B within the window, same group
      if (!Array.isArray(rule.steps) || rule.steps.length !== 2) throw new Error(`${rule.id}: sequence needs exactly two steps`)
      if (!Array.isArray(rule.group_by) || !rule.group_by.length) throw new Error(`${rule.id}: sequence needs group_by`)
      const windowMs = parseDuration(rule.window)
      if (!windowMs) throw new Error(`${rule.id}: sequence needs a window (e.g. 30m)`)
      const steps = rule.steps.map((st, i) => {
        if (!st?.match) throw new Error(`${rule.id}: step ${i + 1} needs match`)
        const minCount = st.min_count === undefined ? 1 : Number(st.min_count)
        if (!(minCount >= 1)) throw new Error(`${rule.id}: step ${i + 1} min_count must be >= 1`)
        return { minCount, test: compileMatch(st.match, lists, `${rule.id} step ${i + 1}`) }
      })
      return { ...rule, kind: 'detect', active: rule.enabled !== false, windowMs, steps }
    }
    if (rule.type === 'new_value') {
      // first occurrence of a value combination, after a learning period (no alerts while learning)
      if (!rule.match) throw new Error(`${rule.id}: new_value needs match`)
      if (!Array.isArray(rule.key) || !rule.key.length) throw new Error(`${rule.id}: new_value needs key`)
      const learningMs = rule.learning_period === undefined ? 14 * 86400e3 : parseDuration(rule.learning_period)
      if (learningMs === null) throw new Error(`${rule.id}: invalid learning_period`)
      return { ...rule, kind: 'detect', active: rule.enabled !== false, learningMs, test: compileMatch(rule.match, lists, rule.id) }
    }
    if (rule.type === 'threshold') {
      if (!rule.match) throw new Error(`${rule.id}: threshold needs match`)
      if (!Array.isArray(rule.group_by) || !rule.group_by.length) throw new Error(`${rule.id}: threshold needs group_by`)
      const count = Number(rule.threshold?.count)
      const window = parseDuration(rule.threshold?.window)
      if (!(count >= 1) || !window) throw new Error(`${rule.id}: threshold needs count and window (e.g. 5m)`)
      return { ...rule, kind: 'detect', active: rule.enabled !== false, count, windowMs: window, test: compileMatch(rule.match, lists, rule.id) }
    }
    // absence
    if (!Array.isArray(rule.sources) || !rule.sources.length) throw new Error(`${rule.id}: absence needs sources`)
    const sources = rule.sources.map(s => {
      const ms = parseDuration(s.max_silence)
      if (!s.app || !ms) throw new Error(`${rule.id}: every source needs app and max_silence`)
      return { app: s.app, maxSilenceMs: ms }
    })
    return { ...rule, kind: 'detect', active: rule.enabled !== false, sources }
  })

  return { lists, scannerPaths, redactPaths, classify, detect, advice: Object.fromEntries([...classify, ...detect].filter(r => r.advice).map(r => [r.id, r.advice])) }
}

function loadRulesFile(file) {
  return compileRules(yaml.load(fs.readFileSync(file, 'utf8')))
}

// Hot reload: polls the mtime. An invalid file is rejected, the old rules stay active.
class RulesStore {
  constructor(file, { onError = () => {}, onLoad = () => {} } = {}) {
    this.file = file
    this.onError = onError
    this.onLoad = onLoad
    this.rules = null
    this.mtime = 0
    this.loadedAt = null
    this.error = null
  }

  reload() {
    let st
    try { st = fs.statSync(this.file) } catch (err) {
      return this.fail(`rules file ${this.file} not readable: ${err.message}`)
    }
    if (this.rules && st.mtimeMs === this.mtime) return false
    this.mtime = st.mtimeMs
    try {
      this.rules = loadRulesFile(this.file)
      this.loadedAt = new Date().toISOString()
      this.error = null
      this.onLoad(this.rules)
      return true
    } catch (err) {
      return this.fail(`rules file invalid, ${this.rules ? 'keeping the previous rules' : 'no rules active'}: ${err.message}`)
    }
  }

  fail(message) {
    if (message !== this.error) this.onError(message)
    this.error = message
    return false
  }

  start(intervalMs = 5000) {
    this.reload()
    this.timer = setInterval(() => this.reload(), intervalMs)
    this.timer.unref?.()
  }

  stop() { clearInterval(this.timer) }

  summary() {
    const r = this.rules
    return {
      file: this.file, loaded_at: this.loadedAt, error: this.error,
      classify: r ? r.classify.map(c => ({ id: c.id, alert: !!c.alert })) : [],
      detect: r ? r.detect.map(d => ({ id: d.id, type: d.type, active: d.active, inactive_reason: d.inactive_reason || null })) : [],
    }
  }
}

module.exports = { compileRules, loadRulesFile, RulesStore, SUMMARY_PLACEHOLDERS, resolve }
