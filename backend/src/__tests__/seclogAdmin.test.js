'use strict'

// admin.change events of the dashboard: only successful changes, names in data, fixed msg.
const fs = require('fs')
const os = require('os')
const path = require('path')
const express = require('express')
const request = require('supertest')

let dir, file, app

const events = () => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse) : [])
const flush = () => new Promise(r => setTimeout(r, 50))

beforeEach(() => {
  jest.resetModules()
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dash-admin-'))
  file = path.join(dir, 'dashboard.jsonl')
  Object.assign(process.env, { SECLOG_APP: 'dashboard', SECLOG_FILE: file })
  const { secAdminLogger } = require('../seclogAdmin')
  app = express()
  app.set('trust proxy', 1)
  app.use(express.json())
  app.use((req, res, next) => { req.auth = { user: 'jean' }; next() })
  app.use(secAdminLogger())
  app.post('/api/items', (req, res) => {
    if (!req.body.name) return res.status(400).json({ fields: { name: 'required' } })
    res.locals.createdId = 'new-item'
    res.status(201).json({ id: 'new-item' })
  })
  app.put('/api/items/:id', (req, res) => res.json({ id: req.params.id }))
  app.delete('/api/items/:id', (req, res) => (req.params.id === 'missing' ? res.status(404).end() : res.json({ ok: true })))
  app.post('/api/items/import', (req, res) => res.json({ ok: true }))
  app.get('/api/items/export', (req, res) => res.json({ items: [] }))
  app.post('/api/items/:id/action/:action', (req, res) => res.status(202).json({}))
  app.get('/api/items', (req, res) => res.json([]))
})

afterEach(() => {
  require('../seclog')._configure({ SECLOG_APP: 'off' })
  fs.rmSync(dir, { recursive: true, force: true })
  delete process.env.SECLOG_APP
  delete process.env.SECLOG_FILE
})

describe('admin.change', () => {
  it('logs successful changes with fixed msg, user and the names in data', async () => {
    const ip = '203.0.113.9'
    await request(app).post('/api/items').set('X-Forwarded-For', ip).send({ name: 'New' }).expect(201)
    await request(app).put('/api/items/todo').send({ name: 'Todo' }).expect(200)
    await request(app).delete('/api/items/todo').expect(200)
    await request(app).post('/api/items/import').send({ items: [] }).expect(200)
    await request(app).get('/api/items/export').expect(200)
    await request(app).post('/api/items/srv41/action/reboot').expect(202)
    await flush()
    expect(events().map(e => [e.event, e.msg, e.severity, e.user, e.data])).toEqual([
      ['admin.change', 'item created', 'low', 'jean', { item: 'new-item' }],
      ['admin.change', 'item changed', 'low', 'jean', { item: 'todo' }],
      ['admin.change', 'item deleted', 'medium', 'jean', { item: 'todo' }],
      ['admin.change', 'configuration imported (all items replaced)', 'medium', 'jean', {}],
      ['admin.change', 'configuration exported', 'medium', 'jean', {}],
      ['admin.change', 'remote action started', 'medium', 'jean', { item: 'srv41', action: 'reboot' }],
    ])
    expect(events()[0].src_ip).toBe(ip)
  })

  it('rejected requests and reads are not logged', async () => {
    await request(app).post('/api/items').send({}).expect(400)
    await request(app).delete('/api/items/missing').expect(404)
    await request(app).get('/api/items').expect(200)
    await flush()
    expect(events()).toEqual([])
  })
})

describe('power switch route', () => {
  const { adminEventFor } = require('../seclogAdmin')
  it('logs switch toggles with item, device and state', () => {
    expect(adminEventFor('POST', '/api/items/zb/switches/Plug%201/off')).toEqual({
      msg: 'power switch toggled', severity: 'medium', data: { item: 'zb', device: 'Plug 1', state: 'off' },
    })
    expect(adminEventFor('POST', '/api/items/zb/switches/%E0%A4%A/on').data.device).toBe('%E0%A4%A')
  })
})
