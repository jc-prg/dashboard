'use strict'

// P4 rule types with the shipped rules file: login-after-failures (sequence) and
// new-login-origin (new_value with learning period).
const path = require('path')
const { openDb, getSetting } = require('../db')
const { loadRulesFile } = require('../rules/loader')
const { Enricher } = require('../enrich')
const { NORMALIZERS } = require('../normalizers')
const { Collector } = require('../collector')
const { decide } = require('../notifier')

const rules = loadRulesFile(path.join(__dirname, '../../../config/seclog/security-rules.yml'))
const T0 = Date.parse('2026-12-09T12:00:00Z')

function setup({ now = T0, db = openDb(':memory:') } = {}) {
  const clock = { t: now }
  const collector = new Collector({ db, rulesStore: { rules }, enricher: Enricher.fromEnv({}), normalizers: NORMALIZERS, now: () => clock.t })
  let n = 0
  const ev = (event, o = {}) => collector.ingest({
    v: 1, ts: new Date(clock.t + (n++) * 1000).toISOString(), source: 'app', app: 'dashboard', event,
    severity: event === 'auth.success' ? 'info' : 'low', src_ip: '203.0.113.7', user: 'admin', tags: [], data: {}, ...o,
  })
  const alerts = rule => db.prepare('SELECT * FROM alerts WHERE rule_id = ? ORDER BY id').all(rule)
  return { db, clock, collector, ev, alerts }
}

describe('login-after-failures (sequence)', () => {
  it('5 failed logins, then a successful one from a WAN ip -> one critical alert that is mailed at once', () => {
    const { ev, alerts } = setup()
    for (let i = 0; i < 5; i++) ev('auth.failed')
    ev('auth.success', { tags: ['2fa'] })
    const [a] = alerts('login-after-failures')
    expect(a).toMatchObject({ severity: 'critical', count: 5, group_key: '203.0.113.7', title: 'Erfolgreicher Login von 203.0.113.7 nach 5 Fehlversuchen (admin@dashboard)' })
    expect(JSON.parse(a.event_ids)).toHaveLength(6)
    expect(decide({ alert: a, settings: { min_severity: 'medium', immediate_severity: 'high' } })).toBe('send')
    // the series is used up: the next success without new failures raises nothing
    ev('auth.success')
    expect(alerts('login-after-failures')).toHaveLength(1)
  })

  it('4 failures, failures older than 30 min, other ips or a success from the LAN raise nothing', () => {
    const s1 = setup()
    for (let i = 0; i < 4; i++) s1.ev('auth.failed')
    s1.ev('auth.success')
    expect(s1.alerts('login-after-failures')).toEqual([])

    const s2 = setup()
    for (let i = 0; i < 5; i++) s2.ev('auth.failed')
    s2.clock.t += 31 * 60e3
    s2.ev('auth.success')
    expect(s2.alerts('login-after-failures')).toEqual([])

    const s3 = setup()
    for (let i = 0; i < 5; i++) s3.ev('auth.failed', { src_ip: '198.51.100.1' })
    s3.ev('auth.success')
    expect(s3.alerts('login-after-failures')).toEqual([])

    const s4 = setup()
    for (let i = 0; i < 5; i++) s4.ev('auth.failed', { src_ip: '192.168.1.20' })
    s4.ev('auth.success', { src_ip: '192.168.1.20' })
    expect(s4.alerts('login-after-failures')).toEqual([])
  })

  it('ssh: failures and a login from the same WAN ip also count', () => {
    const { ev, alerts } = setup()
    for (let i = 0; i < 5; i++) ev('auth.failed', { app: 'sshd', source: 'host', user: 'root' })
    ev('ssh.login', { app: 'sshd', source: 'host', user: 'root' })
    expect(alerts('login-after-failures')).toHaveLength(1)
  })

  it('the failures survive a restart (replay), without raising alerts during the replay', () => {
    const first = setup()
    for (let i = 0; i < 5; i++) first.ev('auth.failed')
    const second = setup({ db: first.db, now: T0 + 60e3 })
    second.collector.replay()
    expect(second.alerts('login-after-failures')).toEqual([])
    second.ev('auth.success')
    expect(second.alerts('login-after-failures')).toHaveLength(1)
  })
})

describe('new-login-origin (new_value)', () => {
  it('learns for 14 days, then a new app+user+ip combination alerts once', () => {
    const { clock, collector, ev, alerts, db } = setup()
    collector.replay()                                     // activation: learning starts now
    expect(getSetting(db, 'new_value_start:new-login-origin')).toBe(new Date(T0).toISOString())
    ev('auth.success', { src_ip: '198.51.100.10' })
    expect(alerts('new-login-origin')).toEqual([])         // learning
    clock.t = T0 + 15 * 86400e3
    ev('auth.success', { src_ip: '198.51.100.10' })        // learned during the learning period
    ev('auth.success', { src_ip: '198.51.100.99' })        // new
    ev('auth.success', { src_ip: '198.51.100.99' })        // now known
    ev('auth.success', { src_ip: '192.168.1.20' })         // LAN: not matched
    const list = alerts('new-login-origin')
    expect(list.map(a => [a.severity, a.group_key])).toEqual([['medium', 'dashboard|admin|198.51.100.99']])
    expect(list[0].title).toBe('Login von neuer IP: admin@dashboard von 198.51.100.99')
    expect(collector.newValueState()).toEqual([{ id: 'new-login-origin', learning_since: new Date(T0).toISOString(),
      learning_until: new Date(T0 + 14 * 86400e3).toISOString(), learning: false, known_values: 2 }])
  })

  it('logins stored before the activation are the baseline', () => {
    const before = setup({ now: T0 - 30 * 86400e3 })
    // events stored before the rule was active
    const { insertEvent } = require('../db')
    insertEvent(before.db, { ts: new Date(T0 - 20 * 86400e3).toISOString(), received_at: 'x', source: 'app', app: 'dashboard',
      event: 'auth.success', severity: 'info', src_ip: '198.51.100.50', ip_scope: 'wan', user: 'admin' })
    const s = setup({ db: before.db, now: T0 - 15 * 86400e3 })
    s.collector.replay()
    s.clock.t = T0
    s.ev('auth.success', { src_ip: '198.51.100.50' })
    expect(s.alerts('new-login-origin')).toEqual([])
  })
})
