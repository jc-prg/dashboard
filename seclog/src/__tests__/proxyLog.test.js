'use strict'

const { ProxyLog, parseLine } = require('../proxyLog')
const { redactPath, splitUri } = require('../redact')

const line = (o = {}) => JSON.stringify({
  v: 1, ts: '2026-12-09T14:03:11+01:00', src_ip: '203.0.113.7', vhost: 'todo.jean-claude.de',
  method: 'GET', uri: '/', status: 200, bytes: 10, rt: 0.001, ua: 'curl', referer: '',
  upstream: '192.168.1.41:3000', upstream_status: '200', urt: '0.001', limit_req: 'PASSED',
  tls: 'TLSv1.3', request_id: 'abc', ...o,
})

describe('redact', () => {
  it('strips the query string', () => {
    expect(splitUri('/.env?x=secret')).toEqual({ path: '/.env', has_query: true })
    expect(splitUri('/a')).toEqual({ path: '/a', has_query: false })
  })

  it('redacts Nextcloud share tokens and WebDAV file paths', () => {
    expect(redactPath('/s/AbCdEf123')).toBe('/s/[token]')
    expect(redactPath('/index.php/s/AbCdEf123/download')).toBe('/index.php/s/[token]')
    expect(redactPath('/remote.php/dav/files/christoph/Docs/tax.pdf')).toBe('/remote.php/dav/files/christoph/[path]')
    expect(redactPath('/remote.php/webdav/Docs/tax.pdf')).toBe('/remote.php/webdav/[path]')
    expect(redactPath('/api/login')).toBe('/api/login')
  })

  it('limits the path length', () => {
    expect(redactPath('/' + 'a'.repeat(1000))).toHaveLength(512)
  })
})

describe('parseLine', () => {
  it('converts the timestamp to UTC and never keeps the query', () => {
    const rec = parseLine(line({ uri: '/.env?token=secret' }))
    expect(rec.ts).toBe('2026-12-09T13:03:11.000Z')
    expect(rec.path).toBe('/.env')
    expect(rec.has_query).toBe(true)
    expect(JSON.stringify(rec)).not.toContain('secret')
  })

  it('returns null for invalid JSON', () => {
    expect(parseLine('not json')).toBeNull()
  })

  it('cuts the user agent to 256 characters', () => {
    expect(parseLine(line({ ua: 'x'.repeat(400) })).ua).toHaveLength(256)
  })
})

describe('ProxyLog', () => {
  it('counts status classes, rate limits, ips and parse errors', () => {
    const log = new ProxyLog()
    log.addLine(line())
    log.addLine(line({ status: 404 }))
    log.addLine(line({ status: 429, limit_req: 'REJECTED', src_ip: '198.51.100.1' }))
    log.addLine('garbage')
    const s = log.stats()
    expect(s.lines).toBe(3)
    expect(s.parse_errors).toBe(1)
    expect(s.by_status_class).toMatchObject({ '2xx': 1, '4xx': 2 })
    expect(s.rate_limited).toBe(1)
    expect(s.top_ips[0]).toEqual({ key: '203.0.113.7', count: 2 })
  })

  it('keeps a ring buffer and returns the newest first, optionally only errors', () => {
    const log = new ProxyLog({ size: 3 })
    for (const status of [200, 401, 200, 404]) log.addLine(line({ status }))
    expect(log.recent().map(r => r.status)).toEqual([404, 200, 401])
    expect(log.recent({ minStatus: 400 }).map(r => r.status)).toEqual([404, 401])
    expect(log.recent({ limit: 1 })).toHaveLength(1)
  })
})
