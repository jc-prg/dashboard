'use strict'

const fs = require('fs')
const os = require('os')
const path = require('path')
const { openDb, transaction, getSetting } = require('../db')
const { compileRules } = require('../rules/loader')
const { Enricher } = require('../enrich')
const { NORMALIZERS } = require('../normalizers')
const { Collector } = require('../collector')
const { InputManager, loadInputs } = require('../inputs/manager')
const { diffBans } = require('../f2bStatus')
const { Maintenance } = require('../maintenance')

const T0 = Date.parse('2026-12-09T12:00:00Z')

function setup(ruleDoc, { now = T0 } = {}) {
  const clock = { t: now }
  const db = openDb(':memory:')
  const rulesStore = { rules: compileRules({ version: 1, ...ruleDoc }), error: null }
  const enricher = Enricher.fromEnv({})
  enricher.wanIp = '93.184.1.1'
  const collector = new Collector({ db, rulesStore, enricher, normalizers: NORMALIZERS, now: () => clock.t, log: { log() {}, error() {} } })
  return { db, collector, clock, rulesStore }
}

const at = s => new Date(T0 + s * 1000).toISOString()
const appFailed = (s, o = {}) => ({ v: 1, ts: at(s), source: 'app', host: 'srv41', app: 'todo', event: 'auth.failed', severity: 'low', src_ip: '203.0.113.7', user: 'admin', tags: [], data: {}, ...o })
const proxyLine = (s, o = {}) => JSON.stringify({ v: 1, ts: at(s), src_ip: '203.0.113.7', vhost: 'todo.jean-claude.de', method: 'POST', uri: '/api/login', status: 401, request_id: `r${s}`, ua: 'x', ...o })

const BRUTEFORCE = {
  detect: [{ id: 'auth-bruteforce-ip', type: 'threshold', match: { event: ['auth.failed', 'http.unauthorized'] }, exclude_duplicates: true,
    group_by: ['src_ip'], threshold: { count: 10, window: '5m' }, severity: 'medium', summary: 'Fehlanmeldungen ({{apps}})', title: '{{count}} von {{src_ip}} ({{apps}})' }],
}

const alerts = db => db.prepare('SELECT * FROM alerts').all()

describe('threshold detection', () => {
  it('10 failed logins in 5 min -> exactly one open alert, further attempts raise its count', () => {
    const { db, collector } = setup(BRUTEFORCE)
    for (let i = 0; i < 9; i++) collector.ingest(appFailed(i * 10))
    expect(alerts(db)).toHaveLength(0)
    collector.ingest(appFailed(100))
    expect(alerts(db)).toMatchObject([{ rule_id: 'auth-bruteforce-ip', group_key: '203.0.113.7', count: 10, status: 'open', severity: 'medium' }])
    collector.ingest(appFailed(110))
    collector.ingest(appFailed(400))          // window moved on, alert still open -> counts
    const [a] = alerts(db)
    expect(alerts(db)).toHaveLength(1)
    expect(a.count).toBe(12)
    expect(a.title).toBe('12 von 203.0.113.7 (todo)')
    expect(a.summary).toBe('Fehlanmeldungen (todo)')
    expect(JSON.parse(a.event_ids)).toHaveLength(12)
  })

  it('proxy 401 and the app event of the same request count once', () => {
    const { db, collector } = setup(BRUTEFORCE)
    const input = { path: '/logs/proxy/access.json', normalizer: 'nginx-json', app: 'proxy' }
    for (let i = 0; i < 9; i++) {
      collector.processLines(input, [proxyLine(i)])
      collector.ingest(appFailed(i, { request_id: `r${i}` }))
    }
    expect(alerts(db)).toHaveLength(0)       // 18 events, but only 9 requests
    const proxyEv = db.prepare("SELECT data FROM events WHERE source = 'proxy' LIMIT 1").get()
    expect(JSON.parse(proxyEv.data).dup_of).toBeGreaterThan(0)
    collector.processLines(input, [proxyLine(20)])
    expect(alerts(db)).toHaveLength(1)
    collector.ingest(appFailed(20, { request_id: 'r20' }))   // same request: no increment, but its app is listed
    expect(alerts(db)[0]).toMatchObject({ count: 10, title: '10 von 203.0.113.7 (proxy, todo)' })
  })

  it('distinct: 5 different ips against one account', () => {
    const { db, collector } = setup({ detect: [{ id: 'user', type: 'threshold', match: { event: 'auth.failed' }, group_by: ['app', 'user'],
      distinct: 'src_ip', threshold: { count: 5, window: '30m' }, severity: 'high', title: '{{user}} from {{count}} ips' }] })
    for (let i = 0; i < 6; i++) collector.ingest(appFailed(i, { src_ip: '203.0.113.7' }))
    expect(alerts(db)).toHaveLength(0)
    for (let i = 1; i <= 4; i++) collector.ingest(appFailed(10 + i, { src_ip: `198.51.100.${i}` }))
    expect(alerts(db)).toMatchObject([{ group_key: 'todo|admin', severity: 'high', title: 'admin from 5 ips' }])
  })

  it('a restart rebuilds the counters from the db without new alerts', () => {
    const { db, collector, rulesStore, clock } = setup(BRUTEFORCE)
    for (let i = 0; i < 9; i++) collector.ingest(appFailed(i))
    const enricher = Enricher.fromEnv({})
    const restarted = new Collector({ db, rulesStore, enricher, normalizers: NORMALIZERS, now: () => clock.t + 20e3 })
    expect(restarted.replay()).toBe(9)
    expect(alerts(db)).toHaveLength(0)
    restarted.ingest(appFailed(20))
    expect(alerts(db)).toHaveLength(1)
  })
})

describe('classification alerts and enrichment', () => {
  const rules = {
    classify: [{ id: 'ssh-from-wan', match: { event: 'ssh.login', ip_scope: 'wan' }, set: { severity: 'high' }, alert: true,
      summary: 'SSH-Login aus dem Internet', title: 'SSH {{user}} von {{src_ip}}' }],
  }
  const ssh = ip => ({ v: 1, ts: at(0), source: 'host', app: 'sshd', event: 'ssh.login', severity: 'info', src_ip: ip, user: 'jean', tags: [], data: {} })

  it('ssh login from the WAN -> high alert; LAN and own WAN ip (hairpin) do not alert', () => {
    const { db, collector } = setup(rules)
    collector.ingest(ssh('192.168.1.20'))
    collector.ingest(ssh('93.184.1.1'))
    expect(alerts(db)).toHaveLength(0)
    collector.ingest(ssh('203.0.113.99'))
    expect(alerts(db)).toMatchObject([{ rule_id: 'ssh-from-wan', severity: 'high', title: 'SSH jean von 203.0.113.99', summary: 'SSH-Login aus dem Internet' }])
    const ev = db.prepare("SELECT ip_scope, severity FROM events WHERE src_ip = '203.0.113.99'").get()
    expect(ev).toEqual({ ip_scope: 'wan', severity: 'high' })
  })

  it('stores a scanner request with redacted path and counts all requests hourly', () => {
    const { db, collector } = setup({ lists: { scanner_paths: '^/\\.env' } })
    const input = { path: 'x', normalizer: 'nginx-json', app: 'proxy' }
    collector.processLines(input, [proxyLine(0, { uri: '/.env?key=123', status: 404 }), proxyLine(1, { uri: '/', status: 200 }), 'not json'])
    expect(db.prepare('SELECT event, path FROM events WHERE source = ?').all('proxy')).toEqual([{ event: 'http.scan', path: '/.env' }])
    expect(db.prepare('SELECT requests, errors_4xx, unique_ips FROM stats_hourly').get()).toEqual({ requests: 2, errors_4xx: 1, unique_ips: 1 })
    expect(db.prepare("SELECT msg FROM events WHERE event = 'seclog.error'").get().msg).toMatch(/1 invalid line/)
  })
})

describe('absence (source-silent)', () => {
  const rules = { detect: [{ id: 'source-silent', type: 'absence', sources: [{ app: 'proxy', max_silence: '30m' }, { app: 'nextcloud-home', max_silence: '24h' }],
    severity: 'medium', summary: 'Quelle {{app}} liefert keine Daten', title: 'Quelle {{app}} seit {{silence}} still' }] }

  it('alerts once when a source is silent, resolves when data arrives; unconfigured sources stay quiet', () => {
    const { db, collector, clock } = setup(rules)
    const seen = new Map([['proxy', { configured: true, last_line_at: at(0) }]])
    clock.t = T0 + 31 * 60e3
    collector.checkSources(seen)
    collector.checkSources(seen)
    expect(alerts(db)).toMatchObject([{ rule_id: 'source-silent', group_key: 'proxy', status: 'open', title: 'Quelle proxy seit 31 min still' }])
    seen.set('proxy', { configured: true, last_line_at: new Date(clock.t).toISOString() })
    collector.checkSources(seen)
    expect(alerts(db)[0]).toMatchObject({ status: 'resolved', acked_by: 'seclog' })
  })
})

describe('fail2ban bans from the status file', () => {
  it('first run records, later runs emit f2b.ban / f2b.unban', () => {
    const { db, collector } = setup({})
    const status = ips => ({ state: 'ok', fail2ban_ok: true, updated_at: at(0), jails: [{ name: 'nginx-sec-scan', log_only: true, banned_ips: ips }] })
    expect(diffBans(db, status(['198.51.100.23']), collector)).toBe(0)
    expect(diffBans(db, status(['198.51.100.23', '45.13.10.2']), collector)).toBe(1)
    expect(diffBans(db, status(['45.13.10.2']), collector)).toBe(1)
    expect(db.prepare("SELECT event, src_ip, msg FROM events WHERE app = 'fail2ban' ORDER BY id").all()).toEqual([
      { event: 'f2b.ban', src_ip: '45.13.10.2', msg: 'would ban (log only) in nginx-sec-scan' },
      { event: 'f2b.unban', src_ip: '198.51.100.23', msg: 'unbanned in nginx-sec-scan' },
    ])
    expect(getSetting(db, 'f2b_banned')).toEqual({ 'nginx-sec-scan': ['45.13.10.2'] })
  })
})

describe('InputManager + restart', () => {
  let dir
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'seclog-in-')) })
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

  it('a restart neither duplicates nor loses events; app comes from the directory', () => {
    fs.mkdirSync(path.join(dir, 'todo'))
    const file = path.join(dir, 'todo', 'todo.jsonl')
    const line = s => JSON.stringify({ ...appFailed(s), app: 'dashboard' })
    fs.writeFileSync(file, line(0) + '\n' + line(1) + '\n')
    const { db, collector } = setup({})
    const inputs = [{ pattern: path.join(dir, '*', '*.jsonl'), normalizer: 'secevent', appFromDir: true }]
    const m1 = new InputManager({ db, collector, inputs })
    m1.discover()
    expect(m1.poll()).toBe(2)
    m1.stop()
    fs.appendFileSync(file, line(2) + '\n')
    const m2 = new InputManager({ db, collector, inputs })
    m2.discover()
    expect(m2.poll()).toBe(1)
    m2.stop()
    expect(db.prepare('SELECT app, count(*) AS n FROM events GROUP BY app').all()).toEqual([{ app: 'todo', n: 3 }])
    expect(m2.lastSeen().get('todo').configured).toBe(true)
  })

  it('remote nextcloud: host from the input, heartbeats keep the source alive without events', () => {
    fs.mkdirSync(path.join(dir, 'nextcloud-strato'))
    const nc = JSON.stringify({ reqId: 'q1', level: 2, time: at(0), remoteAddr: '203.0.113.7', user: '--', app: 'core',
      method: 'POST', url: '/login', message: "Login failed: 'bob' (Remote IP: '203.0.113.7')" })
    fs.writeFileSync(path.join(dir, 'nextcloud-strato', 'nextcloud.log'), nc + '\n')
    fs.writeFileSync(path.join(dir, 'nextcloud-strato', 'heartbeat.log'), JSON.stringify({ time: at(1), app: 'seclog-heartbeat', level: 0, message: 'logpull ok' }) + '\n')
    const { db, collector } = setup({})
    const inputs = loadInputs(null, NORMALIZERS).filter(i => i.pattern === '/logs/remote/*/*.log')
      .map(i => ({ ...i, pattern: path.join(dir, '*', '*.log'), host: 'strato' }))
    const m = new InputManager({ db, collector, inputs })
    m.discover()
    expect(m.poll()).toBe(2)
    m.stop()
    expect(db.prepare('SELECT app, host, event FROM events').all()).toEqual([{ app: 'nextcloud-strato', host: 'strato', event: 'auth.failed' }])
    expect(db.prepare('SELECT errors FROM cursors').all().every(r => r.errors === 0)).toBe(true)
    expect(m.lastSeen().get('nextcloud-strato').last_line_at).toBeTruthy()
  })

  it('loadInputs rejects an invalid host', () => {
    const file = path.join(dir, 'inputs.yml')
    fs.writeFileSync(file, 'files:\n  - { path: /x.log, normalizer: nextcloud, app: a, host: 5 }\n')
    expect(() => loadInputs(file, NORMALIZERS)).toThrow(/host/)
  })
})

describe('maintenance', () => {
  it('applies retention once per day after 03:30 and keeps 7 backups', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'seclog-bk-'))
    const db = openDb(path.join(dir, 'security.db'))
    const { collector } = setup({})
    collector.db = db
    transaction(db, () => {
      collector.ingest(appFailed(0, { ts: '2026-01-01T00:00:00.000Z' }))
      collector.ingest(appFailed(0))
    })
    fs.mkdirSync(path.join(dir, 'backup'))
    for (let d = 1; d <= 8; d++) fs.writeFileSync(path.join(dir, 'backup', `security-2026-11-0${d}.db`), '')
    let now = new Date(2026, 11, 9, 3, 0)
    const m = new Maintenance({ db, backupDir: path.join(dir, 'backup'), now: () => now, log: { log() {}, error() {} } })
    expect(m.tick()).toBe(false)            // before 03:30
    now = new Date(2026, 11, 9, 3, 31)
    expect(m.tick()).toBe(true)
    expect(m.tick()).toBe(false)            // once per day
    expect(db.prepare('SELECT count(*) AS n FROM events').get().n).toBe(1)
    const backups = fs.readdirSync(path.join(dir, 'backup')).sort()
    expect(backups).toHaveLength(7)
    expect(backups[backups.length - 1]).toBe('security-2026-12-09.db')
    db.close()
    fs.rmSync(dir, { recursive: true, force: true })
  })
})
