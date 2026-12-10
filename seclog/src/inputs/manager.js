'use strict'

const fs = require('fs')
const path = require('path')
const yaml = require('js-yaml')
const { FileTail } = require('./fileTail')
const { transaction } = require('../db')

// default inputs (concept 04) - used when no inputs file is mounted
const DEFAULT_INPUTS = [
  { path: '/logs/proxy/access.json', normalizer: 'nginx-json', app: 'proxy' },
  { path: '/logs/seclog/apps/*/*.jsonl', normalizer: 'secevent', app_from: 'dir' },
  { path: '/logs/seclog/host/host-journal.jsonl', normalizer: 'journal', app: 'host' },
  { path: '/logs/nextcloud/nextcloud.log', normalizer: 'nextcloud', app: 'nextcloud-home' },
  { path: '/logs/nextcloud/audit.log', normalizer: 'nextcloud', app: 'nextcloud-home' },
  // remote Nextcloud logs pulled by the logpull container (out/<app>/*.log)
  { path: '/logs/remote/*/*.log', normalizer: 'nextcloud', app_from: 'dir', host: 'remote' },
]

function loadInputs(file, normalizers) {
  let list = DEFAULT_INPUTS
  if (file && fs.existsSync(file)) {
    const doc = yaml.load(fs.readFileSync(file, 'utf8')) || {}
    if (!Array.isArray(doc.files)) throw new Error(`${file}: "files" must be a list`)
    list = doc.files
  }
  return list.map((f, i) => {
    if (!f.path || !normalizers[f.normalizer]) throw new Error(`input ${i}: needs path and a known normalizer (${Object.keys(normalizers).join(', ')})`)
    if (!f.app && f.app_from !== 'dir') throw new Error(`input ${f.path}: needs app or app_from: dir`)
    if (f.host !== undefined && (typeof f.host !== 'string' || !f.host)) throw new Error(`input ${f.path}: host must be a non-empty string`)
    return { pattern: f.path, normalizer: f.normalizer, app: f.app || null, appFromDir: f.app_from === 'dir', startAt: f.start_at || 'start', host: f.host || null }
  })
}

// "/a/*/b/*.jsonl" -> existing files (only "*" inside a path segment is supported)
function expandGlob(pattern) {
  if (!pattern.includes('*')) return [pattern]
  const parts = pattern.split('/').filter(Boolean)
  let current = ['/']
  for (const [i, part] of parts.entries()) {
    const last = i === parts.length - 1
    const next = []
    for (const dir of current) {
      if (!part.includes('*')) { next.push(path.join(dir, part)); continue }
      const re = new RegExp('^' + part.split('*').map(s => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('[^/]*') + '$')
      let entries = []
      try { entries = fs.readdirSync(dir, { withFileTypes: true }) } catch { continue }
      for (const e of entries) {
        if (!re.test(e.name)) continue
        if (last ? e.isFile() : e.isDirectory()) next.push(path.join(dir, e.name))
      }
    }
    current = next
  }
  return current
}

class InputManager {
  constructor({ db, collector, inputs, now = () => Date.now(), log = console }) {
    this.db = db
    this.collector = collector
    this.inputs = inputs
    this.now = now
    this.log = log
    this.tails = new Map()     // file -> { tail, input, app }
    this.startedAt = new Date(now()).toISOString()
  }

  discover() {
    for (const input of this.inputs) {
      for (const file of expandGlob(input.pattern)) {
        if (this.tails.has(file)) continue
        const app = input.appFromDir ? path.basename(path.dirname(file)) : input.app
        const row = this.db.prepare('SELECT inode, offset FROM cursors WHERE path = ?').get(file)
        const tail = new FileTail(file, { cursor: row ? { inode: row.inode, offset: row.offset } : null, startAt: input.startAt })
        this.tails.set(file, { tail, input: { ...input, path: file, app }, app })
      }
    }
  }

  poll() {
    let total = 0
    for (const [file, t] of this.tails) {
      const { lines, cursor } = t.tail.poll()
      if (!cursor) continue
      const nowIso = new Date(this.now()).toISOString()
      transaction(this.db, () => {
        const res = lines.length ? this.collector.processLines(t.input, lines) : { errors: 0 }
        this.db.prepare(`INSERT INTO cursors (path, inode, offset, updated_at, app, last_line_at, lines, errors)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(path) DO UPDATE SET inode = excluded.inode, offset = excluded.offset, updated_at = excluded.updated_at,
            app = excluded.app, last_line_at = COALESCE(excluded.last_line_at, last_line_at),
            lines = lines + excluded.lines, errors = errors + excluded.errors`)
          .run(file, cursor.inode, cursor.offset, nowIso, t.app, lines.length ? nowIso : null, lines.length, res.errors || 0)
      })
      total += lines.length
    }
    return total
  }

  // per source app: last line + whether any of its files was ever present
  lastSeen() {
    const map = new Map()
    for (const row of this.db.prepare('SELECT app, MAX(last_line_at) AS last FROM cursors GROUP BY app').all()) {
      map.set(row.app, { last_line_at: row.last, configured: true, since: Date.parse(this.startedAt) })
    }
    return map
  }

  sources() {
    const rows = new Map(this.db.prepare('SELECT * FROM cursors').all().map(r => [r.path, r]))
    const out = []
    for (const [file, t] of this.tails) {
      const row = rows.get(file) || {}
      out.push({
        path: file, app: t.app, normalizer: t.input.normalizer,
        present: t.tail.status.present, size: t.tail.status.size, error: t.tail.status.error,
        rotations: t.tail.status.rotations, offset: row.offset ?? null,
        last_line_at: row.last_line_at || null, lines: row.lines || 0, errors: row.errors || 0,
      })
    }
    // configured patterns without any file yet
    for (const input of this.inputs) {
      if (![...this.tails.values()].some(t => t.input.pattern === input.pattern)) {
        out.push({ path: input.pattern, app: input.app || '(per directory)', normalizer: input.normalizer, present: false, lines: 0, errors: 0, last_line_at: null })
      }
    }
    return out
  }

  start({ pollMs = 2000, discoverMs = 10000 } = {}) {
    this.discover()
    try { this.poll() } catch (err) { this.log.error(`[seclog] poll failed: ${err.message}`) }
    this.pollTimer = setInterval(() => {
      try { this.poll() } catch (err) { this.log.error(`[seclog] poll failed: ${err.message}`) }
    }, pollMs)
    this.discoverTimer = setInterval(() => this.discover(), discoverMs)
  }

  stop() {
    clearInterval(this.pollTimer)
    clearInterval(this.discoverTimer)
    for (const t of this.tails.values()) t.tail.close()
  }
}

module.exports = { InputManager, loadInputs, expandGlob, DEFAULT_INPUTS }
