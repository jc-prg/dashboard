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

describe('FW-WATCH false alarms', () => {
  it.each(['0.0.0.0', '0.1.2.3', '169.254.10.1', '224.0.0.251', '255.255.255.255', '::', 'ff02::1'])('%s is never wan', ip => {
    expect(ipScope(ip, { lanCidrs: PRIVATE, wanIp: null })).toBe('lan')
  })

  it('a public address is still wan', () => {
    expect(ipScope('203.0.113.5', { lanCidrs: PRIVATE, wanIp: null })).toBe('wan')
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
