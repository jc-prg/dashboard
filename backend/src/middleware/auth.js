'use strict'

const crypto = require('crypto')
const basicAuth = require('express-basic-auth')
const { secEventOnce, secQuiet } = require('../seclog')

// The frontend re-checks the stored credentials regularly (useConnectionStatus): an open tab with an
// old password would log a failed login on every poll. The same wrong credentials from the same ip
// are therefore logged once per window; different passwords are logged each time (brute force).
const SAME_CREDENTIALS_WINDOW_MS = 10 * 60 * 1000

// "Basic base64(user:password)" -> user (the password never leaves this function)
function basicUser(header) {
  const m = /^Basic\s+(\S+)$/i.exec(header || '')
  if (!m) return null
  const decoded = Buffer.from(m[1], 'base64').toString('utf8')
  const i = decoded.indexOf(':')
  return i < 0 ? null : decoded.slice(0, i)
}

// express-basic-auth calls this for every rejected request; req.res is the response
function onUnauthorized(req) {
  const header = req.get('authorization')
  if (!header) {
    secQuiet(req.res)          // no credentials at all: login form not submitted yet, not a failed login
  } else {
    const hash = crypto.createHash('sha256').update(header).digest('hex').slice(0, 16)
    secEventOnce(`auth-fail:${req.ip}:${hash}`, SAME_CREDENTIALS_WINDOW_MS, 'auth.failed', {
      req, res: req.res, severity: 'low', status: 401, user: basicUser(header) || undefined, msg: 'invalid credentials',
    })
  }
  return { error: 'Unauthorized' }
}

function authMiddleware() {
  const password = process.env.DASHBOARD_PASSWORD

  if (!password) {
    throw new Error('DASHBOARD_PASSWORD environment variable is required')
  }

  return basicAuth({
    authorizer: (_username, pwd) => basicAuth.safeCompare(pwd, password),
    unauthorizedResponse: onUnauthorized,
  })
}

module.exports = { authMiddleware, basicUser }
