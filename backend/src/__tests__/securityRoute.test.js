'use strict'

const express = require('express')
const request = require('supertest')

// the route uses the native fetch (nock 13 cannot intercept it) - mock it directly
const realFetch = global.fetch
const SECLOG = 'http://seclog.test:3002'

function load({ token }) {
  jest.resetModules()
  process.env.SECLOG_URL = SECLOG
  if (token === undefined) delete process.env.SECLOG_API_TOKEN
  else process.env.SECLOG_API_TOKEN = token
  const api = express()
  api.use('/api/security', require('../routes/security'))
  return api
}

function reply(status, body) {
  return Promise.resolve({ ok: status < 400, status, text: () => Promise.resolve(JSON.stringify(body)) })
}

beforeEach(() => { global.fetch = jest.fn() })
afterAll(() => { global.fetch = realFetch })

describe('/api/security proxy', () => {
  it('forwards allowed endpoints with the bearer token and the query string', async () => {
    const api = load({ token: 'tok' })
    global.fetch.mockReturnValue(reply(200, { available: true, events: [{ status: 404 }] }))
    const res = await request(api).get('/api/security/events?limit=50&app=proxy').expect(200)
    expect(res.body).toEqual({ available: true, events: [{ status: 404 }] })
    const [url, opts] = global.fetch.mock.calls[0]
    expect(url).toBe(`${SECLOG}/events?limit=50&app=proxy`)
    expect(opts.headers.Authorization).toBe('Bearer tok')
    expect(opts.method).toBe('GET')
  })

  it('does not forward paths outside the allowlist', async () => {
    const api = load({ token: 'tok' })
    await request(api).get('/api/security/health').expect(404)
    await request(api).post('/api/security/stats').expect(404)
    await request(api).get('/api/security/raw/proxy').expect(404)
    expect(global.fetch).not.toHaveBeenCalled()
  })

  it('answers 200 {available:false} when seclog is not reachable (no apiLimiter hit)', async () => {
    const api = load({ token: 'tok' })
    global.fetch.mockRejectedValue(new TypeError('fetch failed'))
    const res = await request(api).get('/api/security/stats').expect(200)
    expect(res.body).toEqual({ available: false, reason: 'seclog not reachable' })
  })

  it('answers {available:false} on a token mismatch (seclog 401)', async () => {
    const api = load({ token: 'tok' })
    global.fetch.mockReturnValue(reply(401, { error: 'unauthorized' }))
    const res = await request(api).get('/api/security/f2b').expect(200)
    expect(res.body).toMatchObject({ available: false, reason: expect.stringMatching(/401/) })
  })

  it('forwards ack with JSON body and the acting user, passes 409 through', async () => {
    const api = express()
    api.use(express.json())
    api.use((req, res, next) => { req.auth = { user: 'jean' }; next() })
    api.use('/api/security', (load({ token: 'tok' }), require('../routes/security')))
    global.fetch.mockReturnValue(reply(409, { error: 'already acked' }))
    const res = await request(api).post('/api/security/alerts/7/ack').send({ note: 'was me' }).expect(409)
    expect(res.body).toEqual({ error: 'already acked' })
    const [url, opts] = global.fetch.mock.calls[0]
    expect(url).toBe(`${SECLOG}/alerts/7/ack`)
    expect(opts.method).toBe('POST')
    expect(JSON.parse(opts.body)).toEqual({ note: 'was me' })
    expect(opts.headers['X-Acting-User']).toBe('jean')
  })

  it('forwards bulk ack/resolve with the ids', async () => {
    const api = express()
    api.use(express.json())
    api.use((req, res, next) => { req.auth = { user: 'jean' }; next() })
    api.use('/api/security', (load({ token: 'tok' }), require('../routes/security')))
    global.fetch.mockReturnValue(reply(200, { changed: [1, 2], failed: [] }))
    for (const action of ['ack', 'resolve']) {
      const res = await request(api).post(`/api/security/alerts/${action}`).send({ ids: [1, 2] }).expect(200)
      expect(res.body).toEqual({ changed: [1, 2], failed: [] })
      const [url, opts] = global.fetch.mock.calls.at(-1)
      expect(url).toBe(`${SECLOG}/alerts/${action}`)
      expect(JSON.parse(opts.body)).toEqual({ ids: [1, 2] })
      expect(opts.headers['X-Acting-User']).toBe('jean')
    }
  })

  it('forwards PUT /settings and POST /test-alert with JSON body', async () => {
    const api = express()
    api.use(express.json())
    api.use('/api/security', (load({ token: 'tok' }), require('../routes/security')))
    global.fetch.mockReturnValue(reply(200, { ok: true }))
    await request(api).put('/api/security/settings').send({ values: { cooldown_min: 30 } }).expect(200)
    await request(api).post('/api/security/test-alert').send({ severity: 'high' }).expect(200)
    const [[url1, put], [url2, post]] = global.fetch.mock.calls
    expect([url1, put.method, JSON.parse(put.body)]).toEqual([`${SECLOG}/settings`, 'PUT', { values: { cooldown_min: 30 } }])
    expect([url2, post.method, post.headers['Content-Type']]).toEqual([`${SECLOG}/test-alert`, 'POST', 'application/json'])
  })

  it('answers 503 for POSTs when seclog is down, 404 for non-numeric alert ids', async () => {
    const api = load({ token: 'tok' })
    global.fetch.mockRejectedValue(new TypeError('fetch failed'))
    await request(api).post('/api/security/alerts/7/resolve').expect(503)
    await request(api).get('/api/security/alerts/abc').expect(404)
  })

  it('answers {available:false} without calling seclog when no token is configured', async () => {
    const api = load({ token: undefined })
    const res = await request(api).get('/api/security/stats').expect(200)
    expect(res.body).toEqual({ available: false, reason: 'SECLOG_API_TOKEN not configured' })
    expect(global.fetch).not.toHaveBeenCalled()
  })
})
