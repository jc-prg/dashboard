'use strict'

// admin.change events of the dashboard (concept security-logging 07, §11.6): one table entry per
// route - method + path regex (anchored at the end) -> fixed msg, severity, data. Written on
// res 'finish' only when the request succeeded, so rejected requests never appear as changes.
// Names (item id, action) go into data, never into msg.
const { secEvent } = require('./seclog')

function safeDecode(s) {
  try { return decodeURIComponent(s) } catch { return s }
}

const ROUTES = [
  // [method, path regex, msg, severity, data(match) ]
  ['POST', /\/api\/items$/, 'item created', 'low', () => ({})],
  ['PUT', /\/api\/items\/([\w-]+)$/, 'item changed', 'low', m => ({ item: m[1] })],
  ['DELETE', /\/api\/items\/([\w-]+)$/, 'item deleted', 'medium', m => ({ item: m[1] })],
  ['POST', /\/api\/items\/import$/, 'configuration imported (all items replaced)', 'medium', () => ({})],
  ['GET', /\/api\/items\/export$/, 'configuration exported', 'medium', () => ({})],
  ['POST', /\/api\/items\/([\w-]+)\/action\/(\w+)$/, 'remote action started', 'medium', m => ({ item: m[1], action: m[2] })],
  ['POST', /\/api\/items\/([\w-]+)\/switches\/([^/]+)\/(on|off)$/, 'power switch toggled', 'medium',
    m => ({ item: m[1], device: safeDecode(m[2]), state: m[3] })],
  ['POST', /\/api\/items\/([\w-]+)\/zigbee\/devices\/([^/]+)\/(on|off)$/, 'power switch tested', 'medium',
    m => ({ item: m[1], device: safeDecode(m[2]), state: m[3] })],
  ['POST', /\/api\/items\/([\w-]+)\/shutdown-test$/, 'shutdown announcement tested', 'low', m => ({ item: m[1] })],
  ['POST', /\/api\/items\/([\w-]+)\/switch-hook$/, 'switch webhook key created', 'medium', m => ({ item: m[1] })],
  ['DELETE', /\/api\/items\/([\w-]+)\/switch-hook$/, 'switch webhook key removed', 'low', m => ({ item: m[1] })],
  ['POST', /\/api\/alert-hooks$/, 'alert webhook key created', 'medium', () => ({})],
  ['DELETE', /\/api\/alert-hooks\/([a-z0-9-]+)$/, 'alert webhook key removed', 'low', m => ({ hook: m[1] })],
  ['PUT', /\/api\/settings$/, 'ui settings changed', 'info', () => ({})],
]

function adminEventFor(method, path) {
  for (const [m, re, msg, severity, data] of ROUTES) {
    if (m !== method) continue
    const match = re.exec(path)
    if (match) return { msg, severity, data: data(match) }
  }
  return null
}

function secAdminLogger() {
  return (req, res, next) => {
    const hit = adminEventFor(req.method, (req.originalUrl || req.url || '').split('?')[0])
    if (hit) {
      res.on('finish', () => {
        if (res.statusCode >= 400) return
        const data = { ...hit.data }
        if (req.method === 'POST' && hit.msg === 'item created' && res.locals.createdId) data.item = res.locals.createdId
        secEvent('admin.change', { req, severity: hit.severity, user: req.auth?.user, status: res.statusCode, msg: hit.msg, data })
      })
    }
    next()
  }
}

module.exports = { secAdminLogger, adminEventFor, ROUTES }
