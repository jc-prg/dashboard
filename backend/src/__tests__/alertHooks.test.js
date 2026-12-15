'use strict'

const fs = require('fs')
const os = require('os')
const path = require('path')

process.env.ALERT_HOOKS_FILE = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'alert-hooks-')), 'alert-hooks.json')
process.env.SECLOG_API_TOKEN = 'seclog-token'
process.env.SECLOG_URL = 'http://seclog:3002'

jest.mock('../config')
jest.mock('../auditLog')

const express = require('express')
const request = require('supertest')
const { append } = require('../auditLog')
const hooks = require('../alertHooks')
const { createHooksRouter } = require('../routes/hooks')
const alertHooksRouter = require('../routes/alertHooks')

const api = express()
api.use(express.json({ limit: '1mb' }))
api.use('/api/hooks', createHooksRouter({ alertRate: { max: 3, windowMs: 60000 } }))
api.use('/api/alert-hooks', alertHooksRouter)

const realFetch = global.fetch
beforeEach(() => {
  jest.clearAllMocks()
  try { fs.unlinkSync(process.env.ALERT_HOOKS_FILE) } catch {}
  global.fetch = jest.fn(async () => new Response(JSON.stringify({ id: 7, created: true, url: 'https://d/#security/alert/7' }), { status: 201 }))
})
afterAll(() => { global.fetch = realFetch })

const alert = { check: 'ssh-hardening', severity: 'high', title: 'root login allowed', report: '# Report' }

describe('alert hook keys', () => {
  it('creates a key shown once, stores only its hash, finds and removes it', () => {
    const r = hooks.createHook('ssh-audit')
    expect(r).toEqual({ name: 'ssh-audit', key: expect.stringMatching(/^dah_[\w-]{32}$/) })
    const raw = fs.readFileSync(process.env.ALERT_HOOKS_FILE, 'utf8')
    expect(raw).not.toContain(r.key)
    expect(fs.statSync(process.env.ALERT_HOOKS_FILE).mode & 0o777).toBe(0o600)
    expect(hooks.findHook(r.key)).toBe('ssh-audit')
    expect(hooks.findHook(r.key + 'x')).toBeNull()
    expect(hooks.findHook('nope')).toBeNull()
    expect(hooks.listHooks()).toEqual([{ name: 'ssh-audit', createdAt: expect.any(String), lastUsedAt: null }])
    expect(hooks.removeHook('ssh-audit')).toBe(true)
    expect(hooks.findHook(r.key)).toBeNull()
  })

  it('rejects invalid and duplicate names', () => {
    expect(hooks.createHook('SSH Audit').code).toBe(400)
    hooks.createHook('tls')
    expect(hooks.createHook('tls').code).toBe(409)
  })

  it('records the last use at most once a minute', () => {
    hooks.createHook('tls')
    hooks.touch('tls', Date.parse('2026-12-15T10:00:00Z'))
    hooks.touch('tls', Date.parse('2026-12-15T10:00:30Z'))
    expect(hooks.listHooks()[0].lastUsedAt).toBe('2026-12-15T10:00:00.000Z')
  })
})

describe('/api/alert-hooks', () => {
  it('lists, creates (key once) and deletes keys', async () => {
    const c = await request(api).post('/api/alert-hooks').send({ name: 'nextcloud-check' }).expect(201)
    expect(c.body.key).toMatch(/^dah_/)
    expect(append).toHaveBeenCalledWith(expect.objectContaining({ action: 'webhook key created' }))
    const l = await request(api).get('/api/alert-hooks').expect(200)
    expect(l.body.hooks).toEqual([{ name: 'nextcloud-check', createdAt: expect.any(String), lastUsedAt: null }])
    expect(JSON.stringify(l.body)).not.toContain(c.body.key)
    await request(api).post('/api/alert-hooks').send({ name: 'nextcloud-check' }).expect(409)
    await request(api).delete('/api/alert-hooks/nextcloud-check').expect(200)
    await request(api).delete('/api/alert-hooks/nextcloud-check').expect(404)
  })
})

describe('POST /api/hooks/alerts', () => {
  it('forwards the alert with the key name to seclog', async () => {
    const { key } = hooks.createHook('ssh-audit')
    const r = await request(api).post('/api/hooks/alerts').set('X-API-Key', key).send(alert).expect(201)
    expect(r.body).toEqual({ id: 7, created: true, url: 'https://d/#security/alert/7' })
    const [url, opts] = global.fetch.mock.calls[0]
    expect(url).toBe('http://seclog:3002/external-alerts')
    expect(opts.headers).toMatchObject({ Authorization: 'Bearer seclog-token', 'X-Hook-Name': 'ssh-audit' })
    expect(JSON.parse(opts.body)).toEqual(alert)
    expect(hooks.listHooks()[0].lastUsedAt).not.toBeNull()
  })

  it('accepts the key as Bearer token, never from the URL', async () => {
    const { key } = hooks.createHook('ssh-audit')
    await request(api).post('/api/hooks/alerts').set('Authorization', `Bearer ${key}`).send(alert).expect(201)
    await request(api).post(`/api/hooks/alerts?key=${key}`).send(alert).expect(401)
  })

  it('answers 401 for missing or wrong keys without calling seclog', async () => {
    await request(api).post('/api/hooks/alerts').send(alert).expect(401)
    await request(api).post('/api/hooks/alerts').set('X-API-Key', 'dah_wrong').send(alert).expect(401)
    expect(global.fetch).not.toHaveBeenCalled()
  })

  it('passes seclog validation errors on and limits the calls per key', async () => {
    const { key } = hooks.createHook('validation')
    global.fetch.mockResolvedValueOnce(new Response(JSON.stringify({ error: 'invalid alert', fields: { severity: 'required' } }), { status: 400 }))
    const bad = await request(api).post('/api/hooks/alerts').set('X-API-Key', key).send({ check: 'x' }).expect(400)
    expect(bad.body.fields).toHaveProperty('severity')
    await request(api).post('/api/hooks/alerts').set('X-API-Key', key).send(alert).expect(201)
    await request(api).post('/api/hooks/alerts').set('X-API-Key', key).send(alert).expect(201)
    await request(api).post('/api/hooks/alerts').set('X-API-Key', key).send(alert).expect(429)
  })

  it('answers 503 while seclog is down or the tokens differ', async () => {
    const { key } = hooks.createHook('down')
    global.fetch.mockRejectedValueOnce(new Error('ECONNREFUSED'))
    await request(api).post('/api/hooks/alerts').set('X-API-Key', key).send(alert).expect(503)
    global.fetch.mockResolvedValueOnce(new Response('{"error":"unauthorized"}', { status: 401 }))
    await request(api).post('/api/hooks/alerts').set('X-API-Key', key).send(alert).expect(503)
  })
})
