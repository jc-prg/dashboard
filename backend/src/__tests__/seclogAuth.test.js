'use strict'

// Dashboard logins in the security log (concept security-logging 07): failed Basic-auth logins,
// failed 2FA codes and the completed 2FA login become SecEvents; expected 401/403 do not.
const fs = require('fs')
const os = require('os')
const path = require('path')
const express = require('express')
const cookieParser = require('cookie-parser')
const request = require('supertest')

let dir, file, app, twoFactor

const basic = (user, pw) => `Basic ${Buffer.from(`${user}:${pw}`).toString('base64')}`
const events = () => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse) : [])
const flush = () => new Promise(r => setTimeout(r, 50))     // write stream
const EXT = '203.0.113.9'

beforeEach(() => {
  jest.resetModules()
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dash-seclog-'))
  file = path.join(dir, 'dashboard.jsonl')
  Object.assign(process.env, {
    SECLOG_APP: 'dashboard', SECLOG_FILE: file, SECLOG_HOST: 'srv41',
    DASHBOARD_PASSWORD: 'right-password', TOKENS_FILE: path.join(dir, 'tokens.json'), INTRANET_CIDR: '192.168.0.0/16',
  })
  const { secHttpLogger } = require('../seclog')
  const { authMiddleware } = require('../middleware/auth')
  const { twoFactorMiddleware } = require('../middleware/twoFactor')
  twoFactor = require('../twoFactor')
  app = express()
  app.set('trust proxy', 1)
  app.use(express.json())
  app.use(cookieParser())
  app.use(secHttpLogger())
  app.use(authMiddleware())
  app.use(twoFactorMiddleware())
  app.use('/api/auth', require('../routes/auth'))
  app.get('/api/items', (req, res) => res.json([]))
})

afterEach(() => {
  require('../seclog')._configure({ SECLOG_APP: 'off' })
  fs.rmSync(dir, { recursive: true, force: true })
  for (const k of ['SECLOG_APP', 'SECLOG_FILE', 'SECLOG_HOST', 'TOKENS_FILE', 'INTRANET_CIDR']) delete process.env[k]
})

describe('dashboard logins in the security log', () => {
  it('wrong password -> auth.failed with user and real ip, never the password', async () => {
    await request(app).get('/api/auth/check').set('X-Forwarded-For', EXT).set('Authorization', basic('mallory', 'guess1'))
      .set('X-Request-ID', 'req-1').expect(401)
    await flush()
    const ev = events()
    expect(ev).toHaveLength(1)
    expect(ev[0]).toMatchObject({ v: 1, source: 'app', app: 'dashboard', host: 'srv41', event: 'auth.failed', severity: 'low',
      user: 'mallory', src_ip: EXT, status: 401, path: '/api/auth/check', request_id: 'req-1' })
    expect(fs.readFileSync(file, 'utf8')).not.toContain('guess1')
  })

  it('the same wrong credentials are logged once per window, other passwords each time', async () => {
    const send = pw => request(app).get('/api/auth/check').set('X-Forwarded-For', EXT).set('Authorization', basic('admin', pw)).expect(401)
    await send('old-password')
    await send('old-password')
    await send('old-password')
    await send('guess2')
    await flush()
    expect(events().map(e => e.event)).toEqual(['auth.failed', 'auth.failed'])
  })

  it('no credentials and the 2FA step are expected - no event', async () => {
    await request(app).get('/api/items').set('X-Forwarded-For', EXT).expect(401)
    await request(app).get('/api/items').set('X-Forwarded-For', EXT).set('Authorization', basic('admin', 'right-password'))
      .expect(403, { error: '2FA_REQUIRED' })
    await flush()
    expect(events()).toEqual([])
  })

  it('wrong 2FA code -> auth.2fa_failed, right code -> auth.success with tag 2fa', async () => {
    const auth = basic('admin', 'right-password')
    const { challengeId, code } = twoFactor.generateChallenge()
    await request(app).post('/api/auth/2fa/verify').set('X-Forwarded-For', EXT).set('Authorization', auth)
      .send({ challengeId, code: code === '111111' ? '222222' : '111111' }).expect(401)
    const second = twoFactor.generateChallenge()
    await request(app).post('/api/auth/2fa/verify').set('X-Forwarded-For', EXT).set('Authorization', auth)
      .send({ challengeId: second.challengeId, code: second.code }).expect(200)
    await flush()
    const ev = events()
    expect(ev.map(e => [e.event, e.severity, e.user, e.src_ip])).toEqual([
      ['auth.2fa_failed', 'low', 'admin', EXT],
      ['auth.success', 'info', 'admin', EXT],
    ])
    expect(ev[1].tags).toEqual(['2fa'])
    expect(JSON.stringify(ev)).not.toMatch(new RegExp(`${code}|${second.code}`))
  })

  it('writes nothing in test runs without SECLOG_FILE / SECLOG_APP', () => {
    const { _configure, seclogStatus } = require('../seclog')
    _configure({ NODE_ENV: 'test' })
    expect(seclogStatus().enabled).toBe(false)
  })
})
