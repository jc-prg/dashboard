'use strict'

// Key management of the alert webhook (see alertHooks.js) - behind Basic auth and 2FA.
//   GET    /api/alert-hooks          [{ name, createdAt, lastUsedAt }]
//   POST   /api/alert-hooks {name}   { name, key } - the key is shown only this once
//   DELETE /api/alert-hooks/:name
const { Router } = require('express')
const { append } = require('../auditLog')
const { listHooks, createHook, removeHook } = require('../alertHooks')

const router = Router()

router.get('/', (req, res) => {
  res.json({ hooks: listHooks() })
})

router.post('/', (req, res) => {
  let r
  try {
    r = createHook(req.body?.name)
  } catch (err) {
    return res.status(500).json({ error: `Cannot store the key (${err.code || 'write error'})` })
  }
  if (r.error) return res.status(r.code).json({ error: r.error })
  append({ type: 'action', itemId: null, itemName: `alert webhook ${r.name}`, action: 'webhook key created', success: true })
  res.status(201).json(r)
})

router.delete('/:name', (req, res) => {
  let removed
  try {
    removed = removeHook(req.params.name)
  } catch (err) {
    return res.status(500).json({ error: `Cannot remove the key (${err.code || 'write error'})` })
  }
  if (!removed) return res.status(404).json({ error: 'Key not found' })
  append({ type: 'action', itemId: null, itemName: `alert webhook ${req.params.name}`, action: 'webhook key removed', success: true })
  res.json({ removed: req.params.name })
})

module.exports = router
