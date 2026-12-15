'use strict'

// Forwards /api/security/* to the seclog container (concept: concepts/security-logging/06).
// No logic of its own: the existing chain in index.js applies (apiLimiter -> Basic auth -> 2FA).
const express = require('express')
const router = express.Router()

const SECLOG_URL = (process.env.SECLOG_URL || 'http://seclog:3002').replace(/\/$/, '')
const TOKEN = process.env.SECLOG_API_TOKEN || ''
const TIMEOUT_MS = 5000

// allowlist of forwarded endpoints (no generic passthrough)
const ROUTES = [
  ['get', '/stats'],
  ['get', '/timeline'],
  ['get', '/events'],
  ['get', '/alerts'],
  ['get', '/alerts/:id(\\d+)'],
  ['post', '/alerts/:id(\\d+)/ack'],
  ['post', '/alerts/:id(\\d+)/resolve'],
  ['post', '/alerts/ack'],     // several alerts at once: { ids, note }
  ['post', '/alerts/resolve'],
  ['get', '/ip/:ip'],
  ['get', '/sources'],
  ['get', '/f2b'],
  ['get', '/settings'],
  ['put', '/settings'],
  ['post', '/test-alert'],
  ['get', '/source-names'],
]

// GETs answer 200 {available:false} while seclog is down: the Security view polls them, and every
// status >= 400 counts towards apiLimiter (skipSuccessfulRequests) - a seclog outage must not lock
// out the dashboard. POST/PUT are user actions and get a real 503.
function unavailable(req, res, reason) {
  if (req.method === 'GET') return res.json({ available: false, reason })
  return res.status(503).json({ error: 'seclog unavailable', reason })
}

// One request to seclog's internal API -> fetch Response; throws when seclog is not reachable.
// Callers check `seclogConfigured()` first.
async function seclogFetch(method, path, { body, headers = {} } = {}) {
  const hasBody = method === 'POST' || method === 'PUT'
  return fetch(SECLOG_URL + path, {
    method,
    headers: {
      Authorization: `Bearer ${TOKEN}`,
      Accept: 'application/json',
      ...(hasBody ? { 'Content-Type': 'application/json' } : {}),
      ...headers,
    },
    body: hasBody ? JSON.stringify(body ?? {}) : undefined,
    signal: AbortSignal.timeout(TIMEOUT_MS),
  })
}

const seclogConfigured = () => !!TOKEN

for (const [method, path] of ROUTES) {
  router[method](path, async (req, res) => {
    if (!TOKEN) return unavailable(req, res, 'SECLOG_API_TOKEN not configured')
    let r
    try {
      r = await seclogFetch(req.method, req.originalUrl.replace(/^\/api\/security/, ''), {
        body: req.body, headers: { 'X-Acting-User': String(req.auth?.user || 'dashboard') },
      })
    } catch {
      return unavailable(req, res, 'seclog not reachable')
    }
    const body = await r.text()
    // a 401 from seclog means a token mismatch between the containers, not a user error
    if (r.status === 401) return unavailable(req, res, 'seclog answered 401 (SECLOG_API_TOKEN differs?)')
    // 404 (alert not found), 409 (already acked), 400 (invalid ip) are passed on as they are
    res.status(r.status).type('application/json').send(body)
  })
}

module.exports = router
module.exports.seclogFetch = seclogFetch
module.exports.seclogConfigured = seclogConfigured
