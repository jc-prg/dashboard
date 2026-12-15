'use strict'

const express = require('express')
const cookieParser = require('cookie-parser')
const rateLimit = require('express-rate-limit')
const { maybeResetPassword } = require('./resetPassword')
const { authMiddleware } = require('./middleware/auth')
const { twoFactorMiddleware } = require('./middleware/twoFactor')
const { startHealthCheckScheduler, runAllChecks } = require('./healthcheck')
const { loadConfig } = require('./config')
const { startWarningScheduler, pruneServerDetails } = require('./serverDetails')
const authRouter = require('./routes/auth')
const itemsRouter = require('./routes/items')
const actionsRouter = require('./routes/actions')
const securityRouter = require('./routes/security')
const alertHooksRouter = require('./routes/alertHooks')
const shutdownSetupRouter = require('./routes/shutdownSetup')
const { createHooksRouter } = require('./routes/hooks')
const { getLog } = require('./auditLog')
const { readSettings, updateSettings } = require('./settings')
const { refreshAllIcons, pruneIcons } = require('./icons')
const { secEventOnce, secHttpLogger, seclogStatus } = require('./seclog')
const { startSecurityAlertPoller } = require('./securityAlerts')
const { secAdminLogger } = require('./seclogAdmin')
const { startZigbeeSync } = require('./zigbee')
const { startPowerScheduler } = require('./powerSchedule')
const { startPowerHistory } = require('./powerHistory')

maybeResetPassword()

const PORT = parseInt(process.env.PORT || '3001', 10)
const CHECK_INTERVAL_SECONDS = parseInt(process.env.CHECK_INTERVAL_SECONDS || '60', 10)
const REQUEST_TIMEOUT_MS = parseInt(process.env.REQUEST_TIMEOUT_MS || '5000', 10)

// Fail fast if credentials are not configured
let auth
try {
  auth = authMiddleware()
} catch (err) {
  console.error(`ERROR: ${err.message}`)
  process.exit(1)
}

// Validate config file is readable on startup
try {
  loadConfig()
} catch (err) {
  console.error(`ERROR: Failed to load config: ${err.message}`)
  process.exit(1)
}

// Rate limiters
// Only failed requests (status >= 400, e.g. wrong password) count. The dashboard polls
// several endpoints every few seconds, so counting successful requests would lock out
// a logged-in user after ~15 minutes and then block logins for the rest of the window.
const apiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 200,
  skipSuccessfulRequests: true,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many requests, please try again later' },
  // only failed requests count, so this is mostly wrong passwords: report once per ip and window
  handler: (req, res, next, options) => {
    secEventOnce(`api-rate:${req.ip}`, options.windowMs, 'auth.locked',
      { req, res, severity: 'medium', status: options.statusCode, msg: 'rate limit reached (failed requests)' })
    res.status(options.statusCode).json(options.message)
  },
})

// Tight limit on 2FA email sending to prevent inbox spam
const twoFaSendLimiter = rateLimit({
  windowMs: 10 * 60 * 1000, // 10 minutes
  max: 5,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many verification code requests, please try again later' },
  handler: (req, res, next, options) => {
    secEventOnce(`2fa-send-rate:${req.ip}`, options.windowMs, 'http.ratelimited',
      { req, res, severity: 'low', status: options.statusCode, msg: '2FA code mail rate limit reached' })
    res.status(options.statusCode).json(options.message)
  },
})

const app = express()
// Trust only the nearest proxy (the frontend nginx). It resolves the real client ip itself
// (TRUSTED_PROXY_CIDR) and sends exactly one X-Forwarded-For value — do not raise this to 2,
// that would let LAN clients calling the frontend directly spoof their ip (e.g. loopback → no 2FA).
app.set('trust proxy', 1)
app.use(express.json({ limit: '1mb' }))
app.use(cookieParser())
app.use(secHttpLogger())       // security log: safety net for 401/403/429 not logged explicitly

app.use(apiLimiter)            // 1. Rate limiting — before auth to cover brute force
app.use('/api/hooks', createHooksRouter()) // webhooks (power switches, alerts): own API keys, no login/2FA
app.use(auth)                  // 2. Basic auth (password) — all routes
app.use('/api/auth/2fa/send', twoFaSendLimiter) // 3. Extra tight limit for 2FA email
app.use(twoFactorMiddleware()) // 4. 2FA check — skips /api/auth/2fa/* automatically
app.use(secAdminLogger())      // 5. security log: admin.change after successful changes

app.use('/api/auth', authRouter)
app.use('/api/items', itemsRouter)
app.use('/api/items', actionsRouter)
app.use('/api/shutdown-setup', shutdownSetupRouter) // install.sh for the announced shutdown
app.use('/api/security', securityRouter) // security logging, forwarded to seclog
app.use('/api/alert-hooks', alertHooksRouter) // API keys of the alert webhook

app.get('/api/audit-log', (req, res) => {
  res.json(getLog())
})

// UI settings (e.g. icon mode), persisted so they survive restarts and apply on all devices
app.get('/api/settings', (req, res) => {
  res.json(readSettings())
})

app.put('/api/settings', (req, res) => {
  try {
    res.json(updateSettings(req.body))
  } catch (err) {
    const body = { error: err.message }
    if (err.fields) body.fields = err.fields
    res.status(err.statusCode || 500).json(body)
  }
})

app.get('/api/config', (req, res) => {
  try {
    const items = loadConfig().map(item => {
      if (!item.management) return item
      return { ...item, management: { ...item.management, ssh_key: '[redacted]' } }
    })
    res.json(items)
  } catch (err) {
    res.status(500).json({ error: `Config error: ${err.message}` })
  }
})

app.post('/api/healthcheck/run', async (req, res) => {
  await runAllChecks(REQUEST_TIMEOUT_MS)
  res.json({ ok: true })
})

startHealthCheckScheduler(CHECK_INTERVAL_SECONDS * 1000, REQUEST_TIMEOUT_MS)
startWarningScheduler()
startSecurityAlertPoller()      // open security alerts -> warnings on items with security_sources
startZigbeeSync(CHECK_INTERVAL_SECONDS * 1000) // Zigbee2MQTT gateway connections follow the config
startPowerScheduler() // scheduled on/off of zigbee plugs (power_switch.schedule)
startPowerHistory()   // power consumption of items behind a measuring zigbee plug (7 days)

// Reload all app icons once per start so changed icons show up without waiting for the cache TTL
try {
  const items = loadConfig()
  pruneIcons(items.map(i => i.id))
  pruneServerDetails(items.map(i => i.id))
  refreshAllIcons(items, REQUEST_TIMEOUT_MS)
    .then(({ total, found }) => console.log(`[icons] Reloaded ${found}/${total} app icons`))
    .catch(err => console.error('[icons] Startup reload failed:', err.message))
} catch (err) {
  console.error('[icons] Startup reload failed:', err.message)
}

app.listen(PORT, () => {
  console.log(`Dashboard backend listening on port ${PORT}`)
  console.log(`Health checks every ${CHECK_INTERVAL_SECONDS}s`)
  const sl = seclogStatus()
  if (sl.enabled) console.log(sl.ok ? `Security log: ${sl.file}` : `Security log: cannot write ${sl.file} - ${sl.error}`)
})

module.exports = app
