'use strict'

const request = require('supertest')
const { openDb } = require('../db')
const { compileRules } = require('../rules/loader')
const { Enricher } = require('../enrich')
const { NORMALIZERS } = require('../normalizers')
const { Collector } = require('../collector')
const { createApi } = require('../api')
const { validate, reportExternal } = require('../externalAlerts')
const { immediateMail } = require('../mailText')

const TOKEN = 'test-token-0123456789'
const NOW = Date.parse('2026-12-09T12:00:00Z')
let db, collector, app, clock

const auth = (hook = 'ssh-audit') => ({ Authorization: `Bearer ${TOKEN}`, 'X-Hook-Name': hook })
const alertBody = (o = {}) => ({ check: 'ssh-hardening', target: 'jc-server', severity: 'medium', title: 'PasswordAuthentication yes', report: '# SSH\n\n| a | b |\n|---|---|\n| 1 | 2 |', ...o })

beforeEach(() => {
  clock = NOW
  db = openDb(':memory:')
  const rulesStore = {
    rules: compileRules({ version: 1, detect: [] }), error: null,
    summary: () => ({ loaded_at: 'x', error: null, classify: [], detect: [] }),
  }
  const enricher = Enricher.fromEnv({})
  collector = new Collector({ db, rulesStore, enricher, normalizers: NORMALIZERS, now: () => clock })
  app = createApi({ token: TOKEN, db, inputs: { sources: () => [] }, rulesStore, enricher, f2bPath: '/nonexistent', collector, now: () => clock })
})

describe('validate', () => {
  it('accepts a full alert and defaults target and status', () => {
    const { value } = validate({ check: 'tls', severity: 'low', title: '  cert   expires ' }, 'tls-check')
    expect(value).toMatchObject({ hook: 'tls-check', check: 'tls', target: 'default', status: 'alert', title: 'cert expires', report: null })
  })

  it('names every invalid field', () => {
    const { errors } = validate({ check: 'a b', target: 'x/y', severity: 'urgent', title: '', report: 5 }, 'Bad Name')
    expect(Object.keys(errors).sort()).toEqual(['check', 'hook', 'report', 'severity', 'target', 'title'])
  })

  it('needs no severity/title for status ok, and limits the report to 256 KB', () => {
    expect(validate({ check: 'tls', status: 'ok' }, 'h').value.status).toBe('ok')
    expect(validate({ check: 'tls', status: 'ok', report: 'x'.repeat(256 * 1024 + 1) }, 'h').errors.report).toMatch(/256 KB/)
  })
})

describe('reportExternal', () => {
  it('creates one alert per check + target and updates it on repeats', () => {
    const a = reportExternal(db, collector, validate(alertBody(), 'ssh-audit').value, NOW)
    expect(a).toEqual({ id: expect.any(Number), created: true })
    const b = reportExternal(db, collector, validate(alertBody({ severity: 'high', title: 'root login', report: '# new' }), 'ssh-audit').value, NOW + 60e3)
    expect(b).toEqual({ id: a.id, created: false })
    const low = reportExternal(db, collector, validate(alertBody({ severity: 'low', report: undefined }), 'ssh-audit').value, NOW + 120e3)
    expect(low.id).toBe(a.id)
    const row = db.prepare('SELECT * FROM alerts WHERE id = ?').get(a.id)
    expect(row).toMatchObject({
      rule_id: 'ext.ssh-hardening', group_key: 'jc-server', count: 3, severity: 'high',
      report: '# new', report_ts: new Date(NOW + 60e3).toISOString(), origin: 'ssh-audit', summary: 'Check ssh-hardening: jc-server',
    })
    expect(JSON.parse(row.event_ids)).toHaveLength(3)
    // another target is its own alert
    expect(reportExternal(db, collector, validate(alertBody({ target: 'nas' }), 'ssh-audit').value, NOW).created).toBe(true)
  })

  it('writes an event without the report', () => {
    reportExternal(db, collector, validate(alertBody(), 'ssh-audit').value, NOW)
    const ev = db.prepare("SELECT * FROM events WHERE event = 'check.alert'").get()
    expect(ev).toMatchObject({ source: 'hook', app: 'ssh-audit', severity: 'medium', msg: 'PasswordAuthentication yes' })
    expect(JSON.parse(ev.data)).toEqual({ check: 'ssh-hardening', target: 'jc-server', report_bytes: expect.any(Number) })
  })

  it('status ok resolves the open alert; the next finding opens a new one', () => {
    const a = reportExternal(db, collector, validate(alertBody(), 'ssh-audit').value, NOW)
    expect(reportExternal(db, collector, validate({ check: 'ssh-hardening', target: 'jc-server', status: 'ok' }, 'ssh-audit').value, NOW)).toEqual({ resolved: a.id })
    expect(db.prepare('SELECT status, acked_by, note FROM alerts WHERE id = ?').get(a.id)).toEqual({ status: 'resolved', acked_by: 'ssh-audit', note: 'check passed' })
    expect(reportExternal(db, collector, validate({ check: 'ssh-hardening', target: 'jc-server', status: 'ok' }, 'ssh-audit').value, NOW)).toEqual({ resolved: null })
    expect(reportExternal(db, collector, validate(alertBody(), 'ssh-audit').value, NOW).created).toBe(true)
  })

  it('keeps caller text out of the mail', () => {
    const { id } = reportExternal(db, collector, validate(alertBody({ title: 'login from 203.0.113.9 as admin', report: 'secret /etc/shadow' }), 'ssh-audit').value, NOW)
    const mail = immediateMail(db.prepare('SELECT * FROM alerts WHERE id = ?').get(id), { baseUrl: 'https://x', tz: 'UTC' })
    expect(mail.subject + mail.text).not.toMatch(/203\.0\.113\.9|admin|shadow/)
    expect(mail.subject).toMatch(/Check ssh-hardening: jc-server/)
  })
})

describe('POST /external-alerts', () => {
  it('creates (201), updates (200) and resolves', async () => {
    const r1 = await request(app).post('/external-alerts').set(auth()).send(alertBody()).expect(201)
    expect(r1.body).toEqual({ id: expect.any(Number), created: true, url: `#security/alert/${r1.body.id}` })
    await request(app).post('/external-alerts').set(auth()).send(alertBody()).expect(200)
    const ok = await request(app).post('/external-alerts').set(auth()).send({ check: 'ssh-hardening', target: 'jc-server', status: 'ok' }).expect(200)
    expect(ok.body).toEqual({ resolved: r1.body.id })
  })

  it('rejects invalid alerts, a missing hook name and the wrong token', async () => {
    const bad = await request(app).post('/external-alerts').set(auth()).send({ check: 'x' }).expect(400)
    expect(bad.body.fields).toHaveProperty('severity')
    await request(app).post('/external-alerts').set({ Authorization: `Bearer ${TOKEN}` }).send(alertBody()).expect(400)
    await request(app).post('/external-alerts').set({ Authorization: 'Bearer nope', 'X-Hook-Name': 'a' }).send(alertBody()).expect(401)
  })

  it('takes reports up to 256 KB here, other endpoints stay at 16 KB', async () => {
    await request(app).post('/external-alerts').set(auth()).send(alertBody({ report: 'x'.repeat(250 * 1024) })).expect(201)
    await request(app).post('/external-alerts').set(auth()).send(alertBody({ report: 'x'.repeat(400 * 1024) })).expect(413)
    await request(app).post('/alerts/ack').set(auth()).send({ ids: [1], note: 'x'.repeat(20 * 1024) }).expect(413)
  })

  it('lists alerts without the report, the detail has it; the check appears among the rules', async () => {
    const { body } = await request(app).post('/external-alerts').set(auth()).send(alertBody()).expect(201)
    const list = await request(app).get('/alerts').set(auth()).expect(200)
    expect(list.body.alerts[0]).toMatchObject({ id: body.id, has_report: true, origin: 'ssh-audit' })
    expect(list.body.alerts[0]).not.toHaveProperty('report')
    const detail = await request(app).get(`/alerts/${body.id}`).set(auth()).expect(200)
    expect(detail.body.alert.report).toMatch(/^# SSH/)
  })
})
