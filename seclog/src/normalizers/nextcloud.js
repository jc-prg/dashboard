'use strict'

// Nextcloud nextcloud.log / audit.log (JSON per line: reqId, level, time, remoteAddr, user, app,
// method, url, message) -> SecEvent v1 (concept 03 §5.4). Only the redacted path is kept.
const { splitUri, redactPath, cut, LIMITS } = require('../redact')
const { toUtc } = require('../util')
const { isPrivate } = require('../enrich')
const { DEFAULT_SEVERITY } = require('./catalog')

const RULES = [
  [/^Login failed: '?(.*?)'? \(Remote IP: '?([^')]*)'?\)/, m => ({ event: 'auth.failed', user: m[1] || null, src_ip: m[2] || null })],
  [/Bruteforce attempt from (\S+) detected/i, m => ({ event: 'auth.locked', src_ip: m[1] })],
  [/throttl/i, () => ({ event: 'auth.locked' })],
  [/Detected a login from a suspicious IP/i, () => ({ event: 'auth.success', severity: 'high', tags: ['suspicious'] })],
  [/^Login successful: "?(.*?)"?$/, m => ({ event: 'auth.success', user: m[1] || null })],
  [/^(Password of user .* changed|.*two-factor.*(disabled|removed)|Email address of user .* changed)/i, () => ({ event: 'account.change' })],
  [/^(User created|User deleted|.*added to group "?admin"?|App enabled|App disabled|App ".*" enabled|.*config value .* (set|deleted))/i,
    () => ({ event: 'admin.change' })],
]

function normalizeNextcloud(line, ctx) {
  let raw
  try { raw = JSON.parse(line) } catch { return { error: 'invalid JSON' } }
  if (!raw || typeof raw !== 'object') return { error: 'invalid JSON' }
  // written by the logpull container (remote Nextcloud) after each successful cycle: liveness only
  if (raw.app === 'seclog-heartbeat') return { heartbeat: true }
  const ts = toUtc(raw.time)
  if (!ts) return { error: 'timestamp without offset' }

  const message = typeof raw.message === 'string' ? raw.message
    : (raw.message && typeof raw.message.Message === 'string' ? raw.message.Message : '')
  let hit = null
  for (const [re, fn] of RULES) {
    const m = re.exec(message)
    if (m) { hit = fn(m); break }
  }
  const remote = raw.remoteAddr && raw.remoteAddr !== '--' ? raw.remoteAddr : null
  if (!hit && Number(raw.level) >= 3 && remote && !isPrivate(remote)) hit = { event: 'http.error' }
  if (!hit) return {}

  const { path, has_query } = splitUri(raw.url)
  const user = hit.user || (raw.user && raw.user !== '--' ? raw.user : null)
  const tags = [...(hit.tags || [])]
  if (raw.app === 'admin_audit') tags.push('admin_audit')
  return {
    event: {
      v: 1, ts, source: 'nextcloud', host: ctx.host, app: ctx.app || 'nextcloud-home',
      event: hit.event, severity: hit.severity || DEFAULT_SEVERITY[hit.event] || 'low',
      src_ip: hit.src_ip || remote,
      user: cut(user, LIMITS.user),
      method: cut(raw.method || null, 16),
      path: path ? redactPath(path, ctx.rules?.redactPaths) : null,
      request_id: raw.reqId || null,
      // the message may contain file names - keep only a short, generic part
      msg: cut(message.replace(/"[^"]*"/g, '"…"'), LIMITS.msg),
      tags,
      data: { level: raw.level ?? null, nc_app: raw.app || null, has_query },
    },
  }
}

module.exports = { normalizeNextcloud }
