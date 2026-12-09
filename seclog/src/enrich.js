'use strict'

const dns = require('dns')

// ---- IPv4 / IPv6 helpers (no dependency) ----
function ipv4ToInt(ip) {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip)
  if (!m) return null
  const parts = m.slice(1).map(Number)
  if (parts.some(p => p > 255)) return null
  return ((parts[0] << 24) >>> 0) + (parts[1] << 16) + (parts[2] << 8) + parts[3]
}

function parseCidr(cidr) {
  const [ip, bits = '32'] = String(cidr).trim().split('/')
  const base = ipv4ToInt(ip)
  const b = Number(bits)
  if (base === null || !(b >= 0 && b <= 32)) return null
  const mask = b === 0 ? 0 : (~0 << (32 - b)) >>> 0
  return { base: (base & mask) >>> 0, mask }
}

function inCidrs(ip, cidrs) {
  const n = ipv4ToInt(ip)
  if (n === null) return false
  return cidrs.some(c => ((n & c.mask) >>> 0) === c.base)
}

function normalizeIp(ip) {
  if (typeof ip !== 'string') return null
  const v = ip.trim()
  if (!v || v === '-') return null
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(v)
  return mapped ? mapped[1] : v
}

// lan: configured private ranges (+ current own WAN ip: hairpin NAT), loopback, else wan.
// Addresses that only exist on the local link are always lan, whatever SECLOG_LAN_CIDRS says:
// 0.0.0.0/8 (e.g. a DHCP client without an address yet), link-local, multicast and broadcast are never
// routed in from the internet - as "wan" they caused false alarms (unexpected-port, DHCP on 67/udp).
function ipScope(ip, { lanCidrs, wanIp }) {
  const v = normalizeIp(ip)
  if (!v) return null
  if (v === '::1' || inCidrs(v, LOOPBACK)) return 'loopback'
  if (wanIp && v === wanIp) return 'lan'
  if (inCidrs(v, lanCidrs) || inCidrs(v, LOCAL_ONLY)) return 'lan'
  if (v === '::' || /^ff[0-9a-f]{2}:/i.test(v)) return 'lan'
  if (/^f[cd][0-9a-f]{2}:/i.test(v) || /^fe[89ab][0-9a-f]:/i.test(v)) return 'lan'
  return 'wan'
}

const LOOPBACK = [parseCidr('127.0.0.0/8')]
const LOCAL_ONLY = ['0.0.0.0/8', '169.254.0.0/16', '224.0.0.0/4', '255.255.255.255/32'].map(parseCidr)
const PRIVATE = ['10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16'].map(parseCidr)

function isPrivate(ip) {
  const v = normalizeIp(ip)
  return !!v && (inCidrs(v, PRIVATE) || inCidrs(v, LOOPBACK) || v === '::1')
}

// ---- enricher with own WAN ip (DynDNS lookup every 5 min) ----
class Enricher {
  constructor({ lanCidrs = PRIVATE, wanHost = null, lookup = dns.promises.lookup, log = console } = {}) {
    this.lanCidrs = Array.isArray(lanCidrs) ? lanCidrs.filter(Boolean) : []
    this.wanHost = wanHost
    this.lookup = lookup
    this.log = log
    this.wanIp = null
    this.timer = null
  }

  static fromEnv(env, opts = {}) {
    const lan = String(env.SECLOG_LAN_CIDRS || '10.0.0.0/8,172.16.0.0/12,192.168.0.0/16')
      .split(',').map(s => s.trim()).filter(Boolean)
    const parsed = lan.map(c => {
      const p = parseCidr(c)
      if (!p) throw new Error(`SECLOG_LAN_CIDRS: invalid entry "${c}"`)
      return p
    })
    return new Enricher({ lanCidrs: parsed, wanHost: env.SECLOG_WAN_HOST || null, ...opts })
  }

  async refreshWanIp() {
    if (!this.wanHost) return
    try {
      const { address } = await this.lookup(this.wanHost, { family: 4 })
      if (address !== this.wanIp) this.log.log?.(`[seclog] own WAN ip: ${address}`)
      this.wanIp = address
    } catch (err) {
      // keep nothing: an old ip may belong to somebody else by now
      this.wanIp = null
      this.log.error?.(`[seclog] WAN ip lookup ${this.wanHost} failed: ${err.message}`)
    }
  }

  start(intervalMs = 5 * 60 * 1000) {
    this.refreshWanIp()
    this.timer = setInterval(() => this.refreshWanIp(), intervalMs)
    this.timer.unref?.()
  }

  stop() { clearInterval(this.timer) }

  enrich(ev) {
    ev.src_ip = normalizeIp(ev.src_ip)
    ev.ip_scope = ev.src_ip ? ipScope(ev.src_ip, { lanCidrs: this.lanCidrs, wanIp: this.wanIp }) : null
    return ev
  }
}

module.exports = { Enricher, ipScope, isPrivate, parseCidr, normalizeIp, PRIVATE }
