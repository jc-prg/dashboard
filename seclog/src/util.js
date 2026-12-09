'use strict'

const SEVERITIES = ['info', 'low', 'medium', 'high', 'critical']
const SEV_RANK = Object.fromEntries(SEVERITIES.map((s, i) => [s, i]))

function maxSeverity(a, b) {
  if (!(a in SEV_RANK)) return b
  if (!(b in SEV_RANK)) return a
  return SEV_RANK[a] >= SEV_RANK[b] ? a : b
}

// "5m" / "30m" / "24h" / "14d" / "90s" -> milliseconds (null if invalid)
function parseDuration(value) {
  if (typeof value === 'number') return value
  const m = /^(\d+)\s*(s|m|h|d)$/.exec(String(value || '').trim())
  if (!m) return null
  return Number(m[1]) * { s: 1e3, m: 60e3, h: 3600e3, d: 86400e3 }[m[2]]
}

function formatDuration(ms) {
  const s = Math.round(ms / 1000)
  if (s < 120) return `${s} s`
  if (s < 7200) return `${Math.round(s / 60)} min`
  if (s < 172800) return `${Math.round(s / 3600)} h`
  return `${Math.round(s / 86400)} d`
}

// ISO-8601 with an explicit offset (Z or +01:00) -> UTC ISO string, else null.
// Timestamps without offset are rejected (concept 02: "Zeit").
function toUtc(ts) {
  if (typeof ts !== 'string' || !/(Z|[+-]\d{2}:?\d{2})$/.test(ts.trim())) return null
  const ms = Date.parse(ts)
  return Number.isNaN(ms) ? null : new Date(ms).toISOString()
}

// dotted field access: get(ev, 'geo.country')
function getField(obj, path) {
  let cur = obj
  for (const part of String(path).split('.')) {
    if (cur == null || typeof cur !== 'object') return undefined
    cur = cur[part]
  }
  return cur
}

// "{{src_ip}} ({{apps}})" -> values from vars (missing -> "?")
function render(template, vars) {
  return String(template || '').replace(/\{\{\s*([\w.]+)\s*\}\}/g, (m, key) => {
    const v = getField(vars, key)
    if (v === undefined || v === null || v === '') return '?'
    return Array.isArray(v) ? v.join(', ') : String(v)
  })
}

module.exports = { SEVERITIES, SEV_RANK, maxSeverity, parseDuration, formatDuration, toUtc, getField, render }
