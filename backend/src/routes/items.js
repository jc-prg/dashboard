'use strict'

const crypto = require('crypto')
const { Router } = require('express')
const { loadConfig, MANAGEMENT_ACTIONS } = require('../config')
const { getStatus, checkAndCacheItem } = require('../healthcheck')
const { addItem, updateItem, deleteItem, readItems, importConfig } = require('../configWriter')
const { append } = require('../auditLog')
const { getServerDetails, fetchComposeStorage, getWarnings, needsWarningPoll, refreshDetails, DEFAULT_CHECK_INTERVAL_S } = require('../serverDetails')
const { getIcon, reloadIcon, previewIcon, pruneIcons } = require('../icons')
const { getSecurityWarnings } = require('../securityAlerts')
const { gatewayInfo, powerSwitchInfo, getDevices, syncGateways, testSwitch } = require('../zigbee')
const { normalizeDays } = require('../powerSchedule')
const { getPowerHistory } = require('../powerHistory')
const { getHook, createHook, removeHook, pruneHooks } = require('../switchHooks')
const { warningMinutes, supportsAnnouncement, runAnnouncement, describeStatus } = require('../shutdownAnnounce')

const SECRETS_PREFIX = '/app/config/secrets/'

// Strip filesystem paths from error messages before sending to client (L1)
function sanitizeError(msg) {
  return (msg || 'Unknown error').replace(/\/[^\s'",]*/g, '[path]')
}

const router = Router()

// Expose management fields for the edit form, split by type.
function managementInfo(mgmt) {
  if (!mgmt) return null
  if (mgmt.type === 'ssh-compose') {
    return {
      type: mgmt.type,
      serverId: mgmt.server_id,
      composeDir: mgmt.compose_dir || '',
      composeFile: mgmt.compose_file || '',
      composeService: mgmt.compose_service || '',
    }
  }
  return {
    type: mgmt.type,
    host: mgmt.host,
    port: mgmt.port || 22,
    user: mgmt.user,
    sshKey: mgmt.ssh_key ? mgmt.ssh_key.replace(SECRETS_PREFIX, '') : '',
    os: mgmt.os || 'linux',
    allowReboot: mgmt.allow_reboot !== false,
    checkInterval: mgmt.check_interval || DEFAULT_CHECK_INTERVAL_S,
    cpuWarning: mgmt.cpu_warning ?? null,
    memoryWarning: mgmt.memory_warning ?? null,
    storageWarnings: (mgmt.storage_warnings || []).map(w => ({ mount: w.mount, percent: w.percent })),
    storageMonitoring: (mgmt.storage_monitoring || []).map(e => ({ path: e.path, maxGb: e.max_gb ?? null })),
  }
}

// Connect/disconnect zigbee gateways right after a config change (not only on the next sync tick)
function resyncGateways() {
  try {
    const items = loadConfig()
    syncGateways(items)
    pruneHooks(items) // webhook keys of items without a power switch
  } catch {}
}

function safeLoadConfig() {
  try { return loadConfig() } catch { return [] }
}

// Zigbee2MQTT settings of a gateway item for the edit form (the plugs are listed in item.zigbee)
function zigbeeConfigInfo(zigbee) {
  if (!zigbee) return null
  return { tokenFile: zigbee.token_file ? zigbee.token_file.replace(SECRETS_PREFIX, '') : '' }
}

function toResponse(item, allItems = safeLoadConfig()) {
  const s = getStatus(item.id)
  // If this is an ssh-compose item and its referenced server is offline, mark as srv-off
  let status = s.status
  if (item.management?.type === 'ssh-compose' && item.management.server_id) {
    if (getStatus(item.management.server_id).status === 'offline') {
      status = 'srv-off'
    }
  }
  // A workplace has no health check: it is online while its power switch is on
  const powerSwitch = powerSwitchInfo(item, allItems)
  if (item.category === 'workplace') {
    status = powerSwitch?.state === 'ON' ? 'online' : powerSwitch?.state === 'OFF' ? 'offline' : 'unknown'
  }
  return {
    id: item.id,
    name: item.name,
    category: item.category,
    description: item.description || '',
    url: item.url,
    healthCheck: item.health_check || '',
    iconEmoji: item.icon_emoji || '',
    iconInvertDark: item.icon_invert_dark === true,
    // Short fingerprint of the uploaded icon, so the client refetches icons when it changes
    iconImageId: item.icon_image ? crypto.createHash('sha1').update(item.icon_image).digest('hex').slice(0, 12) : '',
    tags: item.tags || [],
    securitySources: item.security_sources || [],
    actions: item.actions,
    managementInfo: managementInfo(item.management),
    zigbeeConfig: zigbeeConfigInfo(item.zigbee),
    status,
    statusCode: s.statusCode,
    latencyMs: s.latencyMs,
    checkedAt: s.checkedAt,
    warnings: [...getWarnings(item), ...getSecurityWarnings(item)],
    zigbee: gatewayInfo(item, allItems),
    powerSwitch: powerSwitch ? { ...powerSwitch, hasPowerHistory: !!getPowerHistory()?.hasHistory(item.id) } : null,
    // saved plug link for the edit form (powerSwitch is null while the gateway is missing)
    powerSwitchConfig: item.power_switch ? {
      gatewayId: item.power_switch.gateway_id,
      device: item.power_switch.device,
      schedule: (item.power_switch.schedule || []).map(e => ({ time: e.time, days: normalizeDays(e.days), action: e.action })),
      shutdownWarning: warningMinutes(item),
    } : null,
  }
}

// Enrich a raw item (returned by configWriter) with actions + status for the response.
function enrichRaw(raw) {
  const actions = raw.management ? (MANAGEMENT_ACTIONS[raw.management.type] || []) : []
  return toResponse({ ...raw, actions })
}

function handleWriteError(err, res) {
  const status = err.statusCode || 500
  const body = { error: err.message }
  if (err.fields) body.fields = err.fields
  res.status(status).json(body)
}

// ─── Export / Import ──────────────────────────────────────────────────────────

router.get('/export', (req, res) => {
  try {
    res.json({ items: readItems() })
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

router.post('/import', (req, res) => {
  if (req.headers['x-confirm'] !== 'import') {
    return res.status(400).json({
      error: 'This action replaces ALL items. Include the header X-Confirm: import to proceed.',
    })
  }
  try {
    const { items } = req.body
    if (!Array.isArray(items)) return res.status(400).json({ error: 'Expected { items: [...] }' })
    importConfig(items)
    resyncGateways()
    append({ type: 'import', itemId: null, itemName: `${items.length} items`, success: true })
    res.json({ ok: true, count: items.length })
  } catch (err) {
    append({ type: 'import', itemId: null, itemName: '?', success: false, error: err.message })
    handleWriteError(err, res)
  }
})

// ─── Read ─────────────────────────────────────────────────────────────────────

router.get('/', (req, res) => {
  try {
    const items = loadConfig()
    res.json(items.map(item => toResponse(item, items)))
  } catch (err) {
    res.status(500).json({ error: `Config error: ${err.message}` })
  }
})

// App icons / favicons for all items as { [id]: dataUri } — one request to stay within the rate limit
router.get('/icons', async (req, res) => {
  try {
    const timeoutMs = parseInt(process.env.REQUEST_TIMEOUT_MS || '5000', 10)
    const items = loadConfig()
    pruneIcons(items.map(i => i.id))
    const icons = await Promise.all(items.map(item => getIcon(item, timeoutMs)))
    const result = {}
    items.forEach((item, i) => { if (icons[i]) result[item.id] = icons[i] })
    // Always revalidate (cheap via ETag/304) so newly found icons show up immediately
    res.set('Cache-Control', 'private, no-cache')
    res.json(result)
  } catch (err) {
    res.status(500).json({ error: `Config error: ${err.message}` })
  }
})

// Icon for unsaved form values { url, health_check } → { icon: dataUri | null }
router.post('/icon/preview', async (req, res) => {
  try {
    const timeoutMs = parseInt(process.env.REQUEST_TIMEOUT_MS || '5000', 10)
    res.json({ icon: await previewIcon(req.body || {}, timeoutMs) })
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

// Reload one item's app icon / favicon right away → { icon: dataUri | null, found }
router.post('/:id/icon/reload', async (req, res) => {
  try {
    const item = loadConfig().find(i => i.id === req.params.id)
    if (!item) return res.status(404).json({ error: 'Item not found' })
    const timeoutMs = parseInt(process.env.REQUEST_TIMEOUT_MS || '5000', 10)
    res.json(await reloadIcon(item, timeoutMs))
  } catch (err) {
    res.status(500).json({ error: `Config error: ${err.message}` })
  }
})

router.get('/:id/status', (req, res) => {
  try {
    const item = loadConfig().find(i => i.id === req.params.id)
    if (!item) return res.status(404).json({ error: 'Item not found' })
    res.json(toResponse(item))
  } catch (err) {
    res.status(500).json({ error: `Config error: ${err.message}` })
  }
})

// Trigger a live healthcheck for a single item, update cache, return fresh status
router.post('/:id/check', async (req, res) => {
  try {
    const item = loadConfig().find(i => i.id === req.params.id)
    if (!item) return res.status(404).json({ error: 'Item not found' })
    await checkAndCacheItem(item)
    res.json(toResponse(item))
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

// Switch-capable devices the zigbee gateway knows (for the edit form)
router.get('/:id/zigbee/devices', (req, res) => {
  try {
    const item = loadConfig().find(i => i.id === req.params.id)
    if (!item) return res.status(404).json({ error: 'Item not found' })
    if (!item.zigbee) {
      return res.status(400).json({ error: 'Devices are only available for zigbee-gateway items' })
    }
    res.json(getDevices(item.id))
  } catch (err) {
    res.status(500).json({ error: sanitizeError(err.message) })
  }
})

// Recorded power consumption of an item powered by a zigbee plug (?hours=1…168)
router.get('/:id/power-history', (req, res) => {
  try {
    const item = loadConfig().find(i => i.id === req.params.id)
    if (!item) return res.status(404).json({ error: 'Item not found' })
    if (!item.power_switch) return res.status(400).json({ error: 'Item has no power switch' })
    const history = getPowerHistory()
    if (!history) return res.json({ available: false })
    res.json(history.query(item.id, req.query.hours))
  } catch (err) {
    res.status(500).json({ error: sanitizeError(err.message) })
  }
})

// Webhook key of an item's power switch (Switch sheet): GET shows it, POST creates/replaces, DELETE removes
function hookItem(req, res) {
  let item
  try {
    item = loadConfig().find(i => i.id === req.params.id)
  } catch (err) {
    res.status(500).json({ error: `Config error: ${sanitizeError(err.message)}` })
    return null
  }
  if (!item) { res.status(404).json({ error: 'Item not found' }); return null }
  if (!item.power_switch) { res.status(400).json({ error: 'Save a power switch for this item first' }); return null }
  return item
}

router.get('/:id/switch-hook', (req, res) => {
  const item = hookItem(req, res)
  if (!item) return
  res.json({ hook: getHook(item.id) })
})

router.post('/:id/switch-hook', (req, res) => {
  const item = hookItem(req, res)
  if (!item) return
  try {
    const hook = createHook(item.id)
    append({ type: 'action', itemId: item.id, itemName: item.name, action: 'webhook key created', success: true })
    res.json({ hook })
  } catch (err) {
    res.status(500).json({ error: sanitizeError(err.message) })
  }
})

router.delete('/:id/switch-hook', (req, res) => {
  const item = hookItem(req, res)
  if (!item) return
  try {
    if (removeHook(item.id)) append({ type: 'action', itemId: item.id, itemName: item.name, action: 'webhook key removed', success: true })
    res.json({ hook: null })
  } catch (err) {
    res.status(500).json({ error: sanitizeError(err.message) })
  }
})

// Test toggle from the edit form (also for switches not saved yet) → { state }
router.post('/:id/zigbee/devices/:device/:state', async (req, res) => {
  const { id, device, state } = req.params
  if (!['on', 'off'].includes(state)) return res.status(400).json({ error: `Unknown state "${state}"` })
  let item, allItems
  try {
    allItems = loadConfig()
    item = allItems.find(i => i.id === id)
  } catch (err) {
    return res.status(500).json({ error: `Config error: ${err.message}` })
  }
  if (!item) return res.status(404).json({ error: 'Item not found' })
  if (!item.zigbee) {
    return res.status(400).json({ error: 'Switches are only available for zigbee-gateway items' })
  }
  const action = `power-${state} (test)`
  try {
    const result = await testSwitch(item, device, state.toUpperCase(), allItems)
    append({ type: 'action', itemId: id, itemName: `${item.name} / ${device}`, action, success: true })
    res.json(result)
  } catch (err) {
    const error = sanitizeError(err.message)
    append({ type: 'action', itemId: id, itemName: `${item.name} / ${device}`, action, success: false, error })
    res.status(err.statusCode || 502).json({ error })
  }
})

// Test of the announced shutdown (Switch sheet): the same terminal message and desktop dialog
// for a few seconds, the server is never shut down → { success, output, status }
router.post('/:id/shutdown-test', async (req, res) => {
  let item
  try {
    item = loadConfig().find(i => i.id === req.params.id)
  } catch (err) {
    return res.status(500).json({ error: `Config error: ${err.message}` })
  }
  if (!item) return res.status(404).json({ error: 'Item not found' })
  const mgmt = item.management
  if (mgmt?.type !== 'ssh-server' || !supportsAnnouncement(mgmt.os)) {
    return res.status(400).json({ error: 'The shutdown announcement is only available for Linux and macOS ssh-servers' })
  }
  const action = 'shutdown announcement (test)'
  try {
    const r = await runAnnouncement(mgmt, 0, { test: true })
    const summary = describeStatus(r.status)
    const result = r.status.result || ''
    const success = r.code === 0 || r.code === 3
    const output = success
      ? `${summary || 'announced'}${result.startsWith('cancelled') ? ` – ${result}` : ''}`
      : sanitizeError(r.stderr || r.stdout || `exit code ${r.code}`)
    append({ type: 'action', itemId: item.id, itemName: item.name, action, success, ...(success ? {} : { error: output }) })
    res.status(success ? 200 : 502).json(success ? { success, output, status: r.status } : { error: output })
  } catch (err) {
    const error = sanitizeError(err.message)
    append({ type: 'action', itemId: item.id, itemName: item.name, action, success: false, error })
    res.status(502).json({ error })
  }
})

router.get('/:id/details', async (req, res) => {
  try {
    const item = loadConfig().find(i => i.id === req.params.id)
    if (!item) return res.status(404).json({ error: 'Item not found' })
    if (item.management?.type !== 'ssh-server') {
      return res.status(400).json({ error: 'Details are only available for ssh-server items' })
    }
    const details = await getServerDetails(item)
    if (details.error) details.error = sanitizeError(details.error)
    res.json(details)
  } catch (err) {
    res.status(500).json({ error: sanitizeError(err.message) })
  }
})

// Used storage of an ssh-compose item's compose directory
router.get('/:id/storage', async (req, res) => {
  try {
    const items = loadConfig()
    const item = items.find(i => i.id === req.params.id)
    if (!item) return res.status(404).json({ error: 'Item not found' })
    if (item.management?.type !== 'ssh-compose' || !item.management.compose_dir) {
      return res.status(400).json({ error: 'Storage is only available for ssh-compose items with a compose dir' })
    }
    const { usedStorage, fetchedAt } = await fetchComposeStorage(item, items)
    res.json({ usedStorage, fetchedAt })
  } catch (err) {
    res.status(500).json({ error: sanitizeError(err.message) })
  }
})

// ─── Write ────────────────────────────────────────────────────────────────────

router.post('/', (req, res) => {
  try {
    const raw = addItem(req.body)
    resyncGateways()
    if (needsWarningPoll(raw)) refreshDetails(raw)
    const item = enrichRaw(raw)
    res.locals.createdId = item.id      // for the security log (seclogAdmin.js)
    append({ type: 'create', itemId: item.id, itemName: item.name, success: true })
    res.status(201).json(item)
  } catch (err) {
    append({ type: 'create', itemId: null, itemName: req.body.name || '?', success: false, error: err.message })
    handleWriteError(err, res)
  }
})

router.put('/:id', (req, res) => {
  try {
    const raw = updateItem(req.params.id, req.body)
    resyncGateways()
    if (needsWarningPoll(raw)) refreshDetails(raw)
    const item = enrichRaw(raw)
    append({ type: 'update', itemId: item.id, itemName: item.name, success: true })
    res.json(item)
  } catch (err) {
    append({ type: 'update', itemId: req.params.id, itemName: req.body.name || '?', success: false, error: err.message })
    handleWriteError(err, res)
  }
})

router.delete('/:id', (req, res) => {
  try {
    // Load name before deleting
    const existing = loadConfig().find(i => i.id === req.params.id)
    deleteItem(req.params.id)
    resyncGateways()
    append({ type: 'delete', itemId: req.params.id, itemName: existing ? existing.name : req.params.id, success: true })
    res.json({ ok: true })
  } catch (err) {
    append({ type: 'delete', itemId: req.params.id, itemName: req.params.id, success: false, error: err.message })
    handleWriteError(err, res)
  }
})

module.exports = router
