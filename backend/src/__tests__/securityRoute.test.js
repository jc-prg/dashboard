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
    global.fetch.mockReturnValue(reply(200, { available: true, entries: [{ status: 404 }] }))
    const res = await request(api).get('/api/security/raw/proxy?limit=50&min_status=400').expect(200)
    expect(res.body).toEqual({ available: true, entries: [{ status: 404 }] })
    const [url, opts] = global.fetch.mock.calls[0]
    expect(url).toBe(`${SECLOG}/raw/proxy?limit=50&min_status=400`)
    expect(opts.headers.Authorization).toBe('Bearer tok')
    expect(opts.method).toBe('GET')
  })

  it('does not forward paths outside the allowlist', async () => {
    const api = load({ token: 'tok' })
    await request(api).get('/api/security/health').expect(404)
    await request(api).post('/api/security/stats').expect(404)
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
    expect(res.body).toEqual({ available: false, reason: 'seclog answered 401' })
  })

  it('answers {available:false} without calling seclog when no token is configured', async () => {
    const api = load({ token: undefined })
    const res = await request(api).get('/api/security/stats').expect(200)
    expect(res.body).toEqual({ available: false, reason: 'SECLOG_API_TOKEN not configured' })
    expect(global.fetch).not.toHaveBeenCalled()
  })
})
