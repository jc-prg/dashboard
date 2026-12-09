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

// loopback | router | lan | wan
//   router: the own WAN ip (hairpin NAT: LAN clients using the public name) and the router's LAN
//           address(es) (SECLOG_ROUTER_IPS) - internal, shown dark green in the dashboard
//   lan:    configured private ranges (SECLOG_LAN_CIDRS) plus addresses that are always internal,
//           whatever SECLOG_LAN_CIDRS says: docker networks (172.16.0.0/12), 0.0.0.0/8 (e.g. a DHCP
//           client without an address yet), link-local, multicast and broadcast - never routed in from
//           the internet; as "wan" they caused false alarms (unexpected-port, DHCP on 67/udp)
// Rules only test ip_scope: wan, so router and lan behave the same there.
function ipScope(ip, { lanCidrs, wanIp, routerIps = [] }) {
  const v = normalizeIp(ip)
  if (!v) return null
  if (v === '::1' || inCidrs(v, LOOPBACK)) return 'loopback'
  if ((wanIp && v === wanIp) || routerIps.includes(v)) return 'router'
  if (inCidrs(v, lanCidrs) || inCidrs(v, LOCAL_ONLY)) return 'lan'
  if (v === '::' || /^ff[0-9a-f]{2}:/i.test(v)) return 'lan'
  if (/^f[cd][0-9a-f]{2}:/i.test(v) || /^fe[89ab][0-9a-f]:/i.test(v)) return 'lan'
  return 'wan'
}

const LOOPBACK = [parseCidr('127.0.0.0/8')]
const LOCAL_ONLY = ['0.0.0.0/8', '169.254.0.0/16', '172.16.0.0/12', '224.0.0.0/4', '255.255.255.255/32'].map(parseCidr)
const PRIVATE = ['10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16'].map(parseCidr)

function isPrivate(ip) {
  const v = normalizeIp(ip)
  return !!v && (inCidrs(v, PRIVATE) || inCidrs(v, LOOPBACK) || v === '::1')
}

// ---- enricher with own WAN ip (DynDNS lookup every 5 min) ----
class Enricher {
  constructor({ lanCidrs = PRIVATE, wanHost = null, routerIps = [], lookup = dns.promises.lookup, log = console } = {}) {
    this.lanCidrs = Array.isArray(lanCidrs) ? lanCidrs.filter(Boolean) : []
    this.routerIps = routerIps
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
    // unset -> FRITZ!Box default address, empty -> none
    const routerIps = String(env.SECLOG_ROUTER_IPS ?? '192.168.178.1').split(',').map(s => s.trim()).filter(Boolean)
    for (const ip of routerIps) {
      if (ipv4ToInt(ip) === null && !ip.includes(':')) throw new Error(`SECLOG_ROUTER_IPS: invalid entry "${ip}"`)
    }
    return new Enricher({ lanCidrs: parsed, wanHost: env.SECLOG_WAN_HOST || null, routerIps, ...opts })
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

  // first lookup, waited for at most timeoutMs - call before reading the logs, otherwise the backlog
  // read at start is classified without the own WAN ip (own ip shown as "wan" instead of "router")
  async ready(timeoutMs = 5000) {
    if (!this.wanHost) return null
    let timer
    await Promise.race([this.refreshWanIp(), new Promise(resolve => { timer = setTimeout(resolve, timeoutMs) })])
    clearTimeout(timer)
    return this.wanIp
  }

  start(intervalMs = 5 * 60 * 1000, { initial = true } = {}) {
    if (initial) this.refreshWanIp()
    this.timer = setInterval(() => this.refreshWanIp(), intervalMs)
    this.timer.unref?.()
  }

  // Events of the current WAN ip stored as "wan" (read before the lookup answered, or during a failed
  // lookup) -> "router". Only the last `days`: older ones may be from a time when the address
  // belonged to somebody else. -> number of updated rows
  rescopeWanIp(db, { days = 7, now = Date.now() } = {}) {
    if (!this.wanIp) return 0
    const from = new Date(now - days * 86400e3).toISOString()
    return Number(db.prepare("UPDATE events SET ip_scope = 'router' WHERE src_ip = ? AND ip_scope = 'wan' AND ts >= ?")
      .run(this.wanIp, from).changes)
  }

  stop() { clearInterval(this.timer) }

  // Re-classify stored events after a change of the scope logic or of SECLOG_LAN_CIDRS/ROUTER_IPS
  // (runs at start, cheap: one row per distinct ip). Old "lan" entries that would now be "wan" are kept -
  // they were the WAN ip of that time (hairpin), which is not known any more. -> number of updated rows
  rescope(db) {
    let changed = 0
    const update = db.prepare('UPDATE events SET ip_scope = ? WHERE src_ip = ? AND ip_scope IS ?')
    for (const { src_ip: ip, ip_scope: old } of db.prepare('SELECT DISTINCT src_ip, ip_scope FROM events WHERE src_ip IS NOT NULL').all()) {
      const now = ipScope(ip, { lanCidrs: this.lanCidrs, wanIp: null, routerIps: this.routerIps })
      if (now === old || (old === 'lan' && now === 'wan')) continue
      changed += Number(update.run(now, ip, old).changes)
    }
    return changed
  }

  enrich(ev) {
    ev.src_ip = normalizeIp(ev.src_ip)
    ev.ip_scope = ev.src_ip ? ipScope(ev.src_ip, { lanCidrs: this.lanCidrs, wanIp: this.wanIp, routerIps: this.routerIps }) : null
    return ev
  }
}

module.exports = { Enricher, ipScope, isPrivate, parseCidr, normalizeIp, PRIVATE }
