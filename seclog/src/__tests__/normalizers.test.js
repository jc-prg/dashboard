'use strict'

const { NORMALIZERS } = require('../normalizers')
const { compileRules } = require('../rules/loader')

const rules = compileRules({ version: 1, lists: { scanner_paths: '^/(\\.env|\\.git|wp-login\\.php)' } })
const ctx = { host: 'srv41', rules }

const nginx = o => JSON.stringify({
  v: 1, ts: '2026-12-09T14:03:11+01:00', src_ip: '203.0.113.7', vhost: 'todo.jean-claude.de', method: 'GET',
  uri: '/', status: 200, bytes: 1, rt: 0.001, ua: 'Mozilla', referer: '', upstream: '', upstream_status: '200',
  urt: '0.001', limit_req: 'PASSED', tls: 'TLSv1.3', request_id: 'r1', ...o,
})
const journal = (ident, msg, extra = {}) => JSON.stringify({
  __REALTIME_TIMESTAMP: '1796817791000000', _HOSTNAME: 'srv41', SYSLOG_IDENTIFIER: ident, MESSAGE: msg, ...extra,
})

describe('nginx-json', () => {
  const n = NORMALIZERS['nginx-json']

  it('counts every request but creates no event for normal traffic', () => {
    const r = n(nginx(), ctx)
    expect(r.event).toBeUndefined()
    expect(r.stats).toMatchObject({ vhost: 'todo.jean-claude.de', status: 200, ts: '2026-12-09T13:03:11.000Z' })
  })

  it('the proxy heartbeat (204) is liveness only; the same uri with 444 (from the internet) is a scan', () => {
    expect(n(nginx({ uri: '/.well-known/seclog-heartbeat', status: 204, vhost: 'seclog-heartbeat', src_ip: '10.200.0.1' }), ctx)).toEqual({ heartbeat: true })
    const outside = n(nginx({ uri: '/.well-known/seclog-heartbeat', status: 444, src_ip: '203.0.113.3' }), ctx)
    expect(outside.stats).toBeDefined()
    expect(outside.event).toMatchObject({ event: 'http.scan', tags: ['unknown-host'] })
  })

  it.each([
    [{ uri: '/.env?x=secret', status: 404 }, 'http.scan'],
    [{ uri: '/status.php', status: 404 }, 'http.recon'],
    [{ uri: '/', status: 444 }, 'http.scan'],
    [{ uri: '/api/login', status: 401 }, 'http.unauthorized'],
    [{ uri: '/api/items', status: 403 }, 'http.forbidden'],
    [{ status: 429, limit_req: 'REJECTED' }, 'http.ratelimited'],
    [{ status: 502 }, 'http.error'],
  ])('%j -> %s', (o, event) => {
    expect(n(nginx(o), ctx).event.event).toBe(event)
  })

  it('stores the path without query and redacted, the timestamp in UTC', () => {
    const e = n(nginx({ uri: '/s/AbCdEf?download=1', status: 444 }), ctx).event
    expect(e.path).toBe('/s/[token]')
    expect(e.data.has_query).toBe(true)
    expect(e.ts).toBe('2026-12-09T13:03:11.000Z')
    expect(JSON.stringify(e)).not.toContain('AbCdEf')
  })

  it('rejects timestamps without offset and invalid JSON', () => {
    expect(n(nginx({ ts: '2026-12-09T14:03:11' }), ctx).error).toMatch(/offset/)
    expect(n('{', ctx).error).toBe('invalid JSON')
  })
})

describe('journal', () => {
  const n = NORMALIZERS.journal

  it('ssh login with key fingerprint', () => {
    const e = n(journal('sshd', 'Accepted publickey for jean from 203.0.113.9 port 51234 ssh2: ED25519 SHA256:abc'), ctx).event
    expect(e).toMatchObject({ event: 'ssh.login', app: 'sshd', user: 'jean', src_ip: '203.0.113.9', data: { method: 'publickey', key_fp: 'ED25519 SHA256:abc' } })
    expect(e.ts).toBe(new Date(1796817791000).toISOString())
  })

  it.each([
    'Failed password for root from 198.51.100.1 port 22 ssh2',
    'Failed password for invalid user admin from 198.51.100.1 port 22 ssh2',
    'Invalid user oracle from 198.51.100.1 port 40000',
    'Connection closed by authenticating user root 198.51.100.1 port 40000 [preauth]',
  ])('ssh failure: %s', msg => {
    const e = n(journal('sshd-session', msg), ctx).event
    expect(e).toMatchObject({ event: 'auth.failed', app: 'sshd', src_ip: '198.51.100.1' })
  })

  it('sudo keeps only the program, never the arguments', () => {
    const e = n(journal('sudo', '    jean : TTY=pts/0 ; PWD=/home/jean ; USER=root ; COMMAND=/usr/bin/mysql -pgeheim'), ctx).event
    expect(e).toMatchObject({ event: 'priv.sudo', severity: 'info', user: 'jean', data: { cmd: '/usr/bin/mysql', run_as: 'root' } })
    expect(JSON.stringify(e)).not.toContain('geheim')
  })

  it('failed sudo is medium', () => {
    const e = n(journal('sudo', 'mallory : 3 incorrect password attempts ; TTY=pts/1 ; PWD=/ ; USER=root ; COMMAND=/bin/bash'), ctx).event
    expect(e).toMatchObject({ event: 'priv.sudo', severity: 'medium', user: 'mallory', data: { failed: true } })
  })

  it('FW-WATCH kernel line -> fw.unexpected_port, other kernel lines are ignored', () => {
    const e = n(journal('kernel', 'FW-WATCH IN=eth0 OUT= MAC=aa SRC=203.0.113.50 DST=192.168.1.41 LEN=60 PROTO=TCP SPT=40000 DPT=21 WINDOW=1 SYN'), ctx).event
    expect(e).toMatchObject({ event: 'fw.unexpected_port', severity: 'high', src_ip: '203.0.113.50', data: { dport: 21, proto: 'tcp' } })
    expect(n(journal('kernel', 'br-1234: port 1(veth) entered forwarding state'), ctx).event).toBeNull()
  })

  it('FW-WATCH keeps source port and TCP flags; a non-SYN packet is marked as no connection attempt', () => {
    const syn = n(journal('kernel', 'FW-WATCH IN=eth0 OUT= MAC=aa SRC=203.0.113.50 DST=192.168.1.41 LEN=60 TOS=0x00 PREC=0x00 TTL=50 ID=1 DF PROTO=TCP SPT=40000 DPT=21 WINDOW=64240 RES=0x00 SYN URGP=0'), ctx).event
    expect(syn.data).toEqual({ dport: 21, sport: 40000, proto: 'tcp', in: 'eth0', dst: '192.168.1.41', flags: ['SYN'], syn: true })
    expect(syn.msg).toBe('new tcp connection to port 21 from port 40000')

    // late FIN of an outgoing IMAPS connection to imap.strato.de (the alert that led to this)
    const late = n(journal('kernel', 'FW-WATCH IN=eth0 OUT= MAC=aa SRC=81.169.145.103 DST=192.168.1.41 LEN=52 TOS=0x00 PREC=0x00 TTL=56 ID=0 DF PROTO=TCP SPT=993 DPT=60220 WINDOW=501 RES=0x00 ACK FIN URGP=0'), ctx).event
    expect(late.data).toMatchObject({ dport: 60220, sport: 993, flags: ['ACK', 'FIN'], syn: false })
    expect(late.msg).toBe('tcp packet (ACK FIN) to port 60220 from port 993 – no connection attempt, likely a late reply to an outgoing connection')

    // udp has no flags; the DF (don't fragment) word is not mistaken for a flag
    const udp = n(journal('kernel', 'FW-WATCH IN=eth0 OUT= MAC=aa SRC=203.0.113.50 DST=192.168.1.41 LEN=40 DF PROTO=UDP SPT=5000 DPT=1900 LEN=20'), ctx).event
    expect(udp.data).toEqual({ dport: 1900, sport: 5000, proto: 'udp', in: 'eth0', dst: '192.168.1.41' })
  })

  it('heartbeat counts as liveness only, byte-array messages are decoded', () => {
    expect(n(journal('seclog-heartbeat', 'seclog heartbeat: fail2ban ok, 4 jails'), ctx)).toEqual({ heartbeat: true })
    const msg = [...Buffer.from('Invalid user x from 198.51.100.2 port 1')]
    expect(n(journal('sshd', msg), ctx).event.src_ip).toBe('198.51.100.2')
  })
})

describe('nextcloud', () => {
  const n = NORMALIZERS.nextcloud
  const nc = o => JSON.stringify({ reqId: 'q1', level: 2, time: '2026-12-09T14:03:11+01:00', remoteAddr: '203.0.113.7',
    user: '--', app: 'core', method: 'POST', url: '/login', message: '', ...o })

  it('login failed', () => {
    const e = n(nc({ message: "Login failed: 'christoph' (Remote IP: '203.0.113.7')" }), { ...ctx, app: 'nextcloud-home' }).event
    expect(e).toMatchObject({ event: 'auth.failed', user: 'christoph', src_ip: '203.0.113.7', app: 'nextcloud-home', source: 'nextcloud' })
  })

  it('suspicious login is high and tagged, share tokens are redacted', () => {
    const e = n(nc({ app: 'suspicious_login', message: 'Detected a login from a suspicious IP 203.0.113.7', url: '/s/SeCrEtToKeN' }), ctx).event
    expect(e).toMatchObject({ event: 'auth.success', severity: 'high', tags: ['suspicious'], path: '/s/[token]' })
  })

  it('audit: login successful and admin change', () => {
    expect(n(nc({ app: 'admin_audit', message: 'Login successful: "christoph"' }), ctx).event).toMatchObject({ event: 'auth.success', user: 'christoph', tags: ['admin_audit'] })
    expect(n(nc({ app: 'admin_audit', message: 'User created: "test"' }), ctx).event.event).toBe('admin.change')
  })

  it('ignores everything else', () => {
    expect(n(nc({ message: 'Cache cleared' }), ctx).event).toBeUndefined()
  })

  it('heartbeat of the logpull container counts as liveness only', () => {
    expect(n(JSON.stringify({ time: '2026-12-10T10:00:00.000Z', app: 'seclog-heartbeat', level: 0, message: 'logpull ok' }), ctx)).toEqual({ heartbeat: true })
  })
})

describe('secevent', () => {
  const n = NORMALIZERS.secevent
  const app = o => JSON.stringify({ v: 1, ts: '2026-12-09T14:03:11+01:00', source: 'app', app: 'dashboard', event: 'auth.failed',
    severity: 'low', src_ip: '203.0.113.7', path: '/api/login?pw=x', ...o })

  it('takes the app from the directory, not from the event', () => {
    const e = n(app(), { ...ctx, app: 'todo' }).event
    expect(e).toMatchObject({ app: 'todo', event: 'auth.failed', path: '/api/login', data: { has_query: true } })
  })

  it.each([
    [{ v: 2 }, /version/],
    [{ ts: '2026-12-09 14:03' }, /offset/],
    [{ event: 'Login Failed' }, /invalid event/],
  ])('rejects %j', (o, err) => {
    expect(n(app(o), { ...ctx, app: 'todo' }).error).toMatch(err)
  })
})
