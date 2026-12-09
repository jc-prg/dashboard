'use strict'

// SecEvents written by own apps (concept 02, 07). The app name comes from the directory
// (apps/<app>/), never from the event: an app cannot pretend to be another one.
const { splitUri, redactPath, cut, LIMITS } = require('../redact')
const { toUtc, SEVERITIES } = require('../util')

const EVENT_RE = /^[a-z0-9_]+\.[a-z0-9_]+$/
const MAX_LINE = 4096
const MAX_DATA = 2048

function normalizeSecEvent(line, ctx) {
  if (line.length > MAX_LINE) return { error: 'line longer than 4 KB' }
  let raw
  try { raw = JSON.parse(line) } catch { return { error: 'invalid JSON' } }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { error: 'invalid JSON' }
  if (raw.v !== 1) return { error: 'unsupported schema version' }
  const ts = toUtc(raw.ts)
  if (!ts) return { error: 'timestamp without offset' }
  if (!EVENT_RE.test(raw.event || '')) return { error: `invalid event "${cut(String(raw.event), 40)}"` }

  const { path, has_query } = splitUri(raw.path)
  let data = raw.data && typeof raw.data === 'object' && !Array.isArray(raw.data) ? raw.data : {}
  if (JSON.stringify(data).length > MAX_DATA) data = { truncated: true }
  return {
    event: {
      v: 1, ts,
      source: 'app', host: cut(raw.host || ctx.host, LIMITS.field), app: ctx.app,
      event: raw.event,
      severity: SEVERITIES.includes(raw.severity) ? raw.severity : 'low',
      src_ip: typeof raw.src_ip === 'string' ? raw.src_ip : null,
      user: cut(typeof raw.user === 'string' ? raw.user : null, LIMITS.user),
      vhost: cut(typeof raw.vhost === 'string' ? raw.vhost : null, LIMITS.field),
      method: cut(typeof raw.method === 'string' ? raw.method : null, 16),
      path: path ? redactPath(path, ctx.rules?.redactPaths) : null,
      status: Number.isInteger(raw.status) ? raw.status : null,
      ua: cut(typeof raw.ua === 'string' ? raw.ua : '', LIMITS.ua),
      request_id: typeof raw.request_id === 'string' ? cut(raw.request_id, 64) : null,
      msg: cut(typeof raw.msg === 'string' ? raw.msg : null, LIMITS.msg),
      tags: Array.isArray(raw.tags) ? raw.tags.filter(t => typeof t === 'string').slice(0, 10).map(t => cut(t, 32)) : [],
      data: has_query ? { ...data, has_query } : data,
    },
  }
}

module.exports = { normalizeSecEvent }
