'use strict'

const crypto = require('crypto')
const fs = require('fs')
const net = require('net')
const path = require('path')
const { sendMail } = require('./mailer')

// ─── IP / intranet check ─────────────────────────────────────────────────────

// INTRANET_CIDR: comma-separated IPv4 and/or IPv6 ranges (or single addresses), e.g.
// "192.168.1.0/24, fd00::/8". Invalid entries are ignored (with a warning) - they never widen the range.
// Only static ranges: a dynamic IPv6 prefix derived from DNS would let whoever controls that record
// skip 2FA, so it is deliberately not supported here (seclog uses it only for display/rules).
let cachedCidr = null
let cachedList = null
function intranetList() {
  const raw = (process.env.INTRANET_CIDR || '').trim()
  if (raw === cachedCidr) return cachedList
  const list = new net.BlockList()
  for (const entry of raw.split(',').map(s => s.trim()).filter(Boolean)) {
    const [addr, bits, extra] = entry.split('/')
    const family = net.isIPv4(addr) ? 'ipv4' : net.isIPv6(addr) ? 'ipv6' : null
    const max = family === 'ipv4' ? 32 : 128
    const prefix = bits === undefined ? max : (/^\d+$/.test(bits) ? Number(bits) : NaN)
    if (!family || extra !== undefined || !(prefix >= 0 && prefix <= max)) {
      console.warn(`[2fa] INTRANET_CIDR: invalid entry "${entry}" ignored`)
      continue
    }
    list.addSubnet(addr, prefix, family)
  }
  cachedCidr = raw
  cachedList = list
  return list
}

function isIntranet(ip) {
  if (!ip || typeof ip !== 'string') return false
  const v = ip.replace(/%.*$/, '')
  // Always trust loopback (local dev)
  if (v === '127.0.0.1' || v === '::1' || v === '::ffff:127.0.0.1') return true
  const family = net.isIPv4(v) ? 'ipv4' : net.isIPv6(v) ? 'ipv6' : null
  if (!family) return false
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(v)
  return mapped ? intranetList().check(mapped[1], 'ipv4') : intranetList().check(v, family)
}

// ─── Pending challenges (in-memory, 10 min TTL) ──────────────────────────────

const CHALLENGE_TTL_MS = 10 * 60 * 1000
const pendingChallenges = new Map()

function generateChallenge() {
  const challengeId = crypto.randomUUID()
  const code = String(Math.floor(100000 + Math.random() * 900000))
  pendingChallenges.set(challengeId, { code, expiresAt: Date.now() + CHALLENGE_TTL_MS })
  return { challengeId, code }
}

function verifyChallenge(challengeId, code) {
  const entry = pendingChallenges.get(challengeId)
  if (!entry) return false
  if (Date.now() > entry.expiresAt) {
    pendingChallenges.delete(challengeId)
    return false
  }
  pendingChallenges.delete(challengeId)
  return entry.code === String(code)
}

// ─── Device tokens (file-backed) ─────────────────────────────────────────────

const TOKENS_FILE = process.env.TOKENS_FILE || '/app/config/2fa-tokens.json'

function readTokens() {
  try {
    return JSON.parse(fs.readFileSync(TOKENS_FILE, 'utf8'))
  } catch {
    return {}
  }
}

function writeTokens(tokens) {
  fs.writeFileSync(TOKENS_FILE, JSON.stringify(tokens, null, 2))
}

function pruneExpired(tokens) {
  const now = new Date().toISOString()
  const pruned = {}
  for (const [t, exp] of Object.entries(tokens)) {
    if (exp > now) pruned[t] = exp
  }
  return pruned
}

function generateDeviceToken() {
  const days = parseInt(process.env.TWO_FA_VALIDITY_DAYS || '30', 10)
  const token = crypto.randomBytes(32).toString('hex')
  const expiresAt = new Date(Date.now() + days * 86400 * 1000).toISOString()
  const tokens = pruneExpired(readTokens())
  tokens[token] = expiresAt
  writeTokens(tokens)
  return { token, days }
}

function isDeviceTokenValid(token) {
  if (!token) return false
  const tokens = pruneExpired(readTokens())
  if (!tokens[token]) return false
  writeTokens(tokens) // persist pruned list
  return true
}

// ─── Email ────────────────────────────────────────────────────────────────────

async function sendCodeEmail(code) {
  await sendMail({
    to: process.env.TWO_FA_EMAIL,
    subject: 'Dashboard login code',
    text: `Your verification code is: ${code}\n\nThis code expires in 10 minutes.`,
  })
}

module.exports = {
  isIntranet,
  generateChallenge,
  verifyChallenge,
  generateDeviceToken,
  isDeviceTokenValid,
  sendCodeEmail,
}
