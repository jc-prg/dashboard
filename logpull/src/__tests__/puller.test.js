'use strict'

const fs = require('fs')
const os = require('os')
const path = require('path')
const { Puller } = require('../puller')

let dir, outDir, stateDir
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'logpull-'))
  outDir = path.join(dir, 'out')
  stateDir = path.join(dir, 'state')
})
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

const quiet = { log() {}, warn() {}, error() {} }

// fake endpoint: answers from a queue per file, records the requests
function fakeFetch(answers) {
  const calls = []
  const fn = async (url, opts) => {
    const u = new URL(url)
    const file = u.searchParams.get('file')
    calls.push({ file, offset: Number(u.searchParams.get('offset')), id: u.searchParams.get('id'), token: opts.headers['X-Seclog-Token'] })
    const next = answers[file]?.shift()
    if (!next) return { status: 200, ok: true, text: async () => JSON.stringify({ id: 'i', offset: 0, next_offset: 0, size: 0, data: '', more: false, gap: false }) }
    if (next instanceof Error) throw next
    const status = next.status || 200
    return { status, ok: status < 400, text: async () => (typeof next.raw === 'string' ? next.raw : JSON.stringify(next.body)) }
  }
  fn.calls = calls
  return fn
}

const ans = (id, offset, data, extra = {}) => ({ body: { id, offset, next_offset: offset + Buffer.byteLength(data), size: 0, data, more: false, gap: false, ...extra } })

function make(fetch, opts = {}) {
  return new Puller({ url: 'https://remote.example/seclog-tail.php', token: 'secret', app: 'nc-remote', outDir, stateDir, fetch, log: quiet, ...opts })
}

const read = f => fs.readFileSync(path.join(outDir, 'nc-remote', f), 'utf8')

describe('Puller', () => {
  it('appends lines, sends the token and continues at the stored offset after a restart', async () => {
    const fetch = fakeFetch({ nextcloud: [ans('1:a', 0, 'l1\nl2\n')], audit: [{ status: 404, body: { error: 'not configured' } }] })
    const p = make(fetch)
    expect(await p.cycle()).toEqual({ lines: 2, ok: true })
    expect(read('nextcloud.log')).toBe('l1\nl2\n')
    expect(fetch.calls[0]).toMatchObject({ file: 'nextcloud', offset: 0, id: '', token: 'secret' })

    const fetch2 = fakeFetch({ nextcloud: [ans('1:a', 6, 'l3\n')] })
    const p2 = make(fetch2)
    await p2.cycle()
    expect(fetch2.calls[0]).toMatchObject({ offset: 6, id: '1:a' })
    expect(read('nextcloud.log')).toBe('l1\nl2\nl3\n')
  })

  it('asks again while the endpoint reports more', async () => {
    const fetch = fakeFetch({ nextcloud: [ans('1:a', 0, 'a\n', { more: true }), ans('1:a', 2, 'b\n')] })
    await make(fetch, { files: ['nextcloud'] }).cycle()
    expect(fetch.calls.map(c => c.offset)).toEqual([0, 2])
    expect(read('nextcloud.log')).toBe('a\nb\n')
  })

  it('start_at end asks for offset -1 on the very first request', async () => {
    const fetch = fakeFetch({})
    await make(fetch, { files: ['nextcloud'], startAt: 'end' }).cycle()
    expect(fetch.calls[0]).toMatchObject({ offset: -1, id: '' })
  })

  it('keeps the state on errors, reports each error once and writes no heartbeat', async () => {
    const log = { log() {}, warn() {}, error: jest.fn() }
    const fetch = fakeFetch({ nextcloud: [new Error('fetch failed'), new Error('fetch failed'), { status: 401, body: { error: 'unauthorized' } }] })
    const p = make(fetch, { files: ['nextcloud'], log })
    expect((await p.cycle()).ok).toBe(false)
    await p.cycle()
    await p.cycle()
    expect(log.error).toHaveBeenCalledTimes(2)
    expect(log.error.mock.calls[1][0]).toMatch(/HTTP 401/)
    expect(p.state.files.nextcloud).toBeUndefined()
    expect(fs.existsSync(path.join(outDir, 'nc-remote', 'heartbeat.log'))).toBe(false)
  })

  it('rejects invalid answers (no JSON, incomplete line, backwards offset)', async () => {
    for (const bad of [{ raw: '<html>' }, ans('1:a', 0, 'no newline'), { body: { id: 'x', offset: 5, next_offset: 2, data: '' } }]) {
      const fetch = fakeFetch({ nextcloud: [bad] })
      const p = make(fetch, { files: ['nextcloud'] })
      expect((await p.cycle()).ok).toBe(false)
      expect(p.state.files.nextcloud).toBeUndefined()
    }
    expect(fs.existsSync(path.join(outDir, 'nc-remote', 'nextcloud.log'))).toBe(false)
  })

  it('writes a heartbeat after successful cycles, at most every heartbeatMs', async () => {
    let t = Date.parse('2026-12-10T10:00:00Z')
    const p = make(fakeFetch({}), { files: ['nextcloud'], now: () => t, heartbeatMs: 60000 })
    await p.cycle()
    t += 30000
    await p.cycle()
    t += 30000
    await p.cycle()
    const lines = read('heartbeat.log').trim().split('\n').map(l => JSON.parse(l))
    expect(lines).toHaveLength(2)
    expect(lines[0]).toMatchObject({ time: '2026-12-10T10:00:00.000Z', app: 'seclog-heartbeat' })
    expect(p.state.last_ok).toBe('2026-12-10T10:01:00.000Z')
  })

  it('rotates its own output file by rename so seclog can drain the old one', async () => {
    const fetch = fakeFetch({ nextcloud: [ans('1:a', 0, 'aaaa\n'), ans('1:a', 5, 'bbbb\n')] })
    const p = make(fetch, { files: ['nextcloud'], maxBytes: 8 })
    await p.cycle()
    await p.cycle()
    expect(read('nextcloud.log.1')).toBe('aaaa\n')
    expect(read('nextcloud.log')).toBe('bbbb\n')
  })

  it('validates app and file names (they become paths)', () => {
    expect(() => make(fakeFetch({}), { app: '../x' })).toThrow(/app/)
    expect(() => make(fakeFetch({}), { files: ['a/b'] })).toThrow(/file/)
  })
})
