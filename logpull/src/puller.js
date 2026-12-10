'use strict'

const fs = require('fs')
const path = require('path')

const MAX_RESPONSE = 4 * 1024 * 1024     // the endpoint sends at most 1 MB of lines
const MAX_ROUNDS = 50                    // requests per file and cycle (catching up after downtime)

// Pulls new lines of remote log files from seclog-tail.php and appends them to local files
// that seclog tails like any other log (concept: concepts/security-logging).
//
//   out/<app>/<file>.log       lines as delivered (rotated to .1 at maxBytes, seclog follows renames)
//   out/<app>/heartbeat.log    one line per successful cycle, at most every heartbeatMs (liveness for source-silent)
//   state/<app>.json           { files: { <file>: { id, offset } }, last_ok }
//
// At-least-once: lines are appended before the state is saved, a crash in between repeats them.
class Puller {
  constructor({ url, token, app, files = ['nextcloud', 'audit'], outDir, stateDir, startAt = 'start',
    maxBytes = 20 * 1024 * 1024, heartbeatMs = 5 * 60 * 1000, timeoutMs = 30000,
    fetch = globalThis.fetch, now = () => Date.now(), log = console }) {
    if (!url || !token || !app) throw new Error('url, token and app are required')
    if (!/^[a-z0-9][a-z0-9._-]*$/i.test(app)) throw new Error(`invalid app name: ${app}`)
    for (const f of files) if (!/^[a-z0-9_-]+$/i.test(f)) throw new Error(`invalid file name: ${f}`)
    Object.assign(this, { url, token, app, files, startAt, maxBytes, heartbeatMs, timeoutMs, fetch, now, log })
    this.dir = path.join(outDir, app)
    this.stateFile = path.join(stateDir, `${app}.json`)
    fs.mkdirSync(this.dir, { recursive: true })
    fs.mkdirSync(stateDir, { recursive: true })
    this.state = this.loadState()
    this.lastHeartbeat = 0
    this.lastErrors = new Map()   // file -> message (log each distinct error once)
  }

  loadState() {
    try {
      const s = JSON.parse(fs.readFileSync(this.stateFile, 'utf8'))
      if (s && typeof s.files === 'object') return s
    } catch { /* first start or broken file */ }
    return { files: {}, last_ok: null }
  }

  saveState() {
    const tmp = `${this.stateFile}.tmp`
    fs.writeFileSync(tmp, JSON.stringify(this.state))
    fs.renameSync(tmp, this.stateFile)
  }

  async request(file, offset, id) {
    const u = new URL(this.url)
    u.searchParams.set('file', file)
    u.searchParams.set('offset', String(offset))
    u.searchParams.set('id', id)
    const res = await this.fetch(u, {
      headers: { 'X-Seclog-Token': this.token, Accept: 'application/json' },
      signal: AbortSignal.timeout(this.timeoutMs),
      redirect: 'error',
    })
    const text = await res.text()
    if (text.length > MAX_RESPONSE) throw new Error(`response too large (${text.length} bytes)`)
    let body
    try { body = JSON.parse(text) } catch { throw new Error(`HTTP ${res.status}, no JSON`) }
    if (res.status === 404) return { missing: true, error: body.error }
    if (!res.ok) throw new Error(`HTTP ${res.status}: ${body.error || 'error'}`)
    const valid = typeof body.id === 'string' && body.id.length <= 128 && typeof body.data === 'string'
      && Number.isSafeInteger(body.offset) && Number.isSafeInteger(body.next_offset) && body.next_offset >= body.offset
      && (body.data === '' || body.data.endsWith('\n'))
    if (!valid) throw new Error('invalid answer')
    return body
  }

  // appends lines to out/<app>/<file>.log, rotating it first when it is too large
  append(file, data) {
    const target = path.join(this.dir, `${file}.log`)
    let size = 0
    try { size = fs.statSync(target).size } catch { /* new */ }
    if (size > 0 && size + Buffer.byteLength(data) > this.maxBytes) fs.renameSync(target, `${target}.1`)
    fs.appendFileSync(target, data)
  }

  // -> number of lines written for this file
  async pullFile(file) {
    let st = this.state.files[file]
    if (!st) st = { id: '', offset: this.startAt === 'end' ? -1 : 0 }
    let lines = 0
    for (let round = 0; round < MAX_ROUNDS; round++) {
      const r = await this.request(file, st.offset, st.id)
      if (r.missing) {
        this.reportError(file, `not available on the remote side (${r.error || '404'})`)
        return 0
      }
      if (r.gap) this.log.warn(`[logpull] ${this.app}/${file}: remote log rotated or truncated, some lines were lost`)
      if (r.data) {
        this.append(file, r.data)
        lines += r.data.split('\n').length - 1
      }
      st = { id: r.id, offset: r.next_offset }
      this.state.files[file] = st
      this.saveState()
      if (!r.more) break
    }
    this.lastErrors.delete(file)
    return lines
  }

  reportError(file, msg) {
    if (this.lastErrors.get(file) === msg) return
    this.lastErrors.set(file, msg)
    this.log.error(`[logpull] ${this.app}/${file}: ${msg}`)
  }

  // one cycle over all files -> { lines, ok }
  async cycle() {
    let lines = 0
    let ok = true
    for (const file of this.files) {
      try {
        lines += await this.pullFile(file)
      } catch (err) {
        ok = false
        this.reportError(file, err.cause?.message ? `${err.message} (${err.cause.message})` : err.message)
      }
    }
    if (ok) {
      this.state.last_ok = new Date(this.now()).toISOString()
      this.saveState()
      if (this.now() - this.lastHeartbeat >= this.heartbeatMs) {
        this.lastHeartbeat = this.now()
        // nextcloud normalizer: app "seclog-heartbeat" = liveness only, no event
        this.append('heartbeat', JSON.stringify({ time: this.state.last_ok, app: 'seclog-heartbeat', level: 0, message: 'logpull ok' }) + '\n')
      }
    }
    if (lines) this.log.log(`[logpull] ${this.app}: ${lines} new line(s)`)
    return { lines, ok }
  }
}

module.exports = { Puller, MAX_RESPONSE }
