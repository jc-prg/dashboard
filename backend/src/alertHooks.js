'use strict'

// API keys of the alert webhook (POST /api/hooks/alerts): security-check skills report findings
// with a Markdown report to seclog. One named key per skill; the name becomes the alert's origin.
// Only a sha256 hash of each key is stored (config/state/alert-hooks.json, mode 600) - the key is
// shown once when it is created. Not in items.yml, so an export does not carry it.

const fs = require('fs')
const path = require('path')
const crypto = require('crypto')

const FILE = () => process.env.ALERT_HOOKS_FILE || '/app/config/state/alert-hooks.json'
const NAME_RE = /^[a-z0-9-]{1,32}$/
const PREFIX = 'dah_'
const TOUCH_INTERVAL_MS = 60 * 1000

const sha256 = s => crypto.createHash('sha256').update(s).digest()

function read() {
  try {
    const data = JSON.parse(fs.readFileSync(FILE(), 'utf8'))
    return data && typeof data === 'object' && !Array.isArray(data) ? data : {}
  } catch {
    return {}
  }
}

function write(data) {
  const file = FILE()
  const tmp = `${file}.tmp`
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { mode: 0o600 })
  fs.renameSync(tmp, file)
}

// [{ name, createdAt, lastUsedAt }] - never the hash
function listHooks() {
  return Object.entries(read())
    .map(([name, h]) => ({ name, createdAt: h.createdAt || null, lastUsedAt: h.lastUsedAt || null }))
    .sort((a, b) => a.name.localeCompare(b.name))
}

// -> { name, key } (the only time the key is visible) | { error, code }
function createHook(name) {
  if (typeof name !== 'string' || !NAME_RE.test(name)) return { error: 'Name: 1-32 of a-z 0-9 -', code: 400 }
  const data = read()
  if (data[name]) return { error: `A key named "${name}" exists already`, code: 409 }
  const key = PREFIX + crypto.randomBytes(24).toString('base64url')
  data[name] = { hash: sha256(key).toString('hex'), createdAt: new Date().toISOString(), lastUsedAt: null }
  write(data)
  return { name, key }
}

function removeHook(name) {
  const data = read()
  if (!data[name]) return false
  delete data[name]
  write(data)
  return true
}

// Name of the key, or null. Compares against every stored hash in constant time per entry.
function findHook(given) {
  if (typeof given !== 'string' || !given.startsWith(PREFIX)) return null
  const h = sha256(given)
  let found = null
  for (const [name, entry] of Object.entries(read())) {
    if (typeof entry?.hash !== 'string' || entry.hash.length !== 64) continue
    if (crypto.timingSafeEqual(h, Buffer.from(entry.hash, 'hex')) && !found) found = name
  }
  return found
}

// Remember the last use (at most once a minute, to spare the disk)
function touch(name, now = Date.now()) {
  const data = read()
  const entry = data[name]
  if (!entry) return
  if (entry.lastUsedAt && now - Date.parse(entry.lastUsedAt) < TOUCH_INTERVAL_MS) return
  entry.lastUsedAt = new Date(now).toISOString()
  try { write(data) } catch (err) { console.error(`[alert-hooks] Cannot write: ${err.code || err.message}`) }
}

module.exports = { listHooks, createHook, removeHook, findHook, touch, NAME_RE }
