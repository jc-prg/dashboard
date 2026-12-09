'use strict'

const fs = require('fs')
const os = require('os')
const path = require('path')
const request = require('supertest')
const { createServer } = require('../server')
const { ProxyLog } = require('../proxyLog')
const { readF2bStatus } = require('../f2bStatus')

const TOKEN = 'test-token-0123456789'
let dir, f2bPath, app, proxyLog

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'seclog-srv-'))
  f2bPath = path.join(dir, 'f2b-status.json')
  proxyLog = new ProxyLog()
  proxyLog.addLine(JSON.stringify({ v: 1, ts: '2026-12-09T13:00:00Z', src_ip: '203.0.113.7', uri: '/.env?x=1', status: 404 }))
  proxyLog.addLine(JSON.stringify({ v: 1, ts: '2026-12-09T13:00:01Z', src_ip: '203.0.113.7', uri: '/', status: 200 }))
  const proxyTail = { status: { present: true, size: 100, rotations: 0, error: null } }
  app = createServer({ token: TOKEN, proxyLog, proxyTail, proxyPath: '/logs/proxy/access.json', f2bPath })
})

afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

const auth = { Authorization: `Bearer ${TOKEN}` }

describe('seclog API', () => {
  it('refuses to start without a token', () => {
    expect(() => createServer({ token: '' })).toThrow(/SECLOG_API_TOKEN/)
  })

  it('answers /health without a token', async () => {
    await request(app).get('/health').expect(200, { ok: true })
  })

  it.each(['/stats', '/raw/proxy', '/f2b'])('requires the bearer token for %s', async (p) => {
    await request(app).get(p).expect(401)
    await request(app).get(p).set('Authorization', 'Bearer wrong').expect(401)
  })

  it('returns raw proxy entries newest first, filtered by min_status', async () => {
    const res = await request(app).get('/raw/proxy?min_status=400').set(auth).expect(200)
    expect(res.body.entries).toHaveLength(1)
    expect(res.body.entries[0]).toMatchObject({ path: '/.env', has_query: true, status: 404 })
  })

  it('returns stats with file status and fail2ban summary', async () => {
    fs.writeFileSync(f2bPath, JSON.stringify({
      v: 1, updated_at: new Date().toISOString(), ok: true,
      jails: [{ name: 'nginx-sec-scan', actions: ['dummy'], currently_banned: 2, banned_ips: ['a', 'b'] }],
    }))
    const res = await request(app).get('/stats').set(auth).expect(200)
    expect(res.body.proxy).toMatchObject({ lines: 2, file: { present: true, path: '/logs/proxy/access.json' } })
    expect(res.body.f2b).toMatchObject({ state: 'ok', banned: 2 })
  })

  it('returns 404 for unknown paths', async () => {
    await request(app).get('/nope').set(auth).expect(404)
  })
})

describe('readF2bStatus', () => {
  it('reports a missing file', () => {
    expect(readF2bStatus(path.join(dir, 'none.json')).state).toBe('missing')
  })

  it('reports invalid JSON', () => {
    fs.writeFileSync(f2bPath, '{')
    expect(readF2bStatus(f2bPath).state).toBe('invalid')
  })

  it('flags a status older than 3 minutes as stale and dummy-only jails as log only', () => {
    const now = Date.parse('2026-12-09T12:10:00Z')
    fs.writeFileSync(f2bPath, JSON.stringify({
      updated_at: '2026-12-09T12:00:00Z', ok: true,
      jails: [{ name: 'a', actions: ['dummy'] }, { name: 'b', actions: ['iptables-multiport'] }],
    }))
    const s = readF2bStatus(f2bPath, now)
    expect(s.state).toBe('stale')
    expect(s.age_s).toBe(600)
    expect(s.jails.map(j => j.log_only)).toEqual([true, false])
  })
})
