'use strict'

// Runs seclog-tail.php in PHP's built-in server against real files, together with the puller.
// Skipped when no php binary is available (set LOGPULL_PHP to use another one).
const fs = require('fs')
const os = require('os')
const path = require('path')
const crypto = require('crypto')
const { spawn, spawnSync } = require('child_process')
const { Puller } = require('../puller')

const PHP = process.env.LOGPULL_PHP || 'php'
const hasPhp = spawnSync(PHP, ['-v']).status === 0
const run = hasPhp ? describe : describe.skip

const TOKEN = 'test-token-123'
let dir, logDir, server, base

run('seclog-tail.php', () => {
  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'logpull-php-'))
    logDir = path.join(dir, 'logs')
    fs.mkdirSync(logDir)
    const web = path.join(dir, 'web')
    fs.mkdirSync(web)
    const src = fs.readFileSync(path.join(__dirname, '../../php/seclog-tail.php'), 'utf8')
      .replace(/const TOKEN_SHA256 = '[^']*'/, `const TOKEN_SHA256 = '${crypto.createHash('sha256').update(TOKEN).digest('hex')}'`)
      .replace(/'nextcloud' => '[^']*'/, `'nextcloud' => '${path.join(logDir, 'nextcloud.log')}'`)
      .replace(/'audit'     => '[^']*'/, `'audit'     => ''`)
      .replace(/const MAX_BYTES = \d+/, 'const MAX_BYTES = 64')
    fs.writeFileSync(path.join(web, 'tail.php'), src)
    const port = 20000 + Math.floor(Math.random() * 20000)
    base = `http://127.0.0.1:${port}/tail.php`
    server = spawn(PHP, ['-S', `127.0.0.1:${port}`, '-t', web], { stdio: 'ignore' })
    for (let i = 0; i < 50; i++) {
      try { await fetch(base); return } catch { await new Promise(r => setTimeout(r, 100)) }
    }
    throw new Error('php server did not start')
  })
  afterAll(() => {
    server?.kill()
    fs.rmSync(dir, { recursive: true, force: true })
  })

  const nc = () => path.join(logDir, 'nextcloud.log')
  const get = (q, token = TOKEN) => fetch(`${base}?${new URLSearchParams(q)}`, { headers: { 'X-Seclog-Token': token } })
  const make = out => new Puller({ url: base, token: TOKEN, app: 'nc', files: ['nextcloud'], outDir: path.join(dir, out), stateDir: path.join(dir, `${out}-state`),
    log: { log() {}, warn() {}, error(m) { throw new Error(m) } } })
  const pulled = out => fs.readFileSync(path.join(dir, out, 'nc', 'nextcloud.log'), 'utf8')

  it('rejects a wrong token, unknown files and an unconfigured file', async () => {
    fs.writeFileSync(nc(), '')
    expect((await get({ file: 'nextcloud', offset: 0 }, 'wrong')).status).toBe(401)
    expect((await get({ file: '../etc/passwd', offset: 0 })).status).toBe(400)
    expect((await get({ file: 'audit', offset: 0 })).status).toBe(404)
  })

  it('delivers complete lines only, in chunks, and follows a rotation', async () => {
    const lines = Array.from({ length: 10 }, (_, i) => `{"n":${i},"pad":"xxxxxxxxxx"}\n`)
    fs.writeFileSync(nc(), lines.slice(0, 6).join('') + '{"partial"')
    const p = make('a')
    await p.cycle()
    expect(pulled('a')).toBe(lines.slice(0, 6).join(''))

    // rest of the partial line + rotation (rename to .1, new file) between two cycles
    fs.writeFileSync(nc(), lines.slice(0, 6).join('') + lines[6])
    fs.renameSync(nc(), `${nc()}.1`)
    fs.writeFileSync(nc(), lines.slice(7).join(''))
    await p.cycle()
    expect(pulled('a')).toBe(lines.join(''))
    await p.cycle()
    expect(pulled('a')).toBe(lines.join(''))   // no duplicates
  })

  it('offset -1 starts at the end, a truncated file restarts at 0', async () => {
    fs.rmSync(`${nc()}.1`, { force: true })
    fs.writeFileSync(nc(), 'old1\nold2\n')
    const r = await (await get({ file: 'nextcloud', offset: -1, id: '' })).json()
    expect(r).toMatchObject({ offset: 10, next_offset: 10, data: '' })
    fs.writeFileSync(nc(), 'x\n')
    const t = await (await get({ file: 'nextcloud', offset: 10, id: r.id })).json()
    expect(t).toMatchObject({ offset: 0, data: 'x\n', gap: true })
  })

  it('skips a single line longer than MAX_BYTES', async () => {
    fs.writeFileSync(nc(), 'y'.repeat(200) + '\nok\n')
    const id = (await (await get({ file: 'nextcloud', offset: 0, id: '' })).json()).id
    const r = await (await get({ file: 'nextcloud', offset: 0, id })).json()
    expect(r).toMatchObject({ data: '', next_offset: 201 })
    const r2 = await (await get({ file: 'nextcloud', offset: 201, id: r.id })).json()
    expect(r2.data).toBe('ok\n')
  })
})
