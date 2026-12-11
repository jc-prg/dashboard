'use strict'

const fs = require('fs')
const os = require('os')
const path = require('path')
const request = require('supertest')
const { openDb } = require('../db')
const { compileRules } = require('../rules/loader')
const { Enricher } = require('../enrich')
const { NORMALIZERS } = require('../normalizers')
const { Collector } = require('../collector')
const { createApi } = require('../api')

const TOKEN = 'test-token-0123456789'
const NOW = Date.parse('2026-12-09T12:00:00Z')
const auth = { Authorization: `Bearer ${TOKEN}` }
let app, db, dir, collector

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'seclog-api-'))
  const f2bPath = path.join(dir, 'f2b-status.json')
  fs.writeFileSync(f2bPath, JSON.stringify({ v: 1, updated_at: new Date(NOW).toISOString(), ok: true,
    jails: [{ name: 'nginx-sec-scan', actions: ['dummy'], currently_banned: 1, banned_ips: ['203.0.113.7'] }] }))
  db = openDb(':memory:')
  const rulesStore = {
    rules: compileRules({ version: 1, detect: [{ id: 'bf', type: 'threshold', match: { event: 'auth.failed' }, group_by: ['src_ip'],
      threshold: { count: 2, window: '5m' }, severity: 'medium', title: '{{count}} from {{src_ip}}', advice: 'do something' }] }),
    error: null, summary: () => ({ loaded_at: 'x', error: null, classify: [], detect: [{ id: 'bf', type: 'threshold', active: true }] }),
  }
  const enricher = Enricher.fromEnv({})
  collector = new Collector({ db, rulesStore, enricher, normalizers: NORMALIZERS, now: () => NOW })
  const ev = (s, o = {}) => ({ v: 1, ts: new Date(NOW - s * 1000).toISOString(), source: 'app', app: 'todo', event: 'auth.failed',
    severity: 'low', src_ip: '203.0.113.7', user: 'admin', path: '/api/login', tags: [], data: {}, ...o })
  collector.ingest(ev(30))
  collector.ingest(ev(20))
  collector.ingest(ev(10, { event: 'http.scan', path: '/.env', app: 'proxy', source: 'proxy', src_ip: '198.51.100.23' }))
  const inputs = { sources: () => [{ path: '/logs/proxy/access.json', app: 'proxy', normalizer: 'nginx-json', present: true, last_line_at: new Date(NOW - 5000).toISOString(), lines: 3, errors: 0 }] }
  app = createApi({ token: TOKEN, db, inputs, rulesStore, enricher, f2bPath, now: () => NOW })
})

afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

describe('seclog API', () => {
  it('alerts?sources=1 lists apps and vhosts of the alert events; /source-names lists known ones', async () => {
    const r = await request(app).get('/alerts?sources=1').set(auth).expect(200)
    expect(r.body.alerts[0].sources).toEqual(['todo'])
    expect((await request(app).get('/alerts').set(auth)).body.alerts[0].sources).toBeUndefined()
    db.prepare("INSERT INTO stats_hourly VALUES (?, 'todo.example.com', 5, 0, 0, 1)").run(new Date(NOW).toISOString().slice(0, 13) + ':00:00Z')
    const n = await request(app).get('/source-names').set(auth).expect(200)
    expect(n.body).toEqual({ available: true, apps: ['proxy', 'todo'], vhosts: ['todo.example.com'] })
  })

  it('filters app and event by prefix, case-insensitive', async () => {
    const events = async q => (await request(app).get(`/events?${q}`).set(auth).expect(200)).body.events.map(e => `${e.app}/${e.event}`)
    expect(new Set(await events('event=auth'))).toEqual(new Set(['todo/auth.failed']))
    expect(await events('event=HTTP.')).toEqual(['proxy/http.scan'])
    expect(new Set(await events('app=to'))).toEqual(new Set(['todo/auth.failed']))
    expect(await events('app=todo&event=http')).toEqual([])
    expect(await events('event=auth.failed.x')).toEqual([])
  })

  it('filters events by ip_scope (comma list, unknown values ignored)', async () => {
    const { insertEvent } = require('../db')
    insertEvent(db, { ts: new Date(NOW).toISOString(), received_at: 'x', event: 'x.lan', severity: 'info', src_ip: '172.18.0.5', ip_scope: 'lan' })
    insertEvent(db, { ts: new Date(NOW).toISOString(), received_at: 'x', event: 'x.router', severity: 'info', src_ip: '192.168.178.1', ip_scope: 'router' })
    const events = async q => (await request(app).get(`/events?${q}`).set(auth).expect(200)).body.events.map(e => e.ip_scope)
    expect(new Set(await events('ip_scope=lan,loopback'))).toEqual(new Set(['lan']))
    expect(await events('ip_scope=router')).toEqual(['router'])
    expect(new Set(await events('ip_scope=wan'))).toEqual(new Set(['wan']))
    expect((await events('ip_scope=bogus')).length).toBe(5)
  })

  it('requires the token except for /health', async () => {
    await request(app).get('/health').expect(200)
    for (const p of ['/stats', '/events', '/alerts', '/alerts/1', '/ip/1.2.3.4', '/sources', '/f2b', '/timeline']) {
      await request(app).get(p).expect(401)
    }
    await request(app).post('/alerts/1/ack').expect(401)
  })

  it('/stats: events per severity, open alerts, top ips with ban state', async () => {
    const { body } = await request(app).get('/stats?range=24h').set(auth).expect(200)
    expect(body.events_by_severity).toMatchObject({ low: 3 })
    expect(body.alerts_open).toMatchObject({ total: 1, max_severity: 'medium' })
    expect(body.top_ips[0]).toMatchObject({ ip: '203.0.113.7', n: 2, banned: [{ jail: 'nginx-sec-scan', log_only: true }] })
    expect(body.f2b).toMatchObject({ state: 'ok', banned_now: 1, log_only: true })
  })

  it('/events: filters and cursor paging', async () => {
    const all = (await request(app).get('/events').set(auth)).body
    expect(all.events.map(e => e.event)).toEqual(['http.scan', 'auth.failed', 'auth.failed'])
    const page = (await request(app).get('/events?limit=1').set(auth)).body
    expect(page.events).toHaveLength(1)
    const next = (await request(app).get(`/events?limit=5&cursor=${page.next_cursor}`).set(auth)).body
    expect(next.events).toHaveLength(2)
    expect((await request(app).get('/events?event=http.scan').set(auth)).body.events).toHaveLength(1)
    expect((await request(app).get('/events?q=.env').set(auth)).body.events).toHaveLength(1)
    expect((await request(app).get('/events?min_severity=medium').set(auth)).body.events).toHaveLength(0)
  })

  it('/alerts/:id has events, ips, advice; ack sets the acting user; double ack is 409', async () => {
    const { body: list } = await request(app).get('/alerts').set(auth)
    const id = list.alerts[0].id
    const { body } = await request(app).get(`/alerts/${id}`).set(auth).expect(200)
    expect(body.alert).toMatchObject({ rule_id: 'bf', count: 2, title: '2 from 203.0.113.7' })
    expect(body.events).toHaveLength(2)
    expect(body.ips).toMatchObject([{ ip: '203.0.113.7', n: 2, banned: [{ jail: 'nginx-sec-scan' }] }])
    expect(body.rule).toMatchObject({ id: 'bf', advice: 'do something', threshold: { count: 2, window: '5m' } })
    const ack = await request(app).post(`/alerts/${id}/ack`).set(auth).set('X-Acting-User', 'jean').send({ note: 'was me' }).expect(200)
    expect(ack.body.alert).toMatchObject({ status: 'acked', acked_by: 'jean', note: 'was me' })
    await request(app).post(`/alerts/${id}/ack`).set(auth).expect(409)
    await request(app).get('/alerts/9999').set(auth).expect(404)
    expect((await request(app).get('/alerts').set(auth)).body.alerts).toHaveLength(0)
    expect((await request(app).get('/alerts?status=all').set(auth)).body.alerts).toHaveLength(1)
  })

  it('acks and resolves several alerts at once, reporting the ones that cannot change', async () => {
    const ev = s => ({ v: 1, ts: new Date(NOW - s * 1000).toISOString(), source: 'app', app: 'todo', event: 'auth.failed',
      severity: 'low', src_ip: '192.0.2.9', user: 'admin', path: '/api/login', tags: [], data: {} })
    collector.ingest(ev(8))
    collector.ingest(ev(6))
    const ids = (await request(app).get('/alerts').set(auth)).body.alerts.map(a => a.id).sort()
    expect(ids).toHaveLength(2)

    const ack = await request(app).post('/alerts/ack').set(auth).set('X-Acting-User', 'jean')
      .send({ ids: [ids[0], ids[0], 9999], note: 'known' }).expect(200)
    expect(ack.body).toEqual({ changed: [ids[0]], failed: [{ id: 9999, error: 'not found' }] })
    expect((await request(app).get(`/alerts/${ids[0]}`).set(auth)).body.alert).toMatchObject({ status: 'acked', acked_by: 'jean', note: 'known' })

    const resolve = await request(app).post('/alerts/resolve').set(auth).send({ ids }).expect(200)
    expect(resolve.body).toEqual({ changed: ids, failed: [] })
    expect((await request(app).get('/alerts?status=resolved').set(auth)).body.alerts).toHaveLength(2)
    // the note of the ack is kept when the bulk resolve has none
    expect((await request(app).get(`/alerts/${ids[0]}`).set(auth)).body.alert.note).toBe('known')

    for (const ids of [undefined, [], ['x'], [0], Array.from({ length: 201 }, (_, i) => i + 1)]) {
      await request(app).post('/alerts/ack').set(auth).send({ ids }).expect(400)
    }
    await request(app).post('/alerts/ack').send({ ids: [1] }).expect(401)
  })

  it('/ip/:ip and /sources', async () => {
    const { body } = await request(app).get('/ip/203.0.113.7').set(auth).expect(200)
    expect(body).toMatchObject({ total: 2, ip_scope: 'wan', by_event: [{ event: 'auth.failed', n: 2 }], banned: [{ jail: 'nginx-sec-scan' }] })
    expect(body.alerts).toHaveLength(1)
    await request(app).get('/ip/bad;drop').set(auth).expect(400)
    const src = (await request(app).get('/sources').set(auth)).body
    expect(src.sources[0]).toMatchObject({ app: 'proxy', state: 'ok', silence_s: 5 })
  })

  it('/timeline buckets per hour with severities', async () => {
    const { body } = await request(app).get('/timeline?range=24h&bucket=1h').set(auth).expect(200)
    expect(body.buckets.length).toBeGreaterThanOrEqual(24)
    expect(body.buckets.reduce((s, b) => s + b.low, 0)).toBe(3)
  })
})
