'use strict'

// FW-WATCH end to end with the real rules file: DHCP broadcasts from 0.0.0.0 must not raise the
// unexpected-port alert (false alarm "Zugriff von 0.0.0.0 auf Port 67/udp"), real outside access must.
const path = require('path')
const { openDb } = require('../db')
const { loadRulesFile } = require('../rules/loader')
const { Enricher, ipScope, PRIVATE } = require('../enrich')
const { NORMALIZERS } = require('../normalizers')
const { Collector } = require('../collector')

const rules = loadRulesFile(path.join(__dirname, '../../../config/seclog/security-rules.yml'))

function run(lines) {
  const db = openDb(':memory:')
  const collector = new Collector({ db, rulesStore: { rules }, enricher: Enricher.fromEnv({}), normalizers: NORMALIZERS })
  const input = { path: '/logs/seclog/host/host-journal.jsonl', normalizer: 'journal', app: 'host' }
  collector.processLines(input, lines.map(msg => JSON.stringify({
    __REALTIME_TIMESTAMP: String(Date.now() * 1000), _HOSTNAME: 'srv41', SYSLOG_IDENTIFIER: 'kernel', MESSAGE: msg,
  })))
  return {
    events: db.prepare("SELECT src_ip, ip_scope FROM events WHERE event = 'fw.unexpected_port'").all(),
    alerts: db.prepare('SELECT rule_id, group_key FROM alerts').all(),
  }
}

const fw = (src, dst, proto, dport) =>
  `FW-WATCH IN=eth0 OUT= MAC=ff:ff:ff:ff:ff:ff SRC=${src} DST=${dst} LEN=328 PROTO=${proto} SPT=68 DPT=${dport} LEN=308`

describe('own health checks', () => {
  const { NORMALIZERS: N } = require('../normalizers')
  function ingest(src_ip, ua, wanIp = '95.157.12.133') {
    const db = openDb(':memory:')
    const enricher = Enricher.fromEnv({})
    enricher.wanIp = wanIp
    const collector = new Collector({ db, rulesStore: { rules }, enricher, normalizers: N })
    collector.processLines({ path: '/logs/proxy/access.json', normalizer: 'nginx-json', app: 'proxy' }, [JSON.stringify({
      v: 1, ts: new Date().toISOString(), src_ip, vhost: 'app.example.com', method: 'GET', uri: '/', status: 401, bytes: 1,
      rt: 0.01, ua, referer: '', upstream: '', upstream_status: '401', urt: '0.01', limit_req: 'PASSED', tls: 'TLSv1.3', request_id: 'r1',
    })])
    return db.prepare('SELECT event, ip_scope FROM events').all()
  }

  it('dashboard checks from the own WAN ip or the LAN are dropped', () => {
    expect(ingest('95.157.12.133', 'jc-dashboard-healthcheck/1')).toEqual([])
    expect(ingest('192.168.1.41', 'jc-dashboard-healthcheck/1')).toEqual([])
  })

  it('the same user agent from outside and other clients from the own ip are kept', () => {
    expect(ingest('203.0.113.5', 'jc-dashboard-healthcheck/1')).toEqual([{ event: 'http.unauthorized', ip_scope: 'wan' }])
    expect(ingest('95.157.12.133', 'node')).toEqual([{ event: 'http.unauthorized', ip_scope: 'router' }])
  })
})

describe('FW-WATCH false alarms', () => {
  it.each(['0.0.0.0', '0.1.2.3', '169.254.10.1', '224.0.0.251', '255.255.255.255', '::', 'ff02::1'])('%s is never wan', ip => {
    expect(ipScope(ip, { lanCidrs: PRIVATE, wanIp: null })).toBe('lan')
  })

  it('docker networks are lan even with custom SECLOG_LAN_CIDRS; router ips and the own WAN ip are router', () => {
    const e = Enricher.fromEnv({ SECLOG_LAN_CIDRS: '192.168.178.0/24', SECLOG_ROUTER_IPS: '192.168.178.1, 10.0.0.1' })
    e.wanIp = '198.51.100.200'
    const scope = ip => e.enrich({ src_ip: ip }).ip_scope
    expect(scope('172.18.0.5')).toBe('lan')
    expect(scope('192.168.178.1')).toBe('router')
    expect(scope('10.0.0.1')).toBe('router')
    expect(scope('198.51.100.200')).toBe('router')
    expect(scope('192.168.178.20')).toBe('lan')
    expect(scope('203.0.113.5')).toBe('wan')
    expect(Enricher.fromEnv({}).routerIps).toEqual(['192.168.178.1'])
    expect(Enricher.fromEnv({ SECLOG_ROUTER_IPS: '' }).routerIps).toEqual([])
    expect(() => Enricher.fromEnv({ SECLOG_ROUTER_IPS: 'fritz.box' })).toThrow(/SECLOG_ROUTER_IPS/)
  })

  it('rescope fixes stored events, keeps old hairpin lan entries', () => {
    const { openDb, insertEvent } = require('../db')
    const db = openDb(':memory:')
    const add = (src_ip, ip_scope) => insertEvent(db, { ts: 'x', received_at: 'x', event: 'e', severity: 'info', src_ip, ip_scope })
    add('0.0.0.0', 'wan'); add('172.18.0.5', 'wan'); add('192.168.178.1', 'lan'); add('198.51.100.200', 'lan'); add('203.0.113.5', 'wan')
    expect(Enricher.fromEnv({ SECLOG_LAN_CIDRS: '192.168.178.0/24' }).rescope(db)).toBe(3)
    expect(db.prepare('SELECT src_ip, ip_scope FROM events ORDER BY id').all().map(r => r.ip_scope)).toEqual(['lan', 'lan', 'router', 'lan', 'wan'])
  })

  it('ready() waits for the WAN lookup (bounded), rescopeWanIp fixes the last 7 days only', async () => {
    const lookup = jest.fn(async () => [{ address: '95.157.12.133', family: 4 }])
    const e = Enricher.fromEnv({ SECLOG_WAN_HOST: 'home.example.com' }, { lookup, log: {} })
    expect(await e.ready(1000)).toBe('95.157.12.133')
    expect(e.enrich({ src_ip: '95.157.12.133' }).ip_scope).toBe('router')

    const { openDb, insertEvent } = require('../db')
    const db = openDb(':memory:')
    const now = Date.parse('2026-12-09T12:00:00Z')
    const add = (ts, src_ip, ip_scope) => insertEvent(db, { ts, received_at: 'x', event: 'e', severity: 'info', src_ip, ip_scope })
    add('2026-12-09T08:00:00Z', '95.157.12.133', 'wan')
    add('2026-11-20T08:00:00Z', '95.157.12.133', 'wan')     // older than 7 days: kept
    add('2026-12-09T08:00:00Z', '203.0.113.5', 'wan')
    expect(e.rescopeWanIp(db, { now })).toBe(1)
    expect(db.prepare('SELECT ip_scope FROM events ORDER BY id').all().map(r => r.ip_scope)).toEqual(['router', 'wan', 'wan'])

    const hanging = Enricher.fromEnv({ SECLOG_WAN_HOST: 'x' }, { lookup: () => new Promise(() => {}), log: {} })
    expect(await hanging.ready(20)).toBeNull()
    expect(hanging.rescopeWanIp(db)).toBe(0)
  })

  it('a public address is still wan', () => {
    expect(ipScope('203.0.113.5', { lanCidrs: PRIVATE, wanIp: null })).toBe('wan')
  })
})

describe('IPv6 scopes', () => {
  const { openDb, insertEvent } = require('../db')
  const { normalizeIp, isPrivate } = require('../enrich')
  const HOME = '2a02:2455:1864:5d00:7a56:374b:177:88e'
  const lookup = async host => host === 'home.example.com'
    ? [{ address: '95.157.12.133', family: 4 }, { address: HOME, family: 6 }]
    : [{ address: 'fe80::1', family: 6 }]

  it.each([['::1', 'loopback'], ['fe80::1c2:3ff:fe4:5', 'lan'], ['fd00:1::5', 'lan'], ['fc00::1', 'lan'], ['ff02::fb', 'lan'],
    ['::ffff:192.168.1.5', 'lan'], ['2001:db8::1', 'wan']])('%s is %s without further config', (ip, scope) => {
    expect(ipScope(ip, { lanCidrs: PRIVATE })).toBe(scope)
  })

  it('AAAA of the WAN host: exact address router, its prefix lan, other prefixes wan', async () => {
    const e = Enricher.fromEnv({ SECLOG_WAN_HOST: 'home.example.com' }, { lookup, log: {} })
    expect(await e.ready(1000)).toBe('95.157.12.133')
    expect(e.wanIps6).toEqual([HOME])
    const scope = ip => e.enrich({ src_ip: ip }).ip_scope
    expect(scope(HOME.toUpperCase())).toBe('router')
    expect(scope('2a02:2455:1864:5d00:3b74:5820:4a29:3b87')).toBe('lan')     // privacy address of a LAN client
    expect(scope('2a02:2455:1864:5d01::1')).toBe('wan')                     // next /64 (default prefix)
    expect(scope('95.157.12.133')).toBe('router')

    const wide = Enricher.fromEnv({ SECLOG_WAN_HOST: 'home.example.com', SECLOG_WAN_PREFIX6: '56' }, { lookup, log: {} })
    await wide.ready(1000)
    expect(wide.enrich({ src_ip: '2a02:2455:1864:5d01::1' }).ip_scope).toBe('lan')
    expect(wide.enrich({ src_ip: '2a02:2455:1864:5e00::1' }).ip_scope).toBe('wan')
  })

  it('several WAN host names; link-local AAAA records are ignored', async () => {
    const e = Enricher.fromEnv({ SECLOG_WAN_HOST: 'home.example.com, box.example.net' }, { lookup, log: {} })
    await e.ready(1000)
    expect(e.wanIps6).toEqual([HOME])
  })

  it('a failed lookup forgets the old addresses', async () => {
    let fail = false
    const e = Enricher.fromEnv({ SECLOG_WAN_HOST: 'home.example.com' }, { lookup: async h => { if (fail) throw new Error('SERVFAIL'); return lookup(h) }, log: {} })
    await e.ready(1000)
    fail = true
    await e.refreshWanIp()
    expect([e.wanIp, e.wanIps6, e.wanPrefixes6]).toEqual([null, [], []])
    expect(e.enrich({ src_ip: HOME }).ip_scope).toBe('wan')
  })

  it('IPv6 ranges in SECLOG_LAN_CIDRS and IPv6 router ips (any notation)', () => {
    const e = Enricher.fromEnv({ SECLOG_LAN_CIDRS: '192.168.178.0/24, 2a02:2455:1864:5d00::/56', SECLOG_ROUTER_IPS: '192.168.178.1, 2A02:2455:1864:5D00:0:0:0:1' })
    const scope = ip => e.enrich({ src_ip: ip }).ip_scope
    expect(scope('2a02:2455:1864:5dff::9')).toBe('lan')
    expect(scope('2a02:2455:1864:5d00::1')).toBe('router')
    expect(scope('2a02:2455:1864:5e00::9')).toBe('wan')
    expect(() => Enricher.fromEnv({ SECLOG_LAN_CIDRS: '2a02::/129' })).toThrow(/SECLOG_LAN_CIDRS/)
    expect(() => Enricher.fromEnv({ SECLOG_LAN_CIDRS: '10.0.0.0/8/1' })).toThrow(/SECLOG_LAN_CIDRS/)
    expect(() => Enricher.fromEnv({ SECLOG_WAN_PREFIX6: '200' })).toThrow(/SECLOG_WAN_PREFIX6/)
  })

  it('normalizeIp: canonical IPv6, mapped IPv4, brackets and zone ids', () => {
    expect(normalizeIp('2A02:2455:0000:0:0::1')).toBe('2a02:2455::1')
    expect(normalizeIp('[2001:db8::1]')).toBe('2001:db8::1')
    expect(normalizeIp('fe80::1%eth0')).toBe('fe80::1')
    expect(normalizeIp('::FFFF:10.0.0.1')).toBe('10.0.0.1')
    expect(normalizeIp('unknown')).toBe('unknown')
  })

  it('isPrivate knows IPv6 loopback, link-local and ULA', () => {
    expect(['::1', 'fe80::1', 'fd12::1', '10.1.2.3'].map(isPrivate)).toEqual([true, true, true, true])
    expect(['2001:db8::1', '8.8.8.8', 'garbage'].map(isPrivate)).toEqual([false, false, false])
  })

  it('rescopeWanIp moves recent events of the own prefix to lan and of the own address to router', async () => {
    const e = Enricher.fromEnv({ SECLOG_WAN_HOST: 'home.example.com' }, { lookup, log: {} })
    await e.ready(1000)
    const db = openDb(':memory:')
    const now = Date.parse('2026-12-09T12:00:00Z')
    const add = (ts, src_ip) => insertEvent(db, { ts, received_at: 'x', event: 'e', severity: 'info', src_ip, ip_scope: 'wan' })
    add('2026-12-09T08:00:00Z', '2a02:2455:1864:5d00:3b74:5820:4a29:3b87')
    add('2026-12-09T08:00:00Z', HOME)
    add('2026-11-20T08:00:00Z', '2a02:2455:1864:5d00:3b74:5820:4a29:3b87')   // older than 7 days: kept
    add('2026-12-09T08:00:00Z', '2001:db8::1')
    expect(e.rescopeWanIp(db, { now })).toBe(2)
    expect(db.prepare('SELECT ip_scope FROM events ORDER BY id').all().map(r => r.ip_scope)).toEqual(['lan', 'router', 'wan', 'wan'])
  })

  it('rescope at start keeps old router entries of a former WAN ip', () => {
    const db = openDb(':memory:')
    insertEvent(db, { ts: 'x', received_at: 'x', event: 'e', severity: 'info', src_ip: HOME, ip_scope: 'router' })
    expect(Enricher.fromEnv({}).rescope(db)).toBe(0)
  })

  it('DHCP DISCOVER/REQUEST from 0.0.0.0 to 67/udp is dropped, no alert', () => {
    const r = run([fw('0.0.0.0', '255.255.255.255', 'UDP', 67), fw('0.0.0.0', '255.255.255.255', 'UDP', 68)])
    expect(r.events).toEqual([])
    expect(r.alerts).toEqual([])
  })

  it('other traffic from 0.0.0.0 is stored but does not alert (not wan)', () => {
    const r = run([fw('0.0.0.0', '192.168.1.41', 'TCP', 22)])
    expect(r.events).toEqual([{ src_ip: '0.0.0.0', ip_scope: 'lan' }])
    expect(r.alerts).toEqual([])
  })

  it('DHCP from a real public ip and other outside access still alert', () => {
    const r = run([fw('203.0.113.5', '192.168.1.41', 'UDP', 67), fw('198.51.100.9', '192.168.1.41', 'TCP', 21)])
    expect(r.alerts).toEqual([
      { rule_id: 'unexpected-port', group_key: '203.0.113.5' },
      { rule_id: 'unexpected-port', group_key: '198.51.100.9' },
    ])
  })
})
