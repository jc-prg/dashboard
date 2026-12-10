'use strict'

const dns = require('dns')
const net = require('net')

// ---- IPv4 / IPv6 helpers (node:net, no dependency) ----

// canonical form: IPv4-mapped IPv6 -> IPv4, IPv6 lower case and compressed (RFC 5952), zone id dropped.
// Anything that is not an ip address is returned trimmed (normalizers may pass "unknown" etc.).
function normalizeIp(ip) {
  if (typeof ip !== 'string') return null
  let v = ip.trim()
  if (!v || v === '-') return null
  if (v.startsWith('[') && v.endsWith(']')) v = v.slice(1, -1)
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(v)
  if (mapped) return mapped[1]
  const noZone = v.replace(/%.*$/, '')
  if (net.isIPv6(noZone)) return new net.SocketAddress({ address: noZone, family: 'ipv6' }).address
  return v
}

// "a.b.c.d/n" | "x:y::/n" | single address -> { family, address, prefix } or null
function parseCidr(cidr) {
  const [ip, bits, extra] = String(cidr).trim().split('/')
  if (extra !== undefined) return null
  const family = net.isIPv4(ip) ? 'ipv4' : net.isIPv6(ip) ? 'ipv6' : null
  if (!family) return null
  const max = family === 'ipv4' ? 32 : 128
  const prefix = bits === undefined ? max : Number(bits)
  if (!(Number.isInteger(prefix) && prefix >= 0 && prefix <= max && (bits === undefined || /^\d+$/.test(bits)))) return null
  return { family, address: ip, prefix }
}

// one BlockList per cidr array (arrays are built once per enricher)
const lists = new WeakMap()
function blockList(cidrs) {
  let list = lists.get(cidrs)
  if (!list) {
    list = new net.BlockList()
    for (const c of cidrs) if (c) list.addSubnet(c.address, c.prefix, c.family)
    lists.set(cidrs, list)
  }
  return list
}

function inCidrs(ip, cidrs) {
  if (!cidrs || !cidrs.length) return false
  const family = net.isIPv4(ip) ? 'ipv4' : net.isIPv6(ip) ? 'ipv6' : null
  return family ? blockList(cidrs).check(ip, family) : false
}

const cidrList = list => list.map(parseCidr)

// never routed in from the internet - "lan" whatever SECLOG_LAN_CIDRS says:
//   IPv4: 0.0.0.0/8 (DHCP client without address), link-local, docker networks, multicast, broadcast
//   IPv6: unspecified, link-local, unique local (fc00::/7, also docker ipv6), multicast
const LOOPBACK = cidrList(['127.0.0.0/8', '::1/128'])
const LOCAL_ONLY = cidrList(['0.0.0.0/8', '169.254.0.0/16', '172.16.0.0/12', '224.0.0.0/4', '255.255.255.255/32',
  '::/128', 'fe80::/10', 'fc00::/7', 'ff00::/8'])
const PRIVATE = cidrList(['10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16'])
const PRIVATE_ALL = cidrList(['10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', '127.0.0.0/8', '::1/128', 'fe80::/10', 'fc00::/7'])

// loopback | router | lan | wan
//   router: the own WAN ip(s) (IPv4 hairpin NAT: LAN clients using the public name; IPv6: the address
//           the WAN host name resolves to) and the router's address(es) (SECLOG_ROUTER_IPS) - internal,
//           shown dark green in the dashboard
//   lan:    configured ranges (SECLOG_LAN_CIDRS, IPv4 and IPv6), the own IPv6 prefix (wanPrefixes6:
//           the AAAA of SECLOG_WAN_HOST widened to SECLOG_WAN_PREFIX6 bits - LAN clients have public
//           IPv6 addresses from the router's dynamic prefix, there is no NAT) plus LOCAL_ONLY
// Rules only test ip_scope: wan, so router and lan behave the same there.
function ipScope(ip, { lanCidrs, wanIp, wanIps6 = [], wanPrefixes6 = [], routerIps = [] }) {
  const v = normalizeIp(ip)
  if (!v) return null
  if (inCidrs(v, LOOPBACK)) return 'loopback'
  if ((wanIp && v === wanIp) || wanIps6.includes(v) || routerIps.includes(v)) return 'router'
  if (inCidrs(v, lanCidrs) || inCidrs(v, LOCAL_ONLY) || inCidrs(v, wanPrefixes6)) return 'lan'
  return 'wan'
}

// private / internal by address alone (no own prefix knowledge) - used by normalizers
function isPrivate(ip) {
  const v = normalizeIp(ip)
  return !!v && inCidrs(v, PRIVATE_ALL)
}

// ---- enricher with own WAN ip(s) (DynDNS lookup every 5 min) ----
class Enricher {
  constructor({ lanCidrs = PRIVATE, wanHost = null, wanPrefix6 = 64, routerIps = [], lookup = dns.promises.lookup, log = console } = {}) {
    this.lanCidrs = Array.isArray(lanCidrs) ? lanCidrs.filter(Boolean) : []
    this.routerIps = routerIps.map(normalizeIp)
    this.wanHost = wanHost                       // one or more names, comma separated
    this.wanPrefix6 = wanPrefix6
    this.lookup = lookup
    this.log = log
    this.wanIp = null                            // IPv4 (A record)
    this.wanIps6 = []                            // IPv6 (AAAA records)
    this.wanPrefixes6 = []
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
      if (!net.isIP(ip)) throw new Error(`SECLOG_ROUTER_IPS: invalid entry "${ip}"`)
    }
    const p6 = env.SECLOG_WAN_PREFIX6 === undefined || env.SECLOG_WAN_PREFIX6 === '' ? 64 : Number(env.SECLOG_WAN_PREFIX6)
    if (!(Number.isInteger(p6) && p6 >= 32 && p6 <= 128)) throw new Error(`SECLOG_WAN_PREFIX6: must be 32..128, got "${env.SECLOG_WAN_PREFIX6}"`)
    return new Enricher({ lanCidrs: parsed, wanHost: env.SECLOG_WAN_HOST || null, wanPrefix6: p6, routerIps, ...opts })
  }

  get wanHosts() {
    return String(this.wanHost || '').split(',').map(s => s.trim()).filter(Boolean)
  }

  get scopeOpts() {
    return { lanCidrs: this.lanCidrs, wanIp: this.wanIp, wanIps6: this.wanIps6, wanPrefixes6: this.wanPrefixes6, routerIps: this.routerIps }
  }

  async refreshWanIp() {
    if (!this.wanHost) return
    let v4 = null
    const v6 = new Set()
    let failed = 0
    for (const host of this.wanHosts) {
      try {
        let res = await this.lookup(host, { all: true })
        if (!Array.isArray(res)) res = [res]
        for (const { address } of res) {
          const a = normalizeIp(address)
          if (net.isIPv4(a)) v4 = v4 || a
          else if (net.isIPv6(a) && !inCidrs(a, LOCAL_ONLY) && !inCidrs(a, LOOPBACK)) v6.add(a)
        }
      } catch (err) {
        failed++
        this.log.error?.(`[seclog] WAN ip lookup ${host} failed: ${err.message}`)
      }
    }
    // keep nothing on failure: an old ip may belong to somebody else by now
    const ips6 = [...v6].sort()
    if (v4 !== this.wanIp && v4) this.log.log?.(`[seclog] own WAN ip: ${v4}`)
    if (ips6.join() !== this.wanIps6.join() && ips6.length) this.log.log?.(`[seclog] own WAN IPv6: ${ips6.join(', ')} (prefix /${this.wanPrefix6} counts as lan)`)
    if (!v4 && !ips6.length && !failed) this.log.error?.(`[seclog] WAN host ${this.wanHost} has no A/AAAA record`)
    this.wanIp = v4
    this.wanIps6 = ips6
    this.wanPrefixes6 = ips6.map(a => ({ family: 'ipv6', address: a, prefix: this.wanPrefix6 }))
  }

  // first lookup, waited for at most timeoutMs - call before reading the logs, otherwise the backlog
  // read at start is classified without the own WAN ip (own ip shown as "wan" instead of "router")
  async ready(timeoutMs = 5000) {
    if (!this.wanHost) return null
    let timer
    await Promise.race([this.refreshWanIp(), new Promise(resolve => { timer = setTimeout(resolve, timeoutMs) })])
    clearTimeout(timer)
    return this.wanIp || this.wanIps6[0] || null
  }

  start(intervalMs = 5 * 60 * 1000, { initial = true } = {}) {
    if (initial) this.refreshWanIp()
    this.timer = setInterval(() => this.refreshWanIp(), intervalMs)
    this.timer.unref?.()
  }

  // Events of the current WAN ip(s) / own IPv6 prefix stored as "wan" (read before the lookup answered,
  // or during a failed lookup) -> "router"/"lan". Only the last `days`: older ones may be from a time
  // when the address belonged to somebody else. -> number of updated rows
  rescopeWanIp(db, { days = 7, now = Date.now() } = {}) {
    if (!this.wanIp && !this.wanIps6.length) return 0
    const from = new Date(now - days * 86400e3).toISOString()
    const update = db.prepare("UPDATE events SET ip_scope = ? WHERE src_ip = ? AND ip_scope = 'wan' AND ts >= ?")
    let changed = 0
    for (const { src_ip: ip } of db.prepare("SELECT DISTINCT src_ip FROM events WHERE ip_scope = 'wan' AND ts >= ?").all(from)) {
      const scope = ipScope(ip, this.scopeOpts)
      if (scope !== 'wan') changed += Number(update.run(scope, ip, from).changes)
    }
    return changed
  }

  stop() { clearInterval(this.timer) }

  // Re-classify stored events after a change of the scope logic or of SECLOG_LAN_CIDRS/ROUTER_IPS
  // (runs at start, cheap: one row per distinct ip). Old "lan" entries that would now be "wan" are kept -
  // they were the WAN ip / prefix of that time, which is not known any more. -> number of updated rows
  rescope(db) {
    let changed = 0
    const update = db.prepare('UPDATE events SET ip_scope = ? WHERE src_ip = ? AND ip_scope IS ?')
    for (const { src_ip: ip, ip_scope: old } of db.prepare('SELECT DISTINCT src_ip, ip_scope FROM events WHERE src_ip IS NOT NULL').all()) {
      const now = ipScope(ip, { lanCidrs: this.lanCidrs, wanIp: null, routerIps: this.routerIps })
      if (now === old || (old === 'lan' && now === 'wan') || (old === 'router' && now === 'wan')) continue
      changed += Number(update.run(now, ip, old).changes)
    }
    return changed
  }

  enrich(ev) {
    ev.src_ip = normalizeIp(ev.src_ip)
    ev.ip_scope = ev.src_ip ? ipScope(ev.src_ip, this.scopeOpts) : null
    return ev
  }
}

module.exports = { Enricher, ipScope, isPrivate, parseCidr, normalizeIp, inCidrs, PRIVATE }
