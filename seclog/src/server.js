'use strict'

const crypto = require('crypto')
const express = require('express')
const { readF2bStatus } = require('./f2bStatus')

// constant-time token check
function tokenMatches(header, token) {
  const m = /^Bearer (.+)$/.exec(header || '')
  if (!m) return false
  const a = crypto.createHash('sha256').update(m[1]).digest()
  const b = crypto.createHash('sha256').update(token).digest()
  return crypto.timingSafeEqual(a, b)
}

function clampInt(value, min, max, fallback) {
  const n = parseInt(value, 10)
  return Number.isNaN(n) ? fallback : Math.min(max, Math.max(min, n))
}

// Internal API, only reachable inside dashboard_net and only via the dashboard backend.
function createServer({ token, proxyLog, proxyTail, proxyPath, f2bPath }) {
  if (!token) throw new Error('SECLOG_API_TOKEN is not set')
  const app = express()
  app.disable('x-powered-by')

  app.get('/health', (req, res) => res.json({ ok: true }))

  app.use((req, res, next) => {
    if (tokenMatches(req.get('authorization'), token)) return next()
    res.status(401).json({ error: 'unauthorized' })
  })

  app.get('/stats', (req, res) => {
    res.json({
      available: true,
      proxy: { file: { path: proxyPath, ...proxyTail.status }, ...proxyLog.stats() },
      f2b: (({ state, updated_at, age_s, jails }) => ({
        state, updated_at, age_s,
        banned: (jails || []).reduce((sum, j) => sum + (j.currently_banned || 0), 0),
      }))(readF2bStatus(f2bPath)),
    })
  })

  app.get('/raw/proxy', (req, res) => {
    const limit = clampInt(req.query.limit, 1, 1000, 200)
    const minStatus = clampInt(req.query.min_status, 0, 599, 0)
    res.json({ available: true, entries: proxyLog.recent({ limit, minStatus }) })
  })

  app.get('/f2b', (req, res) => {
    res.json({ available: true, path: f2bPath, ...readF2bStatus(f2bPath) })
  })

  app.use((req, res) => res.status(404).json({ error: 'not found' }))
  return app
}

module.exports = { createServer, tokenMatches }
