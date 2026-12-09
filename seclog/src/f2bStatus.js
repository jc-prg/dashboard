'use strict'

const fs = require('fs')

// The host timer seclog-f2b-status writes the file every minute. Older than this = timer/fail2ban broken.
const STALE_MS = 3 * 60 * 1000

// Reads the fail2ban status file written by the host (proxy repo: host/debian/sbin/seclog-f2b-status).
function readF2bStatus(path, now = Date.now()) {
  let text
  let mtime
  try {
    mtime = fs.statSync(path).mtimeMs
    text = fs.readFileSync(path, 'utf8')
  } catch (err) {
    return { state: 'missing', error: err.code === 'ENOENT' ? null : err.message, path }
  }
  let data
  try {
    data = JSON.parse(text)
  } catch (err) {
    return { state: 'invalid', error: 'invalid JSON', path }
  }
  const updated = Date.parse(data.updated_at) || mtime
  const jails = Array.isArray(data.jails) ? data.jails.map(j => ({
    ...j,
    log_only: Array.isArray(j.actions) && j.actions.length > 0 && j.actions.every(a => /^dummy\b/.test(a)),
  })) : []
  return {
    state: now - updated > STALE_MS ? 'stale' : 'ok',
    updated_at: new Date(updated).toISOString(),
    age_s: Math.max(0, Math.round((now - updated) / 1000)),
    fail2ban_ok: data.ok !== false,
    error: data.error || null,
    jails,
  }
}

module.exports = { readF2bStatus, STALE_MS }
