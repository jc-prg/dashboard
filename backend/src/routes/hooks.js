'use strict'

// Webhooks, mounted before the Basic auth and 2FA middleware - the API key is the only credential.
// - power switches (see switchHooks.js): unknown items, items without a key and wrong keys all
//   answer the same 401, so the endpoint does not reveal which items exist
// - alerts of security-check skills (see alertHooks.js): POST /alerts, forwarded to seclog

const { Router } = require('express')
const { loadConfig } = require('../config')
const { append } = require('../auditLog')
const zigbee = require('../zigbee')
const { checkKey, keyFromRequest } = require('../switchHooks')
const { secEvent, secEventOnce } = require('../seclog')
const alertHooks = require('../alertHooks')
const { seclogFetch, seclogConfigured } = require('./security')

const WAIT_MS = parseInt(process.env.HOOK_WAIT_MS || '15000', 10)
const FAIL_LOG_WINDOW_MS = 10 * 60 * 1000

function sanitizeError(msg) {
  return (msg || 'Unknown error').replace(/\/[^\s'",]*/g, '[path]')
}

const running = new Set() // item ids with a switch in progress

const ALERT_RATE = { max: 30, windowMs: 60 * 1000 } // calls per key

function createHooksRouter({ waitMs = WAIT_MS, alertRate = ALERT_RATE } = {}) {
  const router = Router()
  const alertCalls = new Map() // key name -> timestamps of the calls in the window

  function rateLimited(name, now = Date.now()) {
    const recent = (alertCalls.get(name) || []).filter(t => now - t < alertRate.windowMs)
    if (recent.length >= alertRate.max) { alertCalls.set(name, recent); return true }
    recent.push(now)
    alertCalls.set(name, recent)
    return false
  }

  // Alert of a security-check skill: { check, target?, status?, severity, title, report? }.
  // seclog validates the alert and answers 201/200 (alert created/updated) or 200 {resolved}.
  router.post('/alerts', async (req, res) => {
    const name = alertHooks.findHook(keyFromRequest(req))
    if (!name) {
      secEventOnce(`hook-fail:${req.ip}:alerts`, FAIL_LOG_WINDOW_MS, 'auth.failed', {
        req, res, severity: 'low', status: 401, msg: 'invalid alert webhook key', data: {},
      })
      return res.status(401).json({ error: 'Unauthorized' })
    }
    if (rateLimited(name)) return res.status(429).json({ error: `Too many alerts (at most ${alertRate.max} per minute and key)` })
    if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) return res.status(400).json({ error: 'JSON object expected' })
    alertHooks.touch(name)
    if (!seclogConfigured()) return res.status(503).json({ error: 'seclog not configured' })
    let r
    try {
      r = await seclogFetch('POST', '/external-alerts', { body: req.body, headers: { 'X-Hook-Name': name } })
    } catch {
      return res.status(503).json({ error: 'seclog not reachable' })
    }
    // 401 from seclog = token mismatch between the containers, not the caller's fault
    if (r.status === 401) return res.status(503).json({ error: 'seclog unavailable' })
    res.status(r.status).type('application/json').send(await r.text())
  })

  // Item with power switch + valid key, or null after answering 401/500
  function authorize(req, res) {
    let allItems
    try {
      allItems = loadConfig()
    } catch (err) {
      res.status(500).json({ error: 'Config error' })
      return null
    }
    const item = allItems.find(i => i.id === req.params.id)
    if (!item?.power_switch || !checkKey(item.id, keyFromRequest(req))) {
      secEventOnce(`hook-fail:${req.ip}:${req.params.id}`, FAIL_LOG_WINDOW_MS, 'auth.failed', {
        req, res, severity: 'low', status: 401, msg: 'invalid switch webhook key', data: { item: req.params.id },
      })
      res.status(401).json({ error: 'Unauthorized' })
      return null
    }
    return { item, allItems }
  }

  function stateOf(item, allItems) {
    const info = zigbee.powerSwitchInfo(item, allItems)
    return {
      id: item.id,
      name: item.name,
      state: info?.state ? info.state.toLowerCase() : null,
      available: !!info?.available,
      power: info?.power ?? null,
      busy: running.has(item.id),
    }
  }

  router.get('/switch/:id', (req, res) => {
    const auth = authorize(req, res)
    if (!auth) return
    res.json(stateOf(auth.item, auth.allItems))
  })

  router.post('/switch/:id/:state', async (req, res) => {
    const { state } = req.params
    if (!['on', 'off'].includes(state)) return res.status(400).json({ error: `Unknown state "${state}" (use on or off)` })
    const auth = authorize(req, res)
    if (!auth) return
    const { item, allItems } = auth

    const info = zigbee.powerSwitchInfo(item, allItems)
    if (!info) return res.status(503).json({ error: 'Gateway of the switch not found' })
    if (!info.available) return res.status(503).json({ error: 'Switch unavailable (gateway not connected or device offline)' })
    if (running.has(item.id)) return res.status(409).json({ error: 'A switch operation for this item is already running' })
    if (info.state === state.toUpperCase()) {
      return res.json({ ...stateOf(item, allItems), success: true, output: `${item.name} is already ${state}` })
    }

    const action = `power-${state} (webhook)`
    const itemName = `${item.name} / ${info.device}`
    secEvent('admin.change', { req, severity: 'medium', status: 202, msg: 'power switch toggled via webhook', data: { item: item.id, state } })
    running.add(item.id)
    const gateway = allItems.find(i => i.id === info.gatewayId)
    const job = zigbee.switchPower(gateway, info.device, state === 'on', allItems)
      .then(result => {
        append({ type: 'action', itemId: item.id, itemName, action, success: result.success })
        return { success: result.success, output: result.output }
      })
      .catch(err => {
        const error = sanitizeError(err.message)
        append({ type: 'action', itemId: item.id, itemName, action, success: false, error })
        return { success: false, error, statusCode: err.statusCode || 502 }
      })
      .finally(() => running.delete(item.id))

    // Switching on is quick; switching off a server waits for its shutdown (minutes): answer 202 then
    let timer
    const timeout = new Promise(resolve => { timer = setTimeout(() => resolve(null), waitMs) })
    const result = await Promise.race([job, timeout])
    clearTimeout(timer)
    if (!result) {
      return res.status(202).json({ id: item.id, accepted: true, output: `${item.name}: switching ${state} in progress` })
    }
    if (!result.success) return res.status(result.statusCode).json({ id: item.id, success: false, error: result.error })
    res.json({ ...stateOf(item, allItems), success: true, output: result.output })
  })

  return router
}

module.exports = { createHooksRouter }
