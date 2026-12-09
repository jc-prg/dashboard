'use strict'

const fs = require('fs')
const { getSetting, setSetting } = require('./db')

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
    return { state: 'missing', error: err.code === 'ENOENT' ? null : err.message, path, jails: [] }
  }
  let data
  try {
    data = JSON.parse(text)
  } catch {
    return { state: 'invalid', error: 'invalid JSON', path, jails: [] }
  }
  const updated = Date.parse(data.updated_at) || mtime
  const jails = Array.isArray(data.jails) ? data.jails.map(j => ({
    ...j,
    banned_ips: Array.isArray(j.banned_ips) ? j.banned_ips : [],
    log_only: Array.isArray(j.actions) && j.actions.length > 0 && j.actions.every(a => /^dummy\b/.test(a)),
  })) : []
  return {
    state: now - updated > STALE_MS ? 'stale' : 'ok',
    path,
    updated_at: new Date(updated).toISOString(),
    age_s: Math.max(0, Math.round((now - updated) / 1000)),
    fail2ban_ok: data.ok !== false,
    error: data.error || null,
    jails,
  }
}

// jails that currently (would) ban an ip
function bannedIn(status, ip) {
  return (status.jails || []).filter(j => j.banned_ips.includes(ip)).map(j => ({ jail: j.name, log_only: j.log_only }))
}

// fail2ban on Debian logs to /var/log/fail2ban.log, not to the journal - so bans are derived from
// the status file: compare the banned ips per jail with the previous run -> f2b.ban / f2b.unban.
// The first run only records the state (no flood of events for existing bans).
function diffBans(db, status, collector) {
  if (status.state !== 'ok' || !status.fail2ban_ok) return 0
  const prev = getSetting(db, 'f2b_banned', null)
  const current = Object.fromEntries(status.jails.map(j => [j.name, j.banned_ips]))
  let n = 0
  if (prev) {
    for (const j of status.jails) {
      const before = new Set(prev[j.name] || [])
      const now = new Set(j.banned_ips)
      const emit = (event, ip) => {
        n++
        collector.ingest({
          v: 1, ts: status.updated_at, source: 'fail2ban', host: collector.host, app: 'fail2ban',
          event, severity: 'info', src_ip: ip,
          msg: `${event === 'f2b.ban' ? (j.log_only ? 'would ban (log only)' : 'banned') : 'unbanned'} in ${j.name}`,
          tags: j.log_only ? ['log-only'] : [], data: { jail: j.name, log_only: j.log_only },
        })
      }
      for (const ip of now) if (!before.has(ip)) emit('f2b.ban', ip)
      for (const ip of before) if (!now.has(ip)) emit('f2b.unban', ip)
    }
  }
  setSetting(db, 'f2b_banned', current)
  return n
}

module.exports = { readF2bStatus, bannedIn, diffBans, STALE_MS }
