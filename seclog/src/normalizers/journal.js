'use strict'

// journald export (host/debian/systemd/seclog-journal.service, journalctl -o json):
// sshd, sudo, kernel FW-WATCH and the heartbeat of the fail2ban status timer.
const { sudoProgram, cut, LIMITS } = require('../redact')
const { DEFAULT_SEVERITY } = require('./catalog')

function message(raw) {
  const m = raw.MESSAGE
  if (Array.isArray(m)) return Buffer.from(m).toString('utf8')   // non-UTF8 messages come as byte arrays
  return typeof m === 'string' ? m : ''
}

function tsFrom(raw) {
  const us = Number(raw.__REALTIME_TIMESTAMP)
  return Number.isFinite(us) && us > 0 ? new Date(Math.floor(us / 1000)).toISOString() : null
}

function ev(base, fields) {
  const event = fields.event
  return { v: 1, ...base, severity: DEFAULT_SEVERITY[event] || 'info', tags: [], data: {}, ...fields }
}

const SSH = [
  [/^Accepted (\S+) for (\S+) from (\S+) port \d+(?: ssh2)?(?:: (.*))?$/, m => ({
    event: 'ssh.login', user: m[2], src_ip: m[3],
    data: { method: m[1], key_fp: m[4] ? cut(m[4].trim(), 128) : null },
    msg: `ssh login (${m[1]})`,
  })],
  [/^Failed (\S+) for (?:invalid user )?(\S*) from (\S+) port \d+/, m => ({
    event: 'auth.failed', user: m[2] || null, src_ip: m[3], data: { method: m[1] }, msg: `ssh: failed ${m[1]}`,
  })],
  [/^Invalid user (\S*) from (\S+) port \d+/, m => ({
    event: 'auth.failed', user: m[1] || null, src_ip: m[2], msg: 'ssh: invalid user',
  })],
  [/^Connection closed by (?:authenticating|invalid) user (\S*) (\S+) port \d+ \[preauth\]/, m => ({
    event: 'auth.failed', user: m[1] || null, src_ip: m[2], msg: 'ssh: connection closed during authentication',
  })],
]

function sshEvent(msg, base) {
  for (const [re, fn] of SSH) {
    const m = re.exec(msg)
    if (m) return ev(base, { source: 'host', app: 'sshd', ...fn(m) })
  }
  return null
}

function sudoEvent(msg, base) {
  // "jean : TTY=pts/0 ; PWD=/home/jean ; USER=root ; COMMAND=/usr/bin/mysql -pgeheim"
  // "jean : 3 incorrect password attempts ; TTY=pts/0 ; ... ; COMMAND=/usr/bin/x"
  const m = /^\s*(\S+) : (.*)$/.exec(msg)
  if (m && /COMMAND=/.test(m[2])) {
    const fields = Object.fromEntries(m[2].split(' ; ').map(p => {
      const i = p.indexOf('=')
      return i === -1 ? [p.trim(), true] : [p.slice(0, i).trim(), p.slice(i + 1)]
    }))
    const failed = /incorrect password|NOT in sudoers|authentication failure|command not allowed/i.test(m[2])
    const cmd = sudoProgram(fields.COMMAND)
    return ev(base, {
      source: 'host', app: 'sudo', event: 'priv.sudo', severity: failed ? 'medium' : 'info',
      user: cut(m[1], LIMITS.user),
      data: { cmd, run_as: typeof fields.USER === 'string' ? fields.USER : null, failed },
      msg: failed ? `sudo failed: ${cmd}` : `sudo ${cmd}`,
    })
  }
  // pam: "pam_unix(sudo:auth): authentication failure; logname=jean uid=1000 ... user=jean"
  if (/pam_unix\(sudo:auth\): authentication failure/.test(msg)) {
    const user = /\buser=(\S+)/.exec(msg)?.[1] || /\blogname=(\S+)/.exec(msg)?.[1] || null
    return ev(base, {
      source: 'host', app: 'sudo', event: 'priv.sudo', severity: 'medium', user,
      data: { failed: true }, msg: 'sudo authentication failure',
    })
  }
  return null
}

const TCP_FLAGS = ['CWR', 'ECE', 'URG', 'ACK', 'PSH', 'RST', 'SYN', 'FIN']

function firewallEvent(msg, base) {
  // "FW-WATCH IN=eth0 OUT= MAC=... SRC=203.0.113.9 DST=192.168.1.41 ... PROTO=TCP SPT=51234 DPT=21
  //  WINDOW=64240 RES=0x00 SYN URGP=0" - TCP flags are single words after RES=
  if (!msg.includes('FW-WATCH')) return null
  const field = k => new RegExp(`\\b${k}=(\\S*)`).exec(msg)?.[1] || null
  const dport = Number(field('DPT')) || null
  const sport = Number(field('SPT')) || null
  const proto = (field('PROTO') || '').toLowerCase() || null
  const data = { dport, sport, proto, in: field('IN'), dst: field('DST') }
  let what = `new ${proto || '?'} connection`
  let note = ''
  if (proto === 'tcp') {
    // Only SYN without ACK opens a connection. Anything else (ACK, FIN, RST) is usually a late packet
    // of one of the server's own outgoing connections that conntrack no longer knows.
    data.flags = msg.split(/\s+/).filter(w => TCP_FLAGS.includes(w))
    data.syn = data.flags.includes('SYN') && !data.flags.includes('ACK')
    if (data.flags.length && !data.syn) {
      what = `tcp packet (${data.flags.join(' ')})`
      note = ' – no connection attempt, likely a late reply to an outgoing connection'
    }
  }
  return ev(base, {
    source: 'firewall', app: 'firewall', event: 'fw.unexpected_port',
    src_ip: field('SRC'),
    data,
    msg: `${what} to port ${dport ?? '?'}${sport ? ` from port ${sport}` : ''}${note}`,
  })
}

function normalizeJournal(line, ctx) {
  let raw
  try { raw = JSON.parse(line) } catch { return { error: 'invalid JSON' } }
  if (!raw || typeof raw !== 'object') return { error: 'invalid JSON' }
  const ts = tsFrom(raw)
  if (!ts) return { error: 'no __REALTIME_TIMESTAMP' }
  const msg = message(raw)
  const ident = raw.SYSLOG_IDENTIFIER || ''
  const unit = raw._SYSTEMD_UNIT || ''
  const base = { ts, host: raw._HOSTNAME || ctx.host }

  if (ident === 'seclog-heartbeat') return { heartbeat: true }
  if (ident === 'kernel') return { event: firewallEvent(msg, base) }
  if (ident === 'sudo') return { event: sudoEvent(msg, base) }
  if (/^sshd(-session)?$/.test(ident) || /^sshd?\.service$/.test(unit) || /^sshd?@/.test(unit)) {
    return { event: sshEvent(msg, base) }
  }
  return {}
}

module.exports = { normalizeJournal }
