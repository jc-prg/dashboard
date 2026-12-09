'use strict'

// Forwards /api/security/* to the seclog container (concept: concepts/security-logging/06).
// No logic of its own: the existing chain in index.js applies (apiLimiter -> Basic auth -> 2FA).
const express = require('express')
const router = express.Router()

const SECLOG_URL = (process.env.SECLOG_URL || 'http://seclog:3002').replace(/\/$/, '')
const TOKEN = process.env.SECLOG_API_TOKEN || ''
const TIMEOUT_MS = 5000

// allowlist of forwarded endpoints (no generic passthrough). P1: raw view only.
const ROUTES = [
  ['get', '/stats'],
  ['get', '/raw/proxy'],
  ['get', '/f2b'],
]

// Polled endpoints answer 200 {available:false} while seclog is down: every status >= 400 counts
// towards apiLimiter (skipSuccessfulRequests), so a seclog outage must not lock out the dashboard.
// In P1 all endpoints are polled by the Security view.
const POLLED = new Set(['/stats', '/raw/proxy', '/f2b'])

function unavailable(res, path, reason) {
  if (POLLED.has(path)) return res.json({ available: false, reason })
  return res.status(503).json({ error: 'seclog unavailable', reason })
}

for (const [method, path] of ROUTES) {
  router[method](path, async (req, res) => {
    if (!TOKEN) return unavailable(res, path, 'SECLOG_API_TOKEN not configured')
    const url = SECLOG_URL + req.originalUrl.replace(/^\/api\/security/, '')
    try {
      const r = await fetch(url, {
        method: req.method,
        headers: { Authorization: `Bearer ${TOKEN}`, Accept: 'application/json' },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      })
      const body = await r.text()
      // a 401 from seclog means a token mismatch between the containers, not a user error
      if (!r.ok) return unavailable(res, path, `seclog answered ${r.status}`)
      res.status(r.status).type('application/json').send(body)
    } catch (err) {
      unavailable(res, path, 'seclog not reachable')
    }
  })
}

module.exports = router
