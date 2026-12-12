'use strict'

// Webhooks for power switches: every item with a power_switch may get its own API key, so other
// tools (Home Assistant, Shortcuts, cron, …) can switch its plug without the dashboard login:
//   POST /api/hooks/switch/<item id>/on|off   header X-API-Key: <key>  (or Authorization: Bearer <key>)
//   GET  /api/hooks/switch/<item id>          current state
// The keys live in config/state/switch-hooks.json (not in items.yml, so an export does not carry
// them). Keys of items that lost their power switch are dropped (prune after each config write).

const fs = require('fs')
const path = require('path')
const crypto = require('crypto')

const FILE = () => process.env.SWITCH_HOOKS_FILE || '/app/config/state/switch-hooks.json'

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

function getHook(itemId) {
  const h = read()[itemId]
  return h?.key ? { key: h.key, createdAt: h.createdAt || null } : null
}

// New (or replacement) key for an item; the old key stops working at once
function createHook(itemId) {
  const data = read()
  data[itemId] = { key: crypto.randomBytes(24).toString('base64url'), createdAt: new Date().toISOString() }
  write(data)
  return getHook(itemId)
}

function removeHook(itemId) {
  const data = read()
  if (!data[itemId]) return false
  delete data[itemId]
  write(data)
  return true
}

// Drop keys of items that no longer exist or have no power switch
function pruneHooks(items) {
  const data = read()
  const keep = new Set(items.filter(i => i.power_switch).map(i => i.id))
  const stale = Object.keys(data).filter(id => !keep.has(id))
  if (stale.length === 0) return
  for (const id of stale) delete data[id]
  try { write(data) } catch (err) { console.error(`[hooks] Cannot write hook keys: ${err.code || err.message}`) }
}

// Constant-time comparison (hashes have the same length, whatever was sent)
function checkKey(itemId, given) {
  const hook = getHook(itemId)
  if (!hook || typeof given !== 'string' || !given) return false
  const a = crypto.createHash('sha256').update(given).digest()
  const b = crypto.createHash('sha256').update(hook.key).digest()
  return crypto.timingSafeEqual(a, b)
}

// Key from "X-API-Key: …" or "Authorization: Bearer …" (never from the URL: it would end up in access logs)
function keyFromRequest(req) {
  const header = req.get('x-api-key')
  if (header) return header.trim()
  const m = /^Bearer\s+(\S+)$/i.exec(req.get('authorization') || '')
  return m ? m[1] : null
}

module.exports = { getHook, createHook, removeHook, pruneHooks, checkKey, keyFromRequest }
